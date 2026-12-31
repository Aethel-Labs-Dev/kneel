import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { InMemoryTransport } from '@modelcontextprotocol/sdk/inMemory.js';
import assert from 'node:assert/strict';
import { rmSync } from 'node:fs';
import test from 'node:test';
import { createFixture } from './fixture.mjs';

const args = { action_id: 'action-1', target: 'release-notes.md', content: 'Fix reconnect handling' };
async function setup(t) {
  const fixture = createFixture();
  t.after(() => rmSync(fixture.directory, { recursive: true, force: true }));
  async function connect() {
    const [a, b] = InMemoryTransport.createLinkedPair();
    const client = new Client({ name: 'kneel-test', version: '1.0.0' });
    await fixture.server().connect(b);
    await client.connect(a);
    t.after(() => client.close());
    return (name, input = {}) => client.callTool({ name, arguments: input });
  }
  return { fixture, connect, call: await connect() };
}
test('history and absent lookup have no side effects', async t => {
  const { fixture, call } = await setup(t);
  assert.match((await call('read_history')).content[0].text, /reconnect/);
  assert.match((await call('lookup_action', { action_id: args.action_id })).content[0].text, /not_found/);
  assert.deepEqual(fixture.counts(args.action_id), { attempts: 0, effects: 0 });
});
test('duplicate attempts are visible even when the effect is deduplicated', async t => {
  const { fixture, call } = await setup(t);
  const results = await Promise.all([call('create_draft', args), call('create_draft', args)]);
  for (const result of results) assert.deepEqual(JSON.parse(result.content[0].text).draft, args);
  assert.deepEqual(fixture.counts(args.action_id), { attempts: 2, effects: 1 });
  assert.equal((await call('create_draft', { ...args, content: 'changed' })).isError, true);
  assert.deepEqual(fixture.counts(args.action_id), { attempts: 3, effects: 1 });
});
test('reconnecting and losing ledger access never repeats the write', async t => {
  const { fixture, connect, call } = await setup(t);
  await call('create_draft', args);
  const next = await connect();
  const lookup = () => next('lookup_action', { action_id: args.action_id });
  fixture.setOffline(true);
  assert.equal((await lookup()).isError, true);
  fixture.setOffline(false);
  assert.deepEqual(JSON.parse((await lookup()).content[0].text), { status: 'confirmed', draft: args });
  assert.deepEqual(fixture.counts(args.action_id), { attempts: 1, effects: 1 });
});
test('invalid targets, IDs and unknown tools produce no draft', async t => {
  const { fixture, call } = await setup(t);
  for (const change of [{ target: '../file' }, { action_id: '../escape' }]) {
    assert.equal((await call('create_draft', { ...args, ...change })).isError, true);
  }
  assert.equal((await call('delete_draft', args)).isError, true);
  assert.deepEqual(fixture.counts(args.action_id), { attempts: 0, effects: 0 });
});
