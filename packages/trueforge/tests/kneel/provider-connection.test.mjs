import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import test from 'node:test';
import { createOpenRouterConnectionRouter } from '../../src/apis/openRouterConnection.ts';
import { STANDALONE_REQUEST_CONTEXT } from '../../src/auth/identity.ts';
import { migrateSqliteToLatest } from '../../src/db/migrateSqlite.ts';
import { createSqliteDb } from '../../src/db/sqlite/client.ts';
import { SqliteModelProviderStore } from '../../src/db/sqlite/model-provider-store/SqliteModelProviderStore.ts';

const headers = {
  Origin: 'https://kneel.example',
  'Content-Type': 'application/json',
  'Sec-Fetch-Site': 'same-origin',
};

const chatModel = {
  context_length: 256000,
  top_provider: { max_completion_tokens: 10000 },
  architecture: { output_modalities: ['text'] },
  supported_parameters: ['tools'],
  endpoints: ['/api/v1/chat/completions'],
};

async function withOpenRouterApp({ models, run }) {
  const db = createSqliteDb(':memory:');
  try {
    await migrateSqliteToLatest(db);
    const store = new SqliteModelProviderStore(db);
    let subject = STANDALONE_REQUEST_CONTEXT.subject;
    let exchanged = 0;
    let challenge = '';
    async function fetcher(input, init) {
      if (input === 'https://openrouter.ai/api/v1/auth/keys') {
        exchanged++;
        const body = JSON.parse(init.body);
        assert.equal(body.code, 'provider-code');
        assert.equal(body.code_challenge_method, 'S256');
        assert.equal(createHash('sha256').update(body.code_verifier).digest('base64url'), challenge);
        assert.equal(init.redirect, 'error');
        return globalThis.Response.json({ key: 'private-test-key' });
      }
      assert.equal(input, 'https://openrouter.ai/api/v1/models/user');
      assert.equal(new globalThis.Headers(init.headers).get('authorization'), 'Bearer private-test-key');
      return globalThis.Response.json({ data: models });
    }
    const app = createOpenRouterConnectionRouter({
      resolveRequestContext: () => ({ ...STANDALONE_REQUEST_CONTEXT, subject }),
      resolveModelProviderStore: () => store,
      fetcher,
    });
    await run({
      app,
      store,
      setSubject(next) {
        subject = next;
      },
      setChallenge(next) {
        challenge = next;
      },
      exchanged: () => exchanged,
    });
  } finally {
    await db.destroy();
  }
}

async function startConnection(app) {
  const start = await app.request('/start', { method: 'POST', headers, body: '{}' });
  assert.equal(start.status, 200);
  const payload = await start.json();
  const cookie = start.headers.get('Set-Cookie');
  return { ...payload, cookie };
}

function finishConnection({ app, cookie, state }) {
  return app.request('/finish', {
    method: 'POST',
    headers: { ...headers, Cookie: cookie.split(';')[0] },
    body: JSON.stringify({ code: 'provider-code', state }),
  });
}

test('only the initiating operator can exchange a code and save discovered chat models', async () => {
  await withOpenRouterApp({
    models: [
      {
        ...chatModel,
        id: 'x-ai/grok-4.7',
        reasoning: { supported_efforts: ['xhigh', 'high', 'medium', 'low'] },
      },
      { ...chatModel, id: 'openai/gpt-4o' },
      {
        ...chatModel,
        id: 'google/gemini-2.0-flash:free',
        supported_parameters: ['tools', 'reasoning_effort'],
      },
      { ...chatModel, id: 'other/image-model', architecture: { output_modalities: ['image'] } },
      { ...chatModel, id: 'other/no-tools', supported_parameters: [] },
      { ...chatModel, id: 'x-ai/grok-4.7-mini', supported_parameters: [] },
      {
        ...chatModel,
        id: 'x-ai/grok-4.7:batch',
        endpoints: ['/api/v1/batches'],
        reasoning: { supported_efforts: ['high', 'medium', 'low'] },
      },
      {
        ...chatModel,
        id: 'other/embeddings',
        architecture: { output_modalities: ['embeddings'] },
        endpoints: ['/api/v1/embeddings'],
      },
    ],
    async run({ app, store, setSubject, setChallenge, exchanged }) {
      const { state, code_challenge, cookie } = await startConnection(app);
      setChallenge(code_challenge);
      assert.match(cookie, /^__Host-kneel_openrouter_connection=/);
      assert.match(cookie, /HttpOnly/);
      assert.match(cookie, /SameSite=Strict/);
      assert.equal((await finishConnection({ app, cookie, state: 'x'.repeat(43) })).status, 400);
      setSubject({ ...STANDALONE_REQUEST_CONTEXT.subject, id: 'other-operator' });
      assert.equal((await finishConnection({ app, cookie, state })).status, 400);
      assert.equal(exchanged(), 0);
      setSubject(STANDALONE_REQUEST_CONTEXT.subject);
      const done = await finishConnection({ app, cookie, state });
      assert.equal(done.status, 201, await done.clone().text());
      assert.deepEqual(await done.json(), { model_count: 3 });
      assert.match(done.headers.get('Set-Cookie'), /Max-Age=0/);
      assert.equal(exchanged(), 1);
      const [provider] = await store.listProviders({ tenant_id: STANDALONE_REQUEST_CONTEXT.tenant_id });
      assert.equal(provider.name, 'openrouter');
      assert.deepEqual(provider.manifest.auth, { api_key: 'private-test-key' });
      assert.deepEqual(provider.manifest.models, [
        {
          model_id: 'x-ai/grok-4.7',
          name: 'grok-4-7',
          properties: {
            context_length: 256000,
            max_output_tokens: 10000,
            reasoning_efforts: ['low', 'medium', 'high', 'xhigh'],
          },
        },
        {
          model_id: 'openai/gpt-4o',
          name: 'openai-gpt-4o',
          properties: { context_length: 256000, max_output_tokens: 10000 },
        },
        {
          model_id: 'google/gemini-2.0-flash:free',
          name: 'google-gemini-2-0-flash-free',
          properties: {
            context_length: 256000,
            max_output_tokens: 10000,
            reasoning_efforts: ['low', 'medium', 'high'],
          },
        },
      ]);
      assert.equal((await app.request('/start', { method: 'POST', headers, body: '{}' })).status, 409);
    },
  });
});

test('finish succeeds without Grok when other eligible chat models exist', async () => {
  await withOpenRouterApp({
    models: [
      {
        ...chatModel,
        id: 'anthropic/claude-sonnet-4',
        supported_parameters: ['tools', 'reasoning'],
      },
    ],
    async run({ app, store, setChallenge }) {
      const { state, code_challenge, cookie } = await startConnection(app);
      setChallenge(code_challenge);
      const done = await finishConnection({ app, cookie, state });
      assert.equal(done.status, 201, await done.clone().text());
      assert.deepEqual(await done.json(), { model_count: 1 });
      const [provider] = await store.listProviders({ tenant_id: STANDALONE_REQUEST_CONTEXT.tenant_id });
      assert.deepEqual(provider.manifest.models, [
        {
          model_id: 'anthropic/claude-sonnet-4',
          name: 'anthropic-claude-sonnet-4',
          properties: {
            context_length: 256000,
            max_output_tokens: 10000,
            reasoning_efforts: ['low', 'medium', 'high'],
          },
        },
      ]);
    },
  });
});

test('finish returns 422 when no eligible chat models exist', async () => {
  await withOpenRouterApp({
    models: [
      { ...chatModel, id: 'x-ai/grok-4.7', supported_parameters: [] },
      { ...chatModel, id: 'other/image-model', architecture: { output_modalities: ['image'] } },
    ],
    async run({ app, store, setChallenge }) {
      const { state, code_challenge, cookie } = await startConnection(app);
      setChallenge(code_challenge);
      const done = await finishConnection({ app, cookie, state });
      assert.equal(done.status, 422);
      assert.match(
        await done.text(),
        /This OpenRouter account has no compatible chat models that output text and support tools\./,
      );
      assert.equal((await store.listProviders({ tenant_id: STANDALONE_REQUEST_CONTEXT.tenant_id })).length, 0);
    },
  });
});
