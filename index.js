/**
 * Host half of @local/opencode-go-quota.
 *
 * Nothing here is hardcoded to one project's key: the provider list is read
 * from the live profile config (`settings.describe()` — any entry whose value
 * carries a `providers` object, e.g. `llm-pi-ai`), the label comes from the
 * registered route (`llm.listProviders()`), and the credential ref comes from
 * that provider's own `apiKeyEnv` (falling back to the route's documented
 * keys). Supported dialects:
 *
 *   - OpenCode Go: percentage windows (rolling/weekly/monthly);
 *   - Vercel AI Gateway: credits, lifetime spend and optional Token Pass windows;
 *   - DeepSeek, Moonshot AI/.cn, OpenRouter, Hugging Face, Xiaomi MiMo:
 *     account/key balances or key-scoped spend from their official endpoints;
 *   - Xiaomi Token Plan CN, MiniMax M Plan, Z.AI Coding Plan: subscription quotas.
 *
 * Other providers on the installed pi-ai catalog are left unsupported rather
 * than fabricated. See README for the complete official-list audit.
 *
 *   GET /api/opencode-go-quota/providers
 *     -> { ok, current: { provider, model }, providers: [{ id, displayName,
 *          kind, credentialRef, models }] }
 *   GET /api/opencode-go-quota/usage[?provider=<id>&refresh=1]
 *     -> { ok: true, kind: 'quota', periods: [...], fetchedAt }
 *      | { ok: true, kind: 'credits', credits: { balance, totalUsed, currency,
 *          tokenPass }, fetchedAt }
 *        tokenPass: { remaining, resetsAt, granted?, monthlyUsed?,
 *          monthlyPercent?, window?: { used, limit, percent, startedAt,
 *          resetsAt } }
 *      | { ok: true, kind: 'wallet', product, wallet: { items: [{ id, label,
 *          amount, currency, primary? }] }, fetchedAt }
 *      | { ok: true, kind: 'quota', product?, periods: [{ id, label?, percent,
 *          resetsAt? }], fetchedAt }
 *      | { ok: false, error, message }
 *
 * opencode.ai sends no CORS headers, so the browser never talks to it directly.
 */

const DEFAULT_USAGE_URL = 'https://opencode.ai/inference/go/v1/usage'
const DEFAULT_VERCEL_CREDITS_URL = 'https://ai-gateway.vercel.sh/v1/credits'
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
const KIND_UNSUPPORTED = 'unsupported'
const PERIOD_IDS = ['rolling', 'weekly', 'monthly']
const CACHE_MS = 30_000
const TIMEOUT_MS = 8_000

export const name = 'opencode-go-quota'
export const inject = ['credentials', 'webServer', 'settings', 'agentDefaultModel']

const usageCache = new Map()
/** provider id -> in-flight upstream promise, so concurrent refreshes share one call. */
const inflight = new Map()

/** `opencode-go` -> `OPENCODE_GO_API_KEY`, the harness' documented convention. */
function conventionalRef(id) {
  return `${String(id).toUpperCase().replace(/[^A-Z0-9]+/g, '_')}_API_KEY`
}

function prettify(id) {
  return String(id)
    .split(/[-_\s]+/)
    .filter(Boolean)
    .map((word) => (word.toLowerCase() === 'ai' ? 'AI' : word.charAt(0).toUpperCase() + word.slice(1)))
    .join(' ')
}

/** Known product spellings; anything else falls back to the route name or id. */
const NAME_ALIASES = {
  'opencode-go': 'OpenCode Go',
  'opencode': 'OpenCode Zen',
  'vercelai': 'Vercel AI',
  'vercel-ai': 'Vercel AI',
  'vercel-ai-gateway': 'Vercel AI',
  'openai': 'OpenAI',
  'anthropic': 'Anthropic',
  'deepseek': 'DeepSeek',
  'moonshotai': 'Moonshot AI',
  'moonshotai-cn': 'Moonshot AI CN',
  'openrouter': 'OpenRouter',
  'huggingface': 'Hugging Face',
  'xiaomi': 'Xiaomi',
  'xiaomi-token-plan-cn': 'Xiaomi Token Plan CN',
  'minimax': 'MiniMax',
  'minimax-cn': 'MiniMax CN',
  'zai': 'Z.AI',
  'zai-coding-cn': 'Z.AI Coding CN',
}

/** Official env refs where the product id is not the env prefix (see pi-ai provider-data). */
const PREFERRED_CREDENTIAL_REFS = {
  'moonshotai': 'MOONSHOT_API_KEY',
  'moonshotai-cn': 'MOONSHOT_API_KEY',
  'huggingface': 'HF_TOKEN',
}

function displayNameOf(id, registered) {
  if (NAME_ALIASES[id] !== undefined) return NAME_ALIASES[id]
  const name = registered.find((provider) => provider.id === id)?.name
  if (typeof name === 'string' && name !== '' && name.toLowerCase() !== String(id).toLowerCase()) return name
  return prettify(id)
}

/** Usage dialect selected for each canonical pi-ai provider id (and the local vercelai alias). */
const KIND_BY_PROVIDER_ID = {
  'opencode-go': KIND_OPENCODE,
  'vercel-ai-gateway': KIND_VERCEL,
  'vercelai': KIND_VERCEL,
  'deepseek': KIND_DEEPSEEK,
  'moonshotai': KIND_MOONSHOT,
  'moonshotai-cn': KIND_MOONSHOT,
  'openrouter': KIND_OPENROUTER,
  'huggingface': KIND_HUGGINGFACE,
  'xiaomi': KIND_XIAOMI,
  'xiaomi-token-plan-cn': KIND_XIAOMI_TOKEN_PLAN,
  'minimax': KIND_MINIMAX_PLAN,
  'minimax-cn': KIND_MINIMAX_PLAN,
  'zai': KIND_ZAI_PLAN,
  'zai-coding-cn': KIND_ZAI_PLAN,
}

const KIND_BY_OFFICIAL_HOST = {
  'api.deepseek.com': KIND_DEEPSEEK,
  'api.moonshot.ai': KIND_MOONSHOT,
  'api.moonshot.cn': KIND_MOONSHOT,
  'openrouter.ai': KIND_OPENROUTER,
  'huggingface.co': KIND_HUGGINGFACE,
  'router.huggingface.co': KIND_HUGGINGFACE,
  'api.xiaomimimo.com': KIND_XIAOMI,
  'token-plan-cn.xiaomimimo.com': KIND_XIAOMI_TOKEN_PLAN,
  'api.minimax.io': KIND_MINIMAX_PLAN,
  'api.minimax.cn': KIND_MINIMAX_PLAN,
  'api.minimaxi.com': KIND_MINIMAX_PLAN,
  'api.z.ai': KIND_ZAI_PLAN,
  'open.bigmodel.cn': KIND_ZAI_PLAN,
}

const OFFICIAL_USAGE_HOSTS = {
  [KIND_DEEPSEEK]: ['api.deepseek.com'],
  [KIND_MOONSHOT]: ['api.moonshot.ai', 'api.moonshot.cn'],
  [KIND_OPENROUTER]: ['openrouter.ai'],
  [KIND_HUGGINGFACE]: ['huggingface.co'],
  [KIND_XIAOMI]: ['api.xiaomimimo.com'],
  [KIND_XIAOMI_TOKEN_PLAN]: ['token-plan-cn.xiaomimimo.com'],
  [KIND_MINIMAX_PLAN]: ['api.minimax.io', 'api.minimax.cn'],
  [KIND_ZAI_PLAN]: ['api.z.ai', 'open.bigmodel.cn'],
}

/** Which usage dialect a provider speaks. Unknown ids/endpoints stay unsupported. */
function hostnameOf(raw) {
  if (typeof raw !== 'string' || raw.trim() === '') return ''
  try {
    return new URL(raw.trim()).hostname.toLowerCase()
  } catch {
    return ''
  }
}

/** Whether a final usage URL belongs to the vendor that owns the route-wide fallback key. */
function isOfficialUsageHost(kind, raw) {
  const host = hostnameOf(raw)
  if (kind === KIND_OPENCODE) return host === 'opencode.ai' || host.endsWith('.opencode.ai')
  if (kind === KIND_VERCEL) {
    return host === 'ai-gateway.vercel.sh'
      || host.endsWith('.ai-gateway.vercel.sh')
      || host === 'gateway.ai.vercel.ai'
  }
  return Boolean(host) && (OFFICIAL_USAGE_HOSTS[kind] || []).includes(host)
}

function dialectOf(entry) {
  const id = String(entry.id).toLowerCase()
  const host = hostnameOf(entry.baseURL)
  const exact = KIND_BY_PROVIDER_ID[id]
  if (exact !== undefined) return exact
  // OpenCode Zen is pay-as-you-go and has no balance endpoint; don't misroute it to Go.
  if (id === 'opencode') {
    const path = typeof entry.baseURL === 'string' ? entry.baseURL : ''
    return host === 'opencode.ai' && /\/(?:inference|zen)\/go(?:\/|$)/.test(path) ? KIND_OPENCODE : KIND_UNSUPPORTED
  }
  const byHost = KIND_BY_OFFICIAL_HOST[host]
  if (byHost !== undefined) return byHost
  if (id.includes('opencode') || host === 'opencode.ai' || host.endsWith('.opencode.ai')) return KIND_OPENCODE
  if (
    id.includes('vercel')
    || host === 'ai-gateway.vercel.sh'
    || host.endsWith('.ai-gateway.vercel.sh')
    || host === 'gateway.ai.vercel.ai'
  ) return KIND_VERCEL
  return KIND_UNSUPPORTED
}

function usageUrlOf(entry) {
  const raw = typeof entry.baseURL === 'string' && entry.baseURL.trim() !== ''
    ? entry.baseURL.trim()
    : DEFAULT_USAGE_URL
  const base = raw.replace(/\/+$/, '')
  if (/\/usage$/.test(base)) return base
  if (/\/v1$/.test(base)) return `${base}/usage`
  if (/\/zen\/go$/.test(base)) return `${base}/v1/usage`
  if (/\/inference\/go$/.test(base)) return `${base}/v1/usage`
  if (/opencode\.ai$/i.test(base)) return `${base}/inference/go/v1/usage`
  return DEFAULT_USAGE_URL
}

function creditsUrlOf(entry) {
  const raw = typeof entry.baseURL === 'string' && entry.baseURL.trim() !== ''
    ? entry.baseURL.trim()
    : DEFAULT_VERCEL_CREDITS_URL
  const base = raw.replace(/\/+$/, '')
  if (/\/credits$/.test(base)) return base
  if (/\/v1$/.test(base)) return `${base}/credits`
  return `${base}/v1/credits`
}

function configuredBase(entry) {
  return typeof entry.baseURL === 'string' && entry.baseURL.trim() !== '' ? entry.baseURL.trim().replace(/\/+$/, '') : ''
}

function tryUrl(raw) {
  try {
    return new URL(raw)
  } catch {
    return null
  }
}

/** DeepSeek's documented balance endpoint lives at the site root, not under /v1. */
function deepSeekBalanceUrl(entry) {
  const raw = configuredBase(entry)
  const parsed = raw ? tryUrl(raw) : null
  if (raw === '' || (parsed && parsed.hostname === 'api.deepseek.com')) return 'https://api.deepseek.com/user/balance'
  if (/\/user\/balance$/.test(raw)) return raw
  if (/\/v1$/.test(raw)) return `${raw.slice(0, -3)}/user/balance`
  return `${raw}/user/balance`
}

function moonshotBalanceUrl(entry) {
  const raw = configuredBase(entry)
  const parsed = raw ? tryUrl(raw) : null
  const id = String(entry.id).toLowerCase()
  if (raw === '') return `${id.endsWith('-cn') ? 'https://api.moonshot.cn' : 'https://api.moonshot.ai'}/v1/users/me/balance`
  if (parsed && (parsed.hostname === 'api.moonshot.ai' || parsed.hostname === 'api.moonshot.cn')) {
    return `https://${parsed.hostname}/v1/users/me/balance`
  }
  if (/\/users\/me\/balance$/.test(raw)) return raw
  if (/\/v1$/.test(raw)) return `${raw}/users/me/balance`
  return `${raw}/v1/users/me/balance`
}

function openRouterKeyUrl(entry) {
  const raw = configuredBase(entry)
  const parsed = raw ? tryUrl(raw) : null
  if (raw === '' || (parsed && (parsed.hostname === 'openrouter.ai' || parsed.hostname.endsWith('.openrouter.ai')))) {
    return 'https://openrouter.ai/api/v1/key'
  }
  if (/\/key$/.test(raw)) return raw
  if (/\/v1$/.test(raw)) return `${raw}/key`
  return `${raw}/api/v1/key`
}

function huggingFaceCreditsUrl(entry) {
  const raw = configuredBase(entry)
  const parsed = raw ? tryUrl(raw) : null
  if (raw === '') return 'https://huggingface.co/api/settings/billing/credits'
  if (parsed && (parsed.hostname === 'huggingface.co' || parsed.hostname === 'router.huggingface.co')) {
    return 'https://huggingface.co/api/settings/billing/credits'
  }
  if (/\/credits$/.test(raw)) return raw
  return `${raw}/api/settings/billing/credits`
}

function xiaomiBalanceUrl(entry) {
  const raw = configuredBase(entry)
  const parsed = raw ? tryUrl(raw) : null
  if (raw === '' || (parsed && parsed.hostname === 'api.xiaomimimo.com')) return 'https://api.xiaomimimo.com/v1/platform/balance'
  if (/\/balance$/.test(raw)) return raw
  if (/\/v1$/.test(raw)) return `${raw}/platform/balance`
  return `${raw}/v1/platform/balance`
}

function xiaomiTokenPlanUrl(entry) {
  const raw = configuredBase(entry)
  const parsed = raw ? tryUrl(raw) : null
  if (raw === '' || (parsed && parsed.hostname === 'token-plan-cn.xiaomimimo.com')) {
    return 'https://token-plan-cn.xiaomimimo.com/v1/platform/token_plan'
  }
  if (/\/token_plan$/.test(raw)) return raw
  if (/\/v1$/.test(raw)) return `${raw}/platform/token_plan`
  return `${raw}/v1/platform/token_plan`
}

function minimaxPlanUrl(entry) {
  const raw = configuredBase(entry)
  const parsed = raw ? tryUrl(raw) : null
  const host = parsed ? parsed.hostname : ''
  const id = String(entry.id).toLowerCase()
  const official = host === '' || host === 'api.minimax.io' || host === 'api.minimax.cn' || host === 'api.minimaxi.com'
  if (official) {
    const china = id === 'minimax-cn' || host === 'api.minimax.cn' || host === 'api.minimaxi.com'
    // DSH's pi-ai default for minimax-cn is api.minimaxi.com; the M Plan usage
    // endpoint is documented on the same vendor's api.minimax.cn host.
    return `${china ? 'https://api.minimax.cn' : 'https://api.minimax.io'}/backend/account/token_plan/remains_percent`
  }
  if (/\/remains_percent$/.test(raw)) return raw
  return `${parsed.origin}/backend/account/token_plan/remains_percent`
}

function zaiQuotaUrl(entry) {
  const raw = configuredBase(entry)
  const parsed = raw ? tryUrl(raw) : null
  const host = parsed ? parsed.hostname : ''
  const id = String(entry.id).toLowerCase()
  let origin
  if (host === 'api.z.ai') origin = 'https://api.z.ai'
  else if (host === 'open.bigmodel.cn') origin = 'https://open.bigmodel.cn'
  else if (host !== '') origin = parsed.origin
  else origin = id === 'zai-coding-cn' ? 'https://open.bigmodel.cn' : 'https://api.z.ai'
  return `${origin}/api/monitor/usage/quota/limit`
}

/** Every provider declared anywhere in the live profile config. */
function collectProviderEntries(ctx) {
  let descriptors = []
  try {
    descriptors = ctx.settings.describe() || []
  } catch {
    descriptors = []
  }

  const byId = new Map()
  for (const descriptor of descriptors) {
    const value = descriptor && descriptor.value
    const providers = value && typeof value === 'object' ? value.providers : undefined
    if (!providers || typeof providers !== 'object') continue
    for (const [id, raw] of Object.entries(providers)) {
      const conf = raw && typeof raw === 'object' ? raw : {}
      byId.set(id, {
        id,
        ns: String(descriptor.ns),
        baseURL: typeof conf.baseURL === 'string' ? conf.baseURL : undefined,
        apiKeyEnv: typeof conf.apiKeyEnv === 'string' && conf.apiKeyEnv.trim() !== ''
          ? conf.apiKeyEnv.trim()
          : undefined,
        models: Array.isArray(conf.models)
          ? conf.models.map((model) => model && model.id).filter((modelId) => typeof modelId === 'string')
          : [],
      })
    }
  }

  // Registered routes carry the human-facing name; config alone does not.
  let registered = []
  try {
    registered = ctx.get('llm')?.listProviders?.() || []
  } catch {
    registered = []
  }

  return [...byId.values()].map((entry) => ({
    ...entry,
    displayName: displayNameOf(entry.id, registered),
    kind: dialectOf(entry),
    credentialRef: entry.apiKeyEnv || PREFERRED_CREDENTIAL_REFS[entry.id] || conventionalRef(entry.id),
  }))
}

function currentSelection(ctx) {
  try {
    const selection = ctx.agentDefaultModel.currentSelection()
    return {
      provider: selection && typeof selection.provider === 'string' ? selection.provider : undefined,
      model: selection && typeof selection.model === 'string' ? selection.model : undefined,
    }
  } catch {
    return {}
  }
}

/**
 * Route-local refs are always eligible: an explicit `apiKeyEnv`, then the
 * route's own `<ROUTE>_API_KEY`. Vendor-wide fallbacks are only eligible when
 * the final request goes to that vendor's official host, so naming a route or
 * pointing baseURL at a mirror cannot leak a global key to an arbitrary host.
 */
async function resolveKey(ctx, entry, url) {
  let vendorRefs = []
  if (entry.kind === KIND_OPENCODE) vendorRefs = ['OPENCODE_GO_API_KEY', 'OPENCODE_API_KEY']
  else if (entry.kind === KIND_VERCEL) vendorRefs = ['AI_GATEWAY_API_KEY', 'VERCEL_OIDC_TOKEN']
  else if (entry.kind === KIND_DEEPSEEK) vendorRefs = ['DEEPSEEK_API_KEY']
  else if (entry.kind === KIND_MOONSHOT) vendorRefs = ['MOONSHOT_API_KEY']
  else if (entry.kind === KIND_OPENROUTER) vendorRefs = ['OPENROUTER_API_KEY']
  else if (entry.kind === KIND_HUGGINGFACE) vendorRefs = ['HF_TOKEN']
  else if (entry.kind === KIND_XIAOMI) vendorRefs = ['XIAOMI_API_KEY']
  else if (entry.kind === KIND_XIAOMI_TOKEN_PLAN) vendorRefs = ['XIAOMI_TOKEN_PLAN_CN_API_KEY']
  else if (entry.kind === KIND_MINIMAX_PLAN) {
    const host = hostnameOf(url)
    const china = String(entry.id).toLowerCase() === 'minimax-cn' || host === 'api.minimax.cn' || host === 'api.minimaxi.com'
    vendorRefs = china ? ['MINIMAX_CN_API_KEY'] : ['MINIMAX_API_KEY']
  } else if (entry.kind === KIND_ZAI_PLAN) {
    vendorRefs = hostnameOf(url) === 'open.bigmodel.cn' ? ['ZAI_CODING_CN_API_KEY'] : ['ZAI_API_KEY']
  }
  const officialHost = isOfficialUsageHost(entry.kind, url)
  // Legacy OpenCode/Vercel mirrors keep accepting their conventional route key.
  // New adapters require an explicit apiKeyEnv off the official host, so a
  // provider-wide key can never be repurposed as a mirror credential by id alone.
  const keepConventional = officialHost || entry.kind === KIND_OPENCODE || entry.kind === KIND_VERCEL
  const routeRefs = [entry.apiKeyEnv]
  // Preferred product refs (MOONSHOT_API_KEY / HF_TOKEN) are vendor-wide names:
  // like vendorRefs, they are eligible only when the final URL is an official host.
  if (officialHost && PREFERRED_CREDENTIAL_REFS[entry.id] !== undefined) routeRefs.push(PREFERRED_CREDENTIAL_REFS[entry.id])
  if (keepConventional) routeRefs.push(conventionalRef(entry.id))
  const candidates = officialHost ? [...routeRefs, ...vendorRefs] : routeRefs
  const refs = [...new Set(candidates.filter((ref) => typeof ref === 'string' && ref !== ''))]
  for (const ref of refs) {
    try {
      const resolved = await ctx.credentials.resolve(ref)
      const value = resolved && typeof resolved.value === 'string' ? resolved.value.trim() : ''
      if (value !== '') return { ref, value }
    } catch {
      // Try the next candidate.
    }
  }
  return null
}

function toPercent(raw) {
  if (typeof raw === 'number') return Number.isFinite(raw) ? raw : null
  if (typeof raw !== 'string') return null
  const value = Number(raw.trim().replace('%', ''))
  return Number.isFinite(value) ? value : null
}

/** Parse an API decimal amount; Vercel returns USD as strings, mirrors may send numbers. */
function toAmount(raw) {
  if (typeof raw === 'number') return Number.isFinite(raw) ? raw : null
  if (typeof raw !== 'string' || raw.trim() === '') return null
  const value = Number(raw.trim())
  return Number.isFinite(value) ? value : null
}

function roundAmount(value) {
  return Math.round(value * 1e10) / 1e10
}

/** Percentage of a reported allowance/limit; null when the API did not give a usable bound. */
function percentOf(used, total) {
  if (typeof used !== 'number' || !Number.isFinite(used) || typeof total !== 'number' || !Number.isFinite(total) || total <= 0) {
    return null
  }
  return Math.max(0, Math.min(100, (used / total) * 100))
}

function toCredits(payload) {
  if (!payload || typeof payload !== 'object') return null
  const balance = toAmount(payload.balance)
  if (balance === null) return null
  const totalUsed = toAmount(payload.total_used)
  let tokenPass = null
  const rawPass = payload.token_pass
  if (rawPass && typeof rawPass === 'object') {
    const remaining = toAmount(rawPass.remaining)
    if (remaining !== null) {
      tokenPass = {
        remaining,
        resetsAt: typeof rawPass.resets_at === 'string' ? rawPass.resets_at : null,
      }
      // /v1/credits also reports the Token Pass allowance and its fixed 5-hour window
      // (granted, remaining, window.limit, window.used). Keep them normalized so the UI
      // can show the real percentages instead of only remaining credit.
      const granted = toAmount(rawPass.granted)
      if (granted !== null) {
        tokenPass.granted = granted
        if (granted > 0) {
          const monthlyUsed = Math.max(0, roundAmount(granted - remaining))
          const monthlyPercent = percentOf(monthlyUsed, granted)
          if (monthlyPercent !== null) {
            tokenPass.monthlyUsed = monthlyUsed
            tokenPass.monthlyPercent = monthlyPercent
          }
        }
      }
      const rawWindow = rawPass.window
      if (rawWindow && typeof rawWindow === 'object') {
        const used = toAmount(rawWindow.used)
        const limit = toAmount(rawWindow.limit)
        const percent = percentOf(used, limit)
        if (percent !== null) {
          tokenPass.window = {
            used,
            limit,
            percent,
            startedAt: typeof rawWindow.started_at === 'string' ? rawWindow.started_at : null,
            resetsAt: typeof rawWindow.resets_at === 'string' ? rawWindow.resets_at : null,
          }
        }
      }
    }
  }
  return { balance, totalUsed, currency: 'USD', tokenPass }
}

function toPeriods(payload) {
  if (!payload || typeof payload !== 'object') return []
  const usage = payload.usage && typeof payload.usage === 'object' ? payload.usage : payload
  const periods = []
  for (const id of PERIOD_IDS) {
    const raw = usage[id]
    if (!raw || typeof raw !== 'object') continue
    const percent = toPercent(raw.percent)
    if (percent === null) continue
    periods.push({
      id,
      percent: Math.max(0, Math.min(100, percent)),
      status: typeof raw.status === 'string' ? raw.status : null,
      resetsAt: typeof raw.resetsAt === 'string' ? raw.resetsAt : null,
    })
  }
  return periods
}

function invalidPayload(error, message) {
  return { ok: false, error, message }
}

function normalizeCurrency(raw) {
  return typeof raw === 'string' && raw.trim() !== '' ? raw.trim().toUpperCase() : null
}

function clampPercent(raw) {
  const percent = toPercent(raw)
  return percent === null ? null : Math.max(0, Math.min(100, percent))
}

/** Convert a Unix-millisecond reset timestamp from Moonshot/MiniMax/Z.AI APIs. */
function isoFromEpochMs(raw) {
  const value = typeof raw === 'number' ? raw : (typeof raw === 'string' && /^\d+$/.test(raw.trim()) ? Number(raw) : NaN)
  if (!Number.isFinite(value) || value <= 0) return null
  const date = new Date(value)
  return Number.isNaN(date.getTime()) ? null : date.toISOString()
}

/** Xiaomi Token Plan returns "YYYY-MM-DD HH:mm:ss" in UTC (no zone suffix). */
function isoFromUtcDateTime(raw) {
  if (typeof raw !== 'string' || raw.trim() === '') return null
  const text = raw.trim()
  const candidate = /^\d{4}-\d{2}-\d{2} \d{2}:\d{2}:\d{2}$/.test(text) ? `${text.replace(' ', 'T')}Z` : text
  const date = new Date(candidate)
  return Number.isNaN(date.getTime()) ? null : date.toISOString()
}

function parseDeepSeekBalance(payload, entry) {
  const infos = payload && typeof payload === 'object' && Array.isArray(payload.balance_infos) ? payload.balance_infos : []
  const valid = infos.filter((info) => info && typeof info === 'object' && normalizeCurrency(info.currency) !== null)
  const currencies = new Set(valid.map((info) => normalizeCurrency(info.currency)))
  const items = []
  valid.forEach((info, index) => {
    const currency = normalizeCurrency(info.currency)
    const prefix = currencies.size > 1 ? `${currency} ` : ''
    const total = toAmount(info.total_balance)
    const toppedUp = toAmount(info.topped_up_balance)
    const granted = toAmount(info.granted_balance)
    if (total !== null) items.push({ id: `${index}-total`, label: `${prefix}总余额`, amount: total, currency, primary: true })
    if (toppedUp !== null) items.push({ id: `${index}-topped-up`, label: `${prefix}充值余额`, amount: toppedUp, currency })
    if (granted !== null) items.push({ id: `${index}-granted`, label: `${prefix}赠送余额`, amount: granted, currency })
  })
  if (items.length === 0) {
    return invalidPayload('no-balance', `${entry.displayName} 接口未返回可识别的余额数据`)
  }
  return { ok: true, kind: 'wallet', product: '账户余额', wallet: { items } }
}

function parseMoonshotBalance(payload, entry, url) {
  if (!payload || typeof payload !== 'object') {
    return invalidPayload('no-balance', `${entry.displayName} 接口未返回可识别的余额数据`)
  }
  if (payload.status === false || (typeof payload.code === 'number' && payload.code !== 0)) {
    const code = payload.code !== undefined ? `（code ${payload.code}）` : ''
    return invalidPayload('upstream-error', `${entry.displayName} 接口返回错误${code}`)
  }
  const data = payload.data && typeof payload.data === 'object' ? payload.data : null
  if (data === null) {
    return invalidPayload('no-balance', `${entry.displayName} 接口未返回可识别的余额数据`)
  }
  const host = hostnameOf(url)
  const currency = host === 'api.moonshot.ai'
    ? 'USD'
    : (host === 'api.moonshot.cn' || String(entry.id).toLowerCase().endsWith('-cn') ? 'CNY' : 'USD')
  const items = []
  const available = toAmount(data.available_balance)
  const voucher = toAmount(data.voucher_balance)
  const cash = toAmount(data.cash_balance)
  if (available !== null) items.push({ id: 'available', label: '可用余额', amount: available, currency, primary: true })
  if (voucher !== null) items.push({ id: 'voucher', label: '代金券余额', amount: voucher, currency })
  if (cash !== null) items.push({ id: 'cash', label: '现金余额', amount: cash, currency })
  if (items.length === 0) {
    return invalidPayload('no-balance', `${entry.displayName} 接口未返回可识别的余额数据`)
  }
  return { ok: true, kind: 'wallet', product: '账户余额', wallet: { items } }
}

function parseOpenRouterKey(payload, entry) {
  const data = payload && typeof payload === 'object' && payload.data && typeof payload.data === 'object' ? payload.data : null
  if (data === null) {
    return invalidPayload('no-balance', `${entry.displayName} 接口未返回可识别的密钥用量数据`)
  }
  const limit = toAmount(data.limit)
  const remaining = toAmount(data.limit_remaining)
  const usage = toAmount(data.usage)
  const monthly = toAmount(data.usage_monthly !== undefined ? data.usage_monthly : data.monthly_usage)
  const daily = toAmount(data.usage_daily !== undefined ? data.usage_daily : data.daily_usage)
  const items = []
  if (limit !== null) {
    if (remaining !== null) items.push({ id: 'remaining', label: '密钥剩余', amount: remaining, currency: 'USD', primary: true })
    items.push({ id: 'limit', label: '密钥限额', amount: limit, currency: 'USD' })
    if (usage !== null) items.push({ id: 'usage', label: '累计已用', amount: usage, currency: 'USD' })
  } else {
    if (usage !== null) items.push({ id: 'usage', label: '累计已用', amount: usage, currency: 'USD', primary: true })
    if (monthly !== null) items.push({ id: 'monthly', label: '本月已用', amount: monthly, currency: 'USD' })
    if (daily !== null) items.push({ id: 'daily', label: '今日已用', amount: daily, currency: 'USD' })
  }
  if (items.length === 0) {
    return invalidPayload('no-balance', `${entry.displayName} 接口未返回可识别的密钥用量数据`)
  }
  return { ok: true, kind: 'wallet', product: '密钥用量', wallet: { items } }
}

function parseHuggingFaceCredits(payload, entry) {
  if (!payload || typeof payload !== 'object') {
    return invalidPayload('no-balance', `${entry.displayName} 接口未返回可识别的 Credits 余额`)
  }
  const total = toAmount(payload.balanceUsd)
  if (total === null) {
    return invalidPayload('no-balance', `${entry.displayName} 接口未返回可识别的 Credits 余额`)
  }
  const items = [{ id: 'balance', label: 'Credits 余额', amount: total, currency: 'USD', primary: true }]
  const labels = { included: '包含额度', purchased: '已购额度', granted: '赠送额度' }
  const balances = Array.isArray(payload.balances) ? payload.balances : []
  balances.forEach((balance, index) => {
    if (!balance || typeof balance !== 'object') return
    const amount = toAmount(balance.balanceUsd)
    if (amount === null) return
    const fallback = typeof balance.name === 'string' && balance.name.trim() !== '' ? balance.name.trim() : '其他额度'
    const label = labels[balance.type] || fallback
    items.push({ id: `balance-${index}`, label, amount, currency: 'USD' })
  })
  return { ok: true, kind: 'wallet', product: 'Credits 余额', wallet: { items } }
}

function parseXiaomiBalance(payload, entry) {
  const infos = payload && typeof payload === 'object' && Array.isArray(payload.balance_infos) ? payload.balance_infos : []
  const valid = infos.filter((info) => info && typeof info === 'object' && normalizeCurrency(info.currency) !== null)
  const currencies = new Set(valid.map((info) => normalizeCurrency(info.currency)))
  const items = []
  valid.forEach((info, index) => {
    const currency = normalizeCurrency(info.currency)
    const prefix = currencies.size > 1 ? `${currency} ` : ''
    const total = toAmount(info.total_available)
    const cash = toAmount(info.cash_balance)
    const gift = toAmount(info.gift_balance)
    const frozen = toAmount(info.frozen_balance)
    const credit = toAmount(info.credit_available)
    if (total !== null) {
      // The documented `is_available` predicate is (total_available - frozen_balance) > 0,
      // so show that spendable amount as the primary value and keep frozen as a row.
      const spendable = frozen === null ? total : roundAmount(total - frozen)
      items.push({ id: `${index}-available`, label: `${prefix}可用余额`, amount: spendable, currency, primary: true })
    }
    if (cash !== null) items.push({ id: `${index}-cash`, label: `${prefix}现金余额`, amount: cash, currency })
    if (gift !== null) items.push({ id: `${index}-gift`, label: `${prefix}赠金余额`, amount: gift, currency })
    if (frozen !== null && frozen !== 0) items.push({ id: `${index}-frozen`, label: `${prefix}冻结金额`, amount: frozen, currency })
    if (credit !== null && credit !== 0) items.push({ id: `${index}-credit`, label: `${prefix}可用授信`, amount: credit, currency })
  })
  if (items.length === 0) {
    return invalidPayload('no-balance', `${entry.displayName} 接口未返回可识别的余额数据`)
  }
  return { ok: true, kind: 'wallet', product: '账户余额', wallet: { items } }
}

function parseXiaomiTokenPlan(payload, entry) {
  const quota = payload && typeof payload === 'object' && payload.quota && typeof payload.quota === 'object' ? payload.quota : null
  if (quota === null) {
    return invalidPayload('no-quota', `${entry.displayName} 接口未返回可识别的套餐余量`)
  }
  const total = toAmount(quota.total_credits)
  const used = toAmount(quota.used_credits)
  const remaining = toAmount(quota.remaining_credits)
  let percent = percentOf(used, total)
  if (percent === null && total !== null && remaining !== null) percent = percentOf(Math.max(0, total - remaining), total)
  if (percent === null) {
    return invalidPayload('no-quota', `${entry.displayName} 接口未返回可识别的套餐余量`)
  }
  const period = payload.period && typeof payload.period === 'object' ? payload.period : {}
  const periods = [{
    id: 'credits',
    label: 'Token Plan',
    percent,
    resetsAt: isoFromUtcDateTime(period.end_at),
  }]
  return { ok: true, kind: 'quota', product: 'Token Plan', periods }
}

function parseMiniMaxPlan(payload, entry) {
  if (!payload || typeof payload !== 'object') {
    return invalidPayload('no-quota', `${entry.displayName} 接口未返回可识别的套餐额度`)
  }
  const base = payload.base_resp
  if (base && typeof base === 'object' && base.status_code !== undefined && base.status_code !== null && base.status_code !== '') {
    const code = Number(base.status_code)
    if (Number.isFinite(code) && code !== 0) {
      const detail = typeof base.status_msg === 'string' && base.status_msg !== '' ? base.status_msg : `code ${base.status_code}`
      return invalidPayload('upstream-error', `${entry.displayName} 套餐接口返回错误：${detail}`)
    }
  }
  const remains = Array.isArray(payload.model_remains) ? payload.model_remains : []
  const general = remains.find((item) => item && typeof item === 'object' && item.model_name === 'general')
    || (remains.length === 1 && remains[0] && typeof remains[0] === 'object' ? remains[0] : null)
  if (general === null) {
    return invalidPayload('no-quota', `${entry.displayName} 接口未返回可识别的套餐额度（需要 M Plan 订阅 Key）`)
  }
  const periods = []
  const intervalStatus = Number(general.current_interval_status)
  const weeklyStatus = Number(general.current_weekly_status)
  const intervalPercent = intervalStatus === 2 ? 100 : clampPercent(general.current_interval_used_percent)
  if (intervalStatus !== 3 && intervalPercent !== null) {
    periods.push({ id: 'interval', label: '5 小时', percent: intervalPercent, resetsAt: isoFromEpochMs(general.end_time) })
  }
  const weeklyPercent = weeklyStatus === 2 ? 100 : clampPercent(general.current_weekly_used_percent)
  if (weeklyStatus !== 3 && weeklyPercent !== null) {
    periods.push({ id: 'weekly', label: '每周', percent: weeklyPercent, resetsAt: isoFromEpochMs(general.weekly_end_time) })
  }
  if (periods.length === 0) {
    return invalidPayload('no-quota', `${entry.displayName} 接口未返回可识别的套餐额度（需要 M Plan 订阅 Key）`)
  }
  return { ok: true, kind: 'quota', product: 'M Plan', periods }
}

function zaiWindowLabel(raw) {
  const number = typeof raw.number === 'number' && Number.isFinite(raw.number) && raw.number > 0 ? raw.number : null
  if (raw.unit === 3) return number === null ? '小时额度' : `${number} 小时`
  if (raw.unit === 6) return number === 1 || number === 7 || number === null ? '每周' : `每 ${number} 周`
  return raw.type === 'TOKENS_LIMIT' ? '5 小时' : '套餐额度'
}

function parseZaiPlan(payload, entry) {
  if (!payload || typeof payload !== 'object') {
    return invalidPayload('no-quota', `${entry.displayName} 接口未返回可识别的 Coding Plan 额度`)
  }
  if (payload.success === false || (typeof payload.code === 'number' && payload.code !== 200 && payload.code !== 0)) {
    const detail = typeof payload.msg === 'string' && payload.msg !== '' ? payload.msg : `code ${payload.code}`
    return invalidPayload('upstream-error', `${entry.displayName} 套餐接口返回错误：${detail}`)
  }
  const limits = payload.data && typeof payload.data === 'object' && Array.isArray(payload.data.limits) ? payload.data.limits : []
  const periods = []
  limits.forEach((raw) => {
    if (!raw || typeof raw !== 'object') return
    // TIME_LIMIT is a monthly MCP tool-call counter, not a model token/credit window.
    if (raw.type !== 'TOKENS_LIMIT' && raw.type !== 'CREDIT_LIMIT') return
    const percent = clampPercent(raw.percentage)
    if (percent === null) return
    periods.push({
      id: `limit-${periods.length}`,
      label: zaiWindowLabel(raw),
      percent,
      resetsAt: isoFromEpochMs(raw.nextResetTime),
    })
  })
  if (periods.length === 0) {
    return invalidPayload('no-quota', `${entry.displayName} 接口仅支持个人 Coding Plan 的套餐配额（需要专属订阅 Key）`)
  }
  return { ok: true, kind: 'quota', product: 'Coding Plan', periods }
}

const ADAPTERS = {
  [KIND_OPENCODE]: {
    url: usageUrlOf,
    parse(payload, entry) {
      const periods = toPeriods(payload)
      return periods.length > 0
        ? { ok: true, kind: 'quota', periods }
        : invalidPayload('no-periods', `${entry.displayName} 接口未返回可识别的用量窗口`)
    },
  },
  [KIND_VERCEL]: {
    url: creditsUrlOf,
    parse(payload, entry) {
      const credits = toCredits(payload)
      return credits !== null
        ? { ok: true, kind: 'credits', credits }
        : invalidPayload('no-credits', `${entry.displayName} 接口未返回可识别的余额数据`)
    },
  },
  [KIND_DEEPSEEK]: { url: deepSeekBalanceUrl, parse: parseDeepSeekBalance },
  [KIND_MOONSHOT]: { url: moonshotBalanceUrl, parse: parseMoonshotBalance },
  [KIND_OPENROUTER]: { url: openRouterKeyUrl, parse: parseOpenRouterKey },
  [KIND_HUGGINGFACE]: { url: huggingFaceCreditsUrl, parse: parseHuggingFaceCredits },
  [KIND_XIAOMI]: { url: xiaomiBalanceUrl, parse: parseXiaomiBalance },
  [KIND_XIAOMI_TOKEN_PLAN]: { url: xiaomiTokenPlanUrl, parse: parseXiaomiTokenPlan },
  [KIND_MINIMAX_PLAN]: { url: minimaxPlanUrl, parse: parseMiniMaxPlan },
  [KIND_ZAI_PLAN]: { url: zaiQuotaUrl, parse: parseZaiPlan, rawAuthorization: true },
}

async function query(ctx, providerId, force) {
  const entries = collectProviderEntries(ctx)
  const selection = currentSelection(ctx)
  const wanted = providerId && providerId !== '' ? providerId : selection.provider
  const entry = entries.find((candidate) => candidate.id === wanted)

  if (entry === undefined) {
    return {
      ok: false,
      error: 'unknown-provider',
      message: wanted ? `配置里找不到供应商 ${wanted}` : '没有读取到当前供应商',
    }
  }
  if (ADAPTERS[entry.kind] === undefined) {
    return { ok: false, error: 'unsupported-provider', message: `${entry.displayName} 暂不支持额度查询` }
  }

  const cached = usageCache.get(entry.id)
  if (force !== true && cached !== undefined && Date.now() - cached.at < CACHE_MS) return cached.body

  const running = inflight.get(entry.id)
  if (running !== undefined) return running

  const pending = fetchUsage(ctx, entry)
  inflight.set(entry.id, pending)
  try {
    return await pending
  } finally {
    inflight.delete(entry.id)
  }
}

/**
 * One upstream round trip: resolve the credential, call the usage endpoint,
 * normalise the payload, and cache a success. Callers only reach this through
 * `query`, which shares the promise between concurrent refreshes.
 */
async function fetchUsage(ctx, entry) {
  const adapter = ADAPTERS[entry.kind]
  if (adapter === undefined) {
    return { ok: false, error: 'unsupported-provider', message: `${entry.displayName} 暂不支持额度查询` }
  }
  const url = adapter.url(entry)
  const key = await resolveKey(ctx, entry, url)
  if (key === null) {
    return {
      ok: false,
      error: 'credentials-missing',
      message: `未配置 ${entry.credentialRef}（可在 DSH 凭据或环境变量中设置）`,
    }
  }

  let response
  try {
    response = await fetch(url, {
      headers: {
        Accept: 'application/json',
        'Content-Type': 'application/json',
        Authorization: adapter.rawAuthorization === true ? key.value : `Bearer ${key.value}`,
      },
      cache: 'no-store',
      signal: AbortSignal.timeout(TIMEOUT_MS),
    })
  } catch (error) {
    if (error && (error.name === 'TimeoutError' || error.name === 'AbortError')) {
      return { ok: false, error: 'timeout', message: `${entry.displayName} 用量查询超时` }
    }
    return {
      ok: false,
      error: 'network',
      message: `无法访问 ${new URL(url).host}：${String((error && error.message) || error)}`,
    }
  }

  const text = await response.text()
  if (!response.ok) {
    return {
      ok: false,
      error: `http-${response.status}`,
      message: `${entry.displayName} 接口返回 HTTP ${response.status}`,
    }
  }

  let payload = null
  try {
    payload = text ? JSON.parse(text) : {}
  } catch {
    return { ok: false, error: 'not-json', message: `${entry.displayName} 接口返回的不是 JSON` }
  }

  let parsed
  try {
    parsed = adapter.parse(payload, entry, url)
  } catch (error) {
    return {
      ok: false,
      error: 'bad-response',
      message: `${entry.displayName} 返回格式无法解析：${String((error && error.message) || error)}`,
    }
  }
  if (!parsed || parsed.ok !== true) {
    return parsed && parsed.ok === false
      ? parsed
      : invalidPayload('bad-response', `${entry.displayName} 返回格式无法解析`)
  }
  const { ok: _ok, ...fragment } = parsed
  const body = {
    ok: true,
    ...fragment,
    provider: entry.id,
    providerName: entry.displayName,
    fetchedAt: Date.now(),
  }
  usageCache.set(entry.id, { at: Date.now(), body })
  return body
}

function send(res, status, body) {
  res.statusCode = status
  res.setHeader('Content-Type', 'application/json; charset=utf-8')
  res.setHeader('Cache-Control', 'no-store')
  res.end(JSON.stringify(body))
}

export function apply(ctx) {
  ctx.effect(() => ctx.webServer.register({
    kind: 'exact',
    path: '/api/opencode-go-quota/providers',
    handler: (req, res) => {
      try {
        const entries = collectProviderEntries(ctx)
        const selection = currentSelection(ctx)
        send(res, 200, {
          ok: true,
          current: {
            provider: selection.provider || null,
            model: selection.model || null,
          },
          providers: entries.map((entry) => ({
            id: entry.id,
            displayName: entry.displayName,
            kind: entry.kind,
            credentialRef: entry.credentialRef,
            models: entry.models,
          })),
        })
      } catch (error) {
        send(res, 200, { ok: false, error: 'internal', message: String((error && error.message) || error) })
      }
    },
  }), 'opencode-go-quota providers route')

  ctx.effect(() => ctx.webServer.register({
    kind: 'exact',
    path: '/api/opencode-go-quota/usage',
    handler: (req, res) => {
      let providerId = ''
      let force = false
      try {
        const params = new URL(req.url || '/', 'http://localhost').searchParams
        providerId = params.get('provider') || ''
        force = params.get('refresh') === '1'
      } catch {
        providerId = ''
      }
      query(ctx, providerId, force).then(
        (body) => send(res, 200, body),
        (error) => send(res, 200, { ok: false, error: 'internal', message: String((error && error.message) || error) }),
      )
    },
  }), 'opencode-go-quota usage route')
}
