import assert from 'node:assert/strict';
import test from 'node:test';
import { Actions } from '../../src/kneel/actions.ts';
import { operator } from './operator.mjs';

async function setup(t) {
  const op = await operator();
  t.after(() => op.close());
  const page = () => op.app.request(op.path).then(r => r.text());
  const initial = await page();
  const nonce = initial.match(/name="nonce"\s+value="([^"]+)"/)[1];
  const post = (choice, fields = {}) =>
    op.app.request(op.path + '/decision', {
      method: 'POST',
      body: new URLSearchParams({ nonce, choice, digest: op.current().digest, ...fields }),
    });
  return { ...op, page, post, initial };
}
test('read allowed, unknown operations and unapproved writes blocked even under sticky policy', async t => {
  const op = await setup(t);
  assert.equal((await op.call('read_history', {})).length, 2);
  await assert.rejects(op.call('delete', {}));
  await assert.rejects(op.call('create_draft', op.input));
  op.tools.setApprovalPolicy('create_draft', { type: 'allow_session' });
  await assert.rejects(op.tools.callTool({ name: 'create_draft', arguments: op.input }), /claimed/);
  assert.deepEqual(op.counts(), { attempts: 0, effects: 0 });
});
test('record endpoint returns only the bound action and redacts draft contents', async t => {
  const op = await setup(t);
  const response = await op.app.request(op.path + '/record');
  assert.equal(response.status, 200);
  assert.equal(response.headers.get('cache-control'), 'no-store');
  const record = await response.json();
  assert.deepEqual(record, {
    action_id: op.id,
    authorization: 'pending',
    execution: 'not_started',
    evidence: 'Awaiting decision',
  });
  assert.ok(!JSON.stringify(record).includes(op.input.content));
  assert.equal((await op.app.request('http://127.0.0.1/api/v1/kneel-actions/other/record')).status, 404);
  assert.equal((await op.app.request(op.path.replace('127.0.0.1', 'example.com') + '/record')).status, 403);
  await op.post('approved');
  assert.equal((await (await op.app.request(op.path + '/record')).json()).execution, 'confirmed');
});
test('F2 reject persists and stale approval is refused', async t => {
  const op = await setup(t);
  assert.equal((await op.post('rejected')).status, 303);
  assert.equal((await op.post('approved')).status, 409);
  assert.match(await op.page(), /rejected/);
  assert.equal(op.counts().attempts, 0);
});
test('F3 racing decision submissions have one winner and one write', async t => {
  const op = await setup(t);
  assert.match(op.initial, /Approve once/);
  assert.match(op.initial, /Reject/);
  assert.match(op.initial, /release-notes.md/);
  assert.ok(op.initial.includes(op.input.content));
  const results = await Promise.all([op.post('approved'), op.post('approved')]);
  assert.deepEqual(results.map(r => r.status).sort(), [303, 409]);
  assert.deepEqual(op.counts(), { attempts: 1, effects: 1 });
  assert.equal(op.current().execution, 'confirmed');
  assert.doesNotMatch(await op.page(), /Approve once/);
});
test('F4 changed arguments or target cannot reuse approval', async t => {
  const op = await setup(t);
  op.db.decide(op.context, op.id, 'approved', op.current().digest);
  for (const change of [{ target: 'other.md' }, { content: 'changed' }, { action_id: 'forged' }]) {
    await assert.rejects(op.call('create_draft', { ...op.input, ...change }));
  }
  const newId = op.db.propose(op.context, { ...op.input, content: 'changed' });
  assert.equal(op.db.get(op.context, newId).authorization, 'pending');
  assert.equal(op.counts().attempts, 0);
});
test('direct API calls need a current decision, nonce and matching digest', async t => {
  const op = await setup(t);
  for (const change of [{ nonce: '' }, { choice: 'allow_session' }, { operator: 'other' }, { content: 'injected' }]) {
    assert.equal((await op.post('approved', change)).status, 403);
  }
  assert.equal((await op.post('approved', { digest: 'wrong' })).status, 409);
  assert.equal((await op.post('continue')).status, 409);
  for (const key of ['operator', 'session', 'turn']) {
    assert.throws(() => op.db.decide({ ...op.context, [key]: 'other' }, op.id, 'approved', op.current().digest));
  }
  assert.equal(op.current().authorization, 'pending');
  assert.equal(op.counts().attempts, 0);
});
for (const approved of [false, true])
  test('15 minute expiry before claim, preapproved=' + approved, async t => {
    const op = await setup(t);
    if (approved) op.db.decide(op.context, op.id, 'approved', op.current().digest);
    op.advance(900000);
    assert.equal(op.current().authorization, 'expired');
    await assert.rejects(op.call('create_draft', op.input));
    assert.equal((await op.post('approved')).status, 409);
    assert.equal(op.counts().attempts, 0);
  });
test('two SQLite connections cannot claim twice, claimed consent never expires', async t => {
  const op = await setup(t);
  const other = new Actions(op.file, op.clock);
  try {
    op.db.decide(op.context, op.id, 'approved', op.current().digest);
    const results = await Promise.allSettled([
      op.call('create_draft', op.input),
      other.dispatch(op.context, op.id, op.input, op.send),
    ]);
    assert.equal(results.filter(r => r.status === 'fulfilled').length, 1);
    op.advance(900001);
    assert.equal(op.current().authorization, 'approved');
    assert.deepEqual(op.counts(), { attempts: 1, effects: 1 });
  } finally {
    other.close();
  }
});
test('manual check only reads the ledger, unknown never enables retry', async t => {
  const op = await setup(t);
  op.fixture.setOffline(true);
  assert.equal((await op.post('approved')).status, 303);
  assert.equal(op.current().execution, 'unknown');
  assert.equal((await (await op.app.request(op.path + '/record')).json()).execution, 'unknown');
  assert.match(await op.page(), /Check action record/);
  assert.doesNotMatch(await op.page(), /Approve once|Continue approved action/);
  assert.equal((await op.post('continue')).status, 409);
  op.fixture.setOffline(false);
  assert.equal((await op.post('check')).status, 303);
  assert.equal(op.current().execution, 'confirmed');
  assert.equal((await (await op.app.request(op.path + '/record')).json()).execution, 'confirmed');
  assert.deepEqual(op.counts(), { attempts: 1, effects: 1 });
});

test('missing or mismatched receipts are never positive evidence', async t => {
  const op = await setup(t);
  op.db.decide(op.context, op.id, 'approved', op.current().digest);
  const calls = [];
  const timeout = async name => {
    calls.push(name);
    throw new Error('Timed out awaiting external response');
  };
  await op.db.dispatch(op.context, op.id, op.input, timeout);
  for (const response of [
    { status: 'not_found' },
    { status: 'confirmed', draft: { ...op.input, action_id: 'different' } },
    { status: 'confirmed', draft: { ...op.input, action_id: op.id, content: 'different' } },
  ]) {
    const result = await op.db.check(op.context, op.id, async name => {
      calls.push(name);
      return response;
    });
    assert.equal(result.execution, 'unknown');
  }
  assert.deepEqual(calls, ['create_draft', 'lookup_action', 'lookup_action', 'lookup_action']);
  assert.throws(() => op.db.get(op.context, 'absent'), /No evidence/);
  assert.equal(op.counts().attempts, 0);
});
