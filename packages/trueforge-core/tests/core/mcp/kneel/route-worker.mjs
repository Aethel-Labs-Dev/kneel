import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { fixtureToolSet } from './fixture-toolset.mjs';
import { ipcTransport } from './ipc.mjs';

const client = new Client({ name: 'fixture-worker', version: '1' });
await client.connect(ipcTransport(process));
try {
  const action_id = 'restart-1';
  const tools = fixtureToolSet(client, action_id);
  const write = process.argv[2] === 'write';
  const request = write
    ? { name: 'create_draft', arguments: { target: 'release-notes.md', content: 'Draft' } }
    : { name: 'lookup_action', arguments: { action_id } };
  const response = await tools.callTool(request, write ? { approvalDecision: { status: 'allow' } } : undefined);
  if (response.result.isError) throw new Error('Fixture call failed');
  console.log(response.result.content[0].text);
} finally {
  await client.close();
  process.disconnect();
}
