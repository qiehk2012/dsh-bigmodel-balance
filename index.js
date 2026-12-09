/**
 * dsh-provider-balance — Host half.
 *
 * Queries the remaining balance of configured LLM provider accounts and
 * exposes the state to the Client half over exact Connection Fetch routes
 * under /api. API keys live in credential records (`api-key` kind); provider
 * metadata and settings live in one `grant` record. Nothing is written to
 * plugin configuration, and the refresh timer never touches the agent.
 */

import { appendFileSync } from 'node:fs'
import { homedir } from 'node:os'
import { join } from 'node:path'

export const inject = ['connection', 'credentials']

const API_PATH = '/api'
/**
 * RPC endpoints exposed as exact Connection Fetch routes under /api. The
 * endpoint segment grammar allows dots, so every endpoint is namespaced
 * `provider-balance.<verb>`. The browser half calls them through
 * `ctx.connection.rpc.call('/api', '<segment>', payload)`.
 */
const ENDPOINTS = [
  ['state', 'provider-balance.state'],
  ['refresh', 'provider-balance.refresh'],
  ['saveProvider', 'provider-balance.saveProvider'],
  ['deleteProvider', 'provider-balance.deleteProvider'],
  ['saveSettings', 'provider-balance.saveSettings'],
]
const DIAG_SEGMENT = 'provider-balance.diag'
const REQUEST_TIMEOUT_MS = 15_000
const DEFAULT_REFRESH_MINUTES = 5

/** Opt-in diagnostics: set DSH_BIGMODEL_BALANCE_DIAG=1 before launching DSH. */
const DIAG_ENABLED = process.env.DSH_BIGMODEL_BALANCE_DIAG === '1'
const DIAG_PATH = join(homedir(), '.dsh', 'bigmodel-balance-diag.log')
function diag(line, extra) {
  if (!DIAG_ENABLED) return
  try {
    appendFileSync(DIAG_PATH, `${new Date().toISOString()} ${line}${extra === undefined ? '' : ` ${JSON.stringify(extra)}`}\n`)
  } catch {
    // diagnostics must never break activation
  }
}

/**
 * Known providers. The base URL is only used to *recognize* the provider;
 * the key is always sent to the canonical official endpoint, never to the
 * URL the user typed (spoofed-suffix defense, host label boundary match).
 */
const PROVIDER_TABLE = [
  {
    type: 'deepseek',
    hosts: ['api.deepseek.com'],
    query: queryDeepseek,
  },
  {
    type: 'siliconflow',
    hosts: ['api.siliconflow.cn', 'api.siliconflow.com'],
    query: querySiliconFlow,
  },
  {
    type: 'openrouter',
    hosts: ['openrouter.ai'],
    query: queryOpenRouter,
  },
  {
    type: 'stepfun',
    hosts: ['api.stepfun.com'],
    query: queryStepFun,
  },
]

/** Ambient credential references that make the plugin work with no setup. */
const AMBIENT_REFS = [
  { type: 'deepseek', ref: 'DEEPSEEK_API_KEY', baseUrl: 'https://api.deepseek.com', name: 'DeepSeek' },
  { type: 'openrouter', ref: 'OPENROUTER_API_KEY', baseUrl: 'https://openrouter.ai', name: 'OpenRouter' },
  { type: 'siliconflow', ref: 'SILICONFLOW_API_KEY', baseUrl: 'https://api.siliconflow.cn', name: 'SiliconFlow' },
  { type: 'stepfun', ref: 'STEPFUN_API_KEY', baseUrl: 'https://api.stepfun.com', name: 'StepFun' },
]

/** Providers backed by an existing credential reference in the profile. */
let ambientReported = false
let refreshReported = false

async function ambientProviders(ctx) {
  const out = []
  for (const entry of AMBIENT_REFS) {
    try {
      const hit = await ctx.credentials.resolve(entry.ref)
      if (hit !== undefined && typeof hit.value === 'string' && hit.value !== '') {
        out.push({
          id: `ambient:${entry.type}`,
          name: entry.name,
          baseUrl: entry.baseUrl,
          ambientRef: entry.ref,
        })
      }
    } catch (error) {
      diag('ambient:resolve-error', { ref: entry.ref, message: String(error) })
    }
  }
  if (!ambientReported) {
    ambientReported = true
    diag('ambient:found', { count: out.length, refs: out.map((p) => p.ambientRef) })
  }
  return out
}

/** Every provider the plugin queries: configured records plus ambient refs. */
async function allProviders(ctx) {
  const config = await readConfig(ctx)
  const ambient = await ambientProviders(ctx)
  const configuredTypes = new Set(config.providers.map((p) => detectProvider(p.baseUrl)?.entry.type))
  return {
    providers: [...config.providers, ...ambient.filter((p) => !configuredTypes.has(p.baseUrl === undefined ? '' : detectProvider(p.baseUrl)?.entry.type))],
    settings: config.settings,
  }
}

async function keyFor(ctx, provider) {
  if (typeof provider.ambientRef === 'string') {
    try {
      const hit = await ctx.credentials.resolve(provider.ambientRef)
      return hit !== undefined && typeof hit.value === 'string' ? hit.value : ''
    } catch (error) {
      diag('ambient:key-error', { ref: provider.ambientRef, message: String(error) })
      return ''
    }
  }
  return readKey(ctx, provider.id)
}

function detectProvider(rawBaseUrl) {
  let hostname
  try {
    hostname = new URL(rawBaseUrl).hostname.toLowerCase()
  } catch {
    return undefined
  }
  for (const entry of PROVIDER_TABLE) {
    for (const host of entry.hosts) {
      // Label-boundary match: exact host or a real subdomain of it.
      if (hostname === host || hostname.endsWith('.' + host)) {
        return { entry, hostname }
      }
    }
  }
  return undefined
}

/** Normalized balance result shared by every provider parser. */
function usage(provider, remaining, total, unit, currency) {
  return {
    provider,
    remaining: Number.isFinite(remaining) ? remaining : null,
    total: Number.isFinite(total) ? total : null,
    unit,
    currency: currency ?? null,
    isValid: true,
    error: null,
  }
}

function numeric(value) {
  const n = typeof value === 'number' ? value : Number.parseFloat(String(value ?? ''))
  return Number.isFinite(n) ? n : NaN
}

/**
 * DeepSeek GET /user/balance — multi-currency wallet; hide empty wallets.
 * The spendable amount is `total_balance` (topped-up + granted); the real
 * payload is e.g. { total_balance: "83.31", granted_balance: "0.00",
 * topped_up_balance: "83.31" }. The original quota is unknown, so no total
 * is reported and the card shows the balance alone.
 */
function parseDeepseek(body) {
  if (body === null || typeof body !== 'object' || !Array.isArray(body.balance_infos)) {
    return { status: 'parse-error', message: 'balance_infos missing' }
  }
  const wallets = body.balance_infos
    .map((info) => ({
      currency: typeof info?.currency === 'string' ? info.currency : null,
      remaining: numeric(info?.total_balance),
    }))
    .filter((w) => w.remaining > 0)
  if (wallets.length === 0) {
    return { status: 'ok', value: usage('deepseek', 0, null, 'CNY', 'CNY') }
  }
  const wallet = wallets[0]
  return {
    status: 'ok',
    value: usage('deepseek', wallet.remaining, null, wallet.currency, wallet.currency),
  }
}

/** SiliconFlow GET /v1/user/info — .cn CNY, .com USD. */
function parseSiliconFlow(body, hostname) {
  const data = body?.data ?? body
  const remaining = numeric(data?.balance)
  if (!Number.isFinite(remaining)) {
    return { status: 'parse-error', message: 'balance field missing' }
  }
  const total = Number.isFinite(numeric(data?.totalBalance)) ? numeric(data?.totalBalance) : remaining
  const currency = hostname.endsWith('.cn') ? 'CNY' : 'USD'
  return { status: 'ok', value: usage('siliconflow', remaining, total, currency, currency) }
}

/** OpenRouter GET /api/v1/credits — remaining = total_credits − total_usage. */
function parseOpenRouter(body) {
  const data = body?.data ?? body
  const total = numeric(data?.total_credits)
  const used = numeric(data?.total_usage)
  if (!Number.isFinite(total) || !Number.isFinite(used)) {
    return { status: 'parse-error', message: 'credits fields missing' }
  }
  return { status: 'ok', value: usage('openrouter', total - used, total, 'USD', 'USD') }
}

/** StepFun GET /v1/accounts — `balance`, CNY. */
function parseStepFun(body) {
  const data = Array.isArray(body?.data) ? body.data[0] : (body?.data ?? body)
  const remaining = numeric(data?.balance)
  if (!Number.isFinite(remaining)) {
    return { status: 'parse-error', message: 'balance field missing' }
  }
  return { status: 'ok', value: usage('stepfun', remaining, remaining, 'CNY', 'CNY') }
}

async function fetchJson(url, apiKey) {
  const response = await fetch(url, {
    method: 'GET',
    headers: { authorization: `Bearer ${apiKey}` },
    signal: AbortSignal.timeout(REQUEST_TIMEOUT_MS),
  })
  let body = null
  try {
    body = await response.json()
  } catch {
    body = null
  }
  return { response, body }
}

async function queryDeepseek(key) {
  const { response, body } = await fetchJson('https://api.deepseek.com/user/balance', key)
  if (!response.ok) return httpError(response.status)
  return parseDeepseek(body)
}

async function querySiliconFlow(key, { hostname }) {
  const { response, body } = await fetchJson(`https://${hostname}/v1/user/info`, key)
  if (!response.ok) return httpError(response.status)
  return parseSiliconFlow(body, hostname)
}

async function queryOpenRouter(key) {
  const { response, body } = await fetchJson('https://openrouter.ai/api/v1/credits', key)
  if (!response.ok) return httpError(response.status)
  return parseOpenRouter(body)
}

async function queryStepFun(key) {
  const { response, body } = await fetchJson('https://api.stepfun.com/v1/accounts', key)
  if (!response.ok) return httpError(response.status)
  return parseStepFun(body)
}

function httpError(status) {
  return { status: 'http-error', code: status }
}

function describeFailure(failure) {
  if (failure?.status === 'http-error') {
    if (failure.code === 401 || failure.code === 403) return 'auth'
    return `http-${failure.code}`
  }
  if (failure?.status === 'parse-error') return 'parse'
  if (failure?.status === 'missing-key') return 'missing-key'
  if (failure?.status === 'unsupported') return 'unsupported'
  return 'unknown'
}

// ---------- Durable records (credentials store legal shapes only) ----------

/** One grant record holds provider metadata and settings; keys stay separate. */
const CONFIG_RECORD = 'provider-balance/config'
const KEY_PREFIX = 'provider-balance/key:'

function normalizeConfig(payload) {
  const source = payload !== null && typeof payload === 'object' ? payload : {}
  const providers = Array.isArray(source.providers)
    ? source.providers
        .filter((p) => p !== null && typeof p === 'object' && typeof p.id === 'string' && p.id !== '')
        .map((p) => ({
          id: p.id,
          name: typeof p.name === 'string' ? p.name : '',
          baseUrl: typeof p.baseUrl === 'string' ? p.baseUrl : '',
        }))
    : []
  const settings = source.settings !== null && typeof source.settings === 'object' ? source.settings : {}
  return {
    providers,
    settings: {
      refreshMinutes: clampRefresh(settings.refreshMinutes),
      primary: typeof settings.primary === 'string' ? settings.primary : null,
    },
  }
}

function clampRefresh(value) {
  const n = numeric(value)
  if (!Number.isFinite(n) || n < 1) return DEFAULT_REFRESH_MINUTES
  return Math.min(Math.round(n), 1440)
}

async function readConfig(ctx) {
  try {
    const record = await ctx.credentials.readRecord(CONFIG_RECORD)
    return normalizeConfig(record?.payload)
  } catch (error) {
    diag('config:read-error', { message: String(error) })
    return normalizeConfig(undefined)
  }
}

async function updateConfig(ctx, mutate) {
  let next = null
  await ctx.credentials.modifyRecord(CONFIG_RECORD, async (current) => {
    next = normalizeConfig(mutate(normalizeConfig(current?.payload)))
    return { kind: 'grant', payload: next }
  })
  return next
}

async function readKey(ctx, id) {
  try {
    const record = await ctx.credentials.readRecord(`${KEY_PREFIX}${id}`)
    return typeof record?.key === 'string' ? record.key : ''
  } catch (error) {
    diag('key:read-error', { id, message: String(error) })
    return ''
  }
}

async function writeKey(ctx, id, apiKey) {
  await ctx.credentials.modifyRecord(`${KEY_PREFIX}${id}`, async () => ({ kind: 'api-key', key: apiKey }))
}

async function deleteKey(ctx, id) {
  await ctx.credentials.deleteRecord(`${KEY_PREFIX}${id}`)
}

// ---------- Querying ----------

function rowBase(provider, match) {
  return {
    id: provider.id,
    name: provider.name,
    type: match?.entry.type ?? 'unknown',
    baseUrl: provider.baseUrl,
  }
}

/**
 * Query one provider.
 * Transient failures (network, timeout) keep the previous successful value;
 * deterministic failures (auth, parse) surface an explicit error.
 */
async function queryProvider(provider, apiKey, previous) {
  const match = detectProvider(provider.baseUrl ?? '')
  if (apiKey === '') {
    return { ...rowBase(provider, match), balance: null, stale: false, error: 'missing-key', checkedAt: null }
  }
  if (match === undefined) {
    return { ...rowBase(provider, match), balance: null, stale: false, error: 'unsupported', checkedAt: null }
  }
  try {
    const result = await match.entry.query(apiKey, { hostname: match.hostname })
    if (result.status === 'ok') {
      return {
        ...rowBase(provider, match),
        balance: { ...result.value, checkedAt: Date.now() },
        stale: false,
        error: null,
        checkedAt: Date.now(),
      }
    }
    return { ...rowBase(provider, match), balance: null, stale: false, error: describeFailure(result), checkedAt: null }
  } catch (error) {
    const kept = previous?.balance ?? null
    diag('query:transient', { id: provider.id, message: error instanceof Error ? error.message : String(error) })
    return {
      ...rowBase(provider, match),
      balance: kept,
      stale: kept !== null,
      error: kept === null ? 'transient' : null,
      checkedAt: previous?.checkedAt ?? null,
    }
  }
}

let providerCounter = 0

function newProviderId(type) {
  providerCounter += 1
  return `${type}-${Date.now().toString(36).slice(-4)}${providerCounter.toString(36)}`
}

function sanitizeProviderPayload(input) {
  const name = typeof input?.name === 'string' ? input.name.trim().slice(0, 64) : ''
  const baseUrl = typeof input?.baseUrl === 'string' ? input.baseUrl.trim().slice(0, 256) : ''
  const apiKey = typeof input?.apiKey === 'string' ? input.apiKey.trim() : null
  return { name, baseUrl, apiKey }
}

export function apply(ctx) {
  diag('host:apply', {
    hasConnection: typeof ctx.connection?.fetch?.register === 'function',
    credentials: ['resolve', 'readRecord', 'describe', 'listRecords', 'modifyRecord', 'deleteRecord', 'set', 'unset']
      .map((name) => `${name}:${typeof ctx.credentials?.[name]}`)
      .join(','),
  })

  /** id -> last known row (balance or error). */
  const state = new Map()
  let timer = null
  let running = false

  async function refreshAll() {
    if (running) return
    running = true
    try {
      const { providers } = await allProviders(ctx)
      await Promise.all(
        providers.map(async (provider) => {
          const apiKey = await keyFor(ctx, provider)
          const row = await queryProvider(provider, apiKey, state.get(provider.id))
          state.set(provider.id, row)
        }),
      )
      if (!refreshReported) {
        refreshReported = true
        diag('refresh:done', {
          rows: Array.from(state.values()).map((row) => ({
            id: row.id,
            error: row.error ?? null,
            remaining: row.balance?.remaining ?? null,
            unit: row.balance?.unit ?? null,
          })),
        })
      }
    } finally {
      running = false
    }
  }

  async function refreshOne(id) {
    const { providers } = await allProviders(ctx)
    const provider = providers.find((entry) => entry.id === id)
    if (provider === undefined) throw new Error(`unknown provider ${id}`)
    const apiKey = await keyFor(ctx, provider)
    const row = await queryProvider(provider, apiKey, state.get(id))
    state.set(id, row)
  }

  function snapshot() {
    return Array.from(state.values()).map((row) => ({
      ...row,
      error: row.stale ? 'transient' : row.error ?? null,
    }))
  }

  async function fullState() {
    const { providers: all, settings } = await allProviders(ctx)
    const providers = snapshot()
    const known = new Set(providers.map((row) => row.id))
    for (const provider of all) {
      if (!known.has(provider.id)) {
        const match = detectProvider(provider.baseUrl)
        providers.push({
          ...rowBase(provider, match),
          balance: null,
          stale: false,
          error: null,
          checkedAt: null,
          ambient: typeof provider.ambientRef === 'string',
        })
      }
    }
    // Mark cached ambient rows too.
    for (const row of providers) {
      if (row.id.startsWith('ambient:')) row.ambient = true
    }
    return { providers, settings }
  }

  async function restartTimer() {
    const { settings } = await readConfig(ctx)
    if (timer !== null) clearInterval(timer)
    timer = setInterval(() => {
      // Pure host-side polling: never wakes the agent.
      void refreshAll().catch(() => {})
    }, settings.refreshMinutes * 60_000)
    if (typeof timer === 'object' && timer !== null && typeof timer.unref === 'function') {
      timer.unref()
    }
  }

  async function handle(endpoint, payload) {
    switch (endpoint) {
      case 'state':
        return { ok: true, value: await fullState() }
      case 'refresh':
        await refreshAll()
        return { ok: true, value: await fullState() }
      case 'saveProvider': {
        const input = sanitizeProviderPayload(payload)
        const match = detectProvider(input.baseUrl)
        if (match === undefined) {
          return { ok: false, error: { code: 'provider-balance/unsupported', message: 'Base URL does not match a known provider', details: {} } }
        }
        if (input.name === '') {
          return { ok: false, error: { code: 'provider-balance/invalid', message: 'Name is required', details: {} } }
        }
        const existingId = typeof payload?.id === 'string' && payload.id !== '' ? payload.id : null
        const id = existingId ?? newProviderId(match.entry.type)
        const config = await readConfig(ctx)
        const existing = config.providers.find((entry) => entry.id === id)
        const apiKey = input.apiKey ?? (existing === undefined ? '' : await readKey(ctx, id))
        if (apiKey === '') {
          return { ok: false, error: { code: 'provider-balance/invalid', message: 'API key is required', details: {} } }
        }
        await updateConfig(ctx, (current) => ({
          ...current,
          providers: [
            ...current.providers.filter((entry) => entry.id !== id),
            { id, name: input.name, baseUrl: input.baseUrl },
          ],
        }))
        await writeKey(ctx, id, apiKey)
        await refreshOne(id).catch(() => {})
        return { ok: true, value: await fullState() }
      }
      case 'deleteProvider': {
        if (typeof payload?.id !== 'string') {
          return { ok: false, error: { code: 'provider-balance/invalid', message: 'id is required', details: {} } }
        }
        const id = payload.id
        if (id.startsWith('ambient:')) {
          return { ok: false, error: { code: 'provider-balance/read-only', message: 'Ambient providers come from credential references and cannot be deleted here', details: {} } }
        }
        await updateConfig(ctx, (current) => ({
          ...current,
          providers: current.providers.filter((entry) => entry.id !== id),
          settings: current.settings.primary === id ? { ...current.settings, primary: null } : current.settings,
        }))
        await deleteKey(ctx, id)
        state.delete(id)
        return { ok: true, value: await fullState() }
      }
      case 'saveSettings': {
        await updateConfig(ctx, (current) => ({
          ...current,
          settings: {
            refreshMinutes: payload?.refreshMinutes === undefined ? current.settings.refreshMinutes : clampRefresh(payload.refreshMinutes),
            primary: payload?.primary === undefined ? current.settings.primary : payload.primary,
          },
        }))
        await restartTimer()
        return { ok: true, value: await fullState() }
      }
      default:
        return { ok: false, error: { code: 'provider-balance/unknown-endpoint', message: `Unknown endpoint ${endpoint}`, details: {} } }
    }
  }

  const routes = [
    ...ENDPOINTS.map(([name, segment]) => ({
      path: `${API_PATH}/${segment}`,
      methods: ['POST'],
      requestBody: 'buffered',
      fetch: async (request) => {
        let message = null
        try {
          message = await request.json()
        } catch {
          return new Response('body is not JSON', { status: 400 })
        }
        const rpcId = typeof message?.rpcId === 'string' ? message.rpcId : 'invalid-request'
        if (
          message === null ||
          typeof message !== 'object' ||
          message.type !== 'client-request' ||
          message.method !== segment
        ) {
          return Response.json({
            type: 'server-response',
            rpcId,
            result: { ok: false, error: { code: 'gateway/bad-request', message: 'invalid envelope', details: {} } },
          })
        }
        let result
        try {
          result = await handle(name, message.payload)
        } catch (error) {
          diag('rpc:error', { endpoint: name, message: error instanceof Error ? error.message : String(error) })
          result = {
            ok: false,
            error: {
              code: 'provider-balance/internal',
              message: error instanceof Error ? error.message : String(error),
              details: {},
            },
          }
        }
        return Response.json({ type: 'server-response', rpcId, result })
      },
    })),
    {
      // Plain diagnostic sink: the client half reports its own lifecycle here.
      path: `${API_PATH}/${DIAG_SEGMENT}`,
      methods: ['POST'],
      requestBody: 'buffered',
      fetch: async (request) => {
        let body = null
        try {
          body = await request.json()
        } catch {
          return Response.json({ ok: false })
        }
        const msg = typeof body?.msg === 'string' ? body.msg : 'unknown'
        diag(`client:${msg}`, body?.extra)
        return Response.json({ ok: true })
      },
    },
  ]

  for (const route of routes) {
    try {
      // Each registration is its own fiber effect, removed when the plugin unloads.
      ctx.connection.fetch.register(route)
    } catch (error) {
      diag('host:route-error', { path: route.path, message: error instanceof Error ? error.message : String(error) })
      throw error
    }
  }
  diag('host:routes', { paths: routes.map((route) => route.path) })

  // Fiber-owned cleanup: the function returned by `apply` is not a disposer,
  // so the interval must be cleared through ctx.effect.
  ctx.effect(() => () => {
    if (timer !== null) clearInterval(timer)
    timer = null
    diag('host:dispose')
  }, 'provider-balance: refresh timer')

  void (async () => {
    await restartTimer()
    await refreshAll().catch((error) => diag('host:refresh-error', { message: String(error) }))
    diag('host:first-refresh-done')
  })()
}

/** Pure helpers exported for tests (not part of the plugin surface). */
export const internals = {
  detectProvider,
  parseDeepseek,
  parseSiliconFlow,
  parseOpenRouter,
  parseStepFun,
  describeFailure,
  clampRefresh,
  sanitizeProviderPayload,
  normalizeConfig,
}
