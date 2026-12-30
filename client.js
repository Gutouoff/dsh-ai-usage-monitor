/**
 * Client half of @local/ai-usage-monitor.
 *
 * The control follows whichever provider the profile config actually declares
 * (the Host reads that from `settings.describe()`), not a hardcoded name:
 *
 *   - `follow: 'current'` (default) tracks the provider selected by the current
 *     session (`useProjection('modelSelection')`), falling back to the profile
 *     default only for a blank session with no recorded selection;
 *   - `follow: '<provider id>'` pins one provider.
 *
 * OpenCode Go, Xiaomi Token Plan, MiniMax M Plan and Z.AI Coding Plan render
 * real percentage quota windows. Vercel AI Gateway renders Token Pass windows
 * plus its credit balance/spend. DeepSeek, Moonshot, OpenRouter key limits,
 * Hugging Face credits and Xiaomi MiMo balances render as a compact wallet
 * strip; money is never converted into a made-up percentage. Hovering shows a
 * native-style summary, while clicking pins a structured usage card. Unknown
 * dialects still render nothing rather than a misleading dash.
 */

window.__ModuleLoader__.load({
  id: '@local/ai-usage-monitor',
  factory(require) {
    const React = require('react')
    const h = React.createElement

    const PROVIDERS_ENDPOINT = '/api/ai-usage-monitor/providers'
    const USAGE_ENDPOINT = '/api/ai-usage-monitor/usage'
    const PACKAGE_NAME = '@local/ai-usage-monitor'
    const STAT_ID = 'ai-usage-monitor'
    const TIP_ID = 'ai-usage-monitor-tip'
    const PREFS_KEY = 'ai-usage-monitor.prefs'
    const LEGACY_PREFS_KEY = 'opencode-go-quota.prefs'
    const FALLBACK_LABEL = '用量监控'
    const KIND_OPENCODE = 'opencode-go'
    const KIND_VERCEL = 'vercel-ai-gateway'
    const KIND_DEEPSEEK = 'deepseek'
    const KIND_MOONSHOT = 'moonshot'
    const KIND_OPENROUTER = 'openrouter'
    const KIND_HUGGINGFACE = 'huggingface'
    const KIND_XIAOMI = 'xiaomi'
    const KIND_XIAOMI_TOKEN_PLAN = 'xiaomi-token-plan'
    const KIND_MINIMAX_PLAN = 'minimax-plan'
    const KIND_ZAI_PLAN = 'zai-plan'
    const SUPPORTED_KINDS = new Set([
      KIND_OPENCODE,
      KIND_VERCEL,
      KIND_DEEPSEEK,
      KIND_MOONSHOT,
      KIND_OPENROUTER,
      KIND_HUGGINGFACE,
      KIND_XIAOMI,
      KIND_XIAOMI_TOKEN_PLAN,
      KIND_MINIMAX_PLAN,
      KIND_ZAI_PLAN,
    ])
    const KIND_LABELS = {
      [KIND_OPENCODE]: '额度窗口',
      [KIND_VERCEL]: '用量与余额',
      [KIND_DEEPSEEK]: '账户余额',
      [KIND_MOONSHOT]: '账户余额',
      [KIND_OPENROUTER]: '密钥用量',
      [KIND_HUGGINGFACE]: 'Credits 余额',
      [KIND_XIAOMI]: '账户余额',
      [KIND_XIAOMI_TOKEN_PLAN]: 'Token Plan',
      [KIND_MINIMAX_PLAN]: 'M Plan',
      [KIND_ZAI_PLAN]: 'Coding Plan',
    }
    const PERIODS = [
      { id: 'rolling', label: '5 小时' },
      { id: 'weekly', label: '每周' },
      { id: 'monthly', label: '每月' },
    ]
    const CREDITS = [
      { id: 'rolling', label: '5 小时' },
      { id: 'monthly', label: '每月' },
      { id: 'balance', label: '余额' },
      { id: 'total_used', label: '累计已用' },
      { id: 'token_pass', label: 'Token Pass 余额' },
    ]
    const DEFAULTS = {
      enabled: true,
      inline: 'rolling',
      inlineByKind: {},
      refreshMs: 60_000,
      follow: 'current',
      resetDisplay: 'absolute',
    }

    /* ---------------------------------------------------------------- prefs */

    function readPrefs() {
      try {
        // Read the pre-rename key once so existing per-provider choices survive the rename.
        const raw = window.localStorage.getItem(PREFS_KEY) || window.localStorage.getItem(LEGACY_PREFS_KEY)
        const parsed = raw ? JSON.parse(raw) : null
        return {
          ...DEFAULTS,
          ...(parsed && typeof parsed === 'object' ? parsed : null),
          inlineByKind: parsed && parsed.inlineByKind && typeof parsed.inlineByKind === 'object' ? parsed.inlineByKind : {},
        }
      } catch {
        return { ...DEFAULTS }
      }
    }

    let prefs = readPrefs()
    const listeners = new Set()

    function setPrefs(patch) {
      prefs = { ...prefs, ...patch }
      try {
        window.localStorage.setItem(PREFS_KEY, JSON.stringify(prefs))
      } catch {
        // Storage may be unavailable; the session still follows the value.
      }
      for (const listener of listeners) listener(prefs)
    }

    function setInlineForKind(kind, value) {
      setPrefs({ inlineByKind: { ...prefs.inlineByKind, [kind]: value } })
    }

    function effectiveInline(preferences, kind) {
      const saved = preferences.inlineByKind && preferences.inlineByKind[kind]
      return typeof saved === 'string' && saved !== '' ? saved : preferences.inline
    }

    function usePrefs() {
      const [value, setValue] = React.useState(prefs)
      React.useEffect(() => {
        listeners.add(setValue)
        setValue(prefs)
        return () => {
          listeners.delete(setValue)
        }
      }, [])
      return value
    }

    /* ----------------------------------------------------------------- data */

    async function readProviders() {
      try {
        const response = await fetch(PROVIDERS_ENDPOINT, { cache: 'no-store' })
        if (!response.ok) return null
        const body = await response.json()
        return body && body.ok === true ? body : null
      } catch {
        return null
      }
    }

    async function readUsage(providerId, force) {
      const params = []
      if (providerId) params.push(`provider=${encodeURIComponent(providerId)}`)
      // A manual refresh must not be answered from the Host's 30s cache.
      if (force === true) params.push('refresh=1')
      const url = params.length > 0 ? `${USAGE_ENDPOINT}?${params.join('&')}` : USAGE_ENDPOINT
      const response = await fetch(url, { cache: 'no-store' })
      if (!response.ok) throw new Error(`HTTP ${response.status}`)
      return response.json()
    }

    /** Keep the chosen provider identity even when the usage endpoint itself is unreachable. */
    async function readUsageResult(providerId, force) {
      try {
        return await readUsage(providerId, force)
      } catch (error) {
        return {
          ok: false,
          error: 'request-failed',
          message: String((error && error.message) || error),
        }
      }
    }

    /** The provider explicitly chosen by the current session, if one is recorded yet. */
    function sessionSelectionOf(projection) {
      if (!projection || typeof projection !== 'object') return null
      const selected = projection.next || projection.lastUsed || projection.pending
      if (!selected || typeof selected !== 'object' || typeof selected.provider !== 'string' || selected.provider === '') return null
      return selected
    }

    /** Resolve one refresh: which provider to watch, and its usage. */
    async function snapshot(current, force, liveProvider) {
      const meta = await readProviders()
      if (meta === null) {
        // Host without discovery support: keep the plain single-provider behaviour.
        return { mode: 'ready', meta: null, entry: null, usage: await readUsageResult(liveProvider, force) }
      }
      const wanted = current.follow === 'current'
        ? (liveProvider || (meta.current && meta.current.provider))
        : current.follow
      const entry = (meta.providers || []).find((provider) => provider.id === wanted) || null
      if (entry === null || entry.kind === 'unsupported') {
        return { mode: entry === null ? 'unknown' : 'unsupported', meta, entry, usage: null }
      }
      return { mode: 'ready', meta, entry, usage: await readUsageResult(entry.id, force) }
    }

    function isSupportedKind(kind) {
      return SUPPORTED_KINDS.has(kind)
    }

    function toneForPercent(percent) {
      if (typeof percent !== 'number') return ''
      if (percent >= 95) return 'over'
      if (percent >= 80) return 'warn'
      return ''
    }

    function toneTextClass(tone) {
      if (tone === 'over') return 'ogq-over-text'
      if (tone === 'warn') return 'ogq-warn-text'
      return ''
    }

    function toneWrapClass(tone) {
      if (tone === 'over') return 'ogq-over'
      if (tone === 'warn') return 'ogq-warn'
      return ''
    }

    const CURRENCY_SYMBOLS = {
      USD: '$',
      CNY: '¥',
      EUR: '€',
      GBP: '£',
      JPY: '¥',
      HKD: 'HK$',
      SGD: 'S$',
      AUD: 'A$',
      CAD: 'C$',
    }

    function formatMoney(value, currency) {
      if (typeof value !== 'number' || !Number.isFinite(value)) return '—'
      const abs = Math.abs(value)
      const code = typeof currency === 'string' && currency.trim() !== '' ? currency.trim().toUpperCase() : 'USD'
      const symbol = CURRENCY_SYMBOLS[code] || `${code} `
      const sign = value < 0 ? '-' : ''
      if (abs === 0) return `${symbol}0.00`
      // Below one millionth of a unit, scientific notation avoids showing a non-zero charge as zero.
      if (abs < 0.000001) {
        const [mantissa, exponent] = abs.toExponential(2).split('e')
        return `${sign}${symbol}${mantissa.replace(/\.?0+$/, '')}e${Number(exponent)}`
      }
      // Keep cents for ordinary balances, but don't round tiny usage to $0.00.
      const decimals = abs < 0.01
        ? Math.min(6, Math.max(4, Math.ceil(-Math.log10(abs)) + 1))
        : 2
      const formatted = new Intl.NumberFormat('en-US', {
        minimumFractionDigits: decimals,
        maximumFractionDigits: decimals,
      }).format(abs)
      return `${sign}${symbol}${formatted}`
    }

    function formatUsd(value) {
      return formatMoney(value, 'USD')
    }

    function formatPercentValue(percent) {
      if (typeof percent !== 'number' || !Number.isFinite(percent)) return '—'
      const clamped = Math.max(0, Math.min(100, percent))
      if (clamped > 0 && clamped < 0.05) return '<0.1%'
      const rounded = Math.round(clamped * 10) / 10
      return `${Number.isInteger(rounded) ? rounded : rounded.toFixed(1)}%`
    }

    function formatReset(iso, display = 'absolute', nowMs = Date.now()) {
      if (!iso) return ''
      const date = new Date(iso)
      if (Number.isNaN(date.getTime())) return ''
      const pad = (value) => String(value).padStart(2, '0')
      if (display === 'countdown') {
        const remaining = date.getTime() - nowMs
        if (remaining <= 0) return '即将重置'
        const totalSeconds = Math.max(1, Math.ceil(remaining / 1000))
        const hours = Math.floor(totalSeconds / 3600)
        const minutes = Math.floor((totalSeconds % 3600) / 60)
        const seconds = totalSeconds % 60
        return `还有 ${String(hours).padStart(2, '0')}:${pad(minutes)}:${pad(seconds)} 重置`
      }
      const now = new Date(nowMs)
      const sameYear = date.getFullYear() === now.getFullYear()
      const sameDay = sameYear
        && date.getMonth() === now.getMonth()
        && date.getDate() === now.getDate()
      // Same-day boundaries include seconds: 23:38:49 is not yet reset at 23:38:00.
      const clock = `${pad(date.getHours())}:${pad(date.getMinutes())}`
      if (sameDay) return `重置于 ${clock}:${pad(date.getSeconds())}`
      const year = sameYear ? '' : `${date.getFullYear()}-`
      return `重置于 ${year}${pad(date.getMonth() + 1)}-${pad(date.getDate())} ${clock}`
    }

    function formatUpdatedAt(ms) {
      if (typeof ms !== 'number' || !Number.isFinite(ms)) return '尚未更新'
      const date = new Date(ms)
      if (Number.isNaN(date.getTime())) return '尚未更新'
      const pad = (value) => String(value).padStart(2, '0')
      const now = new Date()
      const clock = `${pad(date.getHours())}:${pad(date.getMinutes())}`
      const sameYear = date.getFullYear() === now.getFullYear()
      const sameDay = sameYear && date.getMonth() === now.getMonth() && date.getDate() === now.getDate()
      if (sameDay) return `更新于 ${clock}`
      const year = sameYear ? '' : `${date.getFullYear()}-`
      return `更新于 ${year}${pad(date.getMonth() + 1)}-${pad(date.getDate())} ${clock}`
    }

    function pickPeriods(usage) {
      if (!usage || !usage.ok || !Array.isArray(usage.periods)) return []
      const known = new Map(PERIODS.map((period) => [period.id, period]))
      return usage.periods
        .map((period, index) => {
          if (!period || typeof period !== 'object' || typeof period.percent !== 'number' || !Number.isFinite(period.percent)) return null
          const id = typeof period.id === 'string' && period.id !== '' ? period.id : `period-${index}`
          const meta = known.get(id)
          return {
            id,
            label: typeof period.label === 'string' && period.label.trim() !== '' ? period.label : (meta ? meta.label : id),
            percent: period.percent,
            status: typeof period.status === 'string' ? period.status : null,
            resetsAt: typeof period.resetsAt === 'string' ? period.resetsAt : null,
          }
        })
        .filter(Boolean)
    }

    /** Normalise the Host's credit payload into display rows shared by the tooltip and panel. */
    function pickCreditRows(usage) {
      if (!usage || !usage.ok || !usage.credits || typeof usage.credits !== 'object') return []
      const credits = usage.credits
      const rows = []
      const pass = credits.tokenPass
      // These percentages come from the API's own granted/remaining and window.used/limit fields.
      if (pass && pass.window && typeof pass.window.percent === 'number' && Number.isFinite(pass.window.percent)) {
        rows.push({
          id: 'rolling',
          type: 'usage',
          label: '5 小时已用',
          shortLabel: '5 小时',
          display: formatPercentValue(pass.window.percent),
          percent: pass.window.percent,
          resetsAt: typeof pass.window.resetsAt === 'string' ? pass.window.resetsAt : null,
          tone: toneForPercent(pass.window.percent),
        })
      }
      if (pass && typeof pass.monthlyPercent === 'number' && Number.isFinite(pass.monthlyPercent)) {
        rows.push({
          id: 'monthly',
          type: 'usage',
          label: '月度已用',
          shortLabel: '月度',
          display: formatPercentValue(pass.monthlyPercent),
          percent: pass.monthlyPercent,
          resetsAt: typeof pass.resetsAt === 'string' ? pass.resetsAt : null,
          tone: toneForPercent(pass.monthlyPercent),
        })
      }
      if (typeof credits.balance === 'number' && Number.isFinite(credits.balance)) {
        rows.push({
          id: 'balance',
          type: 'money',
          label: '网关余额',
          display: formatUsd(credits.balance),
          resetsAt: null,
          tone: credits.balance <= 0 ? 'over' : '',
        })
      }
      if (typeof credits.totalUsed === 'number' && Number.isFinite(credits.totalUsed)) {
        rows.push({
          id: 'total_used',
          type: 'money',
          label: '累计已用',
          display: formatUsd(credits.totalUsed),
          resetsAt: null,
          tone: '',
        })
      }
      if (pass && typeof pass.remaining === 'number' && Number.isFinite(pass.remaining)) {
        rows.push({
          id: 'token_pass',
          type: 'money',
          label: 'Pass 余额',
          display: formatUsd(pass.remaining),
          resetsAt: null,
          tone: pass.remaining <= 0 ? 'over' : '',
        })
      }
      return rows
    }

    /** Generic money/quota breakdown from balance providers; never invents a percentage. */
    function pickWalletRows(usage) {
      if (!usage || !usage.ok || !usage.wallet || !Array.isArray(usage.wallet.items)) return []
      const rows = []
      usage.wallet.items.forEach((item, index) => {
        if (!item || typeof item !== 'object') return
        if (typeof item.amount !== 'number' || !Number.isFinite(item.amount)) return
        const currency = typeof item.currency === 'string' && item.currency.trim() !== ''
          ? item.currency.trim().toUpperCase()
          : 'USD'
        rows.push({
          id: typeof item.id === 'string' && item.id !== '' ? item.id : `wallet-${index}`,
          type: 'money',
          label: typeof item.label === 'string' && item.label !== '' ? item.label : '余额',
          display: formatMoney(item.amount, currency),
          primary: item.primary === true,
          resetsAt: null,
          tone: item.amount <= 0 ? 'over' : '',
        })
      })
      return rows
    }

    /** Every reset boundary carried by a quota/credits payload, ascending. */
    function resetTimesOf(usage) {
      if (!usage || typeof usage !== 'object') return []
      const times = []
      const push = (raw) => {
        if (typeof raw !== 'string' || raw === '') return
        const ms = Date.parse(raw)
        if (Number.isFinite(ms)) times.push(ms)
      }
      if (Array.isArray(usage.periods)) {
        for (const period of usage.periods) if (period && typeof period === 'object') push(period.resetsAt)
      }
      const pass = usage.credits && usage.credits.tokenPass
      if (pass && typeof pass === 'object') {
        push(pass.resetsAt)
        if (pass.window && typeof pass.window === 'object') push(pass.window.resetsAt)
      }
      return [...new Set(times)].sort((a, b) => a - b)
    }

    /** Inline choices are kept per dialect, so the settings page needs no active-session guess. */
    function metricOptionsForKind(kind) {
      if (kind === KIND_VERCEL) return CREDITS.map((metric) => ({ value: metric.id, label: metric.label }))
      if (kind === KIND_OPENCODE) return PERIODS.map((period) => ({ value: period.id, label: period.label }))
      return []
    }

    /* ------------------------------------------------------------------ css */

    const CSS = [
      // Trigger mirrors the native ContextMeter trigger, with an optional 14px ring.
      '.ogq-root{display:inline-flex;position:relative;order:1}',
      '.ogq-pill{border-radius:var(--dsw-radius-sm);color:var(--dsw-alias-label-tertiary);',
      'font-family:inherit;font-size:var(--dsh-content-font-size-secondary,13px);font-variant-numeric:tabular-nums;',
      'line-height:calc(20px + var(--dsh-content-font-delta-secondary,0px));',
      'white-space:nowrap;cursor:pointer;background:0 0;border:none;flex:none;align-items:center;gap:6px;',
      'padding:1px 8px;display:inline-flex;transition:background-color 120ms ease,color 120ms ease}',
      '.ogq-pill:hover,.ogq-pill[aria-expanded="true"]{background:var(--dsw-alias-interactive-bg-hover);color:var(--dsw-alias-label-secondary)}',
      '.ogq-pill:focus-visible{outline:2px solid var(--dsw-alias-state-business-primary);outline-offset:2px}',
      '.ogq-name{min-width:0;overflow:hidden;text-overflow:ellipsis}',
      '.ogq-value{flex:none}',
      '.ogq-status-dot{flex:none;width:6px;height:6px;border-radius:50%;background:var(--dsw-alias-state-error-primary)}',
      '.ogq-status-warn{background:var(--dsw-alias-state-warn-primary)}',
      '.ogq-ring{flex:none;overflow:visible}',
      '.ogq-ring-track{fill:none;stroke:var(--dsw-alias-border-l3);stroke-width:2}',
      '.ogq-ring-fill{fill:none;stroke:var(--dsw-alias-label-tertiary);stroke-width:2;stroke-linecap:round;transition:stroke-dasharray 240ms ease}',
      '.ogq-warn .ogq-ring-fill{stroke:var(--dsw-alias-state-warn-primary)}',
      '.ogq-over .ogq-ring-fill{stroke:var(--dsw-alias-state-error-primary)}',
      '.ogq-busy{opacity:.55}',
      // Hover: a small native-style tooltip bubble, never the full detail sheet.
      '.ogq-tip{position:absolute;z-index:1100;right:0;bottom:calc(100% + 8px);box-sizing:border-box;',
      'width:max-content;max-width:min(360px,calc(100vw - 24px));padding:4px 8px;border-radius:var(--dsw-radius-sm);',
      'background:var(--dsw-alias-tooltip-bg);color:var(--dsw-alias-tooltip-label);box-shadow:var(--dsw-elevation-prominent,var(--dsw-shadow-lv3));',
      'font-family:inherit;font-size:12px;line-height:18px;white-space:normal;overflow-wrap:break-word;pointer-events:none;',
      'font-variant-numeric:tabular-nums;animation:ogq-tip-in 120ms var(--ds-ease-in-out,ease-out)}',
      '.ogq-tip-msg{width:min(280px,calc(100vw - 24px));white-space:normal;overflow-wrap:break-word;',
      'display:flex;align-items:flex-start;gap:6px;padding:6px 8px;line-height:18px}',
      '.ogq-tip-alert{flex:none;width:6px;height:6px;margin-top:6px;border-radius:50%;background:var(--dsw-alias-state-error-primary)}',
      // Click: one structured card with distinct hierarchy, not a list of dates.
      '.ogq-card{position:absolute;z-index:1100;right:0;bottom:calc(100% + 8px);box-sizing:border-box;',
      'width:min(272px,calc(100vw - 24px));padding:12px 14px 9px;border-radius:var(--dsw-radius-lg);',
      'background:var(--dsw-specific-menu);backdrop-filter:var(--dsw-menu-backdrop-filter);',
      '--dsw-elevation-stroke-color:var(--dsw-alias-border-l1);box-shadow:var(--dsw-elevation-prominent,var(--dsw-shadow-lv3));',
      'color:var(--dsw-alias-label-secondary);cursor:default;font-family:inherit;font-size:12px;line-height:18px;',
      'font-variant-numeric:tabular-nums;transform-origin:bottom right;animation:ogq-card-in 140ms var(--ds-ease-in-out,ease-out)}',
      '.ogq-card-head{display:flex;align-items:center;gap:8px;min-width:0}',
      '.ogq-glyph{display:inline-flex;align-items:center;justify-content:center;flex:none;width:24px;height:24px;',
      'box-sizing:border-box;border-radius:var(--dsw-radius-md);border:.5px solid var(--dsw-alias-border-l1);',
      'background:var(--dsw-alias-bg-layer-1);color:var(--dsw-alias-label-secondary)}',
      '.ogq-card-titles{display:flex;align-items:center;gap:6px;min-width:0;flex:1}',
      '.ogq-card-title{min-width:0;overflow:hidden;text-overflow:ellipsis;white-space:nowrap;font-size:13px;line-height:18px;font-weight:600;color:var(--dsw-alias-label-primary)}',
      '.ogq-chip{flex:none;padding:0 6px;border-radius:999px;background:var(--dsw-alias-interactive-bg-hover);',
      'color:var(--dsw-alias-label-secondary);font-size:10px;line-height:15px;font-weight:500;letter-spacing:.01em;white-space:nowrap}',
      '.ogq-metrics{display:flex;flex-direction:column;gap:8px;margin-top:9px}',
      '.ogq-metric{min-width:0}',
      '.ogq-metric-head{display:flex;align-items:baseline;gap:8px}',
      '.ogq-metric-label{flex:none;color:var(--dsw-alias-label-secondary);font-size:12px;line-height:18px}',
      '.ogq-reset{min-width:0;overflow:hidden;text-overflow:ellipsis;white-space:nowrap;color:var(--dsw-alias-label-secondary);font-size:11px;line-height:16px}',
      '.ogq-metric-value{flex:none;margin-left:auto;color:var(--dsw-alias-label-primary);font-size:15px;line-height:18px;font-weight:600;letter-spacing:-.01em;font-variant-numeric:tabular-nums}',
      '.ogq-track{height:4px;margin-top:4px;border-radius:999px;background:var(--dsw-alias-interactive-bg-hover);overflow:hidden}',
      '.ogq-fill{height:100%;min-width:3px;border-radius:inherit;background:var(--dsw-alias-label-tertiary);transition:width 220ms var(--ds-ease-in-out,ease-out)}',
      '.ogq-metric.ogq-warn-text .ogq-fill{background:var(--dsw-alias-state-warn-primary)}',
      '.ogq-metric.ogq-over-text .ogq-fill{background:var(--dsw-alias-state-error-primary)}',
      '.ogq-wallet{display:grid;grid-template-columns:repeat(auto-fit,minmax(68px,1fr));gap:6px;margin:9px 0 0;padding:7px 10px;box-sizing:border-box;border-radius:var(--dsw-radius-md);border:.5px solid var(--dsw-alias-border-l1);background:var(--dsw-alias-bg-layer-1)}',
      '.ogq-wallet-item{min-width:0}',
      '.ogq-wallet dt{overflow:hidden;text-overflow:ellipsis;white-space:nowrap;color:var(--dsw-alias-label-secondary);font-size:10px;line-height:14px}',
      '.ogq-wallet dd{margin:1px 0 0;overflow:hidden;text-overflow:ellipsis;white-space:nowrap;color:var(--dsw-alias-label-primary);font-size:12px;line-height:17px;font-weight:600;font-variant-numeric:tabular-nums}',
      '.ogq-notice{display:flex;align-items:flex-start;gap:7px;margin-top:9px;padding:7px 9px;border-radius:var(--dsw-radius-md);border:.5px solid var(--dsw-alias-border-l1);background:var(--dsw-alias-bg-layer-1);color:var(--dsw-alias-label-secondary);font-size:11px;line-height:16px}',
      '.ogq-notice-dot{flex:none;width:6px;height:6px;margin-top:5px;border-radius:50%;background:var(--dsw-alias-state-warn-primary)}',
      '.ogq-notice-text{min-width:0;overflow-wrap:break-word}',
      '.ogq-error{display:flex;align-items:flex-start;gap:8px;margin-top:9px;padding:8px 10px;border-radius:var(--dsw-radius-md);background:var(--dsw-alias-bg-layer-1);border:.5px solid var(--dsw-alias-border-l1);color:var(--dsw-alias-label-secondary);line-height:17px}',
      '.ogq-error-mark{display:inline-flex;align-items:center;justify-content:center;flex:none;width:16px;height:16px;margin-top:1px;border-radius:50%;border:1px solid var(--dsw-alias-state-error-primary);color:var(--dsw-alias-state-error-primary);font-size:11px;line-height:14px;font-weight:700}',
      '.ogq-error-text{min-width:0;overflow-wrap:break-word}',
      '.ogq-card-foot{display:flex;align-items:center;justify-content:space-between;gap:12px;margin-top:9px;padding-top:8px;border-top:.5px solid var(--dsw-alias-border-l1)}',
      '.ogq-updated{color:var(--dsw-alias-label-secondary);font-size:11px;line-height:16px}',
      '.ogq-refresh{appearance:none;display:inline-flex;align-items:center;gap:4px;padding:2px 7px;border:.5px solid var(--dsw-alias-border-l1);border-radius:var(--dsw-radius-sm);background:0 0;color:var(--dsw-alias-label-secondary);cursor:pointer;font-family:inherit;font-size:11px;line-height:16px}',
      '.ogq-refresh:hover:not(:disabled){background:var(--dsw-alias-interactive-bg-hover);color:var(--dsw-alias-label-primary)}',
      '.ogq-refresh:focus-visible{outline:2px solid var(--dsw-alias-state-business-primary);outline-offset:1px}',
      '.ogq-refresh:disabled{opacity:.55;cursor:default}',
      '.ogq-refresh-icon{flex:none}',
      '.ogq-spin{animation:ogq-spin 800ms linear infinite}',
      '@keyframes ogq-spin{to{transform:rotate(360deg)}}',
      '@keyframes ogq-tip-in{from{opacity:0}}',
      '@keyframes ogq-card-in{from{opacity:0;transform:translateY(4px)}}',
      '@media (prefers-reduced-motion:reduce){.ogq-tip,.ogq-card,.ogq-spin,.ogq-fill,.ogq-ring-fill{animation:none;transition:none}}',
      '.ogq-retry{align-self:flex-start}',
      // Settings page.
      '.ogq-set{display:flex;flex-direction:column;gap:18px;padding:4px 0;max-width:640px}',
      '.ogq-set-head{display:flex;flex-direction:column;gap:4px}',
      '.ogq-set-title{color:var(--dsw-alias-label-primary);font-size:15px;line-height:22px;font-weight:600;margin:0}',
      '.ogq-set-desc{color:var(--dsw-alias-label-tertiary);font-size:13px;line-height:20px;margin:0}',
      '.ogq-set-row{display:flex;align-items:flex-start;gap:24px;justify-content:space-between}',
      '.ogq-set-row-stack{flex-direction:column;gap:8px;align-items:stretch}',
      '.ogq-set-row-stack .ogq-seg{flex:0 1 auto;flex-wrap:wrap;max-width:100%;align-self:flex-start}',
      '.ogq-set-text{display:flex;flex-direction:column;gap:2px;min-width:0}',
      '.ogq-set-label{color:var(--dsw-alias-label-primary);font-size:13px;line-height:20px}',
      '.ogq-set-hint{color:var(--dsw-alias-label-tertiary);font-size:12px;line-height:18px}',
      '.ogq-seg{display:inline-flex;gap:2px;padding:2px;border-radius:var(--dsw-radius-md);',
      'background:var(--dsw-alias-bg-layer-1);border:.5px solid var(--dsw-alias-border-l1);flex:none}',
      '.ogq-seg-btn{appearance:none;border:none;background:0 0;cursor:pointer;border-radius:var(--dsw-radius-sm);',
      'color:var(--dsw-alias-label-tertiary);font-size:12px;line-height:18px;padding:3px 10px;white-space:nowrap}',
      '.ogq-seg-btn:hover{background:var(--dsw-alias-interactive-bg-hover);color:var(--dsw-alias-label-secondary)}',
      '.ogq-seg-on,.ogq-seg-on:hover{background:var(--dsw-alias-interactive-bg-hover);color:var(--dsw-alias-label-primary)}',
      '.ogq-plist{display:flex;flex-direction:column;gap:6px;padding:10px 12px;border-radius:var(--dsw-radius-md);',
      'background:var(--dsw-alias-bg-layer-1);border:.5px solid var(--dsw-alias-border-l1)}',
      '.ogq-prow{display:flex;align-items:baseline;gap:8px;font-size:12px;line-height:18px}',
      '.ogq-pname{color:var(--dsw-alias-label-primary)}',
      '.ogq-pbadge{color:var(--dsw-alias-label-tertiary);font-size:11px}',
      '.ogq-pref{color:var(--dsw-alias-label-tertiary);margin-left:auto;font-family:ui-monospace,SFMono-Regular,Menlo,monospace}',
      '.ogq-note{color:var(--dsw-alias-label-tertiary);font-size:12px;line-height:18px;margin:0;',
      'padding-top:12px;border-top:.5px solid var(--dsw-alias-border-l1)}',
      '.ogq-code{font-family:ui-monospace,SFMono-Regular,Menlo,monospace;color:var(--dsw-alias-label-secondary)}',
    ].join('')

    /* -------------------------------------------------------------- controls */

    function Segmented({ value, options, onChange, label }) {
      return h('div', { className: 'ogq-seg', role: 'group', 'aria-label': label },
        options.map((option) => h('button', {
          key: option.value,
          type: 'button',
          className: `ogq-seg-btn${option.value === value ? ' ogq-seg-on' : ''}`,
          'aria-pressed': option.value === value,
          onClick: () => onChange(option.value),
        }, option.label)))
    }

    function Row({ label, hint, children, stack }) {
      return h('div', { className: `ogq-set-row${stack ? ' ogq-set-row-stack' : ''}` },
        h('div', { className: 'ogq-set-text' },
          h('span', { className: 'ogq-set-label' }, label),
          hint ? h('span', { className: 'ogq-set-hint' }, hint) : null),
        children)
    }

    function SettingsPage({ subject } = {}) {
      // DSH 0.4 renders plugins.bundle.settings for every bundle page; only
      // contribute to our own bundle. Tests mount the page without a subject.
      const applies = subject === undefined
        || Boolean(subject && subject.kind === 'bundle' && subject.pkg && subject.pkg.name === PACKAGE_NAME)
      const current = usePrefs()
      const [meta, setMeta] = React.useState(undefined)
      const [attempt, setAttempt] = React.useState(0)

      React.useEffect(() => {
        if (!applies) return undefined
        let alive = true
        const load = () => {
          readProviders().then((body) => { if (alive) setMeta(body === null ? null : body) })
        }
        const onWake = () => load()
        const onVisibility = () => { if (!document.hidden) load() }
        load()
        window.addEventListener('focus', onWake)
        document.addEventListener('visibilitychange', onVisibility)
        return () => {
          alive = false
          window.removeEventListener('focus', onWake)
          document.removeEventListener('visibilitychange', onVisibility)
        }
      }, [attempt, applies])

      if (!applies) return null
      const providers = meta && Array.isArray(meta.providers) ? meta.providers : []
      const supported = providers.filter((provider) => isSupportedKind(provider.kind))
      const selection = meta && meta.current ? meta.current : null
      const supportedKinds = [...new Set(supported.map((provider) => provider.kind))]
      const inlineRows = (meta === undefined || meta === null ? [] : supportedKinds).map((kind) => {
        const options = metricOptionsForKind(kind)
        if (options.length === 0) return null
        const saved = effectiveInline(current, kind)
        const value = options.some((option) => option.value === saved) ? saved : options[0].value
        const isCredits = kind === KIND_VERCEL
        return h(Row, {
          key: kind,
          label: isCredits ? 'Vercel AI 行内显示' : 'OpenCode Go 行内显示',
          hint: isCredits
            ? '可显示 Token Pass 的 5 小时 / 每月已用百分比，或余额、累计已用、Token Pass 余额。各供应商分别记住选择，所选指标暂缺时自动回退。'
            : '可显示 5 小时 / 每周 / 每月额度百分比。与 Vercel AI 的选择互不覆盖。',
        }, h(Segmented, {
          label: isCredits ? 'Vercel AI 行内显示' : 'OpenCode Go 行内显示',
          value,
          options,
          onChange: (next) => setInlineForKind(kind, next),
        }))
      }).filter(Boolean)
      const retry = () => {
        setMeta(undefined)
        setAttempt((value) => value + 1)
      }

      let providerList
      if (meta === undefined) {
        providerList = h('div', { className: 'ogq-plist' },
          h('span', { className: 'ogq-prow ogq-pbadge' }, '读取供应商配置…'))
      } else if (meta === null) {
        providerList = h('div', { className: 'ogq-plist' },
          h('span', { className: 'ogq-prow ogq-pbadge' }, '读取供应商配置失败'),
          h('button', { type: 'button', className: 'ogq-seg-btn ogq-retry', onClick: retry }, '重试'))
      } else if (providers.length > 0) {
        providerList = h('div', { className: 'ogq-plist' }, providers.map((provider) => h('div', { key: provider.id, className: 'ogq-prow' },
          h('span', { className: 'ogq-pname' }, provider.displayName),
          h('span', { className: 'ogq-pbadge' }, KIND_LABELS[provider.kind] || '不支持用量查询'),
          h('span', { className: 'ogq-pref' }, provider.credentialRef))))
      } else {
        providerList = h('div', { className: 'ogq-plist' },
          h('span', { className: 'ogq-prow ogq-pbadge' }, '没有读到已配置的供应商'))
      }

      return h('div', { className: 'ogq-set' },
        h('div', { className: 'ogq-set-head' },
          h('h3', { className: 'ogq-set-title' }, 'AI 用量监控'),
          h('p', { className: 'ogq-set-desc' },
            '输入框下方统计行里的用量控件。按供应商显示真实的套餐额度、账户余额或密钥用量；下方列出当前已配置的供应商及识别口径。没有可用公共查询接口的其余官方供应商不会被伪造数据；供应商和凭据都从宿主配置自动读取。')),

        h(Row, {
          label: '跟随哪个供应商',
          stack: true,
          hint: selection && selection.provider
            ? `统计项优先跟随当前会话选中的模型；会话未选时回退默认：${selection.provider} / ${selection.model || '—'}`
            : '统计项优先跟随当前会话选中的模型；尚未读到默认模型',
        },
        h(Segmented, {
          label: '跟随哪个供应商',
          value: current.follow,
          options: [
            { value: 'current', label: '跟随当前会话' },
            ...supported.map((provider) => ({ value: provider.id, label: provider.displayName })),
          ],
          onChange: (value) => setPrefs({ follow: value }),
        })),

        providerList,

        h(Row, { label: '在统计行显示', hint: '关闭后这一项从统计行移除，重新打开即恢复。' },
          h(Segmented, {
            label: '在统计行显示',
            value: current.enabled ? 'on' : 'off',
            options: [{ value: 'on', label: '显示' }, { value: 'off', label: '隐藏' }],
            onChange: (value) => setPrefs({ enabled: value === 'on' }),
          })),

        ...inlineRows,

        h(Row, {
          label: '重置时间显示',
          stack: true,
          hint: '卡片中每个时间窗口的重置时间：可选具体时刻（重置于 21:01:22）或实时倒计时（还有 11:45:14 重置）；示例时间仅表示格式。',
        },
        h(Segmented, {
          label: '重置时间显示',
          value: current.resetDisplay === 'countdown' ? 'countdown' : 'absolute',
          options: [
            { value: 'absolute', label: '重置于 21:01:22' },
            { value: 'countdown', label: '还有 11:45:14 重置' },
          ],
          onChange: (value) => setPrefs({ resetDisplay: value }),
        })),

        h(Row, { label: '刷新间隔', hint: '宿主侧另有 30 秒缓存，频繁刷新不会真的频繁请求上游。' },
            h(Segmented, {
              label: '刷新间隔',
              value: String(current.refreshMs),
            options: [
              { value: '30000', label: '30 秒' },
              { value: '60000', label: '1 分钟' },
              { value: '300000', label: '5 分钟' },
            ],
            onChange: (value) => setPrefs({ refreshMs: Number(value) }),
          })),

        h('p', { className: 'ogq-note' },
          'API Key 不在这里设置：宿主按该供应商自己的 ',
          h('span', { className: 'ogq-code' }, 'apiKeyEnv'),
          ' 去 DSH 凭据里取（上表右列就是它会用的名字），密钥不会进入浏览器。OpenCode Go 还会回退到 ',
          h('span', { className: 'ogq-code' }, 'OPENCODE_GO_API_KEY'),
          ' / ',
          h('span', { className: 'ogq-code' }, 'OPENCODE_API_KEY'),
          '；Vercel AI 还会在官方网关主机上回退到 ',
          h('span', { className: 'ogq-code' }, 'AI_GATEWAY_API_KEY'),
          ' / ',
          h('span', { className: 'ogq-code' }, 'VERCEL_OIDC_TOKEN'),
          '。DeepSeek、Moonshot、OpenRouter、Hugging Face、Xiaomi、MiniMax、Z.AI 的余额/套餐接口同样只在其官方主机上使用对应环境键回退。这些厂商级回退只用于官方主机；自定义镜像只使用自己的 ',
          h('span', { className: 'ogq-code' }, 'apiKeyEnv'),
          ' 或路由常规键。要换 key 就去 DSH 的凭据/模型设置；要加新供应商，改 profile 的 ',
          h('span', { className: 'ogq-code' }, 'cordis.patch.yml'),
          '。'))
    }

    /* --------------------------------------------------------- visual parts */

    const RING_RADIUS = 5.5
    const RING_CIRCUMFERENCE = 2 * Math.PI * RING_RADIUS

    /** The 14px progress ring beside the trigger label, matching the native context meter. */
    function ProgressRing({ percent }) {
      const clamped = typeof percent === 'number' && Number.isFinite(percent)
        ? Math.max(0, Math.min(100, percent))
        : 0
      return h('svg', {
        className: 'ogq-ring',
        viewBox: '0 0 14 14',
        width: 14,
        height: 14,
        'aria-hidden': true,
      },
      h('circle', { className: 'ogq-ring-track', cx: 7, cy: 7, r: RING_RADIUS }),
      clamped > 0 ? h('circle', {
        className: 'ogq-ring-fill',
        cx: 7,
        cy: 7,
        r: RING_RADIUS,
        strokeDasharray: `${RING_CIRCUMFERENCE * clamped / 100} ${RING_CIRCUMFERENCE}`,
        transform: 'rotate(-90 7 7)',
      }) : null)
    }

    function SparkGlyph() {
      return h('svg', { viewBox: '0 0 16 16', width: 13, height: 13, fill: 'none', 'aria-hidden': true },
        h('path', {
          d: 'M3.5 12.5V9.25M6.67 12.5V5.75M9.83 12.5V7.5M13 12.5V3.5',
          stroke: 'currentColor',
          strokeWidth: 1.7,
          strokeLinecap: 'round',
        }))
    }

    function RefreshGlyph({ spinning }) {
      return h('svg', {
        className: `ogq-refresh-icon${spinning ? ' ogq-spin' : ''}`.trim(),
        viewBox: '0 0 24 24',
        width: 11,
        height: 11,
        fill: 'none',
        'aria-hidden': true,
      },
      h('path', {
        d: 'M20 12a8 8 0 1 1-2.34-5.66L20 8M20 3v5h-5',
        stroke: 'currentColor',
        strokeWidth: 1.8,
        strokeLinecap: 'round',
        strokeLinejoin: 'round',
      }))
    }

    /** One compact metric row: label and reset on the top line, value right, slim track beneath. */
    function UsageMeter({ row, resetDisplay, nowMs }) {
      const clamped = typeof row.percent === 'number' && Number.isFinite(row.percent)
        ? Math.max(0, Math.min(100, row.percent))
        : 0
      const tone = toneTextClass(row.tone)
      const resetText = row.resetsAt ? formatReset(row.resetsAt, resetDisplay, nowMs) : ''
      return h('div', { className: `ogq-metric${tone ? ` ${tone}` : ''}` },
        h('div', { className: 'ogq-metric-head' },
          h('span', { className: 'ogq-metric-label' }, row.label),
          resetText ? h('span', { className: 'ogq-reset' }, resetText) : null,
          h('span', { className: 'ogq-metric-value' }, row.display)),
        h('div', { className: 'ogq-track', 'aria-hidden': true },
          clamped > 0 ? h('div', { className: 'ogq-fill', style: { width: `${clamped}%` } }) : null))
    }

    /* ----------------------------------------------------------- quota pill */

    function QuotaControl({ useProjection }) {
      const current = usePrefs()
      // Standard session-scoped slot prop: reactive on model/selection changes.
      const modelProjection = useProjection('modelSelection')
      const liveSelection = sessionSelectionOf(modelProjection)
      const liveProvider = liveSelection ? liveSelection.provider : undefined
      const [state, setState] = React.useState({ status: 'loading' })
      const [hover, setHover] = React.useState(false)
      const [open, setOpen] = React.useState(false)
      const [busy, setBusy] = React.useState(false)
      const [tick, setTick] = React.useState(0)
      const [scheduleTick, setScheduleTick] = React.useState(0)
      const [nowMs, setNowMs] = React.useState(() => Date.now())
      const forceRef = React.useRef(false)
      const boundaryRef = React.useRef(false)
      const rootRef = React.useRef(null)
      const lastGoodRef = React.useRef(null)
      const resetDisplay = current.resetDisplay === 'countdown' ? 'countdown' : 'absolute'

      // Countdown mode ticks once a second; absolute mode adds no timer.
      React.useEffect(() => {
        if (resetDisplay !== 'countdown') return undefined
        setNowMs(Date.now())
        const ticker = window.setInterval(() => setNowMs(Date.now()), 1000)
        return () => window.clearInterval(ticker)
      }, [resetDisplay])

      React.useEffect(() => {
        let alive = true
        let generation = 0
        const force = forceRef.current
        const bypassCache = boundaryRef.current
        forceRef.current = false
        boundaryRef.current = false
        const load = (forceNow, bypass = false) => {
          const run = ++generation
          // Only an explicit refresh dims the control; passive revalidation stays quiet.
          if (forceNow === true) setBusy(true)
          snapshot(current, forceNow === true || bypass === true, liveProvider)
            .then((next) => {
              if (!alive || run !== generation) return
              if (next.mode === 'ready' && next.usage && next.usage.ok === true) {
                lastGoodRef.current = next
                setState({ status: 'ready', ...next, staleError: null })
                return
              }
              // A failed revalidation for the same provider keeps the last good numbers
              // visible and explains the failure, instead of downgrading a paid balance to a dash.
              const last = lastGoodRef.current
              const targetId = next.entry && next.entry.id ? next.entry.id : null
              const sameAsLast = Boolean(last && last.entry && next.mode === 'ready' && (
                (targetId !== null && last.entry.id === targetId)
                || (targetId === null && current.follow === 'current' && (!liveProvider || liveProvider === last.entry.id))
              ))
              if (sameAsLast) {
                const message = (next.usage && next.usage.message) || `${last.entry.displayName || FALLBACK_LABEL} 用量刷新失败`
                setState({ status: 'ready', ...last, staleError: message })
              } else {
                setState({ status: 'ready', ...next, staleError: null })
              }
            })
            .catch((error) => {
              if (!alive || run !== generation) return
              const message = String((error && error.message) || error)
              const last = lastGoodRef.current
              const sameAsLast = Boolean(last && last.entry && (
                current.follow === last.entry.id
                || (current.follow === 'current' && (!liveProvider || liveProvider === last.entry.id))
              ))
              if (sameAsLast) setState({ status: 'ready', ...last, staleError: message })
              else setState({ status: 'error', message })
            })
            .finally(() => { if (alive && run === generation) setBusy(false) })
        }
        load(force, bypassCache)
        const onWake = () => load(false)
        const onVisibility = () => { if (!document.hidden) load(false) }
        const timer = window.setInterval(() => load(false), Math.max(15_000, current.refreshMs || DEFAULTS.refreshMs))
        window.addEventListener('focus', onWake)
        window.addEventListener('online', onWake)
        document.addEventListener('visibilitychange', onVisibility)
        return () => {
          alive = false
          window.clearInterval(timer)
          window.removeEventListener('focus', onWake)
          window.removeEventListener('online', onWake)
          document.removeEventListener('visibilitychange', onVisibility)
        }
      }, [current.refreshMs, current.follow, liveProvider, tick])

      // Refresh exactly when a window rolls over. The Host cache is bypassed so
      // a cached pre-reset payload cannot keep showing the old percentage.
      React.useEffect(() => {
        if (state.status !== 'ready' || !state.usage) return undefined
        const now = Date.now()
        const future = resetTimesOf(state.usage).filter((ms) => ms > now)
        if (future.length === 0) return undefined
        const nextAt = future[0]
        const MAX_WAIT_MS = 2_000_000_000
        const wait = Math.min(Math.max(0, nextAt - now) + 1000, MAX_WAIT_MS)
        const timer = window.setTimeout(() => {
          if (Date.now() + 500 < nextAt) {
            // Very long timers are re-armed in chunks without touching the network.
            setScheduleTick((value) => value + 1)
            return
          }
          boundaryRef.current = true
          setTick((value) => value + 1)
        }, wait)
        return () => window.clearTimeout(timer)
      }, [state.status, state.usage, scheduleTick])

      React.useEffect(() => {
        if (!open) return undefined
        const onPointerDown = (event) => {
          const root = rootRef.current
          if (root !== null && !root.contains(event.target)) setOpen(false)
        }
        const onKeyDown = (event) => {
          if (event.key === 'Escape') setOpen(false)
        }
        document.addEventListener('pointerdown', onPointerDown)
        document.addEventListener('keydown', onKeyDown)
        return () => {
          document.removeEventListener('pointerdown', onPointerDown)
          document.removeEventListener('keydown', onKeyDown)
        }
      }, [open])

      const nudge = () => setTick((value) => value + 1)
      const forceRefresh = () => {
        forceRef.current = true
        setTick((value) => value + 1)
      }

      if (!current.enabled) return null
      if (state.status === 'loading') return null
      // Unsupported or unknown provider: stay out of the row entirely.
      if (state.mode === 'unsupported' || state.mode === 'unknown') return null

      const creditsMode = Boolean(
        (state.entry && state.entry.kind === KIND_VERCEL)
        || (state.usage && state.usage.kind === 'credits'),
      )
      const providerKind = state.entry && state.entry.kind ? state.entry.kind : null
      const periods = creditsMode ? [] : pickPeriods(state.usage)
      const periodRows = periods.map((period) => ({
        id: period.id,
        type: 'usage',
        label: period.label,
        shortLabel: period.label,
        display: formatPercentValue(period.percent),
        percent: period.percent,
        resetsAt: period.resetsAt,
        tone: toneForPercent(period.percent),
      }))
      const creditRows = creditsMode ? pickCreditRows(state.usage) : []
      const usageRows = creditsMode ? creditRows.filter((row) => row.type === 'usage') : periodRows
      const walletRows = creditsMode ? creditRows.filter((row) => row.type === 'money') : pickWalletRows(state.usage)
      const savedInline = effectiveInline(current, creditsMode ? KIND_VERCEL : (providerKind || KIND_OPENCODE))
      const inlineId = PERIODS.some((period) => period.id === savedInline) ? savedInline : DEFAULTS.inline
      let inline = null
      if (creditsMode) {
        // Prefer the saved metric when the API reports it. Usage metrics fall back in
        // session-window order; a missing optional money metric falls back to balance.
        inline = creditRows.find((row) => row.id === savedInline) || null
        if (inline === null) {
          const savedAmount = savedInline === 'balance' || savedInline === 'total_used' || savedInline === 'token_pass'
          const priority = savedAmount
            ? ['balance', 'total_used', 'token_pass', 'rolling', 'monthly']
            : ['rolling', 'monthly', 'balance', 'total_used', 'token_pass']
          for (const id of priority) {
            inline = creditRows.find((row) => row.id === id) || null
            if (inline !== null) break
          }
        }
      } else if (providerKind === KIND_OPENCODE) {
        inline = periodRows.find((row) => row.id === inlineId) || null
      }
      if (inline === null) {
        inline = periodRows[0] || walletRows.find((row) => row.primary) || walletRows[0] || null
      }
      const label = (state.entry && state.entry.displayName)
        || (state.usage && state.usage.providerName)
        || FALLBACK_LABEL
      const reason = state.status === 'error'
        ? state.message
        : (state.usage && state.usage.message) || `${label} 用量不可用`
      const problem = state.status === 'error' || Boolean(state.usage && state.usage.ok === false)
      const stale = typeof state.staleError === 'string' && state.staleError !== ''
      const inlineToneWrap = inline ? toneWrapClass(inline.tone) : ''
      const triggerTone = inlineToneWrap || (problem ? 'ogq-over' : '')
      // Hover is a one-line preview. The full breakdown lives behind click.
      const primaryWalletRows = walletRows.filter((row) => row.primary)
      const previewWalletRows = creditsMode
        ? walletRows
        : (primaryWalletRows.length > 0 ? primaryWalletRows : walletRows.slice(0, 1))
      const previewItems = usageRows.length > 0
        ? usageRows.map((row) => `${row.shortLabel || row.label} ${row.display}`)
        : previewWalletRows.map((row) => `${row.label} ${row.display}`)
      const unavailable = problem || previewItems.length === 0
      const hasPass = creditsMode && creditRows.some((row) => row.id === 'rolling' || row.id === 'monthly' || row.id === 'token_pass')
      let chip = null
      if (creditsMode) chip = hasPass ? 'Token Pass' : 'AI Gateway'
      else if (state.usage && typeof state.usage.product === 'string' && state.usage.product !== '') chip = state.usage.product
      else if (state.usage && (state.usage.kind === 'quota' || state.usage.kind === 'wallet')) {
        chip = KIND_LABELS[providerKind] || (state.usage.kind === 'wallet' ? '账户余额' : '套餐额度')
      } else if (providerKind && KIND_LABELS[providerKind]) chip = KIND_LABELS[providerKind]
      const accessibleValue = inline ? inline.display : '不可用'

      const trigger = h('button', {
        type: 'button',
        className: `ogq-pill ${triggerTone}${busy ? ' ogq-busy' : ''}`.trim(),
        'aria-label': `${label} 用量 ${accessibleValue}，点击查看详情`,
        'aria-haspopup': 'dialog',
        'aria-expanded': open,
        'aria-busy': busy,
        'aria-describedby': hover && !open ? TIP_ID : undefined,
        'data-state': problem ? 'error' : (stale ? 'stale' : undefined),
        'data-composer-stat': STAT_ID,
        onClick: () => setOpen((value) => !value),
        onContextMenu: (event) => {
          // Right-click asks the Host for a fresh upstream read, bypassing its cache.
          event.preventDefault()
          forceRefresh()
        },
        // Re-read provider discovery on hover/focus too, so a provider switch is picked up without waiting for the timer.
        onMouseEnter: () => { setHover(true); nudge() },
        onMouseLeave: () => setHover(false),
        onFocus: () => { setHover(true); nudge() },
        onBlur: () => setHover(false),
      },
      problem || stale
        ? h('span', { className: `ogq-status-dot${stale ? ' ogq-status-warn' : ''}`.trim(), 'aria-hidden': true })
        : null,
      inline && typeof inline.percent === 'number' && Number.isFinite(inline.percent)
        ? h(ProgressRing, { percent: inline.percent })
        : null,
      h('span', { className: 'ogq-name' }, label),
      h('span', { className: 'ogq-value' }, inline ? inline.display : '—'))

      const tip = hover && !open
        ? (unavailable || stale
          ? h('div', { id: TIP_ID, className: 'ogq-tip ogq-tip-msg', role: 'tooltip' },
            h('span', { className: 'ogq-tip-alert', 'aria-hidden': true }),
            h('span', null, stale ? state.staleError : reason))
          : h('div', { id: TIP_ID, className: 'ogq-tip', role: 'tooltip' }, previewItems.join(' · ')))
        : null

      let body
      if (unavailable) {
        body = h('div', { className: 'ogq-error', role: problem ? 'alert' : undefined },
          h('span', { className: 'ogq-error-mark', 'aria-hidden': true }, '!'),
          h('span', { className: 'ogq-error-text' }, reason))
      } else {
        const content = []
        if (stale) {
          content.push(h('div', { key: 'stale', className: 'ogq-notice', role: 'status' },
            h('span', { className: 'ogq-notice-dot', 'aria-hidden': true }),
            h('span', { className: 'ogq-notice-text' }, `刷新失败，显示上次数据：${state.staleError}`)))
        }
        if (usageRows.length > 0) {
          content.push(h('div', { key: 'metrics', className: 'ogq-metrics' },
            usageRows.map((row) => h(UsageMeter, { key: row.id, row, resetDisplay, nowMs }))))
        }
        if (walletRows.length > 0) {
          content.push(h('dl', { key: 'wallet', className: 'ogq-wallet' },
            walletRows.map((row) => h('div', { key: row.id, className: 'ogq-wallet-item' },
              h('dt', null, row.label),
              h('dd', null, row.display)))))
        }
        body = content
      }
      const bodyNodes = Array.isArray(body) ? body : [body]
      const panel = open
        ? h('div', { className: 'ogq-card', role: 'dialog', 'aria-label': `${label} 用量`, 'aria-busy': busy },
          h('div', { className: 'ogq-card-head' },
            h('span', { className: 'ogq-glyph', 'aria-hidden': true }, h(SparkGlyph, null)),
            h('div', { className: 'ogq-card-titles' },
              h('span', { className: 'ogq-card-title' }, label),
              chip ? h('span', { className: 'ogq-chip' }, chip) : null)),
          ...bodyNodes,
          h('div', { className: 'ogq-card-foot' },
            h('span', { className: 'ogq-updated' }, formatUpdatedAt(state.usage && state.usage.fetchedAt)),
            h('button', {
              type: 'button',
              className: 'ogq-refresh',
              disabled: busy,
              'aria-label': `立即刷新 ${label} 用量`,
              onClick: forceRefresh,
            }, h(RefreshGlyph, { spinning: busy }), h('span', null, busy ? '刷新中…' : '刷新'))))
        : null

      return h('span', { className: 'ogq-root', ref: rootRef }, trigger, tip, panel)
    }

    /* ---------------------------------------------------------------- plugin */

    return {
      inject: ['slots'],
      apply(ctx) {
        ctx.effect(() => {
          const tag = document.createElement('style')
          tag.dataset.aiUsageMonitor = 'true'
          tag.textContent = CSS
          document.head.appendChild(tag)
          return () => {
            tag.remove()
          }
        }, 'ai-usage-monitor styles')

        ctx.slots.inject('conversation.composer.dock', () => ctx.slots.register({
          name: 'conversation.composer.dock',
          id: STAT_ID,
          order: 100,
        }, QuotaControl))

        // DSH 0.4 renders bundle-scoped settings on the plugin's own Settings tab.
        ctx.slots.inject('plugins.bundle.settings', () => ctx.slots.register({
          name: 'plugins.bundle.settings',
          id: STAT_ID,
          order: 20,
          label: 'AI 用量',
        }, SettingsPage))
      },
    }
  },
})
