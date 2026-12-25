import test from 'node:test'
import assert from 'node:assert/strict'

import {
  createHost,
  deferred,
  installUpstream,
  jsonResponse,
  providerDescriptor,
  startServer,
  waitFor,
} from './harness.mjs'

const USAGE_PATH = '/api/opencode-go-quota/usage'
const DEFAULT_URL = 'https://ai-gateway.vercel.sh/v1/credits'
const CREDITS = {
  balance: '95.50',
  total_used: '4.50',
  token_pass: {
    remaining: '12.34',
    resets_at: '2026-12-01T00:00:00.000Z',
  },
}
const TOKEN_PASS_CREDITS = {
  balance: '5',
  token_pass: {
    granted: '5',
    remaining: '4.7296104146',
    resets_at: '2027-01-19T08:00:00.000Z',
    window: {
      limit: '1',
      resets_at: '2026-12-19T18:40:06.844Z',
      started_at: '2026-12-19T13:40:06.844Z',
      used: '0.2703895854',
    },
  },
  total_used: '0.2703895854',
}

/** Every test gets its own provider id so the module-level cache cannot bleed. */
let sequence = 0
function freshId(label = 'case') {
  sequence += 1
  return `vercel-${label}-${sequence}`
}

async function withCredits(t, options, run) {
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

test('credits: parses Vercel AI Gateway balance, lifetime spend, and Token Pass', async (t) => {
  const id = freshId('happy')
  await withCredits(t, {
    credentials: { VERCELAI_API_KEY: 'vck-test' },
    host: {
      descriptors: [providerDescriptor(id, {
        baseURL: 'https://ai-gateway.vercel.sh/v1',
        apiKeyEnv: 'VERCELAI_API_KEY',
      })],
      selection: { provider: id, model: 'deepseek/deepseek-v4.1-flash-1214' },
    },
    handler: () => jsonResponse(CREDITS),
  }, async ({ server, upstream }) => {
    const { status, body } = await server.get(USAGE_PATH)

    assert.equal(status, 200)
    assert.equal(body.ok, true)
    assert.equal(body.kind, 'credits')
    assert.equal(body.provider, id)
    assert.equal(typeof body.providerName, 'string')
    assert.equal(typeof body.fetchedAt, 'number')
    assert.deepEqual(body.credits, {
      balance: 95.5,
      totalUsed: 4.5,
      currency: 'USD',
      tokenPass: { remaining: 12.34, resetsAt: '2026-12-01T00:00:00.000Z' },
    })

    assert.equal(upstream.calls.length, 1)
    assert.equal(upstream.calls[0].url, DEFAULT_URL)
    assert.equal(upstream.calls[0].init.headers.Authorization, 'Bearer vck-test')
    assert.equal(upstream.calls[0].init.headers.Accept, 'application/json')
  })
})

test('credits: Token Pass granted and 5-hour window become normalized real usage', async (t) => {
  const id = freshId('tokenpass-usage')
  await withCredits(t, {
    credentials: { VERCELAI_API_KEY: 'vck-test' },
    host: {
      descriptors: [providerDescriptor(id, {
        baseURL: 'https://ai-gateway.vercel.sh/v1',
        apiKeyEnv: 'VERCELAI_API_KEY',
      })],
      selection: { provider: id },
    },
    handler: () => jsonResponse(TOKEN_PASS_CREDITS),
  }, async ({ server }) => {
    const { body } = await server.get(USAGE_PATH)
    assert.equal(body.ok, true)
    assert.equal(body.kind, 'credits')
    assert.equal(body.credits.balance, 5)
    assert.equal(body.credits.totalUsed, 0.2703895854)

    const pass = body.credits.tokenPass
    assert.equal(pass.remaining, 4.7296104146)
    assert.equal(pass.resetsAt, '2027-01-19T08:00:00.000Z')
    assert.equal(pass.granted, 5)
    assert.equal(pass.monthlyUsed, 0.2703895854)
    assert.ok(Math.abs(pass.monthlyPercent - 5.407791708) < 1e-9, 'monthly usage = (granted - remaining) / granted')

    assert.equal(pass.window.limit, 1)
    assert.equal(pass.window.used, 0.2703895854)
    assert.ok(Math.abs(pass.window.percent - 27.03895854) < 1e-9, 'window usage = window.used / window.limit')
    assert.equal(pass.window.startedAt, '2026-12-19T13:40:06.844Z')
    assert.equal(pass.window.resetsAt, '2026-12-19T18:40:06.844Z')
  })
})

test('credits: live 2026-12-25 Token Pass sample follows API remaining/granted (not the dashboard 10x monthly figure)', async (t) => {
  // Read-only GET /v1/credits on 2026-12-25 returned these numbers. Vercel's
  // Token Pass dashboard showed "30% used" for the monthly bar while the API
  // reported only $0.1533651504 spent of the $5 grant; /coding-agent/v1/credits
  // returned the same values. Official fx CLI parser (vercel-labs/fx
  // src/usage/token_pass.zig) documents granted as this month's grant and
  // remaining as monthly credit left. Monthly usage stays API-derived.
  const id = freshId('tokenpass-live-sample')
  const payload = {
    balance: '5',
    total_used: '2.036615691',
    token_pass: {
      granted: '5',
      remaining: '4.8466348496',
      resets_at: '2027-01-19T08:00:00.000Z',
      window: {
        limit: '1',
        used: '0.1533651504',
        started_at: '2026-12-25T10:38:49.776Z',
        resets_at: '2026-12-25T15:38:49.776Z',
      },
    },
  }
  await withCredits(t, {
    credentials: { VERCELAI_API_KEY: 'vck-test' },
    host: { descriptors: [providerDescriptor(id, { apiKeyEnv: 'VERCELAI_API_KEY' })], selection: { provider: id } },
    handler: () => jsonResponse(payload),
  }, async ({ server }) => {
    const { body } = await server.get(USAGE_PATH)
    assert.equal(body.ok, true)
    const pass = body.credits.tokenPass
    assert.equal(pass.granted, 5)
    assert.equal(pass.remaining, 4.8466348496)
    assert.equal(pass.monthlyUsed, 0.1533651504)
    assert.ok(Math.abs(pass.monthlyPercent - 3.067303008) < 1e-9)
    assert.equal(pass.window.limit, 1)
    assert.equal(pass.window.used, 0.1533651504)
    assert.ok(Math.abs(pass.window.percent - 15.33651504) < 1e-9)
    assert.equal(pass.window.resetsAt, '2026-12-25T15:38:49.776Z')
    assert.equal(pass.resetsAt, '2027-01-19T08:00:00.000Z')
    assert.equal(Number((pass.granted - pass.remaining).toFixed(10)), pass.monthlyUsed, 'spent is exactly the drop in remaining monthly credit')
  })
})

test('credits: missing or unusable Token Pass allowance fields are optional, never guessed', async (t) => {
  const cases = [
    { payload: { balance: '5', token_pass: { remaining: '4.50', granted: '5' } }, check: (pass) => { assert.equal(pass.monthlyPercent, 10); assert.equal(pass.window, undefined) } },
    { payload: { balance: '5', token_pass: { remaining: '4.50', granted: '0' } }, check: (pass) => { assert.equal(pass.monthlyPercent, undefined); assert.equal(pass.window, undefined) } },
    { payload: { balance: '5', token_pass: { remaining: '4.50', granted: '5', window: { used: '0.25', limit: '0', resets_at: 'x' } } }, check: (pass) => { assert.equal(pass.window, undefined) } },
    { payload: { balance: '5', token_pass: { remaining: '4.50', window: { used: '0.25', limit: '1' } } }, check: (pass) => { assert.equal(pass.window.percent, 25); assert.equal(pass.window.startedAt, null); assert.equal(pass.window.resetsAt, null) } },
  ]
  for (const [index, item] of cases.entries()) {
    const id = freshId(`tokenpass-shape-${index}`)
    await withCredits(t, {
      credentials: { VERCELAI_API_KEY: 'vck-test' },
      host: { descriptors: [providerDescriptor(id, { apiKeyEnv: 'VERCELAI_API_KEY' })], selection: { provider: id } },
      handler: () => jsonResponse(item.payload),
    }, async ({ server }) => {
      const { body } = await server.get(USAGE_PATH)
      assert.equal(body.ok, true)
      item.check(body.credits.tokenPass)
    })
  }
})

test('credits: numeric amounts work and an absent or null Token Pass is tolerated', async (t) => {
  const cases = [
    { payload: { balance: 0, total_used: 0 }, tokenPass: null },
    { payload: { balance: '95.50', total_used: '4.50', token_pass: null }, tokenPass: null },
    { payload: { balance: '7.25', total_used: null }, tokenPass: null },
    { payload: { balance: 7.25, token_pass: { remaining: '0', resets_at: null } }, tokenPass: { remaining: 0, resetsAt: null } },
  ]

  for (const [index, item] of cases.entries()) {
    const id = freshId(`shape-${index}`)
    await withCredits(t, {
      credentials: { VERCELAI_API_KEY: 'vck-test' },
      host: { descriptors: [providerDescriptor(id, { apiKeyEnv: 'VERCELAI_API_KEY' })], selection: { provider: id } },
      handler: () => jsonResponse(item.payload),
    }, async ({ server }) => {
      const { body } = await server.get(USAGE_PATH)
      assert.equal(body.ok, true)
      assert.equal(body.credits.currency, 'USD')
      assert.equal(typeof body.credits.balance, 'number')
      assert.deepEqual(body.credits.tokenPass, item.tokenPass)
    })
  }
})

test('credits: a response without a valid balance is a structured error', async (t) => {
  const failures = [
    { payload: {}, error: 'no-credits' },
    { payload: { balance: '', total_used: '1.00' }, error: 'no-credits' },
    { payload: { balance: 'not-a-number' }, error: 'no-credits' },
    { payload: { credits: { balance: '1.00' } }, error: 'no-credits' },
  ]

  for (const [index, item] of failures.entries()) {
    const id = freshId(`bad-${index}`)
    await withCredits(t, {
      credentials: { VERCELAI_API_KEY: 'vck-test' },
      host: { descriptors: [providerDescriptor(id, { apiKeyEnv: 'VERCELAI_API_KEY' })], selection: { provider: id } },
      handler: () => jsonResponse(item.payload),
    }, async ({ server }) => {
      const { body } = await server.get(USAGE_PATH)
      assert.equal(body.ok, false)
      assert.equal(body.error, item.error)
      assert.match(body.message, /余额数据/)
    })
  }
})

test('credits: HTTP, JSON, timeout, and network failures use the shared error contract', async (t) => {
  const failures = [
    { error: 'http-401', response: () => new Response('unauthorized', { status: 401 }), message: /HTTP 401/ },
    { error: 'http-503', response: () => new Response('down', { status: 503 }), message: /HTTP 503/ },
    { error: 'not-json', response: () => new Response('<html>gateway</html>', { status: 200 }), message: /不是 JSON/ },
    { error: 'timeout', response: () => { throw Object.assign(new Error('aborted'), { name: 'TimeoutError' }) }, message: /超时/ },
    { error: 'network', response: () => { throw new Error('getaddrinfo ENOTFOUND ai-gateway.vercel.sh') }, message: /ai-gateway\.vercel\.sh/ },
  ]

  for (const [index, failure] of failures.entries()) {
    const id = freshId(`fail-${index}`)
    await withCredits(t, {
      credentials: { VERCELAI_API_KEY: 'vck-test' },
      host: { descriptors: [providerDescriptor(id, { apiKeyEnv: 'VERCELAI_API_KEY' })], selection: { provider: id } },
      handler: failure.response,
    }, async ({ server }) => {
      const { status, body } = await server.get(USAGE_PATH)
      assert.equal(status, 200)
      assert.equal(body.ok, false)
      assert.equal(body.error, failure.error)
      assert.match(body.message, failure.message)
    })
  }
})

test('credits: Vercel credentials fall back to VERCELAI_API_KEY, AI_GATEWAY_API_KEY, then VERCEL_OIDC_TOKEN', async (t) => {
  const describeId = 'vercelai'
  const cases = [
    { map: { VERCELAI_API_KEY: 'from-route' }, conf: {}, expect: 'from-route' },
    { map: { AI_GATEWAY_API_KEY: 'from-gateway' }, conf: {}, expect: 'from-gateway' },
    { map: { VERCEL_OIDC_TOKEN: 'from-oidc' }, conf: {}, expect: 'from-oidc' },
    { map: { CUSTOM_VERCEL_KEY: 'from-custom' }, conf: { apiKeyEnv: 'CUSTOM_VERCEL_KEY' }, expect: 'from-custom' },
    { map: { AI_GATEWAY_API_KEY: new Error('boom'), VERCEL_OIDC_TOKEN: 'after-throw' }, conf: {}, expect: 'after-throw' },
  ]

  for (const [index, item] of cases.entries()) {
    const id = index === 0 ? describeId : freshId(`refs-${index}`)
    await withCredits(t, {
      credentials: item.map,
      host: { descriptors: [providerDescriptor(id, item.conf)], selection: { provider: id } },
      handler: () => jsonResponse(CREDITS),
    }, async ({ server, upstream }) => {
      const { body } = await server.get(USAGE_PATH)
      assert.equal(body.ok, true, `case ${index}: ${body.message || ''}`)
      assert.equal(upstream.calls[0].init.headers.Authorization, `Bearer ${item.expect}`)
    })
  }
})

test('credentials: Vercel never reuses an OpenCode key, and reports what was expected', async (t) => {
  const id = freshId('cross')
  await withCredits(t, {
    credentials: { OPENCODE_GO_API_KEY: 'go-key', OPENCODE_API_KEY: 'opencode-key' },
    host: { descriptors: [providerDescriptor(id, {})], selection: { provider: id } },
    handler: () => jsonResponse(CREDITS),
  }, async ({ server, upstream }) => {
    const { body } = await server.get(USAGE_PATH)
    assert.equal(body.ok, false)
    assert.equal(body.error, 'credentials-missing')
    assert.match(body.message, /VERCEL_.*_API_KEY/)
    assert.equal(upstream.calls.length, 0)
  })
})

test('credentials: OpenCode never reuses a Vercel or OIDC key', async (t) => {
  await withCredits(t, {
    credentials: { AI_GATEWAY_API_KEY: 'gateway-key', VERCEL_OIDC_TOKEN: 'oidc-token' },
    host: {
      descriptors: [providerDescriptor('opencode-go-isolated', {})],
      selection: { provider: 'opencode-go-isolated' },
    },
    handler: () => jsonResponse({ usage: { rolling: { percent: 1 } } }),
  }, async ({ server, upstream }) => {
    const { body } = await server.get(`${USAGE_PATH}?provider=opencode-go-isolated`)
    assert.equal(body.ok, false)
    assert.equal(body.error, 'credentials-missing')
    assert.equal(upstream.calls.length, 0)
  })
})

test('credentials: custom mirrors never receive vendor-wide fallback keys implicitly', async (t) => {
  const cases = [
    {
      id: 'custom-vercel-mirror',
      conf: { baseURL: 'https://proxy.example.com/v1' },
      credentials: { AI_GATEWAY_API_KEY: 'gateway-key' },
      expectedRef: /CUSTOM_VERCEL_MIRROR_API_KEY/,
    },
    {
      id: 'custom-vercel-oidc-mirror',
      conf: { baseURL: 'https://proxy.example.com/v1' },
      credentials: { VERCEL_OIDC_TOKEN: 'oidc-token' },
      expectedRef: /CUSTOM_VERCEL_OIDC_MIRROR_API_KEY/,
    },
    {
      id: 'company-opencode-mirror',
      conf: { baseURL: 'https://proxy.example.com/v1' },
      credentials: { OPENCODE_GO_API_KEY: 'go-key', OPENCODE_API_KEY: 'plain-key' },
      expectedRef: /COMPANY_OPENCODE_MIRROR_API_KEY/,
    },
  ]

  for (const item of cases) {
    await withCredits(t, {
      credentials: item.credentials,
      host: { descriptors: [providerDescriptor(item.id, item.conf)], selection: { provider: item.id } },
      handler: () => jsonResponse(CREDITS),
    }, async ({ server, upstream }) => {
      const { body } = await server.get(USAGE_PATH)
      assert.equal(body.ok, false, `${item.id} must not receive a vendor-wide key`)
      assert.equal(body.error, 'credentials-missing')
      assert.match(body.message, item.expectedRef)
      assert.equal(upstream.calls.length, 0)
    })
  }
})

test('credentials: custom mirrors still work with their own explicit or conventional route key', async (t) => {
  const cases = [
    { id: 'custom-vercel-mirror', conf: { baseURL: 'https://proxy.example.com/v1', apiKeyEnv: 'MY_MIRROR_KEY' }, key: 'explicit-key', expected: 'explicit-key' },
    { id: 'custom-vercel-route', conf: { baseURL: 'https://proxy.example.com/v1' }, key: 'conventional-key', expected: 'conventional-key' },
  ]
  for (const item of cases) {
    const credentials = { [item.conf.apiKeyEnv || 'CUSTOM_VERCEL_ROUTE_API_KEY']: item.key }
    await withCredits(t, {
      credentials,
      host: { descriptors: [providerDescriptor(item.id, item.conf)], selection: { provider: item.id } },
      handler: () => jsonResponse(CREDITS),
    }, async ({ server, upstream }) => {
      const { body } = await server.get(USAGE_PATH)
      assert.equal(body.ok, true, `${item.id}: ${body.message || ''}`)
      assert.equal(upstream.calls.length, 1)
      assert.equal(upstream.calls[0].init.headers.Authorization, `Bearer ${item.expected}`)
      assert.equal(upstream.calls[0].url, 'https://proxy.example.com/v1/credits')
    })
  }
})

test('credentials: official Vercel hosts still accept the documented vendor-wide fallbacks', async (t) => {
  const cases = [
    { id: 'vercel-official-key', conf: { baseURL: 'https://ai-gateway.vercel.sh/v1' }, credentials: { AI_GATEWAY_API_KEY: 'gateway-key' }, expected: 'gateway-key' },
    { id: 'vercel-official-oidc', conf: {}, credentials: { VERCEL_OIDC_TOKEN: 'oidc-token' }, expected: 'oidc-token' },
  ]
  for (const item of cases) {
    await withCredits(t, {
      credentials: item.credentials,
      host: { descriptors: [providerDescriptor(item.id, item.conf)], selection: { provider: item.id } },
      handler: () => jsonResponse(CREDITS),
    }, async ({ server, upstream }) => {
      const { body } = await server.get(USAGE_PATH)
      assert.equal(body.ok, true, `${item.id}: ${body.message || ''}`)
      assert.equal(upstream.calls[0].init.headers.Authorization, `Bearer ${item.expected}`)
      assert.equal(upstream.calls[0].url, DEFAULT_URL)
    })
  }
})

test('credits: the 30s cache answers without touching upstream and refresh=1 bypasses it', async (t) => {
  const id = freshId('cache')
  await withCredits(t, {
    credentials: { VERCELAI_API_KEY: 'vck-test' },
    host: { descriptors: [providerDescriptor(id, { apiKeyEnv: 'VERCELAI_API_KEY' })], selection: { provider: id } },
    handler: () => jsonResponse(CREDITS),
  }, async ({ server, upstream }) => {
    const first = await server.get(USAGE_PATH)
    const second = await server.get(USAGE_PATH)
    assert.equal(upstream.calls.length, 1)
    assert.equal(second.body.fetchedAt, first.body.fetchedAt)

    const forced = await server.get(`${USAGE_PATH}?refresh=1`)
    assert.equal(upstream.calls.length, 2)
    assert.equal(forced.body.ok, true)
  })
})

test('credits: concurrent refreshes collapse into one upstream request', async (t) => {
  const id = freshId('dedupe')
  const gate = deferred()
  await withCredits(t, {
    credentials: { VERCELAI_API_KEY: 'vck-test' },
    host: { descriptors: [providerDescriptor(id, { apiKeyEnv: 'VERCELAI_API_KEY' })], selection: { provider: id } },
    handler: async () => {
      await gate.promise
      return jsonResponse(CREDITS)
    },
  }, async ({ server, upstream }) => {
    const first = server.get(`${USAGE_PATH}?refresh=1`)
    await waitFor(() => upstream.calls.length === 1, 'first upstream call')
    const second = server.get(`${USAGE_PATH}?refresh=1`)
    await new Promise((resolve) => setTimeout(resolve, 30))
    gate.resolve()
    const [a, b] = await Promise.all([first, second])
    assert.equal(a.body.ok, true)
    assert.equal(b.body.ok, true)
    assert.equal(upstream.calls.length, 1)
  })
})

const URL_CASES = [
  ['explicit /v1/credits', 'https://ai-gateway.vercel.sh/v1/credits', 'https://ai-gateway.vercel.sh/v1/credits'],
  ['/v1 base', 'https://ai-gateway.vercel.sh/v1', 'https://ai-gateway.vercel.sh/v1/credits'],
  ['/v1 base with trailing slash', 'https://ai-gateway.vercel.sh/v1/', 'https://ai-gateway.vercel.sh/v1/credits'],
  ['gateway root', 'https://ai-gateway.vercel.sh', 'https://ai-gateway.vercel.sh/v1/credits'],
  ['no baseUrl at all', undefined, DEFAULT_URL],
  ['custom mirror with /v1', 'https://proxy.example.com/v1', 'https://proxy.example.com/v1/credits'],
  ['custom mirror without /v1', 'https://proxy.example.com', 'https://proxy.example.com/v1/credits'],
]

for (const [label, baseURL, expected] of URL_CASES) {
  test(`credits url: ${label}`, async (t) => {
    const id = freshId(`url-${URL_CASES.findIndex((entry) => entry[0] === label)}`)
    await withCredits(t, {
      credentials: { VERCELAI_API_KEY: 'vck-test' },
      host: {
        descriptors: [providerDescriptor(id, { apiKeyEnv: 'VERCELAI_API_KEY', ...(baseURL === undefined ? {} : { baseURL }) })],
        selection: { provider: id },
      },
      handler: () => jsonResponse(CREDITS),
    }, async ({ server, upstream }) => {
      const { body } = await server.get(USAGE_PATH)
      assert.equal(body.ok, true)
      assert.equal(upstream.calls[0].url, expected)
    })
  })
}
