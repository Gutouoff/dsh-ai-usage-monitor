/**
 * Test harness for the host half of @local/opencode-go-quota.
 *
 * The plugin is exercised as a black box: `apply()` is called with a fake
 * cordis context, the routes it registers are mounted on a real
 * `http.Server`, and the plugin's own `fetch` calls are diverted to a
 * programmable upstream stub so every request can be inspected.
 *
 * Nothing here imports the dsh runtime, so the suite runs with plain Node:
 *
 *   node test/providers.test.mjs && node test/usage.test.mjs   # or: npm test
 *
 * (`node --test test/` also works, but it spawns one child process per file,
 * which is blocked inside a confined DSH sandbox; running the files directly
 * keeps everything in-process.)
 */

import http from 'node:http'
import { apply } from '../index.js'

const REAL_FETCH = globalThis.fetch.bind(globalThis)

/* ------------------------------------------------------------------ context */

/**
 * Build a fake ctx, apply the plugin, and return the registered routes.
 *
 * @param {object} [options]
 * @param {Array}   [options.descriptors]  `settings.describe()` result
 * @param {object}  [options.selection]    `agentDefaultModel.currentSelection()`
 * @param {object}  [options.credentials]  ref -> string value, Error to throw, or null
 * @param {Array}   [options.registered]   `llm.listProviders()` result
 * @param {boolean} [options.describeThrows]
 */
export function createHost(options = {}) {
  const {
    descriptors = [],
    selection = {},
    credentials = {},
    registered = [],
    describeThrows = false,
  } = options

  const routes = new Map()
  const effects = []

  const ctx = {
    settings: {
      describe() {
        if (describeThrows) throw new Error('settings unavailable')
        return descriptors
      },
    },
    agentDefaultModel: {
      currentSelection: () => selection,
    },
    credentials: {
      async resolve(ref) {
        const hit = Object.prototype.hasOwnProperty.call(credentials, ref) ? credentials[ref] : null
        if (hit instanceof Error) throw hit
        if (typeof hit === 'string' && hit !== '') return { value: hit }
        throw new Error(`credential ${ref} is not configured`)
      },
    },
    get(name) {
      return name === 'llm' ? { listProviders: () => registered } : undefined
    },
    webServer: {
      register(route) {
        routes.set(route.path, route)
        return () => {
          routes.delete(route.path)
        }
      },
    },
    effect(callback, label) {
      const dispose = callback()
      effects.push({ label, dispose })
      return dispose
    },
  }

  apply(ctx)

  return { ctx, routes, effects }
}

/* ------------------------------------------------------------------- server */

/** Mount the captured routes on a real loopback server. */
export async function startServer(routes) {
  const server = http.createServer((req, res) => {
    let pathname
    try {
      pathname = new URL(req.url ?? '/', 'http://127.0.0.1').pathname
    } catch {
      pathname = '/'
    }
    const route = routes.get(pathname)
    if (route === undefined) {
      res.statusCode = 404
      res.setHeader('Content-Type', 'application/json; charset=utf-8')
      res.end(JSON.stringify({ ok: false, error: 'no-such-route', path: pathname }))
      return
    }
    route.handler(req, res)
  })

  await new Promise((resolve, reject) => {
    server.once('error', reject)
    server.listen(0, '127.0.0.1', resolve)
  })

  const { port } = server.address()

  return {
    origin: `http://127.0.0.1:${port}`,
    /** GET a JSON endpoint; returns status plus parsed body and raw text. */
    async get(path) {
      const response = await REAL_FETCH(`${this.origin}${path}`)
      const text = await response.text()
      let body
      try {
        body = JSON.parse(text)
      } catch {
        body = undefined
      }
      return { status: response.status, headers: response.headers, body, text }
    },
    async close() {
      await new Promise((resolve) => server.close(resolve))
    },
  }
}

/* ----------------------------------------------------------------- upstream */

function jsonResponse(payload, status = 200) {
  return new Response(JSON.stringify(payload), {
    status,
    headers: { 'Content-Type': 'application/json' },
  })
}

/**
 * Replace `globalThis.fetch` with a stub that answers the plugin's upstream
 * calls and records them. Loopback requests (the harness server) still go to
 * the real implementation.
 *
 * The returned `restore()` must run in `t.after(...)`.
 */
export function installUpstream(handler = () => jsonResponse({ usage: {} })) {
  const calls = []
  let current = handler

  const stub = async (input, init) => {
    const url = typeof input === 'string' ? input : input instanceof URL ? input.href : input.url
    if (url.startsWith('http://127.0.0.1')) return REAL_FETCH(input, init)
    calls.push({ url, init: init ?? {}, at: Date.now() })
    return current({ url, init: init ?? {}, call: calls.length })
  }

  const previous = globalThis.fetch
  globalThis.fetch = stub

  return {
    calls,
    /** Swap the answer for subsequent upstream calls. */
    setHandler(next) {
      current = next
    },
    restore() {
      globalThis.fetch = previous
    },
  }
}

export { jsonResponse }

/* ---------------------------------------------------------------- fixtures */

/** One `settings.describe()` descriptor declaring `id` with `conf`. */
export function providerDescriptor(id, conf = {}, ns = 'llm-pi-ai') {
  return { ns, value: { providers: { [id]: conf } } }
}

/** A well-formed usage payload for the periods the Host understands. */
export function usagePayload(percentages = { rolling: 0, weekly: 11, monthly: 13 }) {
  const periods = {}
  for (const [id, percent] of Object.entries(percentages)) {
    periods[id] = { percent, status: 'ok', resetsAt: '2026-11-02T00:00:00.000Z' }
  }
  return { usage: periods }
}

/** Poll until `predicate()` is true, so tests never race a fixed sleep. */
export async function waitFor(predicate, label = 'condition', timeoutMs = 2_000) {
  const started = Date.now()
  while (!predicate()) {
    if (Date.now() - started > timeoutMs) throw new Error(`timed out waiting for ${label}`)
    await new Promise((resolve) => setTimeout(resolve, 5))
  }
}

/** Deferred used to observe concurrent requests. */
export function deferred() {
  let resolve
  let reject
  const promise = new Promise((res, rej) => {
    resolve = res
    reject = rej
  })
  return { promise, resolve, reject }
}
