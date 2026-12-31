import { OpenAPIHono } from '@hono/zod-openapi';
import { SUPPORTED_REASONING_EFFORTS } from '@truefoundry/trueforge-core/core';
import type { Context } from 'hono';
import { deleteCookie, getCookie, setCookie } from 'hono/cookie';
import { HTTPException } from 'hono/http-exception';
import { createHash, randomBytes } from 'node:crypto';
import { z } from 'zod';
import type { ResolveRequestContext } from '../auth/identity';
import { ModelProviderNameConflictError, type IModelProviderStore } from '../db/modelProviderStore';
import { NameSchema } from '../schemas/common';
import type { ConfiguredModelInput, ReasoningEffort } from '../schemas/modelProvider';
import { TrueFoundryModelProviderStore } from '../truefoundry/TrueFoundryModelProviderStore';

const endpoint = 'https://openrouter.ai/api/v1';
const name = 'openrouter';
function cookieName(origin: string) {
  return origin.startsWith('https://') ? '__Host-kneel_openrouter_connection' : 'kneel_openrouter_connection';
}
const maxAge = 600;
const pendingSchema = z.object({
  state: z.string(),
  verifier: z.string(),
  subject: z.string(),
  tenant: z.string(),
  origin: z.url(),
  expires: z.number(),
});
const callbackSchema = z.strictObject({ code: z.string().min(1).max(2048), state: z.string().length(43) });
const positiveInt = z.number().int().positive().nullish().catch(undefined);
const chatEndpoints = ['/api/v1/chat/completions', '/api/v1/messages', '/api/v1/responses'] as const;
const defaultReasoningEfforts: ReasoningEffort[] = ['low', 'medium', 'high'];
const modelSchema = z.object({
  id: z.string(),
  context_length: positiveInt,
  top_provider: z.object({ max_completion_tokens: positiveInt }).nullish(),
  architecture: z.object({ output_modalities: z.array(z.string()) }).nullish(),
  supported_parameters: z.array(z.string()).nullish(),
  endpoints: z.array(z.string()).nullish().catch(undefined),
  reasoning: z
    .object({
      supported_efforts: z.array(z.string()).nullish().catch(undefined),
    })
    .nullish()
    .catch(undefined),
});

type OpenRouterModel = z.infer<typeof modelSchema>;

function resourceNameFromModelId(id: string): string | undefined {
  // Keep the historical Grok slug so a reconnect still names `x-ai/grok-4.7` as `grok-4-7`.
  if (id.startsWith('x-ai/grok-')) {
    const grokName = NameSchema.safeParse(id.slice('x-ai/'.length).replaceAll('.', '-').toLowerCase());
    if (grokName.success) {
      return grokName.data;
    }
  }
  let slug = id
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, '-')
    .replace(/^-+|-+$/g, '');
  if (slug.length === 0) {
    return undefined;
  }
  if (!/^[a-z]/.test(slug)) {
    slug = `m-${slug}`;
  }
  if (slug.length > 64) {
    slug = slug.slice(0, 64).replace(/-+$/g, '');
  }
  if (slug.length < 2) {
    slug = `${slug}0`;
  }
  if (!/[a-z0-9]$/.test(slug)) {
    slug = `${slug.replace(/-+$/g, '')}0`.slice(0, 64);
  }
  const parsed = NameSchema.safeParse(slug);
  return parsed.success ? parsed.data : undefined;
}

function isEligibleChatModel(model: OpenRouterModel): boolean {
  // Batch variants reuse chat metadata but only serve `/api/v1/batches`.
  if (model.id.endsWith(':batch')) {
    return false;
  }
  if (!model.architecture?.output_modalities.includes('text') || !model.supported_parameters?.includes('tools')) {
    return false;
  }
  // When OpenRouter lists endpoints, keep chat models and drop embeddings, image, and audio routes.
  if (model.endpoints != null && model.endpoints.length > 0) {
    return chatEndpoints.some(path => model.endpoints?.includes(path));
  }
  return true;
}

function reasoningEffortsForModel(model: OpenRouterModel): ReasoningEffort[] | undefined {
  const reported = model.reasoning?.supported_efforts;
  if (Array.isArray(reported)) {
    const matched = SUPPORTED_REASONING_EFFORTS.filter(effort => reported.includes(effort));
    if (matched.length > 0) {
      return [...matched];
    }
  }
  // `null` means OpenRouter accepts every gateway effort; a reasoning object or parameter still means support.
  const reportsReasoning =
    reported === null ||
    model.reasoning != null ||
    model.supported_parameters?.includes('reasoning') === true ||
    model.supported_parameters?.includes('reasoning_effort') === true ||
    model.supported_parameters?.includes('include_reasoning') === true;
  if (!reportsReasoning) {
    return undefined;
  }
  return reported === null ? [...SUPPORTED_REASONING_EFFORTS] : [...defaultReasoningEfforts];
}

function eligibleChatModels(body: unknown): ConfiguredModelInput[] {
  const list = z.object({ data: z.array(z.unknown()) }).parse(body);
  const models = new Map<string, ConfiguredModelInput>();
  const seenIds = new Set<string>();
  for (const entry of list.data) {
    const model = modelSchema.safeParse(entry);
    if (!model.success || !isEligibleChatModel(model.data) || seenIds.has(model.data.id)) {
      continue;
    }
    const modelName = resourceNameFromModelId(model.data.id);
    if (modelName === undefined || models.has(modelName)) {
      continue;
    }
    const maxOutput = model.data.top_provider?.max_completion_tokens;
    const reasoningEfforts = reasoningEffortsForModel(model.data);
    seenIds.add(model.data.id);
    models.set(modelName, {
      model_id: model.data.id,
      name: modelName,
      properties: {
        ...(model.data.context_length == null ? {} : { context_length: model.data.context_length }),
        ...(maxOutput == null ? {} : { max_output_tokens: maxOutput }),
        ...(reasoningEfforts === undefined ? {} : { reasoning_efforts: reasoningEfforts }),
      },
    });
  }
  return [...models.values()];
}

async function providerJson(response: Response): Promise<unknown> {
  if (!response.ok) {
    throw new Error('OpenRouter request failed');
  }
  return response.json();
}

export function createOpenRouterConnectionRouter<TTransaction>(deps: {
  resolveRequestContext: ResolveRequestContext;
  resolveModelProviderStore: (context: Context) => IModelProviderStore<TTransaction>;
  fetcher?: typeof fetch;
}) {
  const router = new OpenAPIHono();
  const fetcher = deps.fetcher ?? fetch;

  router.use('*', async (c, next) => {
    c.header('Cache-Control', 'no-store');
    const origin = c.req.header('origin');
    const fetchSite = c.req.header('sec-fetch-site');
    if (
      !origin ||
      !z.url().safeParse(origin).success ||
      (fetchSite && fetchSite !== 'same-origin') ||
      !c.req.header('content-type')?.toLowerCase().startsWith('application/json')
    ) {
      throw new HTTPException(400, { message: 'Open a provider connection from Kneel.' });
    }
    const url = new URL(origin);
    if (url.protocol !== 'https:' && !['localhost', '127.0.0.1', '[::1]'].includes(url.hostname)) {
      throw new HTTPException(400, { message: 'Provider sign-in requires HTTPS or a local Kneel app.' });
    }
    await next();
  });

  router.post('/start', async c => {
    const { subject, tenant_id } = deps.resolveRequestContext(c);
    const store = deps.resolveModelProviderStore(c);
    if (store instanceof TrueFoundryModelProviderStore) {
      throw new HTTPException(422, { message: 'This workspace manages model providers through its gateway.' });
    }
    if ((await store.listProviders({ tenant_id })).some(provider => provider.name === name)) {
      throw new HTTPException(409, {
        message: 'OpenRouter is already configured. Edit or remove it in Model settings.',
      });
    }
    const origin = c.req.header('origin') ?? '';
    const state = randomBytes(32).toString('base64url');
    const verifier = randomBytes(32).toString('base64url');
    setCookie(
      c,
      cookieName(origin),
      JSON.stringify({
        state,
        verifier,
        subject: subject.id,
        tenant: tenant_id,
        origin,
        expires: Date.now() + maxAge * 1000,
      }),
      {
        httpOnly: true,
        sameSite: 'Strict',
        secure: origin.startsWith('https://'),
        path: '/',
        maxAge,
      },
    );
    return c.json({ state, code_challenge: createHash('sha256').update(verifier).digest('base64url') });
  });

  router.post('/finish', async c => {
    const { tenant_id, subject } = deps.resolveRequestContext(c);
    const incoming = callbackSchema.safeParse(await c.req.json<unknown>().catch(() => undefined));
    const origin = c.req.header('origin') ?? '';
    const raw = getCookie(c, cookieName(origin));
    let pending: z.infer<typeof pendingSchema> | undefined;
    try {
      pending = pendingSchema.parse(JSON.parse(raw ?? 'null'));
    } catch {
      /* Missing or malformed cookie. */
    }
    if (
      !incoming.success ||
      !pending ||
      pending.expires <= Date.now() ||
      pending.state !== incoming.data.state ||
      pending.tenant !== tenant_id ||
      pending.subject !== subject.id ||
      pending.origin !== origin
    ) {
      throw new HTTPException(400, { message: 'This connection expired or belongs to another session. Start again.' });
    }
    deleteCookie(c, cookieName(origin), { path: '/', secure: origin.startsWith('https://') });
    const store = deps.resolveModelProviderStore(c);
    if (store instanceof TrueFoundryModelProviderStore) {
      throw new HTTPException(422, { message: 'This workspace manages model providers through its gateway.' });
    }
    let key: string;
    let models: ConfiguredModelInput[];
    try {
      const auth = await fetcher(`${endpoint}/auth/keys`, {
        method: 'POST',
        redirect: 'error',
        signal: AbortSignal.timeout(15_000),
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          code: incoming.data.code,
          code_verifier: pending.verifier,
          code_challenge_method: 'S256',
        }),
      });
      ({ key } = z.object({ key: z.string().min(1) }).parse(await providerJson(auth)));
      const available = await fetcher(`${endpoint}/models/user`, {
        redirect: 'error',
        signal: AbortSignal.timeout(15_000),
        headers: { Authorization: `Bearer ${key}` },
      });
      models = eligibleChatModels(await providerJson(available));
    } catch {
      throw new HTTPException(502, { message: 'OpenRouter could not complete the connection. Start again.' });
    }
    if (models.length === 0) {
      throw new HTTPException(422, {
        message: 'This OpenRouter account has no compatible chat models that output text and support tools.',
      });
    }
    try {
      await store.createProvider({
        tenant_id,
        name,
        manifest: { type: 'custom', name, base_url: endpoint, auth: { api_key: key }, models },
      });
    } catch (error) {
      if (error instanceof ModelProviderNameConflictError) {
        throw new HTTPException(409, { message: 'OpenRouter is already configured.', cause: error });
      }
      throw error;
    }
    return c.json({ model_count: models.length }, 201);
  });
  return router;
}
