import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { InMemoryTransport } from '@modelcontextprotocol/sdk/inMemory.js';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fixtureToolSet } from '../../../trueforge-core/tests/core/mcp/kneel/fixture-toolset.mjs';
import { createFixture } from '../../../trueforge-core/tests/core/mcp/kneel/fixture.mjs';
import { Actions } from '../../src/kneel/actions.ts';
import { protectedCall, reviewApp } from '../../src/kneel/consent.ts';

export async function operator() {
  const fixture = createFixture();
  const dir = mkdtempSync(join(tmpdir(), 'kneel-review-'));
  const file = join(dir, 'kneel.sqlite');
  let offset = 0;
  const clock = () => Date.now() + offset;
  const db = new Actions(file, clock);
  const context = { session: 'release', turn: 'turn-1', operator: 'local' };
  const [a, b] = InMemoryTransport.createLinkedPair();
  const client = new Client({ name: 'review', version: '1' });
  await fixture.server().connect(b);
  await client.connect(a);
  const send = async (name, args) => {
    const result = await client.callTool({ name, arguments: args });
    if (result.isError) throw new Error('Tool unavailable');
    return JSON.parse(result.content[0].text);
  };
  const history = await send('read_history', {});
  const input = { content: history.map(entry => '- ' + entry).join('\n'), target: 'release-notes.md' };
  const id = db.propose(context, input);
  const call = protectedCall(db, context, id, send);
  const tools = fixtureToolSet(
    {
      listTools: () => client.listTools(),
      callTool: async request => {
        const { action_id, ...args } = request.arguments;
        if (request.name === 'create_draft' && action_id !== id) throw new Error('Wrong ID');
        const result = await call(request.name, args);
        return { content: [{ type: 'text', text: JSON.stringify(result.execution ?? result) }] };
      },
    },
    id,
  );
  const execute = args =>
    tools.callTool({ name: 'create_draft', arguments: args }, { approvalDecision: { status: 'allow' } });
  const app = reviewApp(db, context, id, send, execute);
  const path = 'http://127.0.0.1/api/v1/kneel-actions/' + id;
  const current = () => db.get(context, id);
  const counts = () => fixture.counts(id);
  return {
    db,
    context,
    input,
    id,
    call,
    tools,
    app,
    path,
    current,
    counts,
    fixture,
    file,
    send,
    clock,
    advance: ms => {
      offset += ms;
    },
    async close() {
      await client.close();
      db.close();
      for (const path of [fixture.directory, dir]) rmSync(path, { recursive: true, force: true, maxRetries: 3 });
    },
  };
}
