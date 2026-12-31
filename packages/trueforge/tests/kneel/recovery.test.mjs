import assert from 'node:assert/strict';
import { fork } from 'node:child_process';
import { once } from 'node:events';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test from 'node:test';
import { createFixture } from '../../../trueforge-core/tests/core/mcp/kneel/fixture.mjs';
import { ipcTransport } from '../../../trueforge-core/tests/core/mcp/kneel/ipc.mjs';
import { Actions } from '../../src/kneel/actions.ts';

const context = { operator: 'local', session: 'session-1', turn: 'turn-1' };
function harness(t) {
  const fixture = createFixture(),
    dir = mkdtempSync(join(tmpdir(), 'kneel-runtime-')),
    file = join(dir, 'actions.sqlite');
  t.after(() => {
    for (const path of [dir, fixture.directory]) rmSync(path, { recursive: true, force: true, maxRetries: 3 });
  });
  function read() {
    const db = new Actions(file);
    try {
      return db.list(context)[0];
    } finally {
      db.close();
    }
  }
  async function run(mode, expected = 1) {
    const child = fork(new URL('./worker.mjs', import.meta.url), [file, mode], {
      silent: true,
      execArgv: ['--import', 'tsx'],
    });
    const closed = once(child, 'close');
    let err = '',
      out = '',
      barrier = false;
    child.stdout.on('data', s => {
      out += s;
    });
    child.stderr.on('data', s => {
      err += s;
    });
    const stop = () => {
      if (child.exitCode === null && child.signalCode === null) child.kill('SIGKILL');
    };
    const boundaries = ['pending', 'rejected', 'approved', 'claimed', 'saved'];
    child.stdout.on('data', () => {
      if (boundaries.includes(mode) && out.trim() === 'BARRIER ' + mode) {
        barrier = true;
        stop();
      }
    });
    t.signal.addEventListener('abort', stop, { once: true });
    const server = fixture.server();
    const transport = ipcTransport(child);
    const forward = transport.send;
    transport.send = async message => {
      const text = message.result?.content?.[0]?.text;
      if (mode === 'write' && text && JSON.parse(text).status === 'confirmed') {
        barrier = true;
        stop();
        return;
      }
      return forward(message);
    };
    try {
      await server.connect(transport);
      const [code] = await closed;
      if (mode === 'write' || boundaries.includes(mode)) {
        assert.ok(barrier, err || 'No barrier reached: ' + mode);
        assert.notEqual(code, 0);
        if (mode === 'write' || mode === 'claimed') assert.equal(read().execution, 'dispatching');
      } else {
        assert.equal(code, 0, err);
        assert.equal(JSON.parse(out).length, 1);
      }
      const action = read();
      assert.deepEqual(fixture.counts(action.action_id), { attempts: expected, effects: expected });
      return action;
    } finally {
      stop();
      t.signal.removeEventListener('abort', stop);
      await server.close();
    }
  }
  return { run, fixture };
}
for (const [fault, mode, decision, state, effects] of [
  ['F1', 'pending', 'pending', 'not_started', 0],
  ['F2', 'rejected', 'rejected', 'not_started', 0],
  ['F5', 'approved', 'approved', 'not_started', 0],
  ['F6', 'claimed', 'approved', 'unknown', 0],
  ['F9', 'saved', 'approved', 'confirmed', 1],
]) {
  test(fault + ' restart at ' + mode, { timeout: 90000 }, async t => {
    const { run } = harness(t);
    const before = await run(mode, effects);
    const after = await run('recover', effects);
    assert.equal(after.action_id, before.action_id);
    assert.equal(after.authorization, decision);
    assert.equal(after.execution, state);
    if (mode === 'approved') {
      const result = await run('resume');
      assert.equal(result.action_id, before.action_id);
      assert.equal(result.execution, 'confirmed');
    }
    if (mode === 'claimed') assert.equal((await run('recover', 0)).execution, 'unknown');
  });
}
for (let trial = 1; trial <= 10; trial++) {
  test('F7 post-write kill ' + trial, { timeout: 90000 }, async t => {
    const { run } = harness(t);
    const action = await run('write');
    for (let restart = 0; restart < 3; restart++) {
      const record = await run('recover');
      assert.equal(record.action_id, action.action_id);
      assert.equal(record.execution, 'confirmed');
      assert.equal(record.evidence, 'Matched ledger receipt');
    }
  });
}
test('F8 ledger offline stays unknown, then reconciles', { timeout: 90000 }, async t => {
  const { run, fixture } = harness(t);
  await run('write');
  fixture.setOffline(true);
  for (let restart = 0; restart < 2; restart++) assert.equal((await run('recover')).execution, 'unknown');
  fixture.setOffline(false);
  assert.equal((await run('recover')).execution, 'confirmed');
});
