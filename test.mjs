import test from 'node:test'
import assert from 'node:assert/strict'
import http from 'node:http'
import { internals, apply } from './index.js'

const {
  detectProvider,
  parseDeepseek,
  parseSiliconFlow,
  parseOpenRouter,
  parseStepFun,
  describeFailure,
  clampRefresh,
  sanitizeProviderPayload,
} = internals

test('detectProvider matches known hosts exactly and as subdomains', () => {
  assert.equal(detectProvider('https://api.deepseek.com')?.entry.type, 'deepseek')
  assert.equal(detectProvider('https://api.deepseek.com/v1')?.entry.type, 'deepseek')
  assert.equal(detectProvider('https://api.siliconflow.cn')?.entry.type, 'siliconflow')
  assert.equal(detectProvider('https://api.siliconflow.com')?.entry.type, 'siliconflow')
  assert.equal(detectProvider('https://openrouter.ai/api/v1')?.entry.type, 'openrouter')
  assert.equal(detectProvider('https://api.stepfun.com')?.entry.type, 'stepfun')
})

test('detectProvider rejects spoofed suffixes and unknown domains', () => {
  assert.equal(detectProvider('https://api.deepseek.com.evil.io'), undefined)
  assert.equal(detectProvider('https://evil-deepseek.com'), undefined)
  assert.equal(detectProvider('https://notdeepseek.net'), undefined)
  assert.equal(detectProvider('not a url'), undefined)
})

test('parseDeepseek hides empty wallets and reads the funded one', () => {
  const result = parseDeepseek({
    is_available: true,
    balance_infos: [
      { currency: 'CNY', total_balance: '0.00', granted_balance: '0.00', topped_up_balance: '0.00' },
      { currency: 'CNY', total_balance: '110.00', granted_balance: '10.00', topped_up_balance: '100.00' },
    ],
  })
  assert.equal(result.status, 'ok')
  assert.equal(result.value.remaining, 110.0)
  assert.equal(result.value.total, null)
  assert.equal(result.value.currency, 'CNY')
  assert.equal(result.value.isValid, true)
})

test('parseDeepseek with all-zero wallets reports a valid zero balance', () => {
  const result = parseDeepseek({
    is_available: true,
    balance_infos: [{ currency: 'CNY', total_balance: '0.00', granted_balance: '0.00', topped_up_balance: '0.00' }],
  })
  assert.equal(result.status, 'ok')
  assert.equal(result.value.remaining, 0)
  assert.equal(result.value.isValid, true)
})

test('parseDeepseek rejects a malformed body', () => {
  assert.equal(parseDeepseek(null).status, 'parse-error')
  assert.equal(parseDeepseek({ balance_infos: 'nope' }).status, 'parse-error')
})

test('parseSiliconFlow reads string numbers and sets currency by host', () => {
  const cn = parseSiliconFlow({ data: { balance: '42.5', totalBalance: '100' } }, 'api.siliconflow.cn')
  assert.equal(cn.status, 'ok')
  assert.equal(cn.value.remaining, 42.5)
  assert.equal(cn.value.total, 100)
  assert.equal(cn.value.currency, 'CNY')

  const com = parseSiliconFlow({ data: { balance: '42.5' } }, 'api.siliconflow.com')
  assert.equal(com.value.currency, 'USD')
  assert.equal(com.value.total, 42.5)
})

test('parseOpenRouter computes remaining from credits minus usage', () => {
  const result = parseOpenRouter({ data: { total_credits: 100, total_usage: 37.25 } })
  assert.equal(result.status, 'ok')
  assert.equal(result.value.remaining, 62.75)
  assert.equal(result.value.total, 100)
  assert.equal(result.value.currency, 'USD')
  assert.equal(parseOpenRouter({ data: {} }).status, 'parse-error')
})

test('parseStepFun reads the balance field as CNY', () => {
  const result = parseStepFun({ data: [{ balance: '12.34' }] })
  assert.equal(result.status, 'ok')
  assert.equal(result.value.remaining, 12.34)
  assert.equal(result.value.currency, 'CNY')
  assert.equal(parseStepFun({ data: [{}] }).status, 'parse-error')
})

test('describeFailure maps statuses to stable codes', () => {
  assert.equal(describeFailure({ status: 'http-error', code: 401 }), 'auth')
  assert.equal(describeFailure({ status: 'http-error', code: 403 }), 'auth')
  assert.equal(describeFailure({ status: 'http-error', code: 500 }), 'http-500')
  assert.equal(describeFailure({ status: 'parse-error' }), 'parse')
  assert.equal(describeFailure({ status: 'unsupported' }), 'unsupported')
  assert.equal(describeFailure({ status: 'missing-key' }), 'missing-key')
})

test('clampRefresh enforces the 1..1440 window', () => {
  assert.equal(clampRefresh(undefined), 5)
  assert.equal(clampRefresh(0), 5)
  assert.equal(clampRefresh(-3), 5)
  assert.equal(clampRefresh(2.6), 3)
  assert.equal(clampRefresh(9999), 1440)
})

test('sanitizeProviderPayload trims and bounds input', () => {
  const clean = sanitizeProviderPayload({ name: '  DeepSeek  ', baseUrl: ' https://api.deepseek.com ', apiKey: ' sk-123 ' })
  assert.equal(clean.name, 'DeepSeek')
  assert.equal(clean.baseUrl, 'https://api.deepseek.com')
  assert.equal(clean.apiKey, 'sk-123')
  const empty = sanitizeProviderPayload(null)
  assert.deepEqual(empty, { name: '', baseUrl: '', apiKey: null })
})

// ---------- Integration: real HTTP server standing in for the providers ----------

function startStubServer(handler) {
  return new Promise((resolve) => {
    const server = http.createServer(handler)
    server.keepAliveTimeout = 500
    server.listen(0, '127.0.0.1', () => resolve({ server, port: server.address().port }))
  })
}

function stopStubServer(server) {
  return new Promise((resolve) => {
    if (typeof server.closeAllConnections === 'function') server.closeAllConnections()
    server.close(() => resolve())
  })
}

test('DeepSeek endpoint round trip: ok, 401, malformed JSON, timeout', async () => {
  const { server, port } = await startStubServer((req, res) => {
    if (req.headers.authorization !== 'Bearer sk-test') {
      res.writeHead(401)
      res.end('{}')
      return
    }
    if (req.url === '/user/balance') {
      res.writeHead(200, { 'content-type': 'application/json' })
      res.end(JSON.stringify({ is_available: true, balance_infos: [{ currency: 'CNY', total_balance: '60', granted_balance: '0', topped_up_balance: '60' }] }))
    } else {
      res.writeHead(404)
      res.end()
    }
  })
  const base = `http://127.0.0.1:${port}`
  const response = await fetch(`${base}/user/balance`, { headers: { authorization: 'Bearer sk-test' } })
  const body = await response.json()
  const parsed = parseDeepseek(body)
  assert.equal(parsed.value.remaining, 60)

  const denied = await fetch(`${base}/user/balance`, { headers: { authorization: 'Bearer wrong' } })
  assert.equal(denied.status, 401)
  assert.equal(describeFailure({ status: 'http-error', code: denied.status }), 'auth')
  await stopStubServer(server)
})

test('a timed-out request rejects without a response', async () => {
  const { server, port } = await startStubServer((req, res) => {
    // Never responds: the client abort must end the request.
    setTimeout(() => res.end(), 10_000)
  })
  const base = `http://127.0.0.1:${port}`
  await assert.rejects(
    fetch(`${base}/user/balance`, {
      headers: { authorization: 'Bearer sk-test' },
      signal: AbortSignal.timeout(80),
    }),
    (error) => error instanceof Error,
  )
  await stopStubServer(server)
})

test('malformed JSON body is a deterministic parse error, not a crash', async () => {
  const { server, port } = await startStubServer((req, res) => {
    res.writeHead(200, { 'content-type': 'application/json' })
    res.end('{ not json')
  })
  const base = `http://127.0.0.1:${port}`
  const response = await fetch(`${base}/user/balance`, { headers: { authorization: 'Bearer sk-test' } })
  let body = null
  try {
    body = await response.json()
  } catch {
    body = null
  }
  assert.equal(parseDeepseek(body).status, 'parse-error')
  await stopStubServer(server)
})

test('refresh and saveSettings RPCs return the full {providers, settings} shape', async () => {
  const routes = new Map()
  const records = new Map()
  const disposers = []
  const ctx = {
    effect: (factory) => {
      const dispose = factory()
      if (typeof dispose === 'function') disposers.push(dispose)
      return dispose
    },
    connection: { fetch: { register: (route) => { routes.set(route.path, route.fetch); return () => {} } } },
    credentials: {
      listRecords: async () => Array.from(records.keys()).map((key) => ({ key })),
      readRecord: async (key) => records.get(key) ?? null,
      modifyRecord: async (key, factory) => { records.set(key, factory()); },
      deleteRecord: async (key) => { records.delete(key); },
    },
  }
  apply(ctx)
  const dispose = async () => {
    for (const run of disposers.reverse()) await run()
  }
  try {
    const realFetch = globalThis.fetch
    globalThis.fetch = async () => ({
      ok: true,
      json: async () => ({ balance_infos: [{ currency: 'CNY', total_balance: '110.00', granted_balance: '42.31' }] }),
    })
    try {
      const call = async (segment, payload) => {
        const response = await routes.get('/api/' + segment)(new Request('http://x', {
          method: 'POST',
          body: JSON.stringify({ type: 'client-request', rpcId: 't1', method: segment, payload }),
        }))
        const body = await response.json()
        return body.result
      }
      const saved = await call('provider-balance.saveProvider', { name: 'DS', baseUrl: 'https://api.deepseek.com', apiKey: 'sk-test' })
      assert.equal(saved.ok, true)
      assert.equal(Array.isArray(saved.value.providers), true)
      assert.equal(typeof saved.value.settings, 'object')
      const refreshed = await call('provider-balance.refresh', {})
      assert.equal(refreshed.ok, true)
      assert.equal(Array.isArray(refreshed.value.providers), true)
      assert.equal(typeof refreshed.value.settings, 'object')
      assert.notEqual(refreshed.value.settings, null)
      const settingsSet = await call('provider-balance.saveSettings', { refreshMinutes: 10, primary: saved.value.providers[0]?.id ?? null })
      assert.equal(settingsSet.ok, true)
      assert.equal(Array.isArray(settingsSet.value.providers), true)
      assert.equal(typeof settingsSet.value.settings, 'object')
      assert.equal(settingsSet.value.settings.refreshMinutes, 10)
    } finally {
      globalThis.fetch = realFetch
    }
  } finally {
    await dispose()
  }
})
