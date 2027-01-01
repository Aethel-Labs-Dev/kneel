import { EventType, InMemorySessionStore, Sessions } from '@truefoundry/trueforge-core/agent-session';
import assert from 'node:assert/strict';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import test from 'node:test';
import { createSessionsRouter } from '../../src/apis/sessions.ts';
import { KneelActionError, KneelActionJournal } from '../../src/kneel/actionJournal.ts';

test('KneelActionJournal enforces consent, argument binding, startup unknown reconciliation, and event check', async t => {
  const dir = mkdtempSync(path.join(tmpdir(), 'kneel-journal-'));
  const dbPath = path.join(dir, 'actions.sqlite');
  let now = 1_700_000_000_000;
  let journal = new KneelActionJournal(dbPath, () => now);
  t.after(() => {
    journal.close();
    rmSync(dir, { recursive: true, force: true });
  });

  // 1. Propose pending approval with canonicalized arguments.
  const proposal = journal.proposePending({
    sessionId: 'sess-1',
    turnId: 'turn-1',
    toolCallId: 'call-1',
    operator: 'op-1',
    serverName: 'workspace',
    toolName: 'write_file',
    args: { path: 'notes.md', content: 'hello' },
  });
  assert.equal(proposal.authorization, 'pending');
  assert.equal(proposal.execution, 'not_started');

  // Cannot dispatch before approval.
  assert.throws(
    () =>
      journal.claimBeforeDispatch({
        sessionId: 'sess-1',
        turnId: 'turn-1',
        toolCallId: 'call-1',
        operator: 'op-1',
        serverName: 'workspace',
        toolName: 'write_file',
        args: { content: 'hello', path: 'notes.md' },
        requireApproval: true,
      }),
    KneelActionError,
  );

  // 2. Approve, then verify changed arguments are rejected even with approval.
  const approved = journal.decide({
    sessionId: 'sess-1',
    turnId: 'turn-1',
    toolCallId: 'call-1',
    operator: 'op-1',
    decision: 'approved',
  });
  assert.equal(approved?.authorization, 'approved');

  assert.throws(
    () =>
      journal.claimBeforeDispatch({
        sessionId: 'sess-1',
        turnId: 'turn-1',
        toolCallId: 'call-1',
        operator: 'op-1',
        serverName: 'workspace',
        toolName: 'write_file',
        args: { path: 'other.md', content: 'hello' },
        requireApproval: true,
      }),
    /arguments changed/i,
  );

  // 3. Atomic claim succeeds with key-reordered equivalent args, then blocks double claim.
  const claimed = journal.claimBeforeDispatch({
    sessionId: 'sess-1',
    turnId: 'turn-1',
    toolCallId: 'call-1',
    operator: 'op-1',
    serverName: 'workspace',
    toolName: 'write_file',
    args: { content: 'hello', path: 'notes.md' },
    requireApproval: true,
  });
  assert.equal(claimed.execution, 'dispatching');

  assert.throws(
    () =>
      journal.claimBeforeDispatch({
        sessionId: 'sess-1',
        turnId: 'turn-1',
        toolCallId: 'call-1',
        operator: 'op-1',
        serverName: 'workspace',
        toolName: 'write_file',
        args: { content: 'hello', path: 'notes.md' },
        requireApproval: true,
      }),
    /already dispatching/i,
  );

  // 4. Simulate crash/restart: reopen journal and reconcile -> moves dispatching to unknown.
  journal.close();
  journal = new KneelActionJournal(dbPath, () => now + 1000);
  assert.equal(journal.reconcileOnStartup(), 1);
  const afterRestart = journal.listForSession('sess-1')[0];
  assert.equal(afterRestart?.execution, 'unknown');

  // Re-dispatching an unknown action is blocked.
  assert.throws(
    () =>
      journal.claimBeforeDispatch({
        sessionId: 'sess-1',
        turnId: 'turn-1',
        toolCallId: 'call-1',
        operator: 'op-1',
        serverName: 'workspace',
        toolName: 'write_file',
        args: { content: 'hello', path: 'notes.md' },
        requireApproval: true,
      }),
    /already unknown/i,
  );

  // 5. Reconcile against persisted turn events: no receipt keeps unknown; receipt confirms.
  let events = [];
  const stubStore = {
    listTurnEvents: async () => ({
      data: events,
      pagination: { next_page_token: null },
    }),
  };

  const stillUnknown = await journal.checkAction({
    sessionId: 'sess-1',
    actionId: proposal.action_id,
    sessionStore: stubStore,
  });
  assert.equal(stillUnknown.execution, 'unknown');

  events = [
    {
      type: EventType.TOOL_RESPONSE,
      id: '01000000000000000000000001',
      created_at: new Date().toISOString(),
      thread_id: 'main',
      tool_call_id: 'call-1',
      content: 'wrote notes.md',
    },
  ];

  const confirmed = await journal.checkAction({
    sessionId: 'sess-1',
    actionId: proposal.action_id,
    sessionStore: stubStore,
  });
  assert.equal(confirmed.execution, 'confirmed');
  assert.match(confirmed.evidence, /Matched persisted tool response/i);
});

test('Sessions router exposes GET /actions and POST /actions/:action_id/check', async t => {
  const journal = new KneelActionJournal(':memory:');
  t.after(() => journal.close());

  const sessionStore = new InMemorySessionStore();
  const sessions = new Sessions({ sessionStore });
  await sessions.create({
    tenant_id: 'default',
    session_id: 'sess-http',
    external_id: null,
    created_by_subject: { subject_id: 'op-1', subject_type: 'user', subject_display_name: 'Operator' },
    agent: { type: 'inline', spec: { model: { type: 'fixed', name: 'openai/gpt-4.1' }, config: {} } },
  });

  const proposed = journal.proposePending({
    sessionId: 'sess-http',
    turnId: 'turn-http',
    toolCallId: 'call-http',
    operator: 'op-1',
    serverName: 'workspace',
    toolName: 'edit_file',
    args: { path: 'a.ts' },
  });
  journal.decide({
    sessionId: 'sess-http',
    turnId: 'turn-http',
    toolCallId: 'call-http',
    operator: 'op-1',
    decision: 'approved',
  });
  journal.claimBeforeDispatch({
    sessionId: 'sess-http',
    turnId: 'turn-http',
    toolCallId: 'call-http',
    operator: 'op-1',
    serverName: 'workspace',
    toolName: 'edit_file',
    args: { path: 'a.ts' },
    requireApproval: true,
  });
  journal.reconcileOnStartup();

  const router = createSessionsRouter({
    accessControlStore: { listAccessGrants: async () => [] },
    activeTurns: { cancelIfRunning: () => false },
    artifactStore: {},
    authorizer: {},
    logger: { info: () => {}, warn: () => {}, error: () => {} },
    requestReplyRouter: { registerRoute: () => {} },
    resolveAgentStore: () => ({}),
    resolveMcpServerStore: () => ({}),
    resolveModelProviderStore: () => ({}),
    resolveRequestContext: () => ({
      tenant_id: 'default',
      subject: { id: 'op-1', type: 'user', display_name: 'Operator' },
      user_credential: null,
    }),
    resolveSkillStore: () => ({}),
    sandboxEnvironmentStore: {},
    sandboxProviderStore: {},
    sessions,
    sessionStore,
    userStore: {},
    webSearchProviderStore: {},
    memoryProviderStore: {},
    configurationStore: {},
    resolveModelRouting: async () => ({ status: 'unavailable' }),
    withTransaction: async fn => fn(undefined),
    actionJournal: journal,
  });

  const listRes = await router.request('/sess-http/actions');
  assert.equal(listRes.status, 200);
  const listJson = await listRes.json();
  assert.equal(listJson.data.length, 1);
  assert.equal(listJson.data[0].execution, 'unknown');

  const checkRes = await router.request(`/sess-http/actions/${proposed.action_id}/check`, { method: 'POST' });
  assert.equal(checkRes.status, 200);
  const checkJson = await checkRes.json();
  assert.equal(checkJson.data.execution, 'unknown');
  assert.match(checkJson.data.evidence, /No matching receipt/i);
});
