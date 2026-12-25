import test from 'node:test'
import assert from 'node:assert/strict'

import {
  createHost,
  deferred,
  installUpstream,
  jsonResponse,
  providerDescriptor,
  startServer,
  usagePayload,
  waitFor,
} from './harness.mjs'

const USAGE_PATH = '/api/opencode-go-quota/usage'
const DEFAULT_URL = 'https://opencode.ai/inference/go/v1/usage'

/** Every test gets its own provider id so the module-level cache cannot bleed. */
let sequence = 0
function freshId(label = 'case') {
  sequence += 1
  return `opencode-go-${label}-${sequence}`
}

async function withUsage(t, options, run) {
  const upstream = installUpstream(options.handler)
  t.after(() => upstream.restore())
  const { routes } = createHost({ credentials: options.credentials ?? {}, ...options.host })
  const server = await startServer(routes)
  try {
    await run({ server, upstream })
  } finally {
    await server.close()
  }
}

test('usage: parses all three windows and authenticates the upstream request', async (t) => {
  const id = freshId('happy')
  await withUsage(t, {
    credentials: { OPENCODE_GO_API_KEY: 'sk-test' },
    host: {
      descriptors: [providerDescriptor(id, { apiKeyEnv: 'OPENCODE_GO_API_KEY' })],
      selection: { provider: id, model: 'deepseek-v4.1-flash' },
    },
    handler: () => jsonResponse(usagePayload({ rolling: 0, weekly: 11, monthly: 13 })),
  }, async ({ server, upstream }) => {
    const { status, body } = await server.get(USAGE_PATH)

    assert.equal(status, 200)
    assert.equal(body.ok, true)
    assert.equal(body.provider, id)
    assert.equal(typeof body.providerName, 'string')
    assert.equal(typeof body.fetchedAt, 'number')
    assert.deepEqual(body.periods.map((period) => period.id), ['rolling', 'weekly', 'monthly'])
    assert.deepEqual(body.periods.map((period) => period.percent), [0, 11, 13])
    assert.equal(body.periods[0].status, 'ok')
    assert.equal(body.periods[0].resetsAt, '2026-11-02T00:00:00.000Z')

    assert.equal(upstream.calls.length, 1)
    assert.equal(upstream.calls[0].url, DEFAULT_URL)
    assert.equal(upstream.calls[0].init.headers.Authorization, 'Bearer sk-test')
  })
})

test('usage: the 30s cache answers without touching upstream, refresh=1 bypasses it', async (t) => {
  const id = freshId('cache')
  await withUsage(t, {
    credentials: { OPENCODE_GO_API_KEY: 'sk-test' },
    host: {
      descriptors: [providerDescriptor(id, {})],
      selection: { provider: id },
    },
    handler: () => jsonResponse(usagePayload()),
  }, async ({ server, upstream }) => {
    const first = await server.get(USAGE_PATH)
    const second = await server.get(USAGE_PATH)

    assert.equal(upstream.calls.length, 1, 'second read is served from cache')
    assert.equal(second.body.fetchedAt, first.body.fetchedAt, 'cached body is byte-identical')

    const forced = await server.get(`${USAGE_PATH}?refresh=1`)
    assert.equal(upstream.calls.length, 2, 'refresh=1 is not answered from cache')
    assert.equal(forced.body.ok, true)
  })
})

test('usage: the cache expires after 30s', async (t) => {
  const id = freshId('ttl')
  const realNow = Date.now
  let offset = 0
  Date.now = () => realNow() + offset
  t.after(() => { Date.now = realNow })

  await withUsage(t, {
    credentials: { OPENCODE_GO_API_KEY: 'sk-test' },
    host: { descriptors: [providerDescriptor(id, {})], selection: { provider: id } },
    handler: () => jsonResponse(usagePayload()),
  }, async ({ server, upstream }) => {
    await server.get(USAGE_PATH)
    assert.equal(upstream.calls.length, 1)

    offset = 29_000
    await server.get(USAGE_PATH)
    assert.equal(upstream.calls.length, 1, 'still inside the 30s window')

    offset = 31_000
    await server.get(USAGE_PATH)
    assert.equal(upstream.calls.length, 2, 'cache expired, upstream is asked again')
  })
})

test('usage: concurrent refreshes collapse into one upstream request', async (t) => {
  const id = freshId('dedupe')
  const gate = deferred()
  await withUsage(t, {
    credentials: { OPENCODE_GO_API_KEY: 'sk-test' },
    host: {
      descriptors: [providerDescriptor(id, {})],
      selection: { provider: id },
    },
    handler: async () => {
      await gate.promise
      return jsonResponse(usagePayload())
    },
  }, async ({ server, upstream }) => {
    const first = server.get(`${USAGE_PATH}?refresh=1`)
    await waitFor(() => upstream.calls.length === 1, 'first upstream call')

    const second = server.get(`${USAGE_PATH}?refresh=1`)
    // Give the second request time to reach the Host and join the in-flight call.
    await new Promise((resolve) => setTimeout(resolve, 30))
    gate.resolve()

    const [a, b] = await Promise.all([first, second])
    assert.equal(a.body.ok, true)
    assert.equal(b.body.ok, true)
    assert.equal(upstream.calls.length, 1, 'two concurrent manual refreshes share one upstream call')
  })
})

test('usage: an unknown provider is reported, not guessed', async (t) => {
  const id = freshId('known')
  await withUsage(t, {
    host: { descriptors: [providerDescriptor(id, {})], selection: { provider: id } },
    handler: () => jsonResponse(usagePayload()),
  }, async ({ server, upstream }) => {
    const { body } = await server.get(`${USAGE_PATH}?provider=${encodeURIComponent('nobody')}`)
    assert.equal(body.ok, false)
    assert.equal(body.error, 'unknown-provider')
    assert.match(body.message, /nobody/)
    assert.equal(upstream.calls.length, 0)
  })
})

test('usage: without a provider and without a current model it says so', async (t) => {
  const id = freshId('selection')
  await withUsage(t, {
    host: { descriptors: [providerDescriptor(id, {})] },
    handler: () => jsonResponse(usagePayload()),
  }, async ({ server }) => {
    const { body } = await server.get(USAGE_PATH)
    assert.equal(body.ok, false)
    assert.equal(body.error, 'unknown-provider')
    assert.equal(body.message, '没有读取到当前供应商')
  })
})

test('usage: an unsupported dialect is refused before any network call', async (t) => {
  await withUsage(t, {
    host: {
      descriptors: [
        providerDescriptor('anthropic-main', {
          baseURL: 'https://api.anthropic.com',
          apiKeyEnv: 'ANTHROPIC_API_KEY',
        }),
      ],
      selection: { provider: 'anthropic-main' },
    },
    handler: () => jsonResponse(usagePayload()),
  }, async ({ server, upstream }) => {
    const { body } = await server.get(USAGE_PATH)
    assert.equal(body.ok, false)
    assert.equal(body.error, 'unsupported-provider')
    assert.match(body.message, /暂不支持额度查询/)
    assert.equal(upstream.calls.length, 0)
  })
})

test('usage: a missing credential names the expected ref and skips upstream', async (t) => {
  const id = freshId('nokey')
  await withUsage(t, {
    credentials: {},
    host: {
      descriptors: [providerDescriptor(id, { apiKeyEnv: 'MY_GO_KEY' })],
      selection: { provider: id },
    },
    handler: () => jsonResponse(usagePayload()),
  }, async ({ server, upstream }) => {
    const { body } = await server.get(USAGE_PATH)
    assert.equal(body.ok, false)
    assert.equal(body.error, 'credentials-missing')
    assert.match(body.message, /MY_GO_KEY/)
    assert.equal(upstream.calls.length, 0)
  })
})

test('usage: credential refs fall back in the documented order', async (t) => {
  const cases = [
    { map: { CUSTOM_KEY: 'from-custom' }, conf: { apiKeyEnv: 'CUSTOM_KEY' }, expect: 'from-custom' },
    { map: { OPENCODE_GO_API_KEY: 'from-go' }, conf: {}, expect: 'from-go' },
    { map: { OPENCODE_API_KEY: 'from-plain' }, conf: {}, expect: 'from-plain' },
    { map: { OPENCODE_GO_API_KEY: new Error('boom'), OPENCODE_API_KEY: 'after-throw' }, conf: {}, expect: 'after-throw' },
  ]

  for (const [index, item] of cases.entries()) {
    const id = freshId(`refs-${index}`)
    await withUsage(t, {
      credentials: item.map,
      host: { descriptors: [providerDescriptor(id, item.conf)], selection: { provider: id } },
      handler: () => jsonResponse(usagePayload()),
    }, async ({ server, upstream }) => {
      const { body } = await server.get(USAGE_PATH)
      assert.equal(body.ok, true)
      assert.equal(upstream.calls[0].init.headers.Authorization, `Bearer ${item.expect}`)
    })
  }
})

test('usage: upstream failures surface as structured errors', async (t) => {
  const failures = [
    { error: 'http-500', response: () => new Response('kaboom', { status: 500, headers: { 'Content-Type': 'text/plain' } }), message: /HTTP 500/ },
    { error: 'not-json', response: () => new Response('<html>gateway</html>', { status: 200 }), message: /不是 JSON/ },
    { error: 'no-periods', response: () => jsonResponse({ usage: {} }), message: /用量窗口/ },
    { error: 'timeout', response: () => { throw Object.assign(new Error('The operation was aborted'), { name: 'TimeoutError' }) }, message: /超时/ },
    { error: 'network', response: () => { throw new Error('getaddrinfo ENOTFOUND opencode.ai') }, message: /opencode\.ai/ },
  ]

  for (const [index, failure] of failures.entries()) {
    const id = freshId(`fail-${index}`)
    await withUsage(t, {
      credentials: { OPENCODE_GO_API_KEY: 'sk-test' },
      host: { descriptors: [providerDescriptor(id, {})], selection: { provider: id } },
      handler: failure.response,
    }, async ({ server }) => {
      const { status, body } = await server.get(USAGE_PATH)
      assert.equal(status, 200, 'errors are still HTTP 200 with ok:false')
      assert.equal(body.ok, false, `${failure.error} reports ok:false`)
      assert.equal(body.error, failure.error)
      assert.match(body.message, failure.message)
    })
  }
})

test('usage: percentages are coerced, clamped, and unknown windows dropped', async (t) => {
  const id = freshId('coerce')
  await withUsage(t, {
    credentials: { OPENCODE_GO_API_KEY: 'sk-test' },
    host: { descriptors: [providerDescriptor(id, {})], selection: { provider: id } },
    handler: () => jsonResponse({
      usage: {
        rolling: { percent: '11%', status: 'ok' },
        weekly: { percent: 140, status: 'rate-limited' },
        monthly: { percent: -5 },
        daily: { percent: 50 },
        stale: { percent: 'n/a' },
      },
    }),
  }, async ({ server }) => {
    const { body } = await server.get(USAGE_PATH)
    assert.deepEqual(body.periods.map((period) => period.id), ['rolling', 'weekly', 'monthly'])
    assert.deepEqual(body.periods.map((period) => period.percent), [11, 100, 0])
    assert.equal(body.periods[1].status, 'rate-limited')
    assert.equal(body.periods[2].status, null, 'absent status becomes null')
  })
})

test('usage: a flat payload without the usage wrapper is accepted', async (t) => {
  const id = freshId('flat')
  await withUsage(t, {
    credentials: { OPENCODE_GO_API_KEY: 'sk-test' },
    host: { descriptors: [providerDescriptor(id, {})], selection: { provider: id } },
    handler: () => jsonResponse({ rolling: { percent: 42 } }),
  }, async ({ server }) => {
    const { body } = await server.get(USAGE_PATH)
    assert.equal(body.ok, true)
    assert.deepEqual(body.periods, [{ id: 'rolling', percent: 42, status: null, resetsAt: null }])
  })
})

const URL_CASES = [
  ['legacy explicit /usage', 'https://opencode.ai/zen/go/v1/usage', 'https://opencode.ai/zen/go/v1/usage'],
  ['legacy /v1 base', 'https://opencode.ai/zen/go/v1', 'https://opencode.ai/zen/go/v1/usage'],
  ['legacy /v1 base with trailing slash', 'https://opencode.ai/zen/go/v1/', 'https://opencode.ai/zen/go/v1/usage'],
  ['legacy /zen/go base', 'https://opencode.ai/zen/go', 'https://opencode.ai/zen/go/v1/usage'],
  ['current explicit /usage', 'https://opencode.ai/inference/go/v1/usage', 'https://opencode.ai/inference/go/v1/usage'],
  ['current /v1 base', 'https://opencode.ai/inference/go/v1', 'https://opencode.ai/inference/go/v1/usage'],
  ['current /v1 base with trailing slash', 'https://opencode.ai/inference/go/v1/', 'https://opencode.ai/inference/go/v1/usage'],
  ['current /inference/go base', 'https://opencode.ai/inference/go', 'https://opencode.ai/inference/go/v1/usage'],
  ['site root', 'https://opencode.ai', 'https://opencode.ai/inference/go/v1/usage'],
  ['mirror with /v1', 'https://proxy.example.com/v1', 'https://proxy.example.com/v1/usage'],
  ['mirror without a known suffix', 'https://proxy.example.com', DEFAULT_URL],
  ['no baseUrl at all', undefined, DEFAULT_URL],
]

for (const [label, baseURL, expected] of URL_CASES) {
  test(`usage url: ${label}`, async (t) => {
    const id = freshId(`url-${URL_CASES.findIndex((entry) => entry[0] === label)}`)
    await withUsage(t, {
      credentials: { OPENCODE_GO_API_KEY: 'sk-test' },
      host: {
        descriptors: [providerDescriptor(id, {
          apiKeyEnv: 'OPENCODE_GO_API_KEY',
          ...(baseURL === undefined ? {} : { baseURL }),
        })],
        selection: { provider: id },
      },
      handler: () => jsonResponse(usagePayload()),
    }, async ({ server, upstream }) => {
      const { body } = await server.get(USAGE_PATH)
      assert.equal(body.ok, true)
      assert.equal(upstream.calls[0].url, expected)
    })
  })
}
