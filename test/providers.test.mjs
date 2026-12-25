import test from 'node:test'
import assert from 'node:assert/strict'

import { createHost, startServer, providerDescriptor } from './harness.mjs'

async function withServer(options, run) {
  const { routes, effects } = createHost(options)
  const server = await startServer(routes)
  try {
    await run(server)
  } finally {
    await server.close()
    effects.forEach((effect) => effect.dispose?.())
  }
}

test('providers: reports every configured provider with its usage dialect', async (t) => {
  await withServer({
    descriptors: [
      providerDescriptor('openai', {
        baseURL: 'https://meinianda.top/v1',
        apiKeyEnv: 'OPENAI_API_KEY',
        models: [{ id: 'gpt-6-astra' }],
      }),
      providerDescriptor('opencode-go', {
        apiKeyEnv: 'OPENCODE_GO_API_KEY',
        models: [{ id: 'deepseek-v4.1-flash' }],
      }),
      providerDescriptor('anthropic', {}),
    ],
    selection: { provider: 'opencode-go', model: 'deepseek-v4.1-flash' },
    registered: [{ id: 'opencode-go', name: 'OpenCode Go' }],
  }, async (server) => {
    const { status, body } = await server.get('/api/opencode-go-quota/providers')
    assert.equal(status, 200)
    assert.equal(body.ok, true)
    assert.deepEqual(body.current, { provider: 'opencode-go', model: 'deepseek-v4.1-flash' })

    assert.deepEqual(body.providers.map((provider) => provider.id), ['openai', 'opencode-go', 'anthropic'])

    const [openai, go, anthropic] = body.providers
    assert.equal(openai.displayName, 'OpenAI', 'product alias wins over the registered route name')
    assert.equal(openai.kind, 'unsupported')
    assert.equal(openai.credentialRef, 'OPENAI_API_KEY')
    assert.deepEqual(openai.models, ['gpt-6-astra'])

    assert.equal(go.displayName, 'OpenCode Go')
    assert.equal(go.kind, 'opencode-go')
    assert.equal(go.credentialRef, 'OPENCODE_GO_API_KEY')

    assert.equal(anthropic.displayName, 'Anthropic')
    assert.equal(anthropic.kind, 'unsupported')
    assert.equal(anthropic.credentialRef, 'ANTHROPIC_API_KEY', 'falls back to the <ID>_API_KEY convention')
    assert.deepEqual(anthropic.models, [])
  })
})

test('providers: prefers the registered route name for unknown products', async (t) => {
  await withServer({
    descriptors: [providerDescriptor('my-gateway', { models: [{ id: 'x' }] })],
    registered: [{ id: 'my-gateway', name: 'My Gateway' }],
  }, async (server) => {
    const { body } = await server.get('/api/opencode-go-quota/providers')
    assert.equal(body.providers[0].displayName, 'My Gateway')
  })
})

test('providers: registered name identical to the id is prettified instead', async (t) => {
  await withServer({
    descriptors: [providerDescriptor('acme-ai', {})],
    registered: [{ id: 'acme-ai', name: 'ACME-AI' }],
  }, async (server) => {
    const { body } = await server.get('/api/opencode-go-quota/providers')
    assert.equal(body.providers[0].displayName, 'Acme AI')
  })
})

test('providers: only string model ids survive, non-string entries are dropped', async (t) => {
  await withServer({
    descriptors: [providerDescriptor('openai', {
      models: [{ id: 'gpt-6-astra' }, { id: 42 }, null, { name: 'no id' }],
    })],
  }, async (server) => {
    const { body } = await server.get('/api/opencode-go-quota/providers')
    assert.deepEqual(body.providers[0].models, ['gpt-6-astra'])
  })
})

test('providers: no configured providers is an empty success, not an error', async (t) => {
  await withServer({ descriptors: [] }, async (server) => {
    const { status, body } = await server.get('/api/opencode-go-quota/providers')
    assert.equal(status, 200)
    assert.equal(body.ok, true)
    assert.deepEqual(body.providers, [])
    assert.deepEqual(body.current, { provider: null, model: null })
  })
})

test('providers: a throwing settings service degrades to an empty list', async (t) => {
  await withServer({ describeThrows: true }, async (server) => {
    const { status, body } = await server.get('/api/opencode-go-quota/providers')
    assert.equal(status, 200)
    assert.equal(body.ok, true)
    assert.deepEqual(body.providers, [])
  })
})

test('providers: recognises Vercel AI Gateway by route id or gateway host', async (t) => {
  await withServer({
    descriptors: [
      providerDescriptor('vercelai', {
        displayName: 'Vercel AI',
        apiKeyEnv: 'VERCELAI_API_KEY',
        baseURL: 'https://ai-gateway.vercel.sh/v1',
        models: [{ id: 'deepseek/deepseek-v4.1-flash-1214' }],
      }),
      providerDescriptor('company-gateway', {
        apiKeyEnv: 'COMPANY_KEY',
        baseURL: 'https://ai-gateway.vercel.sh/v1',
      }),
      providerDescriptor('custom-vercel-mirror', {
        apiKeyEnv: 'MIRROR_KEY',
        baseURL: 'https://proxy.example.com/v1',
      }),
      providerDescriptor('plain-proxy', {
        baseURL: 'https://proxy.example.com/v1',
      }),
    ],
    selection: { provider: 'vercelai', model: 'deepseek/deepseek-v4.1-flash-1214' },
    registered: [
      { id: 'vercelai', name: 'Vercel AI' },
      { id: 'company-gateway', name: 'Company Gateway' },
    ],
  }, async (server) => {
    const { body } = await server.get('/api/opencode-go-quota/providers')
    assert.equal(body.ok, true)
    assert.deepEqual(body.current, { provider: 'vercelai', model: 'deepseek/deepseek-v4.1-flash-1214' })

    const [vercel, company, mirror, other] = body.providers
    assert.equal(vercel.displayName, 'Vercel AI')
    assert.equal(vercel.kind, 'vercel-ai-gateway')
    assert.equal(vercel.credentialRef, 'VERCELAI_API_KEY')
    assert.deepEqual(vercel.models, ['deepseek/deepseek-v4.1-flash-1214'])

    assert.equal(company.displayName, 'Company Gateway', 'registered route label is kept for non-alias ids')
    assert.equal(company.kind, 'vercel-ai-gateway', 'gateway hostname is enough to choose the dialect')
    assert.equal(company.credentialRef, 'COMPANY_KEY')

    assert.equal(mirror.kind, 'vercel-ai-gateway', 'an explicit vercel route with a mirror baseURL stays Vercel')
    assert.equal(mirror.credentialRef, 'MIRROR_KEY')
    assert.equal(other.kind, 'unsupported', 'an ordinary OpenAI-compatible proxy is not guessed to be Vercel')
    assert.equal(other.credentialRef, 'PLAIN_PROXY_API_KEY')
  })
})
