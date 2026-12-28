import { ToolSet } from '../../../../src/core/mcp/ToolSet.ts';
export function fixtureToolSet(client, actionId) {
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
    callTool: async params => {
      // Test adapter supplies the ID out of band. No model-supplied ID is trusted.
      const args = params.name === 'create_draft' ? { ...params.arguments, action_id: actionId } : params.arguments;
      return { result: await client.callTool({ name: params.name, arguments: args }) };
    },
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
  return tools;
}
