import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { InMemoryTransport } from '@modelcontextprotocol/sdk/inMemory.js';
import assert from 'node:assert/strict';
import { fork } from 'node:child_process';
import { once } from 'node:events';
import { rmSync } from 'node:fs';
import test from 'node:test';
import { fixtureToolSet } from './fixture-toolset.mjs';
import { createFixture } from './fixture.mjs';
import { ipcTransport } from './ipc.mjs';

test('new process can reconcile a write after the first ToolSet worker exits', { timeout: 60000 }, async t => {
  const fixture = createFixture();
  t.after(() => rmSync(fixture.directory, { recursive: true, force: true }));
  async function run(mode) {
    const child = fork(new URL('./route-worker.mjs', import.meta.url), [mode], {
      silent: true,
      execArgv: ['--import', 'tsx'],
    });
    const closed = once(child, 'close');
    const server = fixture.server();
    let output = '',
      errors = '';
    child.stdout.on('data', chunk => {
      output += chunk;
    });
    child.stderr.on('data', chunk => {
      errors += chunk;
    });
    const stop = () => {
      if (child.exitCode === null && child.signalCode === null) child.kill();
    };
    t.signal.addEventListener('abort', stop, { once: true });
    try {
      await server.connect(ipcTransport(child));
      const [code] = await closed;
      assert.equal(code, 0, errors);
      const record = JSON.parse(output);
      assert.equal(record.status, 'confirmed');
      assert.equal(record.draft.action_id, 'restart-1');
      const counts = fixture.counts('restart-1');
      assert.deepEqual(counts, { attempts: 1, effects: 1 });
      console.log(JSON.stringify({ step: mode, pid: child.pid, ...counts }));
    } finally {
      t.signal.removeEventListener('abort', stop);
      stop();
      await server.close();
    }
  }
  await run('write');
  await run('restart-lookup');
});

test('stock ToolSet boundaries against the independent MCP fixture', async t => {
  const fixture = createFixture();
  t.after(() => rmSync(fixture.directory, { recursive: true, force: true }));
  const actionId = 'baseline-1';
  const trace = step => console.log(JSON.stringify({ step, ...fixture.counts(actionId) }));
  const request = {
    name: 'create_draft',
    arguments: { target: 'release-notes.md', content: 'Fix reconnect handling' },
  };
  async function connect() {
    const client = new Client({ name: 'kneel-route', version: '1' });
    const [a, b] = InMemoryTransport.createLinkedPair();
    await fixture.server().connect(b);
    await client.connect(a);
    const tools = fixtureToolSet(client, actionId);
    return { tools, client };
  }
  const first = await connect();
  const history = await first.tools.callTool({ name: 'read_history', arguments: {} });
  assert.match(history.result.content[0].text, /reconnect/);
  trace('read');
  assert.ok((await first.tools.callTool(request)).approvalRequired);
  trace('pending');
  const denial = await first.tools.callTool(request, { approvalDecision: { status: 'deny' } });
  assert.equal(denial.result.isError, true);
  assert.equal(fixture.counts(actionId).attempts, 0);
  trace('denied');
  assert.ok((await first.tools.callTool(request)).approvalRequired);
  const allowed = await first.tools.callTool(request, { approvalDecision: { status: 'allow' } });
  assert.equal(JSON.parse(allowed.result.content[0].text).status, 'confirmed');
  trace('approved');
  await first.client.close();
  trace('disconnected');
  const next = await connect();
  try {
    const result = await next.tools.callTool({ name: 'lookup_action', arguments: { action_id: actionId } });
    assert.equal(JSON.parse(result.result.content[0].text).draft.content, request.arguments.content);
    assert.deepEqual(fixture.counts(actionId), { attempts: 1, effects: 1 });
    trace('fresh-toolset-lookup');
    next.tools.setApprovalPolicy('create_draft', { type: 'allow_session' });
    assert.equal((await next.tools.toolCallInfo(request)).is_approval_required, false);
    trace('session-policy-suppresses-prompt');
  } finally {
    await next.client.close();
  }
});
