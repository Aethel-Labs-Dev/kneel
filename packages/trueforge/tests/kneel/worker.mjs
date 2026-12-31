import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { fixtureToolSet } from '../../../trueforge-core/tests/core/mcp/kneel/fixture-toolset.mjs';
import { ipcTransport } from '../../../trueforge-core/tests/core/mcp/kneel/ipc.mjs';
import { Actions } from '../../src/kneel/actions.ts';
import { protectedCall } from '../../src/kneel/consent.ts';
const [file, mode] = process.argv.slice(2);
const client = new Client({ name: 'kneel', version: '1' });
await client.connect(ipcTransport(process));
const actions = new Actions(file);
const context = { operator: 'local', session: 'session-1', turn: 'turn-1' };
const input = { target: 'release-notes.md', content: 'Fix reconnect handling' };
async function barrier(stage) {
  if (stage !== mode) return;
  process.stdout.write('BARRIER ' + stage + '\n');
  // The parent must observe this marker before terminating the worker.
  await new Promise(() => {});
}
async function send(name, args) {
  if (name === 'create_draft') await barrier('claimed');
  const result = await client.callTool({ name, arguments: args });
  if (result.isError) throw new Error('Fixture unavailable');
  return JSON.parse(result.content[0].text);
}
try {
  await actions.recover(send);
  if (mode !== 'recover') {
    const id = mode === 'resume' ? actions.list(context)[0].action_id : actions.propose(context, input);
    await barrier('pending');
    if (mode !== 'resume')
      actions.decide(context, id, mode === 'rejected' ? 'rejected' : 'approved', actions.get(context, id).digest);
    await barrier('rejected');
    await barrier('approved');
    const call = protectedCall(actions, context, id, send);
    const guarded = {
      listTools: () => client.listTools(),
      callTool: async request => {
        const { action_id, ...args } = request.arguments;
        if (request.name !== 'create_draft' || action_id !== id) throw new Error('Unexpected write');
        const result = await call(request.name, args);
        await barrier('saved');
        return { content: [{ type: 'text', text: result.execution }] };
      },
    };
    const tools = fixtureToolSet(guarded, id);
    await tools.callTool({ name: 'create_draft', arguments: input }, { approvalDecision: { status: 'allow' } });
  }
  console.log(JSON.stringify(actions.list(context)));
} finally {
  actions.close();
  await client.close();
  process.disconnect();
}
