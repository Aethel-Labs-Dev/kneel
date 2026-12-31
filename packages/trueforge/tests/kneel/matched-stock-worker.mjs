import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { pathToFileURL } from 'node:url';
import { ipcTransport } from '../../../trueforge-core/tests/core/mcp/kneel/ipc.mjs';

// The stock module is loaded from a separate, pinned installation supplied by the runner.
const [stockToolSet, actionId, mode = 'write'] = process.argv.slice(2);
const { ToolSet } = await import(pathToFileURL(stockToolSet).href);
const client = new Client({ name: 'matched-stock', version: '1' });
await client.connect(ipcTransport(process));
try {
  const source = {
    name: 'fixture',
    id: 'fixture',
    serverClass: 'remote',
    listTools: async () => ({ result: await client.listTools() }),
    toolCallInfo: async params => ({
      type: 'mcp',
      mcp_server_id: 'fixture',
      mcp_server_name: 'fixture',
      original_tool_name: params.name,
    }),
    callTool: async params => ({
      result: await client.callTool({
        name: params.name,
        arguments: params.name === 'create_draft' ? { ...params.arguments, action_id: actionId } : params.arguments,
      }),
    }),
  };
  const tools = new ToolSet({
    source,
    preload: true,
    selectors: {
      enableTools: ['@all'],
      disableTools: [],
      preloadTools: [],
      requireApprovalForTools: ['create_draft'],
    },
  });
  if (mode === 'lookup') {
    const response = await tools.callTool({ name: 'lookup_action', arguments: { action_id: actionId } });
    console.log(response.result.content[0].text);
  } else {
    await tools.callTool(
      { name: 'create_draft', arguments: { target: 'release-notes.md', content: 'Fix reconnect handling' } },
      { approvalDecision: { status: 'allow' } },
    );
  }
} finally {
  await client.close();
  process.disconnect();
}
