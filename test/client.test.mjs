/**
 * Lightweight behavioural tests for the browser half.
 *
 * No DOM or React package is needed: a tiny hook runner drives the real
 * `client.js` module with deterministic fetch responses and lets us assert on
 * the element tree it returns. This catches display regressions (hidden pill,
 * wrong metric, lost legacy preference) without depending on a browser.
 */
import test from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'
import vm from 'node:vm'

const source = fs.readFileSync(new URL('../client.js', import.meta.url), 'utf8')
const PREFS_KEY = 'ai-usage-monitor.prefs'

function flattenText(node) {
  if (node === null || node === undefined || typeof node === 'boolean') return ''
  if (typeof node === 'string' || typeof node === 'number') return String(node)
  if (Array.isArray(node)) return node.map(flattenText).join('')
  return flattenText(node.props && node.props.children)
}

function findNode(node, predicate) {
  if (node === null || node === undefined || typeof node !== 'object') return null
  if (Array.isArray(node)) {
    for (const child of node) {
      const found = findNode(child, predicate)
      if (found !== null) return found
    }
    return null
  }
  if (predicate(node)) return node
  return findNode(node.props && node.props.children, predicate)
}

function findAll(node, predicate, output = []) {
  if (node === null || node === undefined || typeof node !== 'object') return output
  if (Array.isArray(node)) {
    for (const child of node) findAll(child, predicate, output)
    return output
  }
  if (predicate(node)) output.push(node)
  findAll(node.props && node.props.children, predicate, output)
  return output
}

function hasClass(name) {
  return (node) => typeof node?.props?.className === 'string' && node.props.className.split(/\s+/).includes(name)
}

function byClass(node, name) {
  return findNode(node, hasClass(name))
}

function allByClass(node, name) {
  return findAll(node, hasClass(name))
}

/** Mirror the UI's local-time reset wording without hardcoding a timezone or year. */
function expectedReset(iso) {
  const date = new Date(iso)
  const now = new Date()
  const pad = (value) => String(value).padStart(2, '0')
  const sameYear = date.getFullYear() === now.getFullYear()
  const sameDay = sameYear && date.getMonth() === now.getMonth() && date.getDate() === now.getDate()
  const clock = `${pad(date.getHours())}:${pad(date.getMinutes())}`
  if (sameDay) return `重置于 ${clock}:${pad(date.getSeconds())}`
  const year = sameYear ? '' : `${date.getFullYear()}-`
  return `重置于 ${year}${pad(date.getMonth() + 1)}-${pad(date.getDate())} ${clock}`
}

function sameDeps(previous, next) {
  return previous !== undefined
    && previous.length === next.length
    && previous.every((value, index) => Object.is(value, next[index]))
}

/** Load the real client module in a sandbox and return its slot registrations. */
function loadClient({ meta, usage, prefs, prefsKey = PREFS_KEY }) {
  const storage = new Map()
  if (prefs !== undefined) storage.set(prefsKey, JSON.stringify(prefs))
  const calls = []
  let definition
  let currentMeta = meta
  let currentUsage = usage
  let styles = ''
  const intervals = new Map()
  let nextIntervalId = 1

  const makeEmitter = () => {
    const listeners = new Map()
    return {
      addEventListener(type, callback) {
        if (!listeners.has(type)) listeners.set(type, new Set())
        listeners.get(type).add(callback)
      },
      removeEventListener(type, callback) {
        if (listeners.has(type)) listeners.get(type).delete(callback)
      },
      emit(type, event = {}) {
        for (const callback of [...(listeners.get(type) || [])]) callback(event)
      },
    }
  }
  const windowEvents = makeEmitter()
  const documentEvents = makeEmitter()

  const fakeFetch = async (input, init) => {
    const url = String(input)
    calls.push({ url, init })
    if (url === '/api/ai-usage-monitor/providers') {
      if (currentMeta === null) return { ok: false, status: 503, json: async () => ({ ok: false }) }
      return { ok: true, status: 200, json: async () => currentMeta }
    }
    if (url.startsWith('/api/ai-usage-monitor/usage')) {
      if (currentUsage === null) return { ok: false, status: 503, json: async () => ({ ok: false }) }
      const body = typeof currentUsage === 'function' ? currentUsage(url) : currentUsage
      return { ok: true, status: 200, json: async () => body }
    }
    throw new Error(`unexpected fetch ${url}`)
  }

  const document = {
    hidden: false,
    head: {
      appendChild(tag) {
        if (tag && typeof tag.textContent === 'string') styles += tag.textContent
      },
    },
    createElement() {
      return { dataset: {}, textContent: '', remove() {} }
    },
    addEventListener: documentEvents.addEventListener,
    removeEventListener: documentEvents.removeEventListener,
  }

  const sandbox = {
    window: {
      __ModuleLoader__: { load(value) { definition = value } },
      localStorage: {
        getItem(key) { return storage.has(key) ? storage.get(key) : null },
        setItem(key, value) { storage.set(key, String(value)) },
      },
      setInterval(callback, delay) {
        const id = nextIntervalId++
        intervals.set(id, { callback, delay })
        return id
      },
      clearInterval(id) { intervals.delete(id) },
      setTimeout(callback, delay) { return setTimeout(callback, delay) },
      clearTimeout(id) { clearTimeout(id) },
      addEventListener: windowEvents.addEventListener,
      removeEventListener: windowEvents.removeEventListener,
    },
    document,
    fetch: fakeFetch,
    setTimeout,
    clearTimeout,
  }
  vm.runInNewContext(source, sandbox, { filename: 'client.js' })
  assert.ok(definition, 'client module registered itself with ModuleLoader')
  assert.equal(definition.id, '@local/ai-usage-monitor')

  function createElement(type, props, ...children) {
    const merged = { ...(props || {}), children: children.flat(Infinity).filter((child) => child !== null && child !== undefined && child !== false && child !== true) }
    // Row/Segmented are pure helpers; invoke them just as React would.
    if (typeof type === 'function') return type(merged)
    return { type, props: merged }
  }

  // The module closes over one React object. Each mount swaps in its own hook
  // implementation, mirroring how React associates hooks with one component.
  const activeHooks = { current: null }
  const reactForFactory = {
    createElement,
    useState(initial) { return activeHooks.current.useState(initial) },
    useEffect(effect, deps) { return activeHooks.current.useEffect(effect, deps) },
    useRef(initial) { return activeHooks.current.useRef(initial) },
  }
  const plugin = definition.factory((name) => {
    if (name === 'react') return reactForFactory
    throw new Error(`unexpected require ${name}`)
  })

  const registrations = new Map()
  const ctx = {
    effect(callback) { callback() },
    slots: {
      inject(name, callback) { return callback() },
      register(options, component) { registrations.set(options.name, { options, component }) },
    },
  }
  plugin.apply(ctx)

  async function mount(slotName, options = {}) {
    const registration = registrations.get(slotName)
    assert.ok(registration, `slot ${slotName} registered`)
    const Component = registration.component
    const hooks = []
    const projection = { value: options.projection }
    const useProjection = (key) => key === 'modelSelection' ? projection.value : undefined
    let cursor = 0
    let dirty = true
    let scheduledEffects = []
    let tree = null

    function useState(initial) {
      const index = cursor++
      if (!(index in hooks)) hooks[index] = { state: typeof initial === 'function' ? initial() : initial }
      const hook = hooks[index]
      const setState = (update) => {
        const next = typeof update === 'function' ? update(hook.state) : update
        if (Object.is(next, hook.state)) return
        hook.state = next
        dirty = true
      }
      return [hook.state, setState]
    }

    function useEffect(effect, deps) {
      const index = cursor++
      let hook = hooks[index]
      if (!hook) hook = hooks[index] = { ran: false, deps: undefined, cleanup: undefined }
      const changed = !hook.ran || deps === undefined || !sameDeps(hook.deps, deps)
      hook.ran = true
      hook.deps = deps
      if (changed) scheduledEffects.push({ hook, effect })
    }

    function useRef(initial) {
      const index = cursor++
      if (!(index in hooks)) hooks[index] = { current: initial }
      return hooks[index]
    }

    activeHooks.current = { useState, useEffect, useRef }

    async function pump() {
      for (let turn = 0; turn < 100; turn += 1) {
        if (dirty) {
          dirty = false
          cursor = 0
          scheduledEffects = []
          tree = Component({ useProjection, sessionId: 'session-test', ...(options.props || {}) })
          for (const { hook, effect } of scheduledEffects) {
            if (typeof hook.cleanup === 'function') hook.cleanup()
            const cleanup = effect()
            hook.cleanup = typeof cleanup === 'function' ? cleanup : undefined
          }
        }
        await Promise.resolve()
        await Promise.resolve()
        if (!dirty) await new Promise((resolve) => setImmediate(resolve))
        if (!dirty && turn > 0) break
        if (!dirty && turn === 0) {
          // Allow already-resolved fetch promises to reach the component before stopping.
          await new Promise((resolve) => setImmediate(resolve))
          if (!dirty) break
        }
      }
      return tree
    }

    let mounted
    try {
      mounted = await pump()
    } catch (error) {
      // Surface component exceptions directly instead of a timeout-like failure.
      throw error
    }
    return {
      get tree() { return mounted },
      async flush() { mounted = await pump(); return mounted },
      setProjection(value) {
        projection.value = value
        dirty = true
      },
      unmount() {
        for (const hook of hooks) if (hook && typeof hook.cleanup === 'function') hook.cleanup()
      },
    }
  }

  return {
    mount,
    calls,
    storage,
    document,
    get styles() { return styles },
    intervals,
    windowEvents,
    documentEvents,
    setData(nextMeta, nextUsage) {
      if (nextMeta !== undefined) currentMeta = nextMeta
      if (nextUsage !== undefined) currentUsage = nextUsage
    },
  }
}

const VERCEL = {
  id: 'vercelai',
  displayName: 'Vercel AI',
  kind: 'vercel-ai-gateway',
  credentialRef: 'VERCELAI_API_KEY',
  models: ['deepseek/deepseek-v4.1-flash-1214'],
}
const OPENCODE = {
  id: 'opencode-go',
  displayName: 'OpenCode Go',
  kind: 'opencode-go',
  credentialRef: 'OPENCODE_GO_API_KEY',
  models: ['deepseek-v4.1-flash'],
}
const UNSUPPORTED = {
  id: 'anthropic-main',
  displayName: 'Anthropic',
  kind: 'unsupported',
  credentialRef: 'ANTHROPIC_API_KEY',
  models: [],
}
const META_VERCEL = { ok: true, current: { provider: 'vercelai', model: 'deepseek/deepseek-v4.1-flash-1214' }, providers: [OPENCODE, VERCEL, UNSUPPORTED] }
const META_OPENCODE = { ok: true, current: { provider: 'opencode-go', model: 'deepseek-v4.1-flash' }, providers: [OPENCODE, VERCEL, UNSUPPORTED] }
const META_UNSUPPORTED = { ok: true, current: { provider: 'anthropic-main', model: 'x' }, providers: [OPENCODE, VERCEL, UNSUPPORTED] }

const CREDITS_USAGE = {
  ok: true,
  kind: 'credits',
  provider: 'vercelai',
  providerName: 'Vercel AI',
  credits: {
    balance: 5,
    totalUsed: 0.0927973626,
    currency: 'USD',
    tokenPass: { remaining: 4.9072026374, resetsAt: '2027-01-19T08:00:00.000Z' },
  },
  fetchedAt: 1,
}

// Actual /v1/credits shape after the Host normalizes granted/monthly/window fields.
const TOKEN_PASS_USAGE = {
  ok: true,
  kind: 'credits',
  provider: 'vercelai',
  providerName: 'Vercel AI',
  credits: {
    balance: 5,
    totalUsed: 0.2703895854,
    currency: 'USD',
    tokenPass: {
      remaining: 4.7296104146,
      resetsAt: '2027-01-19T08:00:00.000Z',
      granted: 5,
      monthlyUsed: 0.2703895854,
      monthlyPercent: 5.407791708,
      window: {
        used: 0.2703895854,
        limit: 1,
        percent: 27.03895854,
        startedAt: '2026-12-19T13:40:06.844Z',
        resetsAt: '2026-12-19T18:40:06.844Z',
      },
    },
  },
  fetchedAt: 2,
}

const QUOTA_USAGE = {
  ok: true,
  kind: 'quota',
  provider: 'opencode-go',
  providerName: 'OpenCode Go',
  periods: [
    { id: 'rolling', percent: 1, status: 'ok', resetsAt: '2026-12-19T19:18:37.000Z' },
    { id: 'weekly', percent: 71, status: 'ok', resetsAt: '2026-12-21T00:00:00.000Z' },
    { id: 'monthly', percent: 77, status: 'ok', resetsAt: '2026-12-23T11:55:11.000Z' },
  ],
  fetchedAt: 2,
}

const DEEPSEEK = {
  id: 'deepseek',
  displayName: 'DeepSeek',
  kind: 'deepseek',
  credentialRef: 'DEEPSEEK_API_KEY',
  models: ['deepseek-v4'],
}
const MINIMAX = {
  id: 'minimax',
  displayName: 'MiniMax',
  kind: 'minimax-plan',
  credentialRef: 'MINIMAX_API_KEY',
  models: ['MiniMax-M4'],
}
const OPENROUTER = {
  id: 'openrouter',
  displayName: 'OpenRouter',
  kind: 'openrouter',
  credentialRef: 'OPENROUTER_API_KEY',
  models: ['openrouter/auto'],
}
const META_DEEPSEEK = {
  ok: true,
  current: { provider: 'deepseek', model: 'deepseek-v4' },
  providers: [DEEPSEEK, MINIMAX, OPENROUTER, OPENCODE, VERCEL, UNSUPPORTED],
}
const META_MINIMAX = {
  ok: true,
  current: { provider: 'minimax', model: 'MiniMax-M4' },
  providers: [DEEPSEEK, MINIMAX, OPENROUTER, OPENCODE, VERCEL, UNSUPPORTED],
}
const META_OPENROUTER = {
  ok: true,
  current: { provider: 'openrouter', model: 'openrouter/auto' },
  providers: [DEEPSEEK, MINIMAX, OPENROUTER, OPENCODE, VERCEL, UNSUPPORTED],
}

const DEEPSEEK_WALLET_USAGE = {
  ok: true,
  kind: 'wallet',
  provider: 'deepseek',
  providerName: 'DeepSeek',
  product: '账户余额',
  wallet: {
    items: [
      { id: '0-total', label: '总余额', amount: 110, currency: 'CNY', primary: true },
      { id: '0-topped-up', label: '充值余额', amount: 100, currency: 'CNY' },
      { id: '0-granted', label: '赠送余额', amount: 10, currency: 'CNY' },
    ],
  },
  fetchedAt: 3,
}

const OPENROUTER_WALLET_USAGE = {
  ok: true,
  kind: 'wallet',
  provider: 'openrouter',
  providerName: 'OpenRouter',
  product: '密钥用量',
  wallet: {
    items: [
      { id: 'remaining', label: '密钥剩余', amount: 7.5, currency: 'USD', primary: true },
      { id: 'limit', label: '密钥限额', amount: 20, currency: 'USD' },
      { id: 'usage', label: '累计已用', amount: 52.25, currency: 'USD' },
    ],
  },
  fetchedAt: 4,
}

const MINIMAX_USAGE = {
  ok: true,
  kind: 'quota',
  provider: 'minimax',
  providerName: 'MiniMax',
  product: 'M Plan',
  periods: [
    { id: 'interval', label: '5 小时', percent: 8, status: null, resetsAt: '2026-12-21T22:00:00.000Z' },
    { id: 'weekly', label: '每周', percent: 96, status: null, resetsAt: '2026-12-28T00:00:00.000Z' },
  ],
  fetchedAt: 5,
}

const isTrigger = (node) => node.type === 'button' && node.props['data-composer-stat'] === 'ai-usage-monitor'

test('client: Vercel AI shows the API-derived 5-hour usage inline; hover is compact and click opens the structured card', async () => {
  const client = loadClient({ meta: META_VERCEL, usage: TOKEN_PASS_USAGE })
  const view = await client.mount('conversation.composer.dock')
  try {
    assert.ok(view.tree, 'supported Vercel provider renders instead of returning null')
    const trigger = findNode(view.tree, isTrigger)
    assert.ok(trigger, 'composer statistics trigger exists')
    assert.equal(flattenText(trigger), 'Vercel AI27%', 'default Vercel metric is the real 5-hour window usage')
    assert.ok(byClass(trigger, 'ogq-ring'), 'percentage trigger carries the native-style 14px ring')
    assert.ok(byClass(trigger, 'ogq-ring-fill'), 'non-zero usage draws the ring fill')
    assert.equal(trigger.props['aria-label'], 'Vercel AI 用量 27%，点击查看详情')
    assert.equal(trigger.props['aria-busy'], false)
    assert.ok(client.calls.some((call) => call.url === '/api/ai-usage-monitor/usage?provider=vercelai'))
    assert.equal(findNode(view.tree, (node) => node.props.role === 'tooltip'), null, 'no tooltip before hover')

    trigger.props.onMouseEnter()
    await view.flush()
    const tooltip = findNode(view.tree, (node) => node.props.role === 'tooltip')
    assert.ok(tooltip, 'hover shows tooltip')
    assert.ok(hasClass('ogq-tip')(tooltip), 'hover uses the compact native-style bubble')
    const pass = TOKEN_PASS_USAGE.credits.tokenPass
    const resetWindow = expectedReset(pass.window.resetsAt)
    const resetMonthly = expectedReset(pass.resetsAt)
    assert.equal(tooltip.props.id, 'ai-usage-monitor-tip')
    assert.equal(flattenText(tooltip), '5 小时 27% · 月度 5.4%', 'hover is one concise summary line, not the whole detail sheet')
    assert.doesNotMatch(flattenText(tooltip), /重置于|网关余额|\$5\.00|Token Pass 余额/, 'dates and money detail wait for click')
    assert.equal(findNode(view.tree, (node) => node.props.role === 'dialog'), null, 'hovering alone does not open the detail card')
    const hoveredTrigger = findNode(view.tree, isTrigger)
    assert.equal(hoveredTrigger.props['aria-describedby'], 'ai-usage-monitor-tip')

    trigger.props.onMouseLeave()
    trigger.props.onClick()
    await view.flush()
    assert.equal(findNode(view.tree, (node) => node.props.role === 'tooltip'), null, 'pinned card replaces the hover summary')
    const dialog = findNode(view.tree, (node) => node.props.role === 'dialog')
    assert.ok(dialog, 'click opens the details dialog')
    assert.ok(hasClass('ogq-card')(dialog), 'click opens the structured card surface')
    assert.equal(dialog.props['aria-label'], 'Vercel AI 用量')
    assert.match(flattenText(byClass(dialog, 'ogq-card-head')), /^Vercel AIToken Pass$/)
    assert.ok(byClass(dialog, 'ogq-glyph'), 'card header has a small visual glyph')

    const metrics = allByClass(dialog, 'ogq-metric')
    assert.equal(metrics.length, 2)
    assert.ok(metrics.every((metric) => !flattenText(metric).includes('$')), 'time windows are usage percentages, never dollar rows')
    assert.ok(metrics.every((metric) => /%$/.test(flattenText(byClass(metric, 'ogq-metric-value')))))
    assert.equal(flattenText(byClass(metrics[0], 'ogq-metric-label')), '5 小时已用')
    assert.equal(flattenText(byClass(metrics[0], 'ogq-metric-value')), '27%')
    assert.ok(Math.abs(parseFloat(byClass(metrics[0], 'ogq-fill').props.style.width) - pass.window.percent) < 1e-9)
    assert.equal(flattenText(byClass(metrics[0], 'ogq-reset')), resetWindow)
    assert.ok(findNode(byClass(metrics[0], 'ogq-metric-head'), hasClass('ogq-reset')), 'reset date shares the label line so a metric needs only two rows')
    assert.equal(byClass(metrics[0], 'ogq-detail'), null)
    assert.equal(flattenText(byClass(metrics[1], 'ogq-metric-label')), '月度已用')
    assert.equal(flattenText(byClass(metrics[1], 'ogq-metric-value')), '5.4%')
    assert.equal(flattenText(byClass(metrics[1], 'ogq-reset')), resetMonthly)
    assert.equal(allByClass(dialog, 'ogq-metric-meta').length, 0, 'no third metadata line inflates the card')

    const wallet = allByClass(dialog, 'ogq-wallet-item')
    assert.deepEqual(wallet.map(flattenText), ['网关余额$5.00', '累计已用$0.27', 'Pass 余额$4.73'])
    assert.equal(byClass(dialog, 'ogq-track') && allByClass(dialog, 'ogq-track').length, 2)

    const updated = byClass(dialog, 'ogq-updated')
    assert.match(flattenText(updated), /^更新于 /)
    const refresh = byClass(dialog, 'ogq-refresh')
    assert.ok(refresh, 'the details panel exposes a real refresh button')
    assert.equal(refresh.type, 'button')
    assert.equal(refresh.props.disabled, false)
    assert.equal(flattenText(refresh), '刷新')
  } finally {
    view.unmount()
  }
})

test('client: same-day reset times include seconds so a 23:38:49 boundary is not misread as already reset at 23:38', async () => {
  const now = new Date()
  const boundary = new Date(now.getFullYear(), now.getMonth(), now.getDate(), 23, 38, 49)
  const usage = {
    ...TOKEN_PASS_USAGE,
    credits: {
      ...TOKEN_PASS_USAGE.credits,
      tokenPass: {
        ...TOKEN_PASS_USAGE.credits.tokenPass,
        window: { ...TOKEN_PASS_USAGE.credits.tokenPass.window, resetsAt: boundary.toISOString() },
      },
    },
  }
  const client = loadClient({ meta: META_VERCEL, usage })
  const view = await client.mount('conversation.composer.dock')
  try {
    findNode(view.tree, isTrigger).props.onClick()
    await view.flush()
    const dialog = findNode(view.tree, (node) => node.props.role === 'dialog')
    const metric = allByClass(dialog, 'ogq-metric')[0]
    assert.equal(flattenText(byClass(metric, 'ogq-reset')), '重置于 23:38:49', 'same-day window boundary shows seconds, matching the API resets_at')
  } finally {
    view.unmount()
  }
})

test('client: reset time display can be switched between absolute time and a live countdown', async () => {
  const totalSeconds = 11 * 3600 + 45 * 60 + 14
  const resetAt = new Date(Date.now() + (totalSeconds + 1) * 1000 + 500).toISOString()
  const usage = {
    ...TOKEN_PASS_USAGE,
    fetchedAt: Date.now(),
    credits: {
      ...TOKEN_PASS_USAGE.credits,
      tokenPass: {
        ...TOKEN_PASS_USAGE.credits.tokenPass,
        window: { ...TOKEN_PASS_USAGE.credits.tokenPass.window, percent: 15.1, used: 0.151, resetsAt: resetAt },
      },
    },
  }

  const absolute = loadClient({ meta: META_VERCEL, usage })
  const absoluteView = await absolute.mount('conversation.composer.dock')
  try {
    findNode(absoluteView.tree, isTrigger).props.onClick()
    await absoluteView.flush()
    const dialog = findNode(absoluteView.tree, (node) => node.props.role === 'dialog')
    const text = flattenText(byClass(allByClass(dialog, 'ogq-metric')[0], 'ogq-reset'))
    assert.equal(text, expectedReset(resetAt), 'default remains the absolute reset time')
    assert.ok(![...absolute.intervals.values()].some((interval) => interval.delay === 1000), 'absolute mode adds no once-per-second timer')
  } finally {
    absoluteView.unmount()
  }

  const countdown = loadClient({
    meta: META_VERCEL,
    usage,
    prefs: { enabled: true, inline: 'rolling', refreshMs: 60000, follow: 'current', resetDisplay: 'countdown' },
  })
  const countdownView = await countdown.mount('conversation.composer.dock')
  try {
    findNode(countdownView.tree, isTrigger).props.onClick()
    await countdownView.flush()
    let dialog = findNode(countdownView.tree, (node) => node.props.role === 'dialog')
    const first = flattenText(byClass(allByClass(dialog, 'ogq-metric')[0], 'ogq-reset'))
    assert.match(first, /^还有 11:45:1[456] 重置$/, 'countdown uses the same HH:MM:SS shape as the setting example')
    assert.ok(!first.includes('重置于'), 'countdown replaces the absolute wording')

    const ticker = [...countdown.intervals.values()].find((interval) => interval.delay === 1000)
    assert.ok(ticker, 'countdown registers a one-second ticker')
    await new Promise((resolve) => setTimeout(resolve, 1150))
    ticker.callback()
    await countdownView.flush()
    dialog = findNode(countdownView.tree, (node) => node.props.role === 'dialog')
    const second = flattenText(byClass(allByClass(dialog, 'ogq-metric')[0], 'ogq-reset'))
    assert.notEqual(second, first, 'the rendered countdown ticks without refetching usage')
    assert.match(second, /^还有 11:45:1[345] 重置$/)
  } finally {
    countdownView.unmount()
  }
})

test('client: a window reset triggers a quiet cache-bypassing refresh and replaces the old reading automatically', async () => {
  const soon = new Date(Date.now() + 200).toISOString()
  const nextWindowReset = new Date(Date.now() + 5 * 60 * 60 * 1000).toISOString()
  const oldUsage = {
    ...TOKEN_PASS_USAGE,
    fetchedAt: Date.now(),
    credits: {
      ...TOKEN_PASS_USAGE.credits,
      tokenPass: {
        ...TOKEN_PASS_USAGE.credits.tokenPass,
        window: { ...TOKEN_PASS_USAGE.credits.tokenPass.window, percent: 15.3365, used: 0.1533651504, resetsAt: soon },
      },
    },
  }
  const freshUsage = {
    ok: true,
    kind: 'credits',
    provider: 'vercelai',
    providerName: 'Vercel AI',
    credits: {
      balance: 5,
      totalUsed: 2.13,
      currency: 'USD',
      tokenPass: {
        remaining: 4.9,
        granted: 5,
        resetsAt: '2027-01-19T08:00:00.000Z',
        monthlyUsed: 0.1,
        monthlyPercent: 2,
        window: { limit: 1, used: 0.01, percent: 1, startedAt: soon, resetsAt: nextWindowReset },
      },
    },
    fetchedAt: Date.now(),
  }
  let forced = 0
  const client = loadClient({
    meta: META_VERCEL,
    usage: (url) => {
      if (url.includes('refresh=1')) {
        forced += 1
        return freshUsage
      }
      return oldUsage
    },
  })
  const view = await client.mount('conversation.composer.dock')
  try {
    assert.equal(flattenText(findNode(view.tree, isTrigger)), 'Vercel AI15.3%')
    assert.equal(forced, 0, 'no refresh before the boundary')
    const deadline = Date.now() + 3500
    while (Date.now() < deadline) {
      await view.flush()
      const trigger = findNode(view.tree, isTrigger)
      if (forced > 0 && flattenText(trigger) === 'Vercel AI1%') break
      await new Promise((resolve) => setTimeout(resolve, 50))
    }
    assert.ok(forced >= 1, 'boundary refresh bypasses the Host cache with refresh=1')
    assert.ok(client.calls.some((call) => call.url === '/api/ai-usage-monitor/usage?provider=vercelai&refresh=1'))
    const trigger = findNode(view.tree, isTrigger)
    assert.equal(flattenText(trigger), 'Vercel AI1%', 'new window reading replaces the old percentage without user action')
    assert.equal(trigger.props['aria-busy'], false, 'boundary refresh stays quiet instead of dimming the trigger')
    trigger.props.onClick()
    await view.flush()
    const dialog = findNode(view.tree, (node) => node.props.role === 'dialog')
    assert.equal(flattenText(byClass(allByClass(dialog, 'ogq-metric')[0], 'ogq-metric-value')), '1%')
    assert.equal(flattenText(byClass(allByClass(dialog, 'ogq-metric')[0], 'ogq-reset')), expectedReset(nextWindowReset))
    assert.equal(flattenText(byClass(allByClass(dialog, 'ogq-metric')[1], 'ogq-metric-value')), '2%')
  } finally {
    view.unmount()
  }
})

test('client: Vercel AI honours a saved inline metric and falls back safely from an OpenCode preference', async () => {
  const preferred = loadClient({
    meta: META_VERCEL,
    usage: CREDITS_USAGE,
    prefs: { enabled: true, inline: 'token_pass', refreshMs: 60000, follow: 'current' },
  })
  const selected = await preferred.mount('conversation.composer.dock')
  try {
    assert.equal(flattenText(findNode(selected.tree, isTrigger)), 'Vercel AI$4.91')
  } finally {
    selected.unmount()
  }

  // A pre-1.1.0 browser stored inline:'rolling' while using OpenCode Go.
  const legacy = loadClient({
    meta: META_VERCEL,
    usage: CREDITS_USAGE,
    prefs: { enabled: true, inline: 'rolling', refreshMs: 60000, follow: 'current' },
  })
  const fallback = await legacy.mount('conversation.composer.dock')
  try {
    assert.equal(flattenText(findNode(fallback.tree, isTrigger)), 'Vercel AI$5.00')
  } finally {
    fallback.unmount()
  }
})

test('client: saved Vercel metrics map to a usage ring or a money value', async () => {
  const cases = [
    { inline: 'rolling', expected: 'Vercel AI27%', ring: true },
    { inline: 'monthly', expected: 'Vercel AI5.4%', ring: true },
    { inline: 'balance', expected: 'Vercel AI$5.00', ring: false },
    { inline: 'total_used', expected: 'Vercel AI$0.27', ring: false },
    { inline: 'token_pass', expected: 'Vercel AI$4.73', ring: false },
  ]
  for (const item of cases) {
    const client = loadClient({
      meta: META_VERCEL,
      usage: TOKEN_PASS_USAGE,
      prefs: { enabled: true, inline: item.inline, refreshMs: 60000, follow: 'current' },
    })
    const view = await client.mount('conversation.composer.dock')
    try {
      const trigger = findNode(view.tree, isTrigger)
      assert.equal(flattenText(trigger), item.expected, `inline preference ${item.inline}`)
      assert.equal(Boolean(byClass(trigger, 'ogq-ring')), item.ring, `only percentage metrics draw the inline ring (${item.inline})`)
      trigger.props.onClick()
      await view.flush()
      const dialog = findNode(view.tree, (node) => node.props.role === 'dialog')
      assert.equal(allByClass(dialog, 'ogq-metric').length, 2, 'the pinned card always exposes both real usage percentages')
    } finally {
      view.unmount()
    }
  }
})

test('client: per-provider inline preferences override the legacy shared value independently', async () => {
  const prefs = {
    enabled: true,
    inline: 'rolling',
    inlineByKind: { 'vercel-ai-gateway': 'total_used', 'opencode-go': 'weekly' },
    refreshMs: 60000,
    follow: 'current',
  }
  const vercelClient = loadClient({ meta: META_VERCEL, usage: TOKEN_PASS_USAGE, prefs })
  const vercelView = await vercelClient.mount('conversation.composer.dock')
  try {
    assert.equal(flattenText(findNode(vercelView.tree, isTrigger)), 'Vercel AI$0.27')
  } finally {
    vercelView.unmount()
  }

  const opencodeClient = loadClient({ meta: META_OPENCODE, usage: QUOTA_USAGE, prefs })
  const opencodeView = await opencodeClient.mount('conversation.composer.dock')
  try {
    assert.equal(flattenText(findNode(opencodeView.tree, isTrigger)), 'OpenCode Go71%')
  } finally {
    opencodeView.unmount()
  }
})

test('client: tiny non-zero usage percentages show <0.1% rather than 0%', async () => {
  const nearlyUnused = {
    ...TOKEN_PASS_USAGE,
    credits: {
      balance: 5,
      totalUsed: 0.0005,
      currency: 'USD',
      tokenPass: {
        remaining: 4.9995,
        resetsAt: '2027-01-19T08:00:00.000Z',
        granted: 5,
        monthlyUsed: 0.0005,
        monthlyPercent: 0.01,
        window: { used: 0.0005, limit: 1, percent: 0.05, startedAt: null, resetsAt: null },
      },
    },
  }
  const client = loadClient({
    meta: META_VERCEL,
    usage: nearlyUnused,
    prefs: { enabled: true, inline: 'monthly', refreshMs: 60000, follow: 'current' },
  })
  const view = await client.mount('conversation.composer.dock')
  try {
    assert.equal(flattenText(findNode(view.tree, isTrigger)), 'Vercel AI<0.1%')
  } finally {
    view.unmount()
  }
  const rollingClient = loadClient({
    meta: META_VERCEL,
    usage: nearlyUnused,
    prefs: { enabled: true, inline: 'rolling', refreshMs: 60000, follow: 'current' },
  })
  const rollingView = await rollingClient.mount('conversation.composer.dock')
  try {
    assert.equal(flattenText(findNode(rollingView.tree, isTrigger)), 'Vercel AI0.1%', '0.05% rounds to 0.1%')
  } finally {
    rollingView.unmount()
  }
})

test('client: Token Pass Plus with monthly usage but no 5-hour window falls back to monthly percentage', async () => {
  const plus = {
    ...TOKEN_PASS_USAGE,
    credits: {
      balance: 5,
      totalUsed: 0.8,
      currency: 'USD',
      tokenPass: {
        remaining: 19.2,
        resetsAt: '2027-01-19T08:00:00.000Z',
        granted: 20,
        monthlyUsed: 0.8,
        monthlyPercent: 4,
        window: null,
      },
    },
  }
  const client = loadClient({ meta: META_VERCEL, usage: plus })
  const view = await client.mount('conversation.composer.dock')
  try {
    assert.equal(flattenText(findNode(view.tree, isTrigger)), 'Vercel AI4%')
    findNode(view.tree, isTrigger).props.onClick()
    await view.flush()
    const dialog = findNode(view.tree, (node) => node.props.role === 'dialog')
    const text = flattenText(dialog)
    assert.match(text, /月度已用.*4%/)
    assert.doesNotMatch(text, /5 小时已用/, 'a plan without a 5-hour cap does not fabricate one')
    assert.equal(allByClass(dialog, 'ogq-track').length, 1)
    assert.equal(flattenText(byClass(dialog, 'ogq-chip')), 'Token Pass')
  } finally {
    view.unmount()
  }
})

test('client: a selected optional credit metric falls back to a healthy balance when the field is absent', async () => {
  const cases = [
    {
      inline: 'token_pass',
      credits: { balance: 5, totalUsed: 0.0928, currency: 'USD', tokenPass: null },
      rows: 2,
    },
    {
      inline: 'total_used',
      credits: { balance: 5, totalUsed: null, currency: 'USD', tokenPass: null },
      rows: 1,
    },
  ]
  for (const item of cases) {
    const usage = { ...CREDITS_USAGE, credits: item.credits }
    const client = loadClient({
      meta: META_VERCEL,
      usage,
      prefs: { enabled: true, inline: item.inline, refreshMs: 60000, follow: 'current' },
    })
    const view = await client.mount('conversation.composer.dock')
    try {
      const trigger = findNode(view.tree, isTrigger)
      assert.equal(flattenText(trigger), 'Vercel AI$5.00', `${item.inline} absence must not turn a funded account into a dash`)
      assert.ok(!trigger.props.className.includes('ogq-over'))
      assert.equal(trigger.props['data-state'], undefined)
      trigger.props.onClick()
      await view.flush()
      const dialog = findNode(view.tree, (node) => node.props.role === 'dialog')
      assert.equal(flattenText(byClass(dialog, 'ogq-chip')), 'AI Gateway')
      const wallet = allByClass(dialog, 'ogq-wallet-item')
      assert.equal(wallet.length, item.rows, 'only the available balance and spend tiles are shown')
      assert.equal(flattenText(wallet[0]), '网关余额$5.00')
    } finally {
      view.unmount()
    }
  }
})

test('client: money-only Vercel data gets a concise hover summary and a clean card without fabricated usage bars', async () => {
  const client = loadClient({ meta: META_VERCEL, usage: CREDITS_USAGE })
  const view = await client.mount('conversation.composer.dock')
  try {
    const trigger = findNode(view.tree, isTrigger)
    assert.equal(byClass(trigger, 'ogq-ring'), null, 'money values do not draw a percentage ring')
    assert.equal(flattenText(trigger), 'Vercel AI$5.00')
    trigger.props.onMouseEnter()
    await view.flush()
    const tooltip = findNode(view.tree, (node) => node.props.role === 'tooltip')
    assert.equal(flattenText(tooltip), '网关余额 $5.00 · 累计已用 $0.09 · Pass 余额 $4.91')
    trigger.props.onMouseLeave()
    trigger.props.onClick()
    await view.flush()
    const dialog = findNode(view.tree, (node) => node.props.role === 'dialog')
    assert.equal(flattenText(byClass(dialog, 'ogq-chip')), 'Token Pass')
    assert.equal(allByClass(dialog, 'ogq-metrics').length, 0, 'no percentage meter is invented when the API only returned money')
    assert.deepEqual(allByClass(dialog, 'ogq-wallet-item').map(flattenText), ['网关余额$5.00', '累计已用$0.09', 'Pass 余额$4.91'])
    assert.equal(byClass(dialog, 'ogq-track'), null)
  } finally {
    view.unmount()
  }
})

test('client: passive hover stays quiet while the manual refresh button gives busy feedback', async () => {
  let release
  const gate = new Promise((resolve) => { release = resolve })
  const client = loadClient({
    meta: META_VERCEL,
    usage: (url) => url.includes('refresh=1') ? gate.then(() => TOKEN_PASS_USAGE) : TOKEN_PASS_USAGE,
  })
  const view = await client.mount('conversation.composer.dock')
  try {
    findNode(view.tree, isTrigger).props.onMouseEnter()
    await view.flush()
    let trigger = findNode(view.tree, isTrigger)
    assert.equal(trigger.props['aria-busy'], false, 'hover revalidation never flashes the busy state')
    assert.ok(!trigger.props.className.includes('ogq-busy'))

    trigger.props.onClick()
    await view.flush()
    let dialog = findNode(view.tree, (node) => node.props.role === 'dialog')
    byClass(dialog, 'ogq-refresh').props.onClick()
    await view.flush()
    dialog = findNode(view.tree, (node) => node.props.role === 'dialog')
    let refresh = byClass(dialog, 'ogq-refresh')
    assert.equal(refresh.props.disabled, true)
    assert.equal(flattenText(refresh), '刷新中…')
    assert.ok(findNode(refresh, (node) => node.type === 'svg' && node.props.className.includes('ogq-spin')))
    assert.equal(dialog.props['aria-busy'], true)
    assert.ok(client.calls.some((call) => call.url === '/api/ai-usage-monitor/usage?provider=vercelai&refresh=1'))
    assert.equal(flattenText(byClass(dialog, 'ogq-metric-value')), '27%', 'old data stays readable while refreshing')

    release()
    await view.flush()
    dialog = findNode(view.tree, (node) => node.props.role === 'dialog')
    refresh = byClass(dialog, 'ogq-refresh')
    assert.equal(refresh.props.disabled, false)
    assert.equal(flattenText(refresh), '刷新')
    assert.equal(dialog.props['aria-busy'], false)
    trigger = findNode(view.tree, isTrigger)
    assert.equal(trigger.props['aria-busy'], false)
  } finally {
    view.unmount()
  }
})

test('client: Vercel AI explains a failed usage query on hover, focus, and screen-reader description', async () => {
  const client = loadClient({
    meta: META_VERCEL,
    usage: { ok: false, error: 'credentials-missing', message: '未配置 VERCELAI_API_KEY（可在 DSH 凭据或环境变量中设置）' },
  })
  const view = await client.mount('conversation.composer.dock')
  try {
    const trigger = findNode(view.tree, isTrigger)
    assert.ok(trigger, 'the control stays discoverable even when the upstream query fails')
    assert.equal(flattenText(trigger), 'Vercel AI—')
    assert.ok(trigger.props.className.includes('ogq-over'), 'error state is visibly tinted')
    assert.equal(trigger.props['data-state'], 'error')
    assert.equal(trigger.props['aria-describedby'], undefined, 'no dangling description before hover or focus')

    trigger.props.onMouseEnter()
    await view.flush()
    let tooltip = findNode(view.tree, (node) => node.props.role === 'tooltip')
    assert.ok(tooltip, 'hovering an error state explains it without requiring a click')
    assert.equal(tooltip.props.id, 'ai-usage-monitor-tip')
    assert.ok(tooltip.props.className.includes('ogq-tip-msg'))
    assert.match(flattenText(tooltip), /未配置 VERCELAI_API_KEY/)
    assert.equal(findNode(view.tree, isTrigger).props['aria-describedby'], 'ai-usage-monitor-tip')

    findNode(view.tree, isTrigger).props.onMouseLeave()
    findNode(view.tree, isTrigger).props.onFocus()
    await view.flush()
    tooltip = findNode(view.tree, (node) => node.props.role === 'tooltip')
    assert.ok(tooltip, 'keyboard focus also exposes the explanation')
    assert.equal(findNode(view.tree, isTrigger).props['aria-describedby'], 'ai-usage-monitor-tip')

    findNode(view.tree, isTrigger).props.onBlur()
    trigger.props.onClick()
    await view.flush()
    const dialog = findNode(view.tree, (node) => node.props.role === 'dialog')
    assert.match(flattenText(dialog), /未配置 VERCELAI_API_KEY/)
    assert.equal(dialog.props['aria-busy'], false)
  } finally {
    view.unmount()
  }
})

test('client: a failed refresh keeps the last good numbers for the same provider, explains the failure, and recovers', async () => {
  const httpFailure = () => { throw new Error('HTTP 503') }
  const client = loadClient({ meta: META_VERCEL, usage: TOKEN_PASS_USAGE })
  const view = await client.mount('conversation.composer.dock')
  try {
    findNode(view.tree, isTrigger).props.onClick()
    await view.flush()
    let dialog = findNode(view.tree, (node) => node.props.role === 'dialog')
    assert.equal(flattenText(byClass(dialog, 'ogq-metric-value')), '27%')

    client.setData(undefined, httpFailure)
    byClass(dialog, 'ogq-refresh').props.onClick()
    await view.flush()

    dialog = findNode(view.tree, (node) => node.props.role === 'dialog')
    assert.ok(dialog, 'the card remains open after a failed refresh')
    assert.equal(flattenText(findNode(view.tree, isTrigger)), 'Vercel AI27%', 'the last real reading stays visible instead of becoming a dash')
    assert.equal(findNode(view.tree, isTrigger).props['data-state'], 'stale')
    assert.ok(byClass(findNode(view.tree, isTrigger), 'ogq-status-warn'), 'a quiet amber dot signals stale data without recolouring the reading')
    assert.equal(flattenText(byClass(dialog, 'ogq-chip')), 'Token Pass', 'provider and plan identity stay intact')
    assert.match(flattenText(byClass(dialog, 'ogq-notice')), /^刷新失败，显示上次数据：HTTP 503$/)
    assert.deepEqual(allByClass(dialog, 'ogq-metric-value').map(flattenText), ['27%', '5.4%'], 'all stale readings remain readable')
    assert.deepEqual(allByClass(dialog, 'ogq-wallet-item').map(flattenText), ['网关余额$5.00', '累计已用$0.27', 'Pass 余额$4.73'])
    assert.ok(byClass(dialog, 'ogq-updated'), 'the last-updated footer is retained with the old data')
    assert.equal(flattenText(byClass(dialog, 'ogq-refresh')), '刷新', 'the button is usable again after failure')

    // Hovering the stale trigger explains why the numbers are old instead of pretending they are fresh.
    findNode(view.tree, isTrigger).props.onClick()
    await view.flush()
    assert.equal(findNode(view.tree, (node) => node.props.role === 'dialog'), null)
    findNode(view.tree, isTrigger).props.onMouseEnter()
    await view.flush()
    const staleTip = findNode(view.tree, (node) => node.props.role === 'tooltip')
    assert.ok(staleTip)
    assert.ok(hasClass('ogq-tip-msg')(staleTip))
    assert.match(flattenText(staleTip), /HTTP 503/)
    findNode(view.tree, isTrigger).props.onMouseLeave()

    client.setData(undefined, TOKEN_PASS_USAGE)
    findNode(view.tree, isTrigger).props.onClick()
    await view.flush()
    dialog = findNode(view.tree, (node) => node.props.role === 'dialog')
    byClass(dialog, 'ogq-refresh').props.onClick()
    await view.flush()
    dialog = findNode(view.tree, (node) => node.props.role === 'dialog')
    assert.equal(byClass(dialog, 'ogq-notice'), null, 'a successful refresh clears the stale notice')
    assert.equal(findNode(view.tree, isTrigger).props['data-state'], undefined)
    assert.equal(byClass(findNode(view.tree, isTrigger), 'ogq-status-dot'), null)
    assert.deepEqual(allByClass(dialog, 'ogq-metric-value').map(flattenText), ['27%', '5.4%'])
  } finally {
    view.unmount()
  }
})

test('client: HTTP failures still name a known provider in the card, and an unknown provider never guesses a chip', async () => {
  const failure = () => { throw new Error('HTTP 503') }
  const known = loadClient({ meta: META_VERCEL, usage: failure })
  const knownView = await known.mount('conversation.composer.dock')
  try {
    const trigger = findNode(knownView.tree, isTrigger)
    assert.equal(flattenText(trigger), 'Vercel AI—')
    assert.equal(trigger.props['data-state'], 'error')
    assert.ok(byClass(trigger, 'ogq-status-dot'), 'the error is visible as a dot, not just low-contrast text colour')
    trigger.props.onClick()
    await knownView.flush()
    const dialog = findNode(knownView.tree, (node) => node.props.role === 'dialog')
    assert.equal(flattenText(byClass(dialog, 'ogq-card-title')), 'Vercel AI', 'Vercel identity survives a local request failure')
    assert.equal(flattenText(byClass(dialog, 'ogq-chip')), 'AI Gateway')
    assert.match(flattenText(byClass(dialog, 'ogq-error')), /HTTP 503/)
    assert.equal(allByClass(dialog, 'ogq-metrics').length, 0)
    assert.ok(byClass(dialog, 'ogq-refresh'))
  } finally {
    knownView.unmount()
  }

  const unknown = loadClient({ meta: null, usage: failure })
  const unknownView = await unknown.mount('conversation.composer.dock')
  try {
    const trigger = findNode(unknownView.tree, isTrigger)
    assert.ok(trigger, 'a control with a visible failure remains discoverable')
    assert.equal(trigger.props['data-state'], 'error')
    trigger.props.onClick()
    await unknownView.flush()
    const dialog = findNode(unknownView.tree, (node) => node.props.role === 'dialog')
    assert.equal(flattenText(byClass(dialog, 'ogq-card-title')), '用量监控')
    assert.equal(byClass(dialog, 'ogq-chip'), null, 'unknown dialect is not mislabelled as an OpenCode quota window')
    assert.match(flattenText(byClass(dialog, 'ogq-error')), /HTTP 503/)
  } finally {
    unknownView.unmount()
  }
})

test('client: OpenCode Go keeps percentage windows, hover summary, progress tracks, and refresh paths', async () => {
  const client = loadClient({ meta: META_OPENCODE, usage: QUOTA_USAGE })
  const view = await client.mount('conversation.composer.dock')
  try {
    const trigger = findNode(view.tree, isTrigger)
    assert.ok(trigger)
    assert.equal(flattenText(trigger), 'OpenCode Go1%')
    assert.ok(byClass(trigger, 'ogq-ring'), 'OpenCode quota percentage uses the same native-style ring')
    assert.ok(!trigger.props.className.includes('ogq-warn'))
    assert.equal(client.calls.filter((call) => call.url.startsWith('/api/ai-usage-monitor/usage')).length, 1)

    trigger.props.onMouseEnter()
    await view.flush()
    const tooltip = findNode(view.tree, (node) => node.props.role === 'tooltip')
    assert.equal(flattenText(tooltip), '5 小时 1% · 每周 71% · 每月 77%')
    assert.equal(findNode(view.tree, (node) => node.props.role === 'dialog'), null, 'no card on hover')

    trigger.props.onMouseLeave()
    trigger.props.onClick()
    await view.flush()
    const dialog = findNode(view.tree, (node) => node.props.role === 'dialog')
    assert.equal(flattenText(byClass(dialog, 'ogq-chip')), '额度窗口')
    const metrics = allByClass(dialog, 'ogq-metric')
    assert.equal(metrics.length, 3)
    assert.deepEqual(metrics.map((metric) => flattenText(byClass(metric, 'ogq-metric-label'))), ['5 小时', '每周', '每月'])
    assert.deepEqual(metrics.map((metric) => flattenText(byClass(metric, 'ogq-metric-value'))), ['1%', '71%', '77%'])
    assert.equal(allByClass(dialog, 'ogq-track').length, 3, 'quota mode keeps one progress track per window')
    assert.deepEqual(
      metrics.map((metric) => flattenText(byClass(metric, 'ogq-reset'))),
      [expectedReset('2026-12-19T19:18:37.000Z'), expectedReset('2026-12-21T00:00:00.000Z'), expectedReset('2026-12-23T11:55:11.000Z')],
    )
    assert.doesNotMatch(flattenText(dialog), /\$/)
    assert.equal(allByClass(dialog, 'ogq-wallet').length, 0)

    const refresh = byClass(dialog, 'ogq-refresh')
    assert.ok(refresh, 'a real button is available to keyboard and touch users')
    assert.equal(refresh.type, 'button')
    assert.equal(refresh.props['aria-label'], '立即刷新 OpenCode Go 用量')
    assert.equal(flattenText(refresh), '刷新')
    refresh.props.onClick()
    await view.flush()
    assert.ok(client.calls.some((call) => call.url === '/api/ai-usage-monitor/usage?provider=opencode-go&refresh=1'), 'the panel button bypasses the Host cache')

    const beforeRightClick = client.calls.filter((call) => call.url.includes('refresh=1')).length
    findNode(view.tree, isTrigger).props.onContextMenu({ preventDefault() {} })
    await view.flush()
    assert.equal(client.calls.filter((call) => call.url.includes('refresh=1')).length, beforeRightClick + 1, 'right-click remains a quick refresh shortcut')
  } finally {
    view.unmount()
  }
})

test('client: OpenCode Go threshold state still applies to the inline ring and detail progress fills', async () => {
  const usage = {
    ...QUOTA_USAGE,
    periods: [
      { id: 'rolling', percent: 82, status: 'ok', resetsAt: null },
      { id: 'weekly', percent: 96, status: 'rate-limited', resetsAt: null },
      { id: 'monthly', percent: 50, status: 'ok', resetsAt: null },
    ],
  }
  const client = loadClient({ meta: META_OPENCODE, usage })
  const view = await client.mount('conversation.composer.dock')
  try {
    let trigger = findNode(view.tree, isTrigger)
    assert.equal(flattenText(trigger), 'OpenCode Go82%')
    assert.ok(trigger.props.className.includes('ogq-warn'))
    trigger.props.onClick()
    await view.flush()
    const dialog = findNode(view.tree, (node) => node.props.role === 'dialog')
    const metrics = allByClass(dialog, 'ogq-metric')
    assert.equal(metrics.length, 3)
    assert.ok(metrics[0].props.className.includes('ogq-warn-text'))
    assert.ok(metrics[1].props.className.includes('ogq-over-text'))
    assert.equal(metrics[2].props.className, 'ogq-metric')
  } finally {
    view.unmount()
  }
})

test('client: tiny USD amounts keep significant decimals instead of rounding to $0.00', async () => {
  const tiny = {
    ...CREDITS_USAGE,
    credits: { balance: 0.004, totalUsed: 0.0000123, currency: 'USD', tokenPass: null },
  }
  const client = loadClient({
    meta: META_VERCEL,
    usage: tiny,
    prefs: { enabled: true, inline: 'total_used', refreshMs: 60000, follow: 'current' },
  })
  const view = await client.mount('conversation.composer.dock')
  try {
    assert.equal(flattenText(findNode(view.tree, isTrigger)), 'Vercel AI$0.000012')
    findNode(view.tree, isTrigger).props.onClick()
    await view.flush()
    const dialog = findNode(view.tree, (node) => node.props.role === 'dialog')
    const text = flattenText(dialog)
    assert.match(text, /网关余额\$0\.0040/)
    assert.match(text, /累计已用\$0\.000012/)
    assert.doesNotMatch(text, /Token Pass/)
    assert.equal(flattenText(byClass(dialog, 'ogq-chip')), 'AI Gateway')
    const tiles = allByClass(dialog, 'ogq-wallet-item')
    assert.deepEqual(tiles.map(flattenText), ['网关余额$0.0040', '累计已用$0.000012'], 'no Token Pass tile is fabricated when the optional credit is absent')
    assert.equal(tiles[0].props.children.length, 2, 'a money tile is just label + value, with no reset date')
  } finally {
    view.unmount()
  }
})

test('client: zero and sub-microdollar amounts stay truthful and never show a negative zero', async () => {
  const cases = [
    { value: 0, expected: '$0.00' },
    { value: 0.0000004, expected: '$4e-7' },
    { value: -0.0000004, expected: '-$4e-7' },
    { value: -0, expected: '$0.00' },
    { value: 1e-12, expected: '$1e-12' },
  ]
  for (const item of cases) {
    const usage = {
      ...CREDITS_USAGE,
      credits: { balance: item.value, totalUsed: item.value, currency: 'USD', tokenPass: null },
    }
    const client = loadClient({
      meta: META_VERCEL,
      usage,
      prefs: { enabled: true, inline: 'total_used', refreshMs: 60000, follow: 'current' },
    })
    const view = await client.mount('conversation.composer.dock')
    try {
      const trigger = findNode(view.tree, isTrigger)
      assert.equal(flattenText(trigger), `Vercel AI${item.expected}`, `formats ${item.value} without collapsing it to a misleading zero`)
      assert.ok(!flattenText(trigger).includes('-zero'))
      assert.ok(!flattenText(trigger).includes('-$0.00'))
    } finally {
      view.unmount()
    }
  }
})

test('client: provider changes are picked up on hover, focus, online, and restored visibility', async () => {
  const client = loadClient({ meta: META_VERCEL, usage: CREDITS_USAGE })
  const view = await client.mount('conversation.composer.dock')
  try {
    assert.equal(flattenText(findNode(view.tree, isTrigger)), 'Vercel AI$5.00')

    // Switching providers in the composer while this control stays mounted.
    client.setData(META_OPENCODE, QUOTA_USAGE)
    findNode(view.tree, isTrigger).props.onMouseEnter()
    await view.flush()
    assert.equal(flattenText(findNode(view.tree, isTrigger)), 'OpenCode Go1%', 'hover re-discovers the followed provider')
    findNode(view.tree, isTrigger).props.onMouseLeave()

    client.setData(META_VERCEL, CREDITS_USAGE)
    client.windowEvents.emit('focus')
    await view.flush()
    assert.equal(flattenText(findNode(view.tree, isTrigger)), 'Vercel AI$5.00', 'window focus refreshes discovery')

    client.setData(META_OPENCODE, QUOTA_USAGE)
    client.windowEvents.emit('online')
    await view.flush()
    assert.equal(flattenText(findNode(view.tree, isTrigger)), 'OpenCode Go1%', 'coming back online refreshes discovery')

    client.document.hidden = true
    client.setData(META_VERCEL, CREDITS_USAGE)
    client.documentEvents.emit('visibilitychange')
    await view.flush()
    assert.equal(flattenText(findNode(view.tree, isTrigger)), 'OpenCode Go1%', 'hidden tabs do not fetch')

    client.document.hidden = false
    client.documentEvents.emit('visibilitychange')
    await view.flush()
    assert.equal(flattenText(findNode(view.tree, isTrigger)), 'Vercel AI$5.00', 'the pill catches up as soon as the tab is visible again')
  } finally {
    view.unmount()
  }
})

test('client: a supported provider appearing after an unsupported one reveals the pill without remounting', async () => {
  const client = loadClient({ meta: META_UNSUPPORTED, usage: { ok: false, error: 'unsupported-provider' } })
  const view = await client.mount('conversation.composer.dock')
  try {
    assert.equal(view.tree, null)
    client.setData(META_VERCEL, CREDITS_USAGE)
    client.windowEvents.emit('focus')
    await view.flush()
    assert.equal(flattenText(findNode(view.tree, isTrigger)), 'Vercel AI$5.00')
  } finally {
    view.unmount()
  }
})

test('client: follow-current prefers the session modelSelection projection over the profile default', async () => {
  const usageByUrl = (url) => {
    if (url.includes('provider=vercelai')) return CREDITS_USAGE
    if (url.includes('provider=opencode-go')) return QUOTA_USAGE
    return { ok: false, error: 'unknown-provider', message: '配置里找不到供应商' }
  }
  // The profile default is OpenCode Go, exactly like the failing desktop screenshot.
  const client = loadClient({ meta: META_OPENCODE, usage: usageByUrl })
  const sessionVercel = { provider: 'vercelai', model: 'deepseek/deepseek-v4.1-flash-1214' }
  const sessionOpencode = { provider: 'opencode-go', model: 'deepseek-v4.1-flash' }
  const view = await client.mount('conversation.composer.dock', {
    projection: { lastUsed: null, next: sessionVercel },
  })
  try {
    assert.equal(flattenText(findNode(view.tree, isTrigger)), 'Vercel AI$5.00', 'the composer selection wins over the default provider')
    assert.ok(client.calls.some((call) => call.url === '/api/ai-usage-monitor/usage?provider=vercelai'))
    assert.ok(!client.calls.some((call) => call.url.includes('provider=opencode-go')), 'the default provider is not queried while the session uses Vercel')

    // Pick OpenCode Go inside the same session: the projection updates and the pill follows immediately.
    view.setProjection({ lastUsed: sessionVercel, next: sessionOpencode })
    await view.flush()
    assert.equal(flattenText(findNode(view.tree, isTrigger)), 'OpenCode Go1%')
    assert.ok(client.calls.some((call) => call.url === '/api/ai-usage-monitor/usage?provider=opencode-go'))

    // A newly clicked choice lives in projection.next while lastUsed still holds the previous route.
    view.setProjection({ lastUsed: sessionOpencode, next: sessionVercel })
    await view.flush()
    assert.equal(flattenText(findNode(view.tree, isTrigger)), 'Vercel AI$5.00')

    // An unsupported selection must hide the control, not fall back to an unrelated default account.
    view.setProjection({ lastUsed: sessionVercel, next: { provider: 'deepseek-account', model: 'deepseek-chat' } })
    await view.flush()
    assert.equal(view.tree, null)

    // Only a session with no recorded selection falls back to the profile default.
    view.setProjection({ lastUsed: sessionOpencode, next: null })
    await view.flush()
    assert.equal(flattenText(findNode(view.tree, isTrigger)), 'OpenCode Go1%', 'lastUsed is used when next is null')
    view.setProjection(undefined)
    await view.flush()
    assert.equal(flattenText(findNode(view.tree, isTrigger)), 'OpenCode Go1%', 'no session selection falls back to the default provider')
  } finally {
    view.unmount()
  }
})

test('client: pinning a provider still overrides the session model selection', async () => {
  const usageByUrl = (url) => url.includes('provider=opencode-go')
    ? QUOTA_USAGE
    : url.includes('provider=vercelai') ? CREDITS_USAGE : { ok: false, error: 'unknown-provider' }
  const client = loadClient({
    meta: META_OPENCODE,
    usage: usageByUrl,
    prefs: { enabled: true, inline: 'rolling', refreshMs: 60000, follow: 'opencode-go' },
  })
  const view = await client.mount('conversation.composer.dock', {
    projection: { lastUsed: null, next: { provider: 'vercelai', model: 'deepseek/deepseek-v4.1-flash-1214' } },
  })
  try {
    assert.equal(flattenText(findNode(view.tree, isTrigger)), 'OpenCode Go1%')
    assert.ok(!client.calls.some((call) => call.url.includes('provider=vercelai')))
  } finally {
    view.unmount()
  }
})

test('client: unsupported providers remain hidden and issue no usage request', async () => {
  const client = loadClient({ meta: META_UNSUPPORTED, usage: { ok: false, error: 'unsupported-provider' } })
  const view = await client.mount('conversation.composer.dock')
  try {
    assert.equal(view.tree, null)
    assert.equal(client.calls.some((call) => call.url.startsWith('/api/ai-usage-monitor/usage')), false)
  } finally {
    view.unmount()
  }
})

test('client: DeepSeek wallet renders CNY primary balance, a one-item hover preview, and a wallet-only card', async () => {
  const client = loadClient({ meta: META_DEEPSEEK, usage: DEEPSEEK_WALLET_USAGE })
  const view = await client.mount('conversation.composer.dock')
  try {
    const trigger = findNode(view.tree, isTrigger)
    assert.equal(flattenText(trigger), 'DeepSeek¥110.00')
    assert.equal(byClass(trigger, 'ogq-ring'), null, 'money never draws a percentage ring')
    assert.equal(trigger.props['aria-label'], 'DeepSeek 用量 ¥110.00，点击查看详情')
    assert.ok(client.calls.some((call) => call.url === '/api/ai-usage-monitor/usage?provider=deepseek'))

    trigger.props.onMouseEnter()
    await view.flush()
    const tip = findNode(view.tree, (node) => node.props.role === 'tooltip')
    assert.equal(flattenText(tip), '总余额 ¥110.00', 'hover shows only the primary balance, not the whole wallet')
    assert.equal(findNode(view.tree, (node) => node.props.role === 'dialog'), null)

    findNode(view.tree, isTrigger).props.onMouseLeave()
    findNode(view.tree, isTrigger).props.onClick()
    await view.flush()
    const dialog = findNode(view.tree, (node) => node.props.role === 'dialog')
    assert.equal(flattenText(byClass(dialog, 'ogq-card-head')), 'DeepSeek账户余额')
    assert.equal(allByClass(dialog, 'ogq-metric').length, 0, 'no fake quota meters for an account balance')
    assert.equal(allByClass(dialog, 'ogq-track').length, 0)
    assert.deepEqual(allByClass(dialog, 'ogq-wallet-item').map(flattenText), [
      '总余额¥110.00',
      '充值余额¥100.00',
      '赠送余额¥10.00',
    ])
    assert.ok(byClass(dialog, 'ogq-updated'))
    assert.ok(byClass(dialog, 'ogq-refresh'))
  } finally {
    view.unmount()
  }
})

test('client: OpenRouter key usage is USD, uses the first wallet row when primary is unmarked, and formats other currencies', async () => {
  const client = loadClient({ meta: META_OPENROUTER, usage: OPENROUTER_WALLET_USAGE })
  const view = await client.mount('conversation.composer.dock')
  try {
    assert.equal(flattenText(findNode(view.tree, isTrigger)), 'OpenRouter$7.50')
    findNode(view.tree, isTrigger).props.onMouseEnter()
    await view.flush()
    assert.equal(flattenText(findNode(view.tree, (node) => node.props.role === 'tooltip')), '密钥剩余 $7.50')
    findNode(view.tree, isTrigger).props.onMouseLeave()
    findNode(view.tree, isTrigger).props.onClick()
    await view.flush()
    const dialog = findNode(view.tree, (node) => node.props.role === 'dialog')
    assert.equal(flattenText(byClass(dialog, 'ogq-card-head')), 'OpenRouter密钥用量')
    assert.deepEqual(allByClass(dialog, 'ogq-wallet-item').map(flattenText), ['密钥剩余$7.50', '密钥限额$20.00', '累计已用$52.25'])
  } finally {
    view.unmount()
  }

  const fallbackUsage = {
    ok: true,
    kind: 'wallet',
    provider: 'openrouter',
    providerName: 'OpenRouter',
    product: '账户余额',
    wallet: {
      items: [
        { id: 'eur', label: '信用余额', amount: 7.5, currency: 'EUR' },
        { id: 'tiny', label: '其他', amount: -0.0000004, currency: 'USD' },
      ],
    },
    fetchedAt: 9,
  }
  const fallback = loadClient({ meta: META_OPENROUTER, usage: fallbackUsage })
  const fallbackView = await fallback.mount('conversation.composer.dock')
  try {
    const trigger = findNode(fallbackView.tree, isTrigger)
    assert.equal(flattenText(trigger), 'OpenRouter€7.50', 'first row becomes the inline value when the Host marks no primary')
    trigger.props.onMouseEnter()
    await fallbackView.flush()
    assert.equal(flattenText(findNode(fallbackView.tree, (node) => node.props.role === 'tooltip')), '信用余额 €7.50')
    findNode(fallbackView.tree, isTrigger).props.onMouseLeave()
    findNode(fallbackView.tree, isTrigger).props.onClick()
    await fallbackView.flush()
    const dialog = findNode(fallbackView.tree, (node) => node.props.role === 'dialog')
    assert.deepEqual(allByClass(dialog, 'ogq-wallet-item').map(flattenText), ['信用余额€7.50', '其他-$4e-7'])
  } finally {
    fallbackView.unmount()
  }
})

test('client: generic subscription quota supports custom ids/labels, defaults to its first window, and keeps warning tones on the track', async () => {
  const client = loadClient({
    meta: META_MINIMAX,
    usage: MINIMAX_USAGE,
    prefs: { inline: 'monthly', inlineByKind: { 'opencode-go': 'monthly' } },
  })
  const view = await client.mount('conversation.composer.dock')
  try {
    const trigger = findNode(view.tree, isTrigger)
    assert.equal(flattenText(trigger), 'MiniMax8%', 'legacy OpenCode inline prefs do not select a different provider window')
    assert.ok(byClass(trigger, 'ogq-ring-fill'))
    assert.ok(!trigger.props.className.includes('ogq-warn'))
    trigger.props.onMouseEnter()
    await view.flush()
    const tip = findNode(view.tree, (node) => node.props.role === 'tooltip')
    assert.equal(flattenText(tip), '5 小时 8% · 每周 96%')
    findNode(view.tree, isTrigger).props.onMouseLeave()
    findNode(view.tree, isTrigger).props.onClick()
    await view.flush()
    const dialog = findNode(view.tree, (node) => node.props.role === 'dialog')
    assert.equal(flattenText(byClass(dialog, 'ogq-card-head')), 'MiniMaxM Plan')
    const metrics = allByClass(dialog, 'ogq-metric')
    assert.equal(metrics.length, 2)
    assert.deepEqual(metrics.map((metric) => flattenText(byClass(metric, 'ogq-metric-label'))), ['5 小时', '每周'])
    assert.deepEqual(metrics.map((metric) => flattenText(byClass(metric, 'ogq-metric-value'))), ['8%', '96%'])
    assert.ok(metrics[1].props.className.includes('ogq-over-text'))
    assert.equal(flattenText(byClass(metrics[0], 'ogq-reset')), expectedReset('2026-12-21T22:00:00.000Z'))
    assert.equal(allByClass(dialog, 'ogq-wallet').length, 0)
  } finally {
    view.unmount()
  }
})

test('client: settings list new supported providers with their real badge, but only offer inline choices for configurable kinds', async () => {
  const client = loadClient({ meta: META_DEEPSEEK, usage: DEEPSEEK_WALLET_USAGE })
  const view = await client.mount('plugins.bundle.settings')
  try {
    const text = flattenText(view.tree)
    for (const expected of [
      'DeepSeek', '账户余额', 'DEEPSEEK_API_KEY',
      'MiniMax', 'M Plan', 'MINIMAX_API_KEY',
      'OpenRouter', '密钥用量', 'OPENROUTER_API_KEY',
      'OpenCode Go', '额度窗口', 'Vercel AI', '不支持用量查询', 'Anthropic',
    ]) {
      assert.ok(text.includes(expected), `settings shows ${expected}`)
    }
    const buttons = findAll(view.tree, (node) => node.type === 'button').map(flattenText)
    for (const expected of ['跟随当前会话', 'DeepSeek', 'MiniMax', 'OpenRouter', 'OpenCode Go', 'Vercel AI']) {
      assert.ok(buttons.includes(expected), `follow options include ${expected}`)
    }
    assert.ok(!buttons.includes('Anthropic'), 'unsupported providers are not offered as follow targets')
    const groups = findAll(view.tree, (node) => node.props.role === 'group').map((node) => node.props['aria-label'])
    assert.ok(!groups.some((name) => name.includes('DeepSeek') || name.includes('MiniMax') || name.includes('OpenRouter')), 'wallet/subscription kinds need no inline picker')
    assert.ok(groups.includes('Vercel AI 行内显示'))
    assert.ok(groups.includes('OpenCode Go 行内显示'))
    const followRow = byClass(view.tree, 'ogq-set-row-stack')
    assert.ok(followRow, 'the multi-provider follow picker stacks under its label instead of squeezing it')
    assert.equal(flattenText(byClass(followRow, 'ogq-set-label')), '跟随哪个供应商')
    assert.ok(findNode(followRow, (node) => node.props.role === 'group' && node.props['aria-label'] === '跟随哪个供应商'))
    assert.ok(allByClass(followRow, 'ogq-seg-btn').length >= 6, 'all supported configured providers remain selectable')
  } finally {
    view.unmount()
  }
})

test('client: settings page configures inline metrics for both integrations independently', async () => {
  const client = loadClient({
    meta: META_VERCEL,
    usage: CREDITS_USAGE,
    prefs: { enabled: true, inline: 'rolling', refreshMs: 60000, follow: 'current' },
  })
  const view = await client.mount('plugins.bundle.settings')
  try {
    const text = flattenText(view.tree)
    assert.match(text, /AI 用量监控/)
    assert.match(text, /OpenCode Go.*额度窗口/)
    assert.match(text, /Vercel AI.*用量与余额/)
    assert.match(text, /Anthropic.*不支持用量查询/)
    assert.match(text, /Vercel AI 行内显示/)
    assert.match(text, /OpenCode Go 行内显示/)
    const buttons = findAll(view.tree, (node) => node.type === 'button')
    const labels = buttons.map(flattenText)
    for (const expected of ['跟随当前会话', 'Vercel AI', 'OpenCode Go', '显示', '隐藏', '5 小时', '每周', '每月', '余额', '累计已用', 'Token Pass 余额']) {
      assert.ok(labels.includes(expected), `settings button ${expected} present`)
    }
    const groups = findAll(view.tree, (node) => node.props.role === 'group').map((node) => node.props['aria-label'])
    for (const expected of ['跟随哪个供应商', '在统计行显示', 'Vercel AI 行内显示', 'OpenCode Go 行内显示', '刷新间隔']) {
      assert.ok(groups.includes(expected), `settings group ${expected} has an accessible name even when button labels repeat`)
    }
    const vercelAmount = buttons.find((button) => flattenText(button) === '累计已用')
    assert.equal(vercelAmount.props['aria-pressed'], false)
    vercelAmount.props.onClick()
    await view.flush()
    let updated = JSON.parse(client.storage.get(PREFS_KEY))
    assert.equal(updated.inlineByKind['vercel-ai-gateway'], 'total_used')
    assert.equal(updated.inline, 'rolling', 'legacy shared fallback is not overwritten')

    let refreshed = findAll(view.tree, (node) => node.type === 'button')
    assert.equal(refreshed.find((button) => flattenText(button) === '累计已用').props['aria-pressed'], true)
    const opencodeWeekly = refreshed.find((button) => flattenText(button) === '每周')
    opencodeWeekly.props.onClick()
    await view.flush()
    updated = JSON.parse(client.storage.get(PREFS_KEY))
    assert.equal(updated.inlineByKind['opencode-go'], 'weekly')
    assert.equal(updated.inlineByKind['vercel-ai-gateway'], 'total_used', 'setting OpenCode does not overwrite Vercel preference')

    const followVercel = buttons.find((button) => flattenText(button) === 'Vercel AI')
    followVercel.props.onClick()
    await view.flush()
    updated = JSON.parse(client.storage.get(PREFS_KEY))
    assert.equal(updated.follow, 'vercelai')
  } finally {
    view.unmount()
  }
})

test('client: settings page keeps both providers configurable when the default is OpenCode Go', async () => {
  const client = loadClient({ meta: META_OPENCODE, usage: QUOTA_USAGE })
  const view = await client.mount('plugins.bundle.settings')
  try {
    const text = flattenText(view.tree)
    assert.match(text, /Vercel AI 行内显示/)
    assert.match(text, /OpenCode Go 行内显示/)
    const labels = findAll(view.tree, (node) => node.type === 'button').map(flattenText)
    for (const expected of ['5 小时', '每周', '每月', '余额', '累计已用', 'Token Pass 余额']) {
      assert.ok(labels.includes(expected), `settings button ${expected} present`)
    }
    const rollingButtons = findAll(view.tree, (node) => node.type === 'button' && flattenText(node) === '5 小时')
    assert.equal(rollingButtons.length, 2, 'both groups start from the legacy rolling fallback')
    assert.ok(rollingButtons.every((button) => button.props['aria-pressed'] === true))
  } finally {
    view.unmount()
  }
})

test('client: settings discovery failure hides metric choices and offers a working retry', async () => {
  const client = loadClient({ meta: null, usage: CREDITS_USAGE })
  const view = await client.mount('plugins.bundle.settings')
  try {
    let text = flattenText(view.tree)
    assert.match(text, /读取供应商配置失败/)
    let labels = findAll(view.tree, (node) => node.type === 'button').map(flattenText)
    assert.ok(labels.includes('重试'))
    assert.ok(!labels.includes('5 小时'), 'irrelevant OpenCode options are hidden when discovery failed')
    assert.ok(!labels.includes('累计已用'), 'Vercel options are not guessed when discovery failed')

    client.setData(META_VERCEL, CREDITS_USAGE)
    findAll(view.tree, (node) => node.type === 'button' && flattenText(node) === '重试')[0].props.onClick()
    await view.flush()
    text = flattenText(view.tree)
    assert.match(text, /Vercel AI.*用量与余额/)
    assert.doesNotMatch(text, /读取供应商配置失败/)
    labels = findAll(view.tree, (node) => node.type === 'button').map(flattenText)
    for (const expected of ['5 小时', '每周', '每月', '余额', '累计已用', 'Token Pass 余额']) {
      assert.ok(labels.includes(expected), `retry restored option ${expected}`)
    }
  } finally {
    view.unmount()
  }
})

test('client: settings discovery refreshes when the window regains focus', async () => {
  const onlyVercel = { ...META_VERCEL, providers: [VERCEL] }
  const client = loadClient({ meta: onlyVercel, usage: CREDITS_USAGE })
  const view = await client.mount('plugins.bundle.settings')
  try {
    let labels = findAll(view.tree, (node) => node.type === 'button').map(flattenText)
    assert.ok(labels.includes('累计已用'))
    assert.ok(!labels.includes('每周'))

    client.setData(META_OPENCODE, QUOTA_USAGE)
    client.windowEvents.emit('focus')
    await view.flush()
    labels = findAll(view.tree, (node) => node.type === 'button').map(flattenText)
    const text = flattenText(view.tree)
    assert.ok(labels.includes('每周'))
    assert.match(text, /OpenCode Go 行内显示/)
    assert.ok(labels.includes('累计已用'))
    assert.match(text, /Vercel AI 行内显示/)
  } finally {
    view.unmount()
  }
})

test('client: settings expose reset time display modes and persist the choice under the neutral prefs key', async () => {
  const client = loadClient({ meta: META_VERCEL, usage: TOKEN_PASS_USAGE })
  const view = await client.mount('plugins.bundle.settings')
  try {
    const group = findNode(view.tree, (node) => node.props.role === 'group' && node.props['aria-label'] === '重置时间显示')
    assert.ok(group, 'settings have an accessible reset-time display group')
    const buttons = findAll(group, (node) => node.type === 'button')
    assert.deepEqual(buttons.map(flattenText), ['重置于 21:01:22', '还有 11:45:14 重置'])
    assert.equal(buttons[0].props['aria-pressed'], true, 'absolute time stays the default')
    assert.equal(buttons[1].props['aria-pressed'], false)

    buttons[1].props.onClick()
    await view.flush()
    const saved = JSON.parse(client.storage.get(PREFS_KEY))
    assert.equal(saved.resetDisplay, 'countdown')
    assert.equal(client.storage.has('opencode-go-quota.prefs'), false, 'new choices are stored under the neutral key')
    const updated = findNode(view.tree, (node) => node.props.role === 'group' && node.props['aria-label'] === '重置时间显示')
    assert.equal(findAll(updated, (node) => node.type === 'button')[1].props['aria-pressed'], true)
  } finally {
    view.unmount()
  }
})

test('client: bundle settings render only for the ai-usage-monitor bundle subject', async () => {
  const client = loadClient({ meta: META_VERCEL, usage: TOKEN_PASS_USAGE })
  const foreign = await client.mount('plugins.bundle.settings', {
    props: { subject: { kind: 'bundle', pkg: { name: '@local/token-stats', enabled: true, rows: [] } } },
  })
  try {
    assert.equal(foreign.tree, null, 'another bundle settings page receives nothing from this plugin')
    assert.equal(client.calls.length, 0, 'foreign bundle does not even trigger provider discovery')
  } finally {
    foreign.unmount()
  }
  const own = await client.mount('plugins.bundle.settings', {
    props: { subject: { kind: 'bundle', pkg: { name: '@local/ai-usage-monitor', enabled: true, rows: [] } } },
  })
  try {
    assert.ok(own.tree)
    assert.match(flattenText(own.tree), /重置时间显示/)
  } finally {
    own.unmount()
  }
})

test('identity: package, entry id and prefs are neutral, while preferences from the legacy key still load', async () => {
  const pkg = JSON.parse(fs.readFileSync(new URL('../package.json', import.meta.url), 'utf8'))
  assert.equal(pkg.name, '@local/ai-usage-monitor')
  assert.doesNotMatch(pkg.name, /opencode/i)
  const patch = fs.readFileSync(new URL('../cordis.patch.yml', import.meta.url), 'utf8')
  assert.match(patch, /id: ai-usage-monitor\s*\n\s*name: '@local\/ai-usage-monitor'/)
  assert.equal(JSON.parse(fs.readFileSync(new URL('../locale/zh.json', import.meta.url), 'utf8')).meta.title, 'AI 用量监控')

  const legacy = loadClient({
    meta: META_OPENCODE,
    usage: QUOTA_USAGE,
    prefsKey: 'opencode-go-quota.prefs',
    prefs: {
      enabled: true,
      inline: 'rolling',
      inlineByKind: { 'opencode-go': 'monthly' },
      refreshMs: 60000,
      follow: 'current',
    },
  })
  const view = await legacy.mount('conversation.composer.dock')
  try {
    assert.equal(flattenText(findNode(view.tree, isTrigger)), 'OpenCode Go77%', 'per-provider choice stored before the rename still applies')
    assert.ok(legacy.calls.some((call) => call.url === '/api/ai-usage-monitor/usage?provider=opencode-go'))
    assert.equal(legacy.calls.some((call) => call.url.startsWith('/api/opencode-go-quota/')), false)
  } finally {
    view.unmount()
  }
})

test('design: surfaces use theme tokens and keep tooltip, card and progress styles self-contained', () => {
  const client = loadClient({ meta: META_VERCEL, usage: TOKEN_PASS_USAGE })
  const css = client.styles
  assert.ok(css.length > 1000, 'the real client module installs its stylesheet')
  assert.equal((css.match(/\{/g) || []).length, (css.match(/\}/g) || []).length, 'stylesheet braces are balanced')
  assert.doesNotMatch(css, /#[0-9a-fA-F]{3,8}\b/, 'no hard-coded hex palette: light and dark themes keep working through tokens')
  assert.match(css, /\.ogq-tip\{[^}]*background:var\(--dsw-alias-tooltip-bg\)/)
  assert.match(css, /\.ogq-tip\{[^}]*width:max-content;max-width:min\(360px,calc\(100vw - 24px\)\)/)
  assert.match(css, /\.ogq-tip\{[^}]*pointer-events:none/)
  assert.match(css, /\.ogq-card\{[^}]*background:var\(--dsw-specific-menu\)/)
  assert.match(css, /\.ogq-card\{[^}]*bottom:calc\(100% \+ 8px\);box-sizing:border-box;width:min\(272px,calc\(100vw - 24px\)\);padding:12px 14px 9px/, 'the pinned card is compact and close to its trigger')
  assert.match(css, /\.ogq-glyph\{[^}]*width:24px;height:24px/)
  assert.match(css, /\.ogq-metrics\{[^}]*gap:8px;margin-top:9px/)
  assert.match(css, /\.ogq-metric-head\{display:flex;align-items:baseline;gap:8px\}/, 'label/reset/value share one baseline row')
  assert.match(css, /\.ogq-track\{height:4px;margin-top:4px/, 'compact 4px progress track')
  assert.match(css, /\.ogq-wallet\{[^}]*display:grid;grid-template-columns:repeat\(auto-fit,minmax\(68px,1fr\)\);gap:6px;margin:9px 0 0;padding:7px 10px/, 'money summary is one slim strip, not a second grid of cards')
  assert.doesNotMatch(css, /\.ogq-metric-meta\{|\.ogq-detail\{|\.ogq-wallet-item:last-child/, 'old taller layout rules are gone')
  assert.match(css, /\.ogq-ring-fill\{[^}]*stroke:var\(--dsw-alias-label-tertiary\)/)
  assert.match(css, /prefers-reduced-motion:reduce/)
  assert.doesNotMatch(css, /\.ogq-pop\{|\.ogq-rows\{|\.ogq-tiprow\{/, 'old wall-of-rows styles are gone')
  // Light theme: warning/error hues are for decorative rings/tracks, never small text.
  assert.match(css, /\.ogq-metric-value\{[^}]*color:var\(--dsw-alias-label-primary\)/)
  assert.match(css, /\.ogq-metric\.ogq-warn-text \.ogq-fill\{background:var\(--dsw-alias-state-warn-primary\)\}/)
  assert.match(css, /\.ogq-metric\.ogq-over-text \.ogq-fill\{background:var\(--dsw-alias-state-error-primary\)\}/)
  assert.doesNotMatch(css, /ogq-(?:warn|over)[^{]*\{[^}]*color:var\(--dsw-alias-state-(?:warn|error)-primary\)/, 'state hues must not recolour text (poor contrast on light surfaces)')
  assert.match(css, /\.ogq-reset\{[^}]*color:var\(--dsw-alias-label-secondary\)/, 'inline reset metadata uses the readable secondary label token')
  assert.match(css, /\.ogq-wallet dt\{[^}]*color:var\(--dsw-alias-label-secondary\)/)
  assert.match(css, /\.ogq-updated\{[^}]*color:var\(--dsw-alias-label-secondary\)/)
  assert.match(css, /\.ogq-notice\{[^}]*color:var\(--dsw-alias-label-secondary\)/)
  assert.match(css, /\.ogq-set-row-stack\{flex-direction:column;gap:8px;align-items:stretch\}/)
  assert.match(css, /\.ogq-set-row-stack \.ogq-seg\{flex:0 1 auto;flex-wrap:wrap;max-width:100%;align-self:flex-start\}/, 'long follow-option lists wrap inside the settings panel')
})
