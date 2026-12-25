import test from 'node:test'
import assert from 'node:assert/strict'

import {
  createHost,
  installUpstream,
  jsonResponse,
  providerDescriptor,
  startServer,
} from './harness.mjs'

const USAGE_PATH = '/api/opencode-go-quota/usage'
const PROVIDERS_PATH = '/api/opencode-go-quota/providers'

let sequence = 0
function freshId(label) {
  sequence += 1
  return `${label}-case-${sequence}`
}

async function withProvider(t, options, run) {
  const upstream = installUpstream(options.handler)
  t.after(() => upstream.restore())
  const { routes } = createHost({
    credentials: options.credentials || {},
    descriptors: [providerDescriptor(options.id, options.conf || {})],
    registered: options.registered || [],
    selection: options.selection || { provider: options.id },
  })
  const server = await startServer(routes)
  try {
    await run({ server, upstream })
  } finally {
    await server.close()
  }
}

test('providers: maps the supported entries from the installed DSH pi-ai catalog', async (t) => {
  const rows = [
    ['deepseek', 'deepseek', 'DeepSeek', 'DEEPSEEK_API_KEY'],
    ['moonshotai', 'moonshot', 'Moonshot AI', 'MOONSHOT_API_KEY'],
    ['moonshotai-cn', 'moonshot', 'Moonshot AI CN', 'MOONSHOT_API_KEY'],
    ['openrouter', 'openrouter', 'OpenRouter', 'OPENROUTER_API_KEY'],
    ['huggingface', 'huggingface', 'Hugging Face', 'HF_TOKEN'],
    ['xiaomi', 'xiaomi', 'Xiaomi', 'XIAOMI_API_KEY'],
    ['xiaomi-token-plan-cn', 'xiaomi-token-plan', 'Xiaomi Token Plan CN', 'XIAOMI_TOKEN_PLAN_CN_API_KEY'],
    ['minimax', 'minimax-plan', 'MiniMax', 'MINIMAX_API_KEY'],
    ['minimax-cn', 'minimax-plan', 'MiniMax CN', 'MINIMAX_CN_API_KEY'],
    ['zai', 'zai-plan', 'Z.AI', 'ZAI_API_KEY'],
    ['zai-coding-cn', 'zai-plan', 'Z.AI Coding CN', 'ZAI_CODING_CN_API_KEY'],
    ['opencode', 'unsupported', 'OpenCode Zen', 'OPENCODE_API_KEY'],
    ['xiaomi-token-plan-sgp', 'unsupported', 'Xiaomi Token Plan Sgp', 'XIAOMI_TOKEN_PLAN_SGP_API_KEY'],
  ]
  const descriptors = rows.map(([id]) => providerDescriptor(id, {}))
  const upstream = installUpstream(() => jsonResponse({}))
  t.after(() => upstream.restore())
  const { routes } = createHost({ descriptors })
  const server = await startServer(routes)
  try {
    const { body } = await server.get(PROVIDERS_PATH)
    assert.equal(body.ok, true)
    assert.deepEqual(body.providers.map((provider) => provider.id), rows.map(([id]) => id))
    rows.forEach(([id, kind, displayName, credentialRef], index) => {
      const provider = body.providers[index]
      assert.equal(provider.kind, kind, `${id} dialect`)
      assert.equal(provider.displayName, displayName, `${id} display name`)
      assert.equal(provider.credentialRef, credentialRef, `${id} credential ref`)
    })
    assert.equal(upstream.calls.length, 0)
  } finally {
    await server.close()
  }
})

test('deepseek: reads documented CNY balance into a wallet with total/cash/granted roles', async (t) => {
  const id = freshId('deepseek')
  await withProvider(t, {
    id,
    conf: { baseURL: 'https://api.deepseek.com' },
    credentials: { DEEPSEEK_API_KEY: 'ds-key' },
    handler: () => jsonResponse({
      is_available: true,
      balance_infos: [{ currency: 'CNY', total_balance: '110.00', granted_balance: '10.00', topped_up_balance: '100.00' }],
    }),
  }, async ({ server, upstream }) => {
    const { body } = await server.get(USAGE_PATH)
    assert.equal(body.ok, true)
    assert.equal(body.kind, 'wallet')
    assert.equal(body.product, '账户余额')
    assert.equal(body.provider, id)
    assert.equal(typeof body.fetchedAt, 'number')
    assert.deepEqual(body.wallet.items, [
      { id: '0-total', label: '总余额', amount: 110, currency: 'CNY', primary: true },
      { id: '0-topped-up', label: '充值余额', amount: 100, currency: 'CNY' },
      { id: '0-granted', label: '赠送余额', amount: 10, currency: 'CNY' },
    ])
    assert.equal(upstream.calls.length, 1)
    assert.equal(upstream.calls[0].url, 'https://api.deepseek.com/user/balance')
    assert.equal(upstream.calls[0].init.headers.Authorization, 'Bearer ds-key')
  })
})

test('deepseek: multiple currency balances stay separate and never get summed together', async (t) => {
  const id = freshId('deepseek-multi')
  await withProvider(t, {
    id,
    conf: { baseURL: 'https://api.deepseek.com/v1' },
    credentials: { DEEPSEEK_API_KEY: 'ds-key' },
    handler: () => jsonResponse({
      is_available: true,
      balance_infos: [
        { currency: 'CNY', total_balance: '110.00', granted_balance: '10.00', topped_up_balance: '100.00' },
        { currency: 'USD', total_balance: '5.50', granted_balance: '0.50', topped_up_balance: '5.00' },
      ],
    }),
  }, async ({ server }) => {
    const { body } = await server.get(USAGE_PATH)
    assert.equal(body.ok, true)
    assert.deepEqual(body.wallet.items.filter((item) => item.primary).map((item) => [item.label, item.amount, item.currency]), [
      ['CNY 总余额', 110, 'CNY'],
      ['USD 总余额', 5.5, 'USD'],
    ])
    assert.equal(body.wallet.items.length, 6)
    assert.deepEqual(body.wallet.items.map((item) => item.label), ['CNY 总余额', 'CNY 充值余额', 'CNY 赠送余额', 'USD 总余额', 'USD 充值余额', 'USD 赠送余额'])
  })
})

test('moonshot: international balance is USD and CN balance is CNY', async (t) => {
  const payload = {
    code: 0,
    status: true,
    scode: '0x0',
    data: { available_balance: 49.58894, voucher_balance: 46.58893, cash_balance: 3.00001 },
  }
  for (const item of [
    { label: 'moonshot-global', baseURL: 'https://api.moonshot.ai/v1', currency: 'USD', url: 'https://api.moonshot.ai/v1/users/me/balance' },
    { label: 'moonshot-cn', baseURL: 'https://api.moonshot.cn/v1', currency: 'CNY', url: 'https://api.moonshot.cn/v1/users/me/balance' },
  ]) {
    const id = freshId(item.label)
    await withProvider(t, {
      id,
      conf: { baseURL: item.baseURL },
      credentials: { MOONSHOT_API_KEY: 'ms-key' },
      handler: () => jsonResponse(payload),
    }, async ({ server, upstream }) => {
      const { body } = await server.get(USAGE_PATH)
      assert.equal(body.ok, true, body.message)
      assert.equal(body.kind, 'wallet')
      assert.equal(body.product, '账户余额')
      assert.deepEqual(body.wallet.items, [
        { id: 'available', label: '可用余额', amount: 49.58894, currency: item.currency, primary: true },
        { id: 'voucher', label: '代金券余额', amount: 46.58893, currency: item.currency },
        { id: 'cash', label: '现金余额', amount: 3.00001, currency: item.currency },
      ])
      assert.equal(upstream.calls[0].url, item.url)
      assert.equal(upstream.calls[0].init.headers.Authorization, 'Bearer ms-key')
    })
  }
})

test('moonshot: in-band failure envelopes and missing balance fields are not shown as money', async (t) => {
  const cases = [
    { payload: { code: 123, status: false, data: { available_balance: 1, voucher_balance: 0, cash_balance: 1 } }, error: 'upstream-error', message: /code 123/ },
    { payload: { code: 0, status: true, data: {} }, error: 'no-balance', message: /余额/ },
  ]
  for (const [index, item] of cases.entries()) {
    const id = freshId(`moonshot-bad-${index}`)
    await withProvider(t, {
      id,
      conf: { baseURL: 'https://api.moonshot.ai/v1' },
      credentials: { MOONSHOT_API_KEY: 'ms-key' },
      handler: () => jsonResponse(item.payload),
    }, async ({ server }) => {
      const { body } = await server.get(USAGE_PATH)
      assert.equal(body.ok, false)
      assert.equal(body.error, item.error)
      assert.match(body.message, item.message)
    })
  }
})

test('openrouter: /key reports per-key limit, remaining cap and cumulative usage, not an invented account balance', async (t) => {
  const limitedId = freshId('openrouter-limited')
  await withProvider(t, {
    id: limitedId,
    conf: { baseURL: 'https://openrouter.ai/api/v1' },
    credentials: { OPENROUTER_API_KEY: 'or-key' },
    handler: () => jsonResponse({
      data: { label: 'agent', limit: 20, limit_reset: 'monthly', limit_remaining: 7.5, usage: 52.25, usage_daily: 1.25, usage_weekly: 4.5, usage_monthly: 12.5 },
    }),
  }, async ({ server, upstream }) => {
    const { body } = await server.get(USAGE_PATH)
    assert.equal(body.ok, true)
    assert.equal(body.kind, 'wallet')
    assert.equal(body.product, '密钥用量')
    assert.deepEqual(body.wallet.items, [
      { id: 'remaining', label: '密钥剩余', amount: 7.5, currency: 'USD', primary: true },
      { id: 'limit', label: '密钥限额', amount: 20, currency: 'USD' },
      { id: 'usage', label: '累计已用', amount: 52.25, currency: 'USD' },
    ])
    assert.equal(upstream.calls[0].url, 'https://openrouter.ai/api/v1/key')
    assert.equal(upstream.calls[0].init.headers.Authorization, 'Bearer or-key')
  })

  const unlimitedId = freshId('openrouter-unlimited')
  await withProvider(t, {
    id: unlimitedId,
    conf: { baseURL: 'https://openrouter.ai/api/v1' },
    credentials: { OPENROUTER_API_KEY: 'or-key' },
    handler: () => jsonResponse({
      data: { label: 'agent', limit: null, limit_remaining: null, limit_reset: null, usage: 52.25, usage_daily: 1.25, usage_weekly: 4.5, usage_monthly: 12.5 },
    }),
  }, async ({ server }) => {
    const { body } = await server.get(USAGE_PATH)
    assert.equal(body.ok, true)
    assert.deepEqual(body.wallet.items, [
      { id: 'usage', label: '累计已用', amount: 52.25, currency: 'USD', primary: true },
      { id: 'monthly', label: '本月已用', amount: 12.5, currency: 'USD' },
      { id: 'daily', label: '今日已用', amount: 1.25, currency: 'USD' },
    ])
  })
})

test('huggingface: credits balance and its included/purchased buckets are preserved in USD', async (t) => {
  const id = freshId('hf')
  await withProvider(t, {
    id,
    conf: { baseURL: 'https://router.huggingface.co/v1' },
    credentials: { HF_TOKEN: 'hf-key' },
    handler: () => jsonResponse({
      balanceUsd: 42.75,
      billingMode: 'prepaid',
      balances: [
        { name: 'Monthly included credits', type: 'included', balanceUsd: 10, expiresAt: '2026-12-31T23:59:59Z' },
        { name: 'Purchased credits', type: 'purchased', balanceUsd: 32.75, expiresAt: '2027-06-30T23:59:59Z' },
      ],
    }),
  }, async ({ server, upstream }) => {
    const { body } = await server.get(USAGE_PATH)
    assert.equal(body.ok, true)
    assert.equal(body.kind, 'wallet')
    assert.equal(body.product, 'Credits 余额')
    assert.deepEqual(body.wallet.items, [
      { id: 'balance', label: 'Credits 余额', amount: 42.75, currency: 'USD', primary: true },
      { id: 'balance-0', label: '包含额度', amount: 10, currency: 'USD' },
      { id: 'balance-1', label: '已购额度', amount: 32.75, currency: 'USD' },
    ])
    assert.equal(upstream.calls[0].url, 'https://huggingface.co/api/settings/billing/credits')
    assert.equal(upstream.calls[0].init.headers.Authorization, 'Bearer hf-key')
  })
})

test('xiaomi: pay-as-you-go balance exposes total/cash/gift plus nonzero credit details only', async (t) => {
  const id = freshId('xiaomi-payg')
  await withProvider(t, {
    id,
    conf: { baseURL: 'https://api.xiaomimimo.com/v1' },
    credentials: { XIAOMI_API_KEY: 'sk-xm' },
    handler: () => jsonResponse({
      object: 'balance',
      is_available: true,
      balance_infos: [{
        currency: 'CNY',
        cash_balance: '100.50',
        gift_balance: '20.00',
        frozen_balance: '0.00',
        credit_limit: '500.00',
        credit_available: '380.00',
        total_available: '500.50',
      }],
    }),
  }, async ({ server, upstream }) => {
    const { body } = await server.get(USAGE_PATH)
    assert.equal(body.ok, true)
    assert.equal(body.kind, 'wallet')
    assert.equal(body.product, '账户余额')
    assert.deepEqual(body.wallet.items, [
      { id: '0-available', label: '可用余额', amount: 500.5, currency: 'CNY', primary: true },
      { id: '0-cash', label: '现金余额', amount: 100.5, currency: 'CNY' },
      { id: '0-gift', label: '赠金余额', amount: 20, currency: 'CNY' },
      { id: '0-credit', label: '可用授信', amount: 380, currency: 'CNY' },
    ])
    assert.equal(upstream.calls[0].url, 'https://api.xiaomimimo.com/v1/platform/balance')
    assert.equal(upstream.calls[0].init.headers.Authorization, 'Bearer sk-xm')
  })

  const frozenId = freshId('xiaomi-payg-frozen')
  await withProvider(t, {
    id: frozenId,
    conf: { baseURL: 'https://api.xiaomimimo.com/v1' },
    credentials: { XIAOMI_API_KEY: 'sk-xm' },
    handler: () => jsonResponse({
      object: 'balance',
      is_available: true,
      balance_infos: [{
        currency: 'CNY',
        cash_balance: '100.50',
        gift_balance: '20.00',
        frozen_balance: '100.00',
        credit_available: '380.00',
        total_available: '500.50',
      }],
    }),
  }, async ({ server }) => {
    const { body } = await server.get(USAGE_PATH)
    assert.equal(body.ok, true)
    assert.equal(body.wallet.items[0].amount, 400.5, 'primary spendable amount = total_available - frozen_balance')
    assert.deepEqual(body.wallet.items.find((item) => item.id === '0-frozen'), { id: '0-frozen', label: '冻结金额', amount: 100, currency: 'CNY' })
  })
})

test('xiaomi token plan: used/total Credits become one percentage window with a UTC reset time', async (t) => {
  const id = freshId('xiaomi-plan')
  await withProvider(t, {
    id,
    conf: { baseURL: 'https://token-plan-cn.xiaomimimo.com/v1' },
    credentials: { XIAOMI_TOKEN_PLAN_CN_API_KEY: 'tp-xm' },
    handler: () => jsonResponse({
      object: 'token_plan',
      plan_code: 'pro',
      period: { start_at: '2026-09-21 23:59:59', end_at: '2027-09-21 23:59:59' },
      quota: { total_credits: 10000000, used_credits: 1500000, remaining_credits: 8500000 },
      auto_renew: false,
      claw_enabled: false,
    }),
  }, async ({ server, upstream }) => {
    const { body } = await server.get(USAGE_PATH)
    assert.equal(body.ok, true)
    assert.equal(body.kind, 'quota')
    assert.equal(body.product, 'Token Plan')
    assert.deepEqual(body.periods, [{
      id: 'credits',
      label: 'Token Plan',
      percent: 15,
      resetsAt: '2027-09-21T23:59:59.000Z',
    }])
    assert.equal(upstream.calls[0].url, 'https://token-plan-cn.xiaomimimo.com/v1/platform/token_plan')
    assert.equal(upstream.calls[0].init.headers.Authorization, 'Bearer tp-xm')
  })
})

test('minimax M Plan: reads both regions, parses percent strings, epoch-ms resets and exhausted status', async (t) => {
  const payload = {
    model_remains: [{
      model_name: 'general',
      current_interval_used_percent: '8%',
      current_interval_total_percent: '100%',
      current_interval_status: 1,
      end_time: 1796731215319,
      current_weekly_used_percent: '19%',
      current_weekly_total_percent: '100%',
      current_weekly_status: 2,
      weekly_end_time: 1797274352477,
    }],
    base_resp: { status_code: 0, status_msg: 'success' },
  }
  for (const item of [
    { label: 'minimax-global', baseURL: 'https://api.minimax.io/anthropic', keyRef: 'MINIMAX_API_KEY', expectedURL: 'https://api.minimax.io/backend/account/token_plan/remains_percent' },
    { label: 'minimax-cn-plan', baseURL: 'https://api.minimax.cn/anthropic', keyRef: 'MINIMAX_CN_API_KEY', expectedURL: 'https://api.minimax.cn/backend/account/token_plan/remains_percent' },
  ]) {
    const id = freshId(item.label)
    await withProvider(t, {
      id,
      conf: { baseURL: item.baseURL },
      credentials: { [item.keyRef]: 'plan-key' },
      handler: () => jsonResponse(payload),
    }, async ({ server, upstream }) => {
      const { body } = await server.get(USAGE_PATH)
      assert.equal(body.ok, true, body.message)
      assert.equal(body.kind, 'quota')
      assert.equal(body.product, 'M Plan')
      assert.deepEqual(body.periods, [
        { id: 'interval', label: '5 小时', percent: 8, resetsAt: new Date(1796731215319).toISOString() },
        { id: 'weekly', label: '每周', percent: 100, resetsAt: new Date(1797274352477).toISOString() },
      ])
      assert.equal(upstream.calls[0].url, item.expectedURL)
      assert.equal(upstream.calls[0].init.headers.Authorization, 'Bearer plan-key')
    })
  }
})

test('minimax M Plan: Scale weekly-only payloads omit the 5-hour row; in-band key errors are surfaced', async (t) => {
  const scaleId = freshId('minimax-scale')
  await withProvider(t, {
    id: scaleId,
    conf: { baseURL: 'https://api.minimax.io/anthropic' },
    credentials: { MINIMAX_API_KEY: 'plan-key' },
    handler: () => jsonResponse({
      model_remains: [{
        model_name: 'general',
        current_interval_used_percent: '0%', current_interval_status: 3,
        current_weekly_used_percent: '42%', current_weekly_status: 1, weekly_end_time: 1797274352477,
      }],
      base_resp: { status_code: 0, status_msg: 'success' },
    }),
  }, async ({ server }) => {
    const { body } = await server.get(USAGE_PATH)
    assert.equal(body.ok, true)
    assert.deepEqual(body.periods, [{ id: 'weekly', label: '每周', percent: 42, resetsAt: new Date(1797274352477).toISOString() }])
  })

  const badId = freshId('minimax-bad')
  await withProvider(t, {
    id: badId,
    conf: { baseURL: 'https://api.minimax.io/anthropic' },
    credentials: { MINIMAX_API_KEY: 'ordinary-payg-key' },
    handler: () => jsonResponse({ base_resp: { status_code: 1003, status_msg: 'invalid plan key' } }),
  }, async ({ server }) => {
    const { body } = await server.get(USAGE_PATH)
    assert.equal(body.ok, false)
    assert.equal(body.error, 'upstream-error')
    assert.match(body.message, /invalid plan key/)
  })
})

test('zai Coding Plan: parses CREDIT_LIMIT 5h/weekly windows, sends raw Authorization, and skips MCP counters', async (t) => {
  const payload = {
    code: 200,
    msg: 'Operation successful',
    success: true,
    data: {
      level: 'lite',
      limits: [
        { type: 'CREDIT_LIMIT', unit: 3, number: 5, usage: 2000, currentValue: 71, remaining: 1929, percentage: 3, nextResetTime: 1786073946574 },
        { type: 'CREDIT_LIMIT', unit: 6, number: 1, usage: 10000, currentValue: 5207, remaining: 4792, percentage: 52, nextResetTime: 1786660486998 },
        { type: 'TIME_LIMIT', percentage: 12, currentValue: 12, usage: 100, nextResetTime: 1786660486998 },
      ],
    },
  }
  for (const item of [
    { label: 'zai-global', baseURL: 'https://api.z.ai/api/coding/paas/v4', keyRef: 'ZAI_API_KEY', expectedURL: 'https://api.z.ai/api/monitor/usage/quota/limit' },
    { label: 'zai-cn', baseURL: 'https://open.bigmodel.cn/api/coding/paas/v4', keyRef: 'ZAI_CODING_CN_API_KEY', expectedURL: 'https://open.bigmodel.cn/api/monitor/usage/quota/limit' },
  ]) {
    const id = freshId(item.label)
    await withProvider(t, {
      id,
      conf: { baseURL: item.baseURL },
      credentials: { [item.keyRef]: 'coding-key' },
      handler: () => jsonResponse(payload),
    }, async ({ server, upstream }) => {
      const { body } = await server.get(USAGE_PATH)
      assert.equal(body.ok, true, body.message)
      assert.equal(body.kind, 'quota')
      assert.equal(body.product, 'Coding Plan')
      assert.deepEqual(body.periods, [
        { id: 'limit-0', label: '5 小时', percent: 3, resetsAt: new Date(1786073946574).toISOString() },
        { id: 'limit-1', label: '每周', percent: 52, resetsAt: new Date(1786660486998).toISOString() },
      ])
      assert.equal(upstream.calls[0].url, item.expectedURL)
      assert.equal(upstream.calls[0].init.headers.Authorization, 'coding-key', 'Z.AI expects the full key without a Bearer prefix')
    })
  }
})

test('zai Coding Plan: legacy TOKENS_LIMIT stays supported while unknown-only or failed responses do not fabricate quota', async (t) => {
  const legacyId = freshId('zai-legacy')
  await withProvider(t, {
    id: legacyId,
    conf: { baseURL: 'https://api.z.ai/api/coding/paas/v4' },
    credentials: { ZAI_API_KEY: 'coding-key' },
    handler: () => jsonResponse({
      code: 200, success: true, msg: 'OK',
      data: { limits: [{ type: 'TOKENS_LIMIT', percentage: 18, nextResetTime: 1786073946574 }] },
    }),
  }, async ({ server }) => {
    const { body } = await server.get(USAGE_PATH)
    assert.equal(body.ok, true)
    assert.equal(body.periods[0].label, '5 小时')
    assert.equal(body.periods[0].percent, 18)
  })

  const badCases = [
    { id: freshId('zai-unknown'), payload: { code: 200, success: true, data: { limits: [{ type: 'TIME_LIMIT', percentage: 9 }] } }, error: 'no-quota', message: /Coding Plan/ },
    { id: freshId('zai-fail'), payload: { code: 401, success: false, msg: 'unauthorized key' }, error: 'upstream-error', message: /unauthorized key/ },
  ]
  for (const item of badCases) {
    await withProvider(t, {
      id: item.id,
      conf: { baseURL: 'https://api.z.ai/api/coding/paas/v4' },
      credentials: { ZAI_API_KEY: 'coding-key' },
      handler: () => jsonResponse(item.payload),
    }, async ({ server }) => {
      const { body } = await server.get(USAGE_PATH)
      assert.equal(body.ok, false)
      assert.equal(body.error, item.error)
      assert.match(body.message, item.message)
    })
  }
})

test('balances: malformed payloads are structured errors and never poison the cache', async (t) => {
  const badId = freshId('deepseek-bad')
  await withProvider(t, {
    id: badId,
    conf: { baseURL: 'https://api.deepseek.com' },
    credentials: { DEEPSEEK_API_KEY: 'ds-key' },
    handler: () => jsonResponse({ is_available: false, balance_infos: [{ currency: 'CNY', total_balance: 'not-a-number' }] }),
  }, async ({ server }) => {
    const { body } = await server.get(USAGE_PATH)
    assert.equal(body.ok, false)
    assert.equal(body.error, 'no-balance')
    assert.match(body.message, /余额/)
  })

  const badOpenRouter = freshId('openrouter-bad')
  await withProvider(t, {
    id: badOpenRouter,
    conf: { baseURL: 'https://openrouter.ai/api/v1' },
    credentials: { OPENROUTER_API_KEY: 'or-key' },
    handler: () => new Response('{"data":', { status: 200 }),
  }, async ({ server }) => {
    const { body } = await server.get(USAGE_PATH)
    assert.equal(body.ok, false)
    assert.equal(body.error, 'not-json')
  })
})

test('defaults: each canonical pi-ai id uses its documented endpoint without a configured baseURL', async (t) => {
  const cases = [
    { id: 'deepseek', ref: 'DEEPSEEK_API_KEY', url: 'https://api.deepseek.com/user/balance', payload: { balance_infos: [{ currency: 'CNY', total_balance: '1.00', granted_balance: '0.00', topped_up_balance: '1.00' }] } },
    { id: 'moonshotai', ref: 'MOONSHOT_API_KEY', url: 'https://api.moonshot.ai/v1/users/me/balance', payload: { code: 0, status: true, data: { available_balance: 1, voucher_balance: 0, cash_balance: 1 } } },
    { id: 'moonshotai-cn', ref: 'MOONSHOT_API_KEY', url: 'https://api.moonshot.cn/v1/users/me/balance', payload: { code: 0, status: true, data: { available_balance: 1, voucher_balance: 0, cash_balance: 1 } } },
    { id: 'openrouter', ref: 'OPENROUTER_API_KEY', url: 'https://openrouter.ai/api/v1/key', payload: { data: { limit: null, limit_remaining: null, usage: 1.25, usage_monthly: 0.5, usage_daily: 0.1 } } },
    { id: 'huggingface', ref: 'HF_TOKEN', url: 'https://huggingface.co/api/settings/billing/credits', payload: { balanceUsd: 2.5, billingMode: 'prepaid', balances: [] } },
    { id: 'xiaomi', ref: 'XIAOMI_API_KEY', url: 'https://api.xiaomimimo.com/v1/platform/balance', payload: { object: 'balance', balance_infos: [{ currency: 'CNY', cash_balance: '1', gift_balance: '0', total_available: '1' }] } },
    { id: 'xiaomi-token-plan-cn', ref: 'XIAOMI_TOKEN_PLAN_CN_API_KEY', url: 'https://token-plan-cn.xiaomimimo.com/v1/platform/token_plan', payload: { object: 'token_plan', period: { end_at: '2027-01-01 00:00:00' }, quota: { total_credits: 100, used_credits: 10, remaining_credits: 90 } } },
    { id: 'minimax', ref: 'MINIMAX_API_KEY', url: 'https://api.minimax.io/backend/account/token_plan/remains_percent', payload: { model_remains: [{ model_name: 'general', current_interval_used_percent: '5%', current_interval_status: 1, current_weekly_used_percent: '9%', current_weekly_status: 1 }], base_resp: { status_code: 0 } } },
    { id: 'minimax-cn', ref: 'MINIMAX_CN_API_KEY', url: 'https://api.minimax.cn/backend/account/token_plan/remains_percent', payload: { model_remains: [{ model_name: 'general', current_interval_used_percent: '5%', current_interval_status: 1, current_weekly_used_percent: '9%', current_weekly_status: 1 }], base_resp: { status_code: 0 } } },
    { id: 'zai', ref: 'ZAI_API_KEY', url: 'https://api.z.ai/api/monitor/usage/quota/limit', payload: { code: 200, success: true, data: { limits: [{ type: 'TOKENS_LIMIT', percentage: 5 }] } } },
    { id: 'zai-coding-cn', ref: 'ZAI_CODING_CN_API_KEY', url: 'https://open.bigmodel.cn/api/monitor/usage/quota/limit', payload: { code: 200, success: true, data: { limits: [{ type: 'TOKENS_LIMIT', percentage: 5 }] } } },
  ]
  for (const item of cases) {
    await withProvider(t, {
      id: item.id,
      conf: {},
      credentials: { [item.ref]: 'test-key' },
      handler: () => jsonResponse(item.payload),
    }, async ({ server, upstream }) => {
      // refresh=1 bypasses the 30s cache; several canonical ids are reused by earlier credential cases.
      const { body } = await server.get(`${USAGE_PATH}?refresh=1`)
      assert.equal(body.ok, true, `${item.id}: ${body.message || ''}`)
      assert.equal(upstream.calls[0].url, item.url, `${item.id} endpoint`)
      assert.equal(upstream.calls[0].init.headers.Authorization, item.id.startsWith('zai') ? 'test-key' : 'Bearer test-key')
      if (item.id === 'moonshotai-cn') assert.equal(body.wallet.items[0].currency, 'CNY')
      if (item.id === 'moonshotai') assert.equal(body.wallet.items[0].currency, 'USD')
    })
  }
})

test('credentials: new official hosts accept vendor refs; off-host mirrors need an explicit apiKeyEnv', async (t) => {
  const official = freshId('deepseek-official')
  await withProvider(t, {
    id: official,
    conf: { baseURL: 'https://api.deepseek.com' },
    credentials: { DEEPSEEK_API_KEY: 'official-fallback' },
    handler: () => jsonResponse({ balance_infos: [{ currency: 'CNY', total_balance: '1.00', granted_balance: '0', topped_up_balance: '1.00' }] }),
  }, async ({ server, upstream }) => {
    const { body } = await server.get(USAGE_PATH)
    assert.equal(body.ok, true, body.message)
    assert.equal(upstream.calls[0].init.headers.Authorization, 'Bearer official-fallback')
  })

  await withProvider(t, {
    id: 'deepseek',
    conf: { baseURL: 'https://proxy.example.com/v1' },
    credentials: { DEEPSEEK_API_KEY: 'do-not-send' },
    handler: () => jsonResponse({}),
  }, async ({ server, upstream }) => {
    const { body } = await server.get(`${USAGE_PATH}?refresh=1`)
    assert.equal(body.ok, false)
    assert.equal(body.error, 'credentials-missing')
    assert.equal(upstream.calls.length, 0)
  })

  await withProvider(t, {
    id: 'deepseek',
    conf: { baseURL: 'https://proxy.example.com/v1', apiKeyEnv: 'MIRROR_KEY' },
    credentials: { MIRROR_KEY: 'mirror-only' },
    handler: () => jsonResponse({ balance_infos: [{ currency: 'CNY', total_balance: '1.00', granted_balance: '0', topped_up_balance: '1.00' }] }),
  }, async ({ server, upstream }) => {
    const { body } = await server.get(`${USAGE_PATH}?refresh=1`)
    assert.equal(body.ok, true, body.message)
    assert.equal(upstream.calls[0].url, 'https://proxy.example.com/user/balance')
    assert.equal(upstream.calls[0].init.headers.Authorization, 'Bearer mirror-only')
  })

  const blockedMirrors = [
    { id: 'huggingface', conf: { baseURL: 'https://proxy.example.com/v1' }, credentials: { HF_TOKEN: 'hf-secret' }, expectedRef: /HF_TOKEN/ },
    { id: 'moonshotai', conf: { baseURL: 'https://proxy.example.com/v1' }, credentials: { MOONSHOT_API_KEY: 'ms-secret' }, expectedRef: /MOONSHOT_API_KEY/ },
    { id: 'moonshotai-cn', conf: { baseURL: 'https://proxy.example.com/v1' }, credentials: { MOONSHOT_API_KEY: 'ms-secret' }, expectedRef: /MOONSHOT_API_KEY/ },
    { id: 'huggingface', conf: { baseURL: 'https://proxy.example.com/v1', apiKeyEnv: 'MIRROR_KEY' }, credentials: { HF_TOKEN: 'hf-secret' }, expectedRef: /MIRROR_KEY/ },
    { id: 'moonshotai', conf: { baseURL: 'https://proxy.example.com/v1', apiKeyEnv: 'MIRROR_KEY' }, credentials: { MOONSHOT_API_KEY: 'ms-secret' }, expectedRef: /MIRROR_KEY/ },
  ]
  for (const item of blockedMirrors) {
    await withProvider(t, {
      id: item.id,
      conf: item.conf,
      credentials: item.credentials,
      handler: () => jsonResponse({}),
    }, async ({ server, upstream }) => {
      const { body } = await server.get(`${USAGE_PATH}?refresh=1`)
      assert.equal(body.ok, false, `${item.id} must not send a product/vendor ref to an off-host mirror`)
      assert.equal(body.error, 'credentials-missing')
      assert.match(body.message, item.expectedRef)
      assert.equal(upstream.calls.length, 0)
    })
  }
})
