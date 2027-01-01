import type { TrueForge, TrueForgeApi } from '@truefoundry/trueforge-sdk';
import { readSessionIsCreateAgent } from '../../atoms/lib/sessionCreateAgent.js';
import type { AgentSessionsServer, SessionActionRecord, SessionListEntry } from '../../server/types.js';
import { toListResult, toUiAgentSpec } from './chatServer.js';
import {
  createTrueForgeClient,
  parseIsoDate,
  resolveTrueForgeBaseUrl,
  type CreateTrueForgeClientOptions,
} from './client.js';
import { toUiEventItem } from './toUiTurnState.js';
import type { HarnessAgentSpec } from './types.js';

export type CreateHarnessAgentSessionsServerOptions = CreateTrueForgeClientOptions & {
  client?: TrueForge;
};

export type HarnessSessionListEntry = SessionListEntry<HarnessAgentSpec> & {
  isCreateAgent: boolean;
  isMutable: boolean;
  scheduleId?: string;
};

function toSessionListEntry(session: TrueForgeApi.Session): HarnessSessionListEntry {
  return {
    id: session.id,
    createdAt: session.createdAt,
    updatedAt: session.updatedAt,
    lastActivityAt: session.updatedAt,
    isCreateAgent: readSessionIsCreateAgent(session.metadata),
    isMutable: session.agent.type === 'inline',
    lastTurnDetails: session.lastTurnDetails ?? null,
    metrics: {
      totalTurns: session.metrics.totalTurns,
      ...(session.metrics.totalCostInUsd == null ? {} : { totalCostInUsd: session.metrics.totalCostInUsd }),
      totalDurationMs: session.metrics.totalDurationMs,
    },
    ...(session.title === null ? {} : { title: session.title }),
    ...(session.agent.type === 'reference' && session.agent.name !== null ? { agentName: session.agent.name } : {}),
    ...(session.agent.type === 'inline' ? { agentSpec: toUiAgentSpec(session.agent.spec) } : {}),
    ...(session.source?.type === 'schedule' ? { scheduleId: session.source.id } : {}),
    ...(session.createdBySubject == null ? {} : { createdBySubject: session.createdBySubject }),
    ...(session.metadata != null && Object.keys(session.metadata).length > 0 ? { metadata: session.metadata } : {}),
  };
}

function toUiActionRecord(raw: {
  action_id: string;
  session_id: string;
  turn_id: string;
  tool_call_id: string;
  server_name: string;
  tool_name: string;
  args_digest: string;
  authorization: SessionActionRecord['authorization'];
  execution: SessionActionRecord['execution'];
  evidence: string;
  expires_at: string;
  created_at: string;
  updated_at: string;
}): SessionActionRecord {
  return {
    actionId: raw.action_id,
    sessionId: raw.session_id,
    turnId: raw.turn_id,
    toolCallId: raw.tool_call_id,
    serverName: raw.server_name,
    toolName: raw.tool_name,
    argsDigest: raw.args_digest,
    authorization: raw.authorization,
    execution: raw.execution,
    evidence: raw.evidence,
    expiresAt: raw.expires_at,
    createdAt: raw.created_at,
    updatedAt: raw.updated_at,
  };
}

export function createHarnessAgentSessionsServer(
  options: CreateHarnessAgentSessionsServerOptions = {},
): AgentSessionsServer<HarnessAgentSpec> {
  const client = options.client ?? createTrueForgeClient(options);
  const fetchFn = options.fetch ?? globalThis.fetch.bind(globalThis);
  const apiBase = resolveTrueForgeBaseUrl(options.baseUrl ?? '/').replace(/\/$/, '');

  async function requestActionJson<T>(path: string, method: 'GET' | 'POST'): Promise<T> {
    const headers: Record<string, string> = { Accept: 'application/json' };
    if (options.token !== undefined) {
      headers['Authorization'] = `Bearer ${options.token}`;
    }
    const response = await fetchFn(`${apiBase}${path}`, { method, headers });
    if (!response.ok) {
      throw new Error(`Action request failed (${response.status})`);
    }
    const body = (await response.json()) as { data: T };
    return body.data;
  }

  return {
    async getAgent({ agentId }) {
      const { data } = await client.agents.get(agentId);
      return {
        agentId: data.id,
        name: data.name,
        description: data.description,
        agentSpec: toUiAgentSpec(data.manifest),
      };
    },
    async getCodeSnippets({ agentId }) {
      // Snippet SDK `baseUrl` should not end with `/` (hosts often pass a trailing path slash).
      const absoluteBaseUrl = resolveTrueForgeBaseUrl(options.baseUrl ?? '/').replace(/\/$/, '');
      const { data } = await client.internal.agents.getCodeSnippets(
        agentId,
        /^https?:\/\//i.test(absoluteBaseUrl) ? { baseUrl: absoluteBaseUrl } : undefined,
      );
      return data.snippets;
    },
    async listSessions(requestParams = {}) {
      const page = await client.sessions.list({
        ...(requestParams.limit === undefined ? {} : { limit: requestParams.limit }),
        ...(requestParams.order === undefined ? {} : { order: requestParams.order }),
        ...(requestParams.pageToken === undefined ? {} : { pageToken: requestParams.pageToken }),
        ...(requestParams.startTimestamp === undefined
          ? {}
          : { startTimestamp: parseIsoDate(requestParams.startTimestamp) }),
        ...(requestParams.endTimestamp === undefined ? {} : { endTimestamp: parseIsoDate(requestParams.endTimestamp) }),
        ...(requestParams.agentId === undefined || requestParams.agentId.length === 0
          ? {}
          : { agentId: requestParams.agentId }),
        ...(requestParams.createdByMe === undefined ? {} : { createdByMe: requestParams.createdByMe }),
      });
      return toListResult(page, toSessionListEntry);
    },
    async listSessionEvents({ sessionId, pageToken }) {
      const page = await client.sessions.listEvents(sessionId, {
        ...(pageToken === undefined ? {} : { pageToken }),
      });
      return toListResult(page, toUiEventItem);
    },
    async listSessionActions({ sessionId }) {
      const rows = await requestActionJson<Parameters<typeof toUiActionRecord>[0][]>(
        `/api/v1/sessions/${encodeURIComponent(sessionId)}/actions`,
        'GET',
      );
      return rows.map(toUiActionRecord);
    },
    async checkSessionAction({ sessionId, actionId }) {
      const row = await requestActionJson<Parameters<typeof toUiActionRecord>[0]>(
        `/api/v1/sessions/${encodeURIComponent(sessionId)}/actions/${encodeURIComponent(actionId)}/check`,
        'POST',
      );
      return toUiActionRecord(row);
    },
  };
}
