import type { ISessionStore } from '@truefoundry/trueforge-core/agent-session';
import { EventType, TurnNotFoundError } from '@truefoundry/trueforge-core/agent-session';
import Database from 'better-sqlite3';
import { createHash, randomUUID } from 'node:crypto';
import { z } from 'zod';

const DEFAULT_APPROVAL_TTL_MS = 15 * 60_000;

export const KneelActionAuthorizationSchema = z.enum(['pending', 'approved', 'rejected', 'expired', 'not_required']);
export const KneelActionExecutionSchema = z.enum(['not_started', 'dispatching', 'unknown', 'confirmed', 'failed']);

export type KneelActionAuthorization = z.infer<typeof KneelActionAuthorizationSchema>;
export type KneelActionExecution = z.infer<typeof KneelActionExecutionSchema>;

export const KneelActionRecordSchema = z.object({
  action_id: z.string(),
  session_id: z.string(),
  turn_id: z.string(),
  tool_call_id: z.string(),
  operator: z.string(),
  server_name: z.string(),
  tool_name: z.string(),
  args_digest: z.string(),
  authorization: KneelActionAuthorizationSchema,
  execution: KneelActionExecutionSchema,
  evidence: z.string(),
  expires_at: z.string(),
  created_at: z.string(),
  updated_at: z.string(),
});

export type KneelActionRecord = z.infer<typeof KneelActionRecordSchema>;

interface RawActionRow {
  action_id: string;
  session_id: string;
  turn_id: string;
  tool_call_id: string;
  operator: string;
  server_name: string;
  tool_name: string;
  canonical_args: string;
  args_digest: string;
  authorization: KneelActionAuthorization;
  execution: KneelActionExecution;
  evidence: string;
  expires_ms: number;
  created_at: string;
  updated_at: string;
}

function sortJsonValue(value: unknown): unknown {
  if (Array.isArray(value)) {
    return value.map(sortJsonValue);
  }
  if (value !== null && typeof value === 'object') {
    const out: Record<string, unknown> = {};
    for (const key of Object.keys(value).sort()) {
      const entry = (value as Record<string, unknown>)[key];
      if (entry !== undefined) {
        out[key] = sortJsonValue(entry);
      }
    }
    return out;
  }
  return value;
}

export function canonicalizeToolArgs(args: unknown): string {
  return JSON.stringify(sortJsonValue(args ?? {}));
}

export function digestToolArgs(canonicalArgs: string): string {
  return createHash('sha256').update(canonicalArgs).digest('hex');
}

function toWireActionRecord(row: RawActionRow): KneelActionRecord {
  return {
    action_id: row.action_id,
    session_id: row.session_id,
    turn_id: row.turn_id,
    tool_call_id: row.tool_call_id,
    operator: row.operator,
    server_name: row.server_name,
    tool_name: row.tool_name,
    args_digest: row.args_digest,
    authorization: row.authorization,
    execution: row.execution,
    evidence: row.evidence,
    expires_at: new Date(row.expires_ms).toISOString(),
    created_at: row.created_at,
    updated_at: row.updated_at,
  };
}

export class KneelActionError extends Error {
  readonly status: 404 | 409;
  constructor(status: 404 | 409, message: string) {
    super(message);
    this.name = 'KneelActionError';
    this.status = status;
  }
}

/**
 * Durable per-tool-call action journal for the Kneel server host.
 * Separates authorization (`pending`/`approved`/`rejected`/`expired`/`not_required`)
 * from execution (`not_started`/`dispatching`/`unknown`/`confirmed`/`failed`), binds
 * consent to canonical SHA-256 argument digests, blocks blind retries, and moves
 * interrupted `dispatching` rows to `unknown` on startup.
 */
export class KneelActionJournal {
  private readonly db: Database.Database;

  constructor(
    filename: string,
    private readonly clock: () => number = Date.now,
  ) {
    this.db = new Database(filename);
    if (filename !== ':memory:') {
      this.db.pragma('journal_mode = WAL');
      this.db.pragma('busy_timeout = 5000');
    }
    this.db.exec(`CREATE TABLE IF NOT EXISTS keel_session_actions_v1 (
      action_id TEXT PRIMARY KEY,
      session_id TEXT NOT NULL,
      turn_id TEXT NOT NULL,
      tool_call_id TEXT NOT NULL,
      operator TEXT NOT NULL,
      server_name TEXT NOT NULL,
      tool_name TEXT NOT NULL,
      canonical_args TEXT NOT NULL,
      args_digest TEXT NOT NULL,
      authorization TEXT NOT NULL,
      execution TEXT NOT NULL,
      evidence TEXT NOT NULL,
      expires_ms INTEGER NOT NULL,
      created_at TEXT NOT NULL,
      updated_at TEXT NOT NULL,
      UNIQUE (session_id, tool_call_id),
      CHECK (execution = 'not_started' OR authorization IN ('approved', 'not_required'))
    ) STRICT`);
  }

  close(): void {
    this.db.close();
  }

  private nowIso(): string {
    return new Date(this.clock()).toISOString();
  }

  private expirePending(): void {
    const nowMs = this.clock();
    const nowIso = new Date(nowMs).toISOString();
    this.db
      .prepare(
        `UPDATE keel_session_actions_v1
         SET authorization = 'expired',
             evidence = 'Approval expired before dispatch',
             updated_at = ?
         WHERE execution = 'not_started'
           AND authorization IN ('pending', 'approved')
           AND expires_ms <= ?`,
      )
      .run(nowIso, nowMs);
  }

  /**
   * Run once on server startup before accepting requests: any action left in
   * `dispatching` across a crash/restart moves to `unknown` so it is never
   * silently re-dispatched without explicit reconciliation.
   */
  reconcileOnStartup(): number {
    this.expirePending();
    const nowIso = this.nowIso();
    const result = this.db
      .prepare(
        `UPDATE keel_session_actions_v1
         SET execution = 'unknown',
             evidence = 'Interrupted dispatch during server restart. Check the action record before retrying.',
             updated_at = ?
         WHERE execution = 'dispatching'`,
      )
      .run(nowIso);
    return result.changes;
  }

  proposePending(input: {
    sessionId: string;
    turnId: string;
    toolCallId: string;
    operator: string;
    serverName: string;
    toolName: string;
    args: unknown;
  }): KneelActionRecord {
    this.expirePending();
    const existing = this.findByToolCall(input.sessionId, input.toolCallId);
    if (existing !== undefined) {
      return toWireActionRecord(existing);
    }
    const canonicalArgs = canonicalizeToolArgs(input.args);
    const argsDigest = digestToolArgs(canonicalArgs);
    const nowMs = this.clock();
    const nowIso = new Date(nowMs).toISOString();
    const actionId = randomUUID();
    this.db
      .prepare(
        `INSERT INTO keel_session_actions_v1 (
          action_id, session_id, turn_id, tool_call_id, operator,
          server_name, tool_name, canonical_args, args_digest,
          authorization, execution, evidence, expires_ms, created_at, updated_at
        ) VALUES (
          @action_id, @session_id, @turn_id, @tool_call_id, @operator,
          @server_name, @tool_name, @canonical_args, @args_digest,
          'pending', 'not_started', 'Awaiting operator approval', @expires_ms, @created_at, @updated_at
        )`,
      )
      .run({
        action_id: actionId,
        session_id: input.sessionId,
        turn_id: input.turnId,
        tool_call_id: input.toolCallId,
        operator: input.operator,
        server_name: input.serverName,
        tool_name: input.toolName,
        canonical_args: canonicalArgs,
        args_digest: argsDigest,
        expires_ms: nowMs + DEFAULT_APPROVAL_TTL_MS,
        created_at: nowIso,
        updated_at: nowIso,
      });
    const created = this.findByToolCall(input.sessionId, input.toolCallId);
    if (created === undefined) {
      throw new Error('Failed to persist action proposal');
    }
    return toWireActionRecord(created);
  }

  decide(input: {
    sessionId: string;
    turnId: string;
    toolCallId: string;
    operator: string;
    decision: 'approved' | 'rejected';
    reason?: string | undefined;
  }): KneelActionRecord | undefined {
    this.expirePending();
    const existing = this.findByToolCall(input.sessionId, input.toolCallId);
    if (existing === undefined) {
      return undefined;
    }
    const nowMs = this.clock();
    const nowIso = new Date(nowMs).toISOString();
    const evidence =
      input.decision === 'approved'
        ? 'Approved by operator'
        : input.reason
          ? `Rejected by operator: ${input.reason}`
          : 'Rejected by operator';
    const result = this.db
      .prepare(
        `UPDATE keel_session_actions_v1
         SET authorization = @decision,
             evidence = @evidence,
             updated_at = @updated_at
         WHERE action_id = @action_id
           AND session_id = @session_id
           AND turn_id = @turn_id
           AND operator = @operator
           AND authorization = 'pending'
           AND execution = 'not_started'
           AND expires_ms > @now_ms`,
      )
      .run({
        action_id: existing.action_id,
        session_id: input.sessionId,
        turn_id: input.turnId,
        operator: input.operator,
        decision: input.decision,
        evidence,
        updated_at: nowIso,
        now_ms: nowMs,
      });
    if (result.changes === 0) {
      throw new KneelActionError(409, 'Approval decision is stale, expired, or unauthorized');
    }
    const updated = this.findByToolCall(input.sessionId, input.toolCallId);
    return updated === undefined ? undefined : toWireActionRecord(updated);
  }

  /**
   * Atomically claim execution (`not_started` -> `dispatching`) before any external
   * tool call runs. Blocks argument drift, expired approvals, and blind retries of
   * `dispatching`, `unknown`, or `confirmed` actions.
   */
  claimBeforeDispatch(input: {
    sessionId: string;
    turnId: string;
    toolCallId: string;
    operator: string;
    serverName: string;
    toolName: string;
    args: unknown;
    requireApproval: boolean;
  }): KneelActionRecord {
    this.expirePending();
    const canonicalArgs = canonicalizeToolArgs(input.args);
    const argsDigest = digestToolArgs(canonicalArgs);
    const nowMs = this.clock();
    const nowIso = new Date(nowMs).toISOString();

    const existing = this.findByToolCall(input.sessionId, input.toolCallId);
    if (existing === undefined) {
      if (input.requireApproval) {
        throw new KneelActionError(409, 'Tool call requires explicit approval before dispatch');
      }
      const actionId = randomUUID();
      this.db
        .prepare(
          `INSERT INTO keel_session_actions_v1 (
            action_id, session_id, turn_id, tool_call_id, operator,
            server_name, tool_name, canonical_args, args_digest,
            authorization, execution, evidence, expires_ms, created_at, updated_at
          ) VALUES (
            @action_id, @session_id, @turn_id, @tool_call_id, @operator,
            @server_name, @tool_name, @canonical_args, @args_digest,
            'not_required', 'dispatching', 'Dispatch claimed', @expires_ms, @created_at, @updated_at
          )`,
        )
        .run({
          action_id: actionId,
          session_id: input.sessionId,
          turn_id: input.turnId,
          tool_call_id: input.toolCallId,
          operator: input.operator,
          server_name: input.serverName,
          tool_name: input.toolName,
          canonical_args: canonicalArgs,
          args_digest: argsDigest,
          expires_ms: nowMs + DEFAULT_APPROVAL_TTL_MS,
          created_at: nowIso,
          updated_at: nowIso,
        });
      const created = this.findByToolCall(input.sessionId, input.toolCallId);
      if (created === undefined) {
        throw new Error('Failed to claim tool dispatch');
      }
      return toWireActionRecord(created);
    }

    if (existing.args_digest !== argsDigest || existing.canonical_args !== canonicalArgs) {
      throw new KneelActionError(409, 'Tool arguments changed after consent; fresh approval required');
    }
    const allowedAuth = input.requireApproval
      ? existing.authorization === 'approved'
      : existing.authorization === 'approved' || existing.authorization === 'not_required';
    if (!allowedAuth) {
      throw new KneelActionError(409, `Tool call cannot dispatch while authorization is ${existing.authorization}`);
    }

    const result = this.db
      .prepare(
        `UPDATE keel_session_actions_v1
         SET execution = 'dispatching',
             evidence = 'Dispatch claimed',
             updated_at = @updated_at
         WHERE action_id = @action_id
           AND operator = @operator
           AND execution = 'not_started'
           AND args_digest = @args_digest
           AND canonical_args = @canonical_args
           AND authorization IN ('approved', 'not_required')
           AND (authorization = 'not_required' OR expires_ms > @now_ms)`,
      )
      .run({
        action_id: existing.action_id,
        operator: input.operator,
        args_digest: argsDigest,
        canonical_args: canonicalArgs,
        updated_at: nowIso,
        now_ms: nowMs,
      });

    if (result.changes === 0) {
      throw new KneelActionError(
        409,
        `Action is already ${existing.execution}; check the action record before retrying`,
      );
    }
    const claimed = this.findByToolCall(input.sessionId, input.toolCallId);
    if (claimed === undefined) {
      throw new Error('Failed to read claimed action');
    }
    return toWireActionRecord(claimed);
  }

  /** Roll back an un-dispatched claim when an auth challenge intercepted before tool I/O. */
  releaseUnstartedAuthChallenge(sessionId: string, toolCallId: string): void {
    const nowIso = this.nowIso();
    this.db
      .prepare(
        `UPDATE keel_session_actions_v1
         SET execution = 'not_started',
             evidence = 'Awaiting server authentication',
             updated_at = ?
         WHERE session_id = ? AND tool_call_id = ? AND execution = 'dispatching'`,
      )
      .run(nowIso, sessionId, toolCallId);
  }

  completeDispatch(input: {
    sessionId: string;
    toolCallId: string;
    outcome: 'confirmed' | 'failed' | 'unknown';
    evidence: string;
  }): void {
    const nowIso = this.nowIso();
    this.db
      .prepare(
        `UPDATE keel_session_actions_v1
         SET execution = ?,
             evidence = ?,
             updated_at = ?
         WHERE session_id = ? AND tool_call_id = ? AND execution IN ('dispatching', 'unknown')`,
      )
      .run(input.outcome, input.evidence, nowIso, input.sessionId, input.toolCallId);
  }

  listForSession(sessionId: string): KneelActionRecord[] {
    this.expirePending();
    const rows = this.db
      .prepare('SELECT * FROM keel_session_actions_v1 WHERE session_id = ? ORDER BY rowid DESC')
      .all(sessionId) as RawActionRow[];
    return rows.map(toWireActionRecord);
  }

  /**
   * Reconcile an `unknown` action against durable persisted turn events (`tool.response`).
   * Never re-dispatches the tool call.
   */
  async checkAction(input: {
    sessionId: string;
    actionId: string;
    sessionStore: Pick<ISessionStore, 'listTurnEvents'>;
  }): Promise<KneelActionRecord> {
    this.expirePending();
    const existing = this.db
      .prepare('SELECT * FROM keel_session_actions_v1 WHERE session_id = ? AND action_id = ?')
      .get(input.sessionId, input.actionId) as RawActionRow | undefined;
    if (existing === undefined) {
      throw new KneelActionError(404, `Action not found: ${input.actionId}`);
    }
    if (existing.execution !== 'unknown') {
      return toWireActionRecord(existing);
    }

    let pageToken: string | undefined;
    let matchedOutcome: 'confirmed' | 'failed' | undefined;
    try {
      do {
        const page = await input.sessionStore.listTurnEvents({
          session_id: input.sessionId,
          turn_id: existing.turn_id,
          limit: 100,
          page_token: pageToken,
          order: 'asc',
        });
        for (const event of page.data) {
          if (event.type === EventType.TOOL_RESPONSE && event.tool_call_id === existing.tool_call_id) {
            const isError = typeof event.content === 'string' && event.content.startsWith('{"error":');
            matchedOutcome = isError ? 'failed' : 'confirmed';
            break;
          }
        }
        if (matchedOutcome !== undefined) {
          break;
        }
        pageToken = page.pagination.next_page_token ?? undefined;
      } while (pageToken !== undefined);
    } catch (error) {
      if (!(error instanceof TurnNotFoundError)) {
        throw error;
      }
    }

    const nowIso = this.nowIso();
    if (matchedOutcome === 'confirmed') {
      this.db
        .prepare(
          `UPDATE keel_session_actions_v1
           SET execution = 'confirmed',
               evidence = 'Matched persisted tool response receipt',
               updated_at = ?
           WHERE action_id = ? AND execution = 'unknown'`,
        )
        .run(nowIso, existing.action_id);
    } else if (matchedOutcome === 'failed') {
      this.db
        .prepare(
          `UPDATE keel_session_actions_v1
           SET execution = 'failed',
               evidence = 'Matched persisted tool error response',
               updated_at = ?
           WHERE action_id = ? AND execution = 'unknown'`,
        )
        .run(nowIso, existing.action_id);
    } else {
      this.db
        .prepare(
          `UPDATE keel_session_actions_v1
           SET evidence = 'No matching receipt in turn events. Do not retry automatically.',
               updated_at = ?
           WHERE action_id = ? AND execution = 'unknown'`,
        )
        .run(nowIso, existing.action_id);
    }

    const updated = this.db
      .prepare('SELECT * FROM keel_session_actions_v1 WHERE session_id = ? AND action_id = ?')
      .get(input.sessionId, input.actionId) as RawActionRow;
    return toWireActionRecord(updated);
  }

  private findByToolCall(sessionId: string, toolCallId: string): RawActionRow | undefined {
    return this.db
      .prepare('SELECT * FROM keel_session_actions_v1 WHERE session_id = ? AND tool_call_id = ?')
      .get(sessionId, toolCallId) as RawActionRow | undefined;
  }
}
