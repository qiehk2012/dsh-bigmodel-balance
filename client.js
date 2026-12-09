/**
 * dsh-bigmodel-balance — Client half.
 *
 * Registers a chip in the conversation composer dock showing the balance of
 * the configured provider accounts. All data is fetched from the Host half
 * over the authenticated Connection RPC channel; the browser never holds the
 * API keys. Polling happens in this component's own effect and is cleaned up
 * on unmount.
 */

// Opt-in diagnostics: set window.__DSH_BIGMODEL_BALANCE_DIAG__ = true to log.
const DIAG_ENABLED = typeof window !== 'undefined' && window.__DSH_BIGMODEL_BALANCE_DIAG__ === true
// Bundle-level probe: proves this script was downloaded and executed.
try {
  if (DIAG_ENABLED) {
    void fetch('api/provider-balance.diag', {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ msg: 'bundle-loaded', extra: { href: String(location) } }),
    }).catch(() => {})
  }
} catch {
  // diagnostics must never break the bundle
}

window.__ModuleLoader__.load({
  id: 'dsh-bigmodel-balance',
  factory(require) {
    const React = require('react')
    const h = React.createElement
    const { useState, useEffect, useRef, useCallback } = React

    /** Diagnostics sink; silent unless the opt-in flag is set. */
    function report(msg, extra) {
      if (!DIAG_ENABLED) return
      try {
        void fetch('api/provider-balance.diag', {
          method: 'POST',
          headers: { 'content-type': 'application/json' },
          body: JSON.stringify({ msg, extra }),
        }).catch(() => {})
      } catch {
        // diagnostics must never break the bundle
      }
    }
    report('script')
    report('factory', { modules: typeof require })

    const POLL_MS = 30_000

    const DICTS = {
      zh: {
        chipEmpty: '余额',
        cardRemaining: '剩余',
        cardUsed: '已用',
        cardTotal: '总额度',
        refresh: '刷新',
        refreshing: '刷新中…',
        settings: '设置',
        close: '关闭',
        addProvider: '添加供应商',
        save: '保存',
        delete: '删除',
        fieldName: '名称',
        fieldBaseUrl: 'Base URL',
        fieldKey: 'API Key',
        fieldRefresh: '自动刷新（分钟）',
        fieldPrimary: 'Dock 条显示',
        primaryNone: '（不显示）',
        saved: '已保存',
        errorAuth: '认证失败，请检查 Key',
        errorUnsupported: '不支持的供应商域名',
        errorParse: '响应解析失败',
        errorMissingKey: '未设置 Key',
        errorTransient: '网络故障，显示上次结果',
        errorUnknown: '查询失败',
        neverChecked: '尚未查询',
        staleHint: '旧数据',
        providerNames: {
          deepseek: 'DeepSeek',
          siliconflow: 'SiliconFlow',
          openrouter: 'OpenRouter',
          stepfun: '阶跃星辰',
          unknown: '未知供应商',
        },
      },
      en: {
        chipEmpty: 'Balance',
        cardRemaining: 'Remaining',
        cardUsed: 'Used',
        cardTotal: 'Total quota',
        refresh: 'Refresh',
        refreshing: 'Refreshing…',
        settings: 'Settings',
        close: 'Close',
        addProvider: 'Add provider',
        save: 'Save',
        delete: 'Delete',
        fieldName: 'Name',
        fieldBaseUrl: 'Base URL',
        fieldKey: 'API Key',
        fieldRefresh: 'Auto refresh (minutes)',
        fieldPrimary: 'Dock chip',
        primaryNone: '(hidden)',
        saved: 'Saved',
        errorAuth: 'Authentication failed, check the key',
        errorUnsupported: 'Unsupported provider domain',
        errorParse: 'Could not parse the response',
        errorMissingKey: 'No key set',
        errorTransient: 'Network issue, showing last result',
        errorUnknown: 'Query failed',
        neverChecked: 'Not checked yet',
        staleHint: 'stale',
        providerNames: {
          deepseek: 'DeepSeek',
          siliconflow: 'SiliconFlow',
          openrouter: 'OpenRouter',
          stepfun: 'StepFun',
          unknown: 'Unknown provider',
        },
      },
    }

    function makeT(ctx) {
      let bound = null
      try {
        if (ctx?.locale && typeof ctx.locale.register === 'function' && typeof ctx.locale.bind === 'function') {
          ctx.locale.register('provider-balance', DICTS)
          bound = ctx.locale.bind('provider-balance')
        }
      } catch {
        bound = null
      }
      const fallbackLang =
        typeof navigator !== 'undefined' && /zh/i.test(navigator.language ?? '') ? 'zh' : 'en'
      const fallback = DICTS[fallbackLang] ?? DICTS.en
      return (key) => {
        try {
          if (bound !== null) {
            const value = bound(key)
            if (typeof value === 'string') return value
          }
        } catch {
          // fall through to the local dictionary
        }
        return fallback[key] ?? key
      }
    }

    function formatAmount(amount, currency) {
      if (amount === null || amount === undefined || !Number.isFinite(amount)) return '—'
      const digits = Math.abs(amount) >= 1000 ? 0 : 2
      const prefix = currency === 'CNY' ? '¥' : currency === 'USD' ? '$' : ''
      return `${prefix}${amount.toLocaleString(undefined, { minimumFractionDigits: 0, maximumFractionDigits: digits })}`
    }

    function formatTime(ts) {
      if (typeof ts !== 'number') return null
      try {
        return new Date(ts).toLocaleTimeString(undefined, { hour: '2-digit', minute: '2-digit' })
      } catch {
        return null
      }
    }

    function callRpc(ctx, endpoint, payload) {
      const connection = ctx.get('connection')
      if (typeof connection?.rpc?.call !== 'function') {
        throw new Error('connection service unavailable')
      }
      return connection.rpc.call('/api', `provider-balance.${endpoint}`, payload ?? {})
    }


    function BalanceCard({ t, row }) {
      const balance = row.balance
      const remaining = balance?.remaining ?? null
      const total = balance?.total ?? null
      const ratio =
        total !== null && total > 0 && remaining !== null ? Math.max(0, Math.min(1, remaining / total)) : null
      const low = ratio !== null && ratio < 0.2
      const spent = ratio !== null && remaining !== null
      const errorText =
        row.error === 'auth'
          ? t('errorAuth')
          : row.error === 'unsupported'
            ? t('errorUnsupported')
            : row.error === 'parse'
              ? t('errorParse')
              : row.error === 'missing-key'
                ? t('errorMissingKey')
                : row.error === 'transient'
                  ? t('errorTransient')
                  : row.error !== null && row.error !== undefined
                    ? t('errorUnknown')
                    : null
      const time = formatTime(row.checkedAt)
      return h(
        'div',
        {
          style: {
            padding: '10px 12px',
            borderRadius: '10px',
            border: '1px solid var(--dsw-alias-separator, rgba(120,120,128,0.2))',
            background: 'var(--dsw-alias-bg-surface, rgba(255,255,255,0.9))',
            display: 'flex',
            flexDirection: 'column',
            gap: '6px',
            minWidth: '220px',
          },
        },
        h(
          'div',
          { style: { display: 'flex', alignItems: 'baseline', justifyContent: 'space-between', gap: '8px' } },
          h(
            'strong',
            { style: { fontSize: '13px', color: 'var(--dsw-alias-label-primary, #1f2937)' } },
            row.name || t('providerNames')[row.type] || row.id,
          ),
          h(
            'span',
            {
              style: {
                fontSize: '15px',
                fontWeight: '600',
                color:
                  errorText !== null
                    ? 'var(--dsw-alias-label-secondary, rgba(60,60,67,0.6))'
                    : low
                      ? 'var(--dsw-alias-color-warning, #b26a00)'
                      : remaining !== null && remaining <= 0
                        ? 'var(--dsw-alias-color-danger, #d93025)'
                        : 'var(--dsw-alias-label-primary, #1f2937)',
              },
            },
            errorText !== null ? '—' : formatAmount(remaining, balance?.unit),
          ),
        ),
        spent
          ? h(
              'div',
              {
                style: {
                  height: '4px',
                  borderRadius: '2px',
                  background: 'var(--dsw-alias-fill-secondary, rgba(120,120,128,0.15))',
                  overflow: 'hidden',
                },
              },
              h('div', {
                style: {
                  width: `${Math.round(ratio * 100)}%`,
                  height: '100%',
                  background: low
                    ? 'var(--dsw-alias-color-warning, #b26a00)'
                    : 'var(--dsw-alias-color-success, #1a7f37)',
                },
              }),
            )
          : null,
        h(
          'div',
          { style: { display: 'flex', justifyContent: 'space-between', fontSize: '11px', color: 'var(--dsw-alias-label-tertiary, rgba(60,60,67,0.45))' } },
          h('span', null, `${t('cardTotal')} ${formatAmount(total, balance?.unit)}`),
          h('span', null, time === null ? t('neverChecked') : `${time}${row.stale ? ` · ${t('staleHint')}` : ''}`),
        ),
        errorText !== null
          ? h(
              'div',
              { style: { fontSize: '11px', color: 'var(--dsw-alias-color-danger, #d93025)' } },
              errorText,
            )
          : null,
      )
    }

    function SettingsForm({ t, state, onSaved, rpc }) {
      const [name, setName] = useState('')
      const [baseUrl, setBaseUrl] = useState('')
      const [apiKey, setApiKey] = useState('')
      const [busy, setBusy] = useState(false)
      const [message, setMessage] = useState(null)
      const [refreshMinutes, setRefreshMinutes] = useState(String(state.settings?.refreshMinutes ?? 5))
      const [primary, setPrimary] = useState(state.settings?.primary ?? '')

      const save = useCallback(async () => {
        setBusy(true)
        setMessage(null)
        try {
          const result = await rpc('saveProvider', { name, baseUrl, apiKey })
          if (!result.ok) {
            setMessage(result.error?.message ?? t('errorUnknown'))
          } else {
            setMessage(t('saved'))
            setName('')
            setBaseUrl('')
            setApiKey('')
            onSaved(result.value)
          }
        } catch (error) {
          setMessage(String(error))
        } finally {
          setBusy(false)
        }
      }, [name, baseUrl, apiKey, onSaved, t])

      const saveSettings = useCallback(async () => {
        setBusy(true)
        try {
          const result = await rpc('saveSettings', {
            refreshMinutes: Number.parseInt(refreshMinutes, 10) || undefined,
            primary: primary === '' ? null : primary,
          })
          // Write the fresh {providers, settings} snapshot back so the dock
          // chip picks up the new primary selection immediately.
          if (result.ok && result.value && Array.isArray(result.value.providers)) {
            onSaved(result.value)
          }
          setMessage(t('saved'))
        } catch (error) {
          setMessage(String(error))
        } finally {
          setBusy(false)
        }
      }, [refreshMinutes, primary, t, onSaved])

      const inputStyle = {
        width: '100%',
        boxSizing: 'border-box',
        padding: '4px 8px',
        fontSize: '12px',
        borderRadius: '6px',
        border: '1px solid var(--dsw-alias-separator, rgba(120,120,128,0.3))',
        background: 'var(--dsw-alias-bg-surface, #fff)',
        color: 'var(--dsw-alias-label-primary, #1f2937)',
      }
      const labelStyle = { fontSize: '11px', color: 'var(--dsw-alias-label-secondary, rgba(60,60,67,0.6))', display: 'block', marginBottom: '2px' }
      const buttonStyle = {
        padding: '4px 10px',
        fontSize: '12px',
        borderRadius: '6px',
        border: '1px solid var(--dsw-alias-separator, rgba(120,120,128,0.3))',
        background: 'var(--dsw-alias-fill-secondary, rgba(120,120,128,0.12))',
        color: 'var(--dsw-alias-label-primary, #1f2937)',
        cursor: 'pointer',
      }

      return h(
        'div',
        { style: { display: 'flex', flexDirection: 'column', gap: '8px', paddingTop: '8px', borderTop: '1px solid var(--dsw-alias-separator, rgba(120,120,128,0.2))' } },
        h('strong', { style: { fontSize: '12px', color: 'var(--dsw-alias-label-primary, #1f2937)' } }, t('addProvider')),
        h('div', null, h('label', { style: labelStyle }, t('fieldName')), h('input', { style: inputStyle, value: name, onInput: (e) => setName(e.target.value), placeholder: 'DeepSeek' })),
        h('div', null, h('label', { style: labelStyle }, t('fieldBaseUrl')), h('input', { style: inputStyle, value: baseUrl, onInput: (e) => setBaseUrl(e.target.value), placeholder: 'https://api.deepseek.com' })),
        h('div', null, h('label', { style: labelStyle }, t('fieldKey')), h('input', { style: inputStyle, type: 'password', value: apiKey, onInput: (e) => setApiKey(e.target.value), placeholder: 'sk-…' })),
        h('button', { style: buttonStyle, disabled: busy, onClick: save }, t('save')),
        h('div', { style: { display: 'flex', gap: '8px', alignItems: 'flex-end', flexWrap: 'wrap' } },
          h('div', { style: { flex: '0 0 130px' } },
            h('label', { style: labelStyle }, t('fieldRefresh')),
            h('input', { style: inputStyle, type: 'number', min: '1', value: refreshMinutes, onInput: (e) => setRefreshMinutes(e.target.value) })),
          h('div', { style: { flex: '1 1 150px' } },
            h('label', { style: labelStyle }, t('fieldPrimary')),
            h('select', { style: inputStyle, value: primary, onChange: (e) => setPrimary(e.target.value) },
              h('option', { value: '' }, t('primaryNone')),
              (state.providers ?? []).map((row) => h('option', { key: row.id, value: row.id }, row.name || row.id)),
            )),
          h('button', { style: buttonStyle, disabled: busy, onClick: saveSettings }, t('save')),
        ),
        message !== null ? h('div', { style: { fontSize: '11px', color: 'var(--dsw-alias-label-secondary, rgba(60,60,67,0.6))' } }, message) : null,
      )
    }

    let renderReported = false
    let stateReported = false
    let modelReported = false
    let rawSnapshotReported = false
    /** Map a model-catalog provider id to one of our supported provider types. */
    function providerTypeForModel(modelProvider) {
      const id = String(modelProvider ?? '').toLowerCase()
      if (id.includes('deepseek')) return 'deepseek'
      if (id.includes('siliconflow')) return 'siliconflow'
      if (id.includes('openrouter')) return 'openrouter'
      if (id.includes('stepfun')) return 'stepfun'
      return null
    }

    /** Read the session's durable model-selection projection, if available. */
    function readModelSelection(ctx, sessionId) {
      try {
        const sessions = ctx.get('sessions')
        if (sessions === undefined || sessions === null) return null
        const binding = sessions.binding(sessionId)
        const face = binding?.session?.projections?.faceOf?.('modelSelection')
        const snapshot = face?.getSnapshot?.()
        if (snapshot !== null && snapshot !== undefined && !rawSnapshotReported) {
          rawSnapshotReported = true
          try {
            report('model-snapshot', {
              keys: Object.keys(snapshot),
              next: snapshot.next === undefined ? null : Object.keys(snapshot.next ?? {}),
            })
          } catch {
            // diagnostics only
          }
        }
        if (snapshot === null || snapshot === undefined) return null
        // The projection carries the active route under `next` (see the model
        // selection directory: `projected?.next ?? catalog.default`).
        const active = snapshot.next ?? snapshot.current ?? snapshot
        if (active === null || active === undefined) return null
        return {
          provider: typeof active.provider === 'string' ? active.provider : null,
          model: typeof active.model === 'string' ? active.model : null,
        }
      } catch (error) {
        return null
      }
    }

    function BalanceDock({ ctx, sessionId }) {
      if (!renderReported) {
        renderReported = true
        report('render')
      }
      const tRef = useRef(null)
      if (tRef.current === null) tRef.current = makeT(ctx)
      const t = tRef.current

      const [state, setState] = useState(null)
      const stateRef = useRef(null)
      const updateState = useCallback((value) => {
        stateRef.current = value
        setState(value)
      }, [])
      const [open, setOpen] = useState(false)
      const [showSettings, setShowSettings] = useState(false)
      const [busy, setBusy] = useState(false)
      const [selection, setSelection] = useState(() => readModelSelection(ctx, sessionId))
      if (selection !== null && !modelReported) {
        modelReported = true
        report('model-selection', { provider: selection.provider, model: selection.model })
      }

      useEffect(() => {
        if (typeof sessionId !== 'string') return undefined
        const read = () => {
          const next = readModelSelection(ctx, sessionId)
          setSelection((previous) =>
            previous?.provider === next?.provider && previous?.model === next?.model ? previous : next,
          )
        }
        read()
        const timer = setInterval(read, 2000)
        return () => clearInterval(timer)
      }, [ctx, sessionId])
      const rpc = useCallback((endpoint, payload) => callRpc(ctx, endpoint, payload), [ctx])

      const load = useCallback(async () => {
        try {
          const result = await rpc('state')
          if (result.ok) {
            // Defensive: accept legacy bare-array snapshots from older hosts
            // instead of wiping providers/settings with an invalid shape.
            updateState(Array.isArray(result.value)
              ? { providers: result.value, settings: stateRef.current?.settings ?? null }
              : result.value)
            if (!stateReported) {
              stateReported = true
              report('state-ok', { providers: (result.value?.providers ?? []).length })
            }
          } else {
            report('state-error', { message: result.error?.message ?? 'unknown' })
          }
        } catch (error) {
          report('state-throw', { message: error instanceof Error ? error.message : String(error) })
          // Host unreachable: keep the previous snapshot.
        }
      }, [rpc])

      useEffect(() => {
        void load()
        const timer = setInterval(() => {
          void load()
        }, POLL_MS)
        return () => clearInterval(timer)
      }, [load])

      useEffect(() => {
        if (!open) return undefined
        const onKey = (event) => {
          if (event.key === 'Escape') setOpen(false)
        }
        window.addEventListener('keydown', onKey)
        return () => window.removeEventListener('keydown', onKey)
      }, [open])

      const refresh = useCallback(async () => {
        setBusy(true)
        try {
          const result = await rpc('refresh')
          if (result.ok) updateState(Array.isArray(result.value)
            ? { providers: result.value, settings: stateRef.current?.settings ?? null }
            : result.value)
        } catch {
          // keep old state
        } finally {
          setBusy(false)
        }
      }, [rpc, updateState])

      const removeProvider = useCallback(async (id) => {
        try {
          const result = await rpc('deleteProvider', { id })
          if (result.ok) updateState(result.value)
        } catch {
          // ignore
        }
      }, [rpc, updateState])

      const providers = state?.providers ?? []
      const selectionType = providerTypeForModel(selection?.provider)
      const primary =
        providers.find((row) => selectionType !== null && row.type === selectionType) ??
        providers.find((row) => row.id === state?.settings?.primary) ??
        providers.find((row) => row.balance !== null && row.balance !== undefined && row.balance.remaining > 0) ??
        providers[0] ??
        null

      const chipLabel =
        primary !== null
          ? primary.error !== null && primary.error !== 'transient'
            ? '—'
            : formatAmount(primary.balance?.remaining ?? null, primary.balance?.unit)
          : t('chipEmpty')

      return h(
        'div',
        { style: { position: 'relative', display: 'inline-flex' } },
        h(
          'button',
          {
            type: 'button',
            onClick: () => setOpen((value) => !value),
            title: t('chipEmpty'),
            style: {
              display: 'inline-flex',
              alignItems: 'center',
              gap: '4px',
              padding: '2px 8px',
              borderRadius: '999px',
              fontSize: '11px',
              lineHeight: '16px',
              border: '1px solid var(--dsw-alias-separator, rgba(120,120,128,0.25))',
              background: 'var(--dsw-alias-fill-secondary, rgba(120,120,128,0.08))',
              color: 'var(--dsw-alias-label-secondary, rgba(60,60,67,0.6))',
              cursor: 'pointer',
              whiteSpace: 'nowrap',
              fontFamily: 'inherit',
            },
          },
          primary !== null ? h('span', null, primary.name || t('providerNames')[primary.type]) : null,
          h('span', { style: { fontWeight: '600' } }, chipLabel),
        ),
        open
          ? h(
              'div',
              {
                role: 'dialog',
                style: {
                  position: 'absolute',
                  bottom: 'calc(100% + 6px)',
                  left: 0,
                  zIndex: 50,
                  display: 'flex',
                  flexDirection: 'column',
                  gap: '8px',
                  padding: '10px',
                  borderRadius: '12px',
                  border: '1px solid var(--dsw-alias-separator, rgba(120,120,128,0.25))',
                  background: 'var(--dsw-alias-bg-surface-raised, #fff)',
                  boxShadow: '0 8px 24px rgba(0,0,0,0.14)',
                  minWidth: '260px',
                  maxWidth: '320px',
                },
              },
              h(
                'div',
                { style: { display: 'flex', alignItems: 'center', justifyContent: 'space-between', gap: '8px' } },
                h('strong', { style: { fontSize: '12px', color: 'var(--dsw-alias-label-primary, #1f2937)' } }, t('chipEmpty')),
                h(
                  'div',
                  { style: { display: 'flex', gap: '6px' } },
                  h('button', { type: 'button', style: { border: 'none', background: 'none', fontSize: '12px', color: 'var(--dsw-alias-label-secondary, rgba(60,60,67,0.6))', cursor: 'pointer', padding: '2px 4px', fontFamily: 'inherit' }, onClick: refresh, disabled: busy }, busy ? t('refreshing') : t('refresh')),
                  h('button', { type: 'button', style: { border: 'none', background: 'none', fontSize: '12px', color: 'var(--dsw-alias-label-secondary, rgba(60,60,67,0.6))', cursor: 'pointer', padding: '2px 4px', fontFamily: 'inherit' }, onClick: () => setShowSettings((value) => !value) }, t('settings')),
                  h('button', { type: 'button', 'aria-label': t('close'), style: { border: 'none', background: 'none', fontSize: '12px', color: 'var(--dsw-alias-label-secondary, rgba(60,60,67,0.6))', cursor: 'pointer', padding: '2px 4px', fontFamily: 'inherit' }, onClick: () => setOpen(false) }, '×'),
                ),
              ),
              providers.length === 0
                ? h('div', { style: { fontSize: '12px', color: 'var(--dsw-alias-label-secondary, rgba(60,60,67,0.6))', padding: '6px 0' } }, `${t('neverChecked')} — ${t('addProvider')}`)
                : providers.map((row) =>
                    h('div', { key: row.id, style: { display: 'flex', flexDirection: 'column', gap: '4px' } },
                      h(BalanceCard, { t, row }),
                      row.ambient === true
                        ? null
                        : h(
                            'button',
                            { type: 'button', style: { alignSelf: 'flex-end', border: 'none', background: 'none', fontSize: '11px', color: 'var(--dsw-alias-label-tertiary, rgba(60,60,67,0.45))', cursor: 'pointer', padding: '0 2px', fontFamily: 'inherit' }, onClick: () => removeProvider(row.id) },
                            t('delete'),
                          ),
                    ),
                  ),
              showSettings ? h(SettingsForm, { t, state, onSaved: updateState, rpc }) : null,
            )
          : null,
      )
    }

    return {
      inject: ['slots', 'locale', 'sessions'],
      apply(ctx) {
        try {
          const connection = ctx.get('connection')
          report('apply', {
            slots: typeof ctx.slots,
            connection: typeof connection,
            locale: typeof ctx.locale,
            rpc: typeof connection?.rpc?.call,
          })
          const disposer = ctx.slots.inject('conversation.composer.dock', () => {
            report('slot-inject')
            try {
              const stop = ctx.slots.register(
                {
                  name: 'conversation.composer.dock',
                  id: 'provider-balance',
                  order: 6,
                  // The slot passes its session to the entry, so the chip can
                  // follow the model this conversation has selected.
                  inject: (sessionId) => ({ sessionId }),
                },
                (props) => h(BalanceDock, { ctx, sessionId: props?.sessionId }),
              )
              report('register')
              return stop
            } catch (error) {
              report('register-error', { message: error instanceof Error ? error.message : String(error) })
              throw error
            }
          })
          report('inject-done', { disposer: typeof disposer })
          return disposer
        } catch (error) {
          report('apply-error', { message: error instanceof Error ? error.message : String(error) })
          throw error
        }
      },
    }
  },
})
