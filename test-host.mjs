import test from 'node:test'
import assert from 'node:assert/strict'
import { apply } from './index.js'

/** In-memory credentials provider matching the documented seam surface. */
function fakeCredentials({ refs = {}, records = {} } = {}) {
  const store = new Map(Object.entries(records))
  return {
    store,
    async resolve(ref) {
      const value = refs[ref]
      return value === undefined ? undefined : { value, source: 'test' }
    },
    async describe(ref) {
      return { configured: refs[ref] !== undefined, writable: true }
    },
    async readRecord(key) {
      return store.get(key)
    },
    async describeRecord(key) {
      return { configured: store.has(key), writable: true }
    },
    async listRecords() {
      return [...store.keys()].map((key) => ({ key, kind: store.get(key).kind }))
    },
    async modifyRecord(key, mutate) {
      const next = await mutate(store.get(key))
      if (next === undefined) return undefined
      // Mirror the durable store's validation: only legal record shapes.
      if (next.kind === 'api-key') {
        assert.deepEqual(Object.keys(next).sort(), ['key', 'kind'])
      } else if (next.kind === 'grant') {
        assert.deepEqual(Object.keys(next).sort(), ['kind', 'payload'])
      } else {
        assert.fail(`illegal record kind ${JSON.stringify(next.kind)}`)
      }
      store.set(key, next)
      return next
    },
    async deleteRecord(key) {
      store.delete(key)
    },
  }
}

function fakeCtx(credentials) {
  const routes = new Map()
  const disposers = []
  const ctx = {
    credentials,
    effect: (factory) => {
      const dispose = factory()
      if (typeof dispose === 'function') disposers.push(dispose)
      return dispose
    },
    connection: {
      fetch: {
        register: (route) => {
          routes.set(route.path, route)
          return () => routes.delete(route.path)
        },
      },
    },
    logger: { warn() {}, info() {} },
  }
  return {
    routes,
    ctx,
    dispose: async () => {
      for (const run of disposers.reverse()) await run()
    },
  }
}

function rpcRequest(segment, endpoint, payload) {
  return new Request(`http://127.0.0.1${'/api/' + segment}`, {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ type: 'client-request', rpcId: 'test-1', method: segment, payload }),
  })
}

async function call(route, segment, payload) {
  const response = await route.fetch(rpcRequest(segment, segment, payload))
  const body = await response.json()
  return body.result
}

test('Host half: ambient refs are detected, queried, and served over the RPC route', async () => {
  const originalFetch = globalThis.fetch
  globalThis.fetch = async (url) => {
    if (String(url).includes('deepseek')) {
      return Response.json({ is_available: true, balance_infos: [{ currency: 'CNY', total_balance: '42.31', granted_balance: '0', topped_up_balance: '42.31' }] })
    }
    if (String(url).includes('openrouter')) {
      return Response.json({ data: { total_credits: 50, total_usage: 12.5 } })
    }
    return Response.json({}, { status: 404 })
  }
  try {
    const credentials = fakeCredentials({ refs: { DEEPSEEK_API_KEY: 'sk-ds', OPENROUTER_API_KEY: 'sk-or' } })
    const { ctx, routes, dispose } = fakeCtx(credentials)
    apply(ctx)
    await new Promise((resolve) => setTimeout(resolve, 50))

    assert.ok(routes.has('/api/provider-balance.state'))
    const state = await call(routes.get('/api/provider-balance.state'), 'provider-balance.state', {})
    assert.equal(state.ok, true)
    const providers = state.value.providers
    assert.equal(providers.length, 2)
    const deepseek = providers.find((p) => p.type === 'deepseek')
    assert.equal(deepseek.ambient, true)
    assert.equal(deepseek.balance.remaining, 42.31)
    const openrouter = providers.find((p) => p.type === 'openrouter')
    assert.equal(openrouter.balance.remaining, 37.5)

    await dispose()
  } finally {
    globalThis.fetch = originalFetch
  }
})

test('Host half: saveProvider writes legal api-key and grant records, then serves the row', async () => {
  const originalFetch = globalThis.fetch
  globalThis.fetch = async () =>
    Response.json({ is_available: true, balance_infos: [{ currency: 'CNY', total_balance: '5', granted_balance: '0', topped_up_balance: '5' }] })
  try {
    const credentials = fakeCredentials()
    const { ctx, routes, dispose } = fakeCtx(credentials)
    apply(ctx)
    await new Promise((resolve) => setTimeout(resolve, 20))

    const saved = await call(routes.get('/api/provider-balance.saveProvider'), 'provider-balance.saveProvider', {
      name: 'My DeepSeek',
      baseUrl: 'https://api.deepseek.com',
      apiKey: 'sk-manual',
    })
    assert.equal(saved.ok, true)
    const added = saved.value.providers.find((p) => p.name === 'My DeepSeek')
    assert.equal(added.balance.remaining, 5)

    // Legal shapes only — an illegal kind here would crash the next DSH boot.
    const config = credentials.store.get('provider-balance/config')
    assert.equal(config.kind, 'grant')
    assert.equal(config.payload.providers.length, 1)
    const keyRecord = [...credentials.store.entries()].find(([k]) => k.startsWith('provider-balance/key:'))
    assert.ok(keyRecord, 'key record written')
    assert.equal(keyRecord[1].kind, 'api-key')
    assert.equal(keyRecord[1].key, 'sk-manual')

    const settings = await call(routes.get('/api/provider-balance.saveSettings'), 'provider-balance.saveSettings', {
      refreshMinutes: 7,
      primary: added.id,
    })
    assert.equal(settings.ok, true)
    assert.equal(settings.value.settings.refreshMinutes, 7)
    assert.equal(settings.value.settings.primary, added.id)

    const removed = await call(routes.get('/api/provider-balance.deleteProvider'), 'provider-balance.deleteProvider', { id: added.id })
    assert.equal(removed.ok, true)
    assert.equal(removed.value.providers.length, 0)
    assert.equal(credentials.store.get('provider-balance/config').payload.providers.length, 0)
    assert.equal([...credentials.store.keys()].filter((k) => k.startsWith('provider-balance/key:')).length, 0)

    await dispose()
  } finally {
    globalThis.fetch = originalFetch
  }
})

test('Host half: unsupported base URL is refused before any key leaves', async () => {
  let fetched = false
  const originalFetch = globalThis.fetch
  globalThis.fetch = async () => {
    fetched = true
    return Response.json({})
  }
  try {
    const credentials = fakeCredentials()
    const { ctx, routes, dispose } = fakeCtx(credentials)
    apply(ctx)
    await new Promise((resolve) => setTimeout(resolve, 20))

    const result = await call(routes.get('/api/provider-balance.saveProvider'), 'provider-balance.saveProvider', {
      name: 'Evil',
      baseUrl: 'https://api.deepseek.com.evil.io',
      apiKey: 'sk-evil',
    })
    assert.equal(result.ok, false)
    assert.equal(result.error.code, 'provider-balance/unsupported')
    assert.equal(fetched, false)
    assert.equal(credentials.store.size, 0)

    await dispose()
  } finally {
    globalThis.fetch = originalFetch
  }
})
