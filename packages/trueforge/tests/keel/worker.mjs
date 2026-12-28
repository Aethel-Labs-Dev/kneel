import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { fixtureToolSet } from '../../../trueforge-core/tests/core/mcp/keel/fixture-toolset.mjs';
import { ipcTransport } from '../../../trueforge-core/tests/core/mcp/keel/ipc.mjs';
import { Actions } from '../../src/keel/actions.ts';
const [file, mode] = process.argv.slice(2);
const client = new Client({ name: 'keel', version: '1' });
await client.connect(ipcTransport(process));
const actions = new Actions(file);
const context = { operator: 'local', session: 'session-1', turn: 'turn-1' };
const input = { target: 'release-notes.md', content: 'Fix reconnect handling' };
async function send(name, args) {
  const result = await client.callTool({ name, arguments: args });
  if (result.isError) throw new Error('Fixture unavailable');
  return JSON.parse(result.content[0].text);
}
try {
  await actions.recover(send);
  if (mode === 'write') {
    const id = actions.propose(context, input);
    actions.decide(context, id, 'approved', actions.get(context, id).digest);
    const guarded = {
      listTools: () => client.listTools(),
      callTool: async request => {
        const { action_id, ...args } = request.arguments;
        if (request.name !== 'create_draft' || action_id !== id) throw new Error('Unexpected write');
        const result = await actions.dispatch(context, id, args, send);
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
