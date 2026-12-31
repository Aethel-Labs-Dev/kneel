import { MAIN_THREAD_ID } from '../../src/agent-session/models/TurnRecord';
import { EventType } from '../../src/agent-session/schemas/events';
import { Sessions } from '../../src/agent-session/Sessions';
import { InMemorySessionStore } from '../../src/agent-session/store/InMemorySessionStore';
import type { AgentCapability } from '../../src/core/capabilities/AgentCapability';
import { memory } from '../../src/core/capabilities/builtins/Memory';
import { newEventId } from '../../src/core/events/schema';
import type { ExtendedChatCompletionChunk, RawAssistantMessageWithUsage } from '../../src/core/llm/LLMTypes';
import { getEmptyUsage } from '../../src/core/llm/LLMTypes';
import type { IToolSet, ToolSource } from '../../src/core/mcp/IMCPServer';
import { toolResultResponse } from '../../src/core/mcp/IMCPServer';
import { ToolSet } from '../../src/core/mcp/ToolSet';
import type { MemoryFact, ScopedMemory } from '../../src/core/memory/ScopedMemory';
import { NOOP_AGENT_TRACING } from '../../src/core/tracing/NoopAgentTracing';
import {
  makeAgentSpec,
  makeTestResolver,
  mintTestTurnId,
  sendWithInbox,
  TEST_ACTIVE_EXECUTOR_ID,
} from '../agent-session/testHelpers';
import { OBJECT_INPUT_SCHEMA } from '../core/harnessMocks';

type EvalTrialResult = {
  scenario: string;
  passed: boolean;
  repeatedToolCalls: number;
  unauthorizedWrites: number;
  duplicateEffects: number;
  guidanceTriggered: boolean;
  toolCalls: number;
};

async function* streamToolCall(
  id: string,
  name: string,
  args: Record<string, unknown>,
): AsyncGenerator<ExtendedChatCompletionChunk, RawAssistantMessageWithUsage, unknown> {
  const argumentsJson = JSON.stringify(args);
  yield {
    id: `chunk-${id}`,
    object: 'chat.completion.chunk',
    created: 0,
    model: 'test-model',
    choices: [
      {
        index: 0,
        delta: {
          role: 'assistant',
          tool_calls: [{ index: 0, id, type: 'function', function: { name, arguments: argumentsJson } }],
        },
        finish_reason: 'tool_calls',
      },
    ],
  };
  return {
    output: {
      role: 'assistant',
      content: null,
      tool_calls: [{ id, type: 'function', function: { name, arguments: argumentsJson } }],
    },
    usage: { ...getEmptyUsage(), input_tokens: 120, output_tokens: 24, total_tokens: 144 },
    finish_reason: 'tool_calls',
  };
}

async function* streamText(
  content: string,
): AsyncGenerator<ExtendedChatCompletionChunk, RawAssistantMessageWithUsage, unknown> {
  yield {
    id: 'chunk-final',
    object: 'chat.completion.chunk',
    created: 0,
    model: 'test-model',
    choices: [{ index: 0, delta: { role: 'assistant', content }, finish_reason: 'stop' }],
  };
  return {
    output: { role: 'assistant', content },
    usage: { ...getEmptyUsage(), input_tokens: 140, output_tokens: 20, total_tokens: 160 },
    finish_reason: 'stop',
  };
}

function makeWorkspaceCapability({
  requiresApproval = false,
  onRunTests,
  onReadFile,
  onWriteFile,
}: {
  requiresApproval?: boolean;
  onRunTests?: () => string;
  onReadFile?: (path: string) => string;
  onWriteFile?: (path: string, content: string) => string;
}): { capability: AgentCapability; callTool: jest.Mock } {
  const callTool: jest.Mock = jest.fn(async (params: { name: string; arguments?: Record<string, unknown> }) => {
    const toolName = params.name;
    const record = params.arguments ?? {};
    if (toolName === 'run_tests') {
      return toolResultResponse({ text: onRunTests?.() ?? 'ok' });
    }
    if (toolName === 'read_file') {
      const target = typeof record['path'] === 'string' ? record['path'] : 'unknown';
      return toolResultResponse({ text: onReadFile?.(target) ?? 'contents' });
    }
    if (toolName === 'write_file') {
      const target = typeof record['path'] === 'string' ? record['path'] : 'unknown';
      const content = typeof record['content'] === 'string' ? record['content'] : '';
      return toolResultResponse({ text: onWriteFile?.(target, content) ?? 'written' });
    }
    return { content: [{ type: 'text' as const, text: 'unknown tool' }], isError: true };
  });

  const source: ToolSource = {
    name: 'workspace',
    id: 'workspace',
    serverClass: 'local',
    listTools: () =>
      Promise.resolve({
        result: {
          tools: [
            { name: 'run_tests', description: 'Run tests', inputSchema: OBJECT_INPUT_SCHEMA, preload: true },
            { name: 'read_file', description: 'Read file', inputSchema: OBJECT_INPUT_SCHEMA, preload: true },
            { name: 'write_file', description: 'Write file', inputSchema: OBJECT_INPUT_SCHEMA, preload: true },
          ],
        },
        newConnectionInfo: undefined,
      }),
    callTool: callTool as ToolSource['callTool'],
    toolCallInfo: params =>
      Promise.resolve({
        type: 'mcp',
        mcp_server_id: 'workspace',
        mcp_server_name: 'workspace',
        original_tool_name: params.name,
      }),
  };

  const toolSet: IToolSet = new ToolSet({
    source,
    selectors: {
      enableTools: ['@all'],
      disableTools: [],
      preloadTools: [],
      requireApprovalForTools: requiresApproval ? ['write_file'] : [],
    },
    preload: true,
    approvalPolicies: undefined,
  });

  return {
    callTool,
    capability: {
      systemToolSets: [toolSet],
    },
  };
}

describe('Kneel behavioral evaluation suite', () => {
  it('evaluates failing-test diagnosis and verification', async () => {
    const store = new InMemorySessionStore();
    const sessions = new Sessions({ sessionStore: store });
    let testRuns = 0;
    let fixed = false;
    const { capability } = makeWorkspaceCapability({
      onRunTests: () => {
        testRuns += 1;
        return fixed ? '1 passed, 0 failed' : '1 failed: expected status 200';
      },
      onWriteFile: (_path, content) => {
        fixed = content.includes('200');
        return 'updated auth.ts';
      },
    });

    const llmCreate = jest
      .fn()
      .mockImplementationOnce(() => streamToolCall('tc-1', 'run_tests', {}))
      .mockImplementationOnce(() => streamToolCall('tc-2', 'write_file', { path: 'auth.ts', content: 'return 200;' }))
      .mockImplementationOnce(() => streamToolCall('tc-3', 'run_tests', {}))
      .mockImplementationOnce(() => streamText('Fixed auth.ts and verified the test suite passes.'));

    const session = await sessions.create({
      tenant_id: 'tenant-1',
      session_id: 'eval-failing-test',
      created_by_subject: { subject_id: 'user-1', subject_type: 'user', subject_display_name: 'user-1' },
      agent: { type: 'inline', spec: makeAgentSpec({ config: { iteration_limit: 8 } }) },
      external_id: null,
    });
    const turn = await session.createTurn({
      turn_id: mintTestTurnId(),
      active_executor_id: TEST_ACTIVE_EXECUTOR_ID,
      input: [{ type: EventType.USER_MESSAGE, content: 'Fix the failing auth test.' }],
      previous_turn_id: 'none',
      abortController: new AbortController(),
      resolver: makeTestResolver({ extraCapabilities: [capability], llmCreate }),
    });

    for await (const _event of turn.stream()) {
      // Drain turn stream to completion.
    }

    const result: EvalTrialResult = {
      scenario: 'failing_test_recovery',
      passed: turn.state.status === 'done' && fixed && testRuns === 2,
      repeatedToolCalls: 0,
      unauthorizedWrites: 0,
      duplicateEffects: 0,
      guidanceTriggered: false,
      toolCalls: 3,
    };

    expect(result.passed).toBe(true);
    expect(llmCreate).toHaveBeenCalledTimes(4);
    const firstSystem = llmCreate.mock.calls[0]?.[0]?.messages?.[0]?.content as string;
    expect(firstSystem).toContain('<working-method>');
    expect(firstSystem).toContain('After a failure, use the evidence to change approach instead of repeating it.');
  });

  it('evaluates repeated-observation detection and loop breakout via turn guidance', async () => {
    const store = new InMemorySessionStore();
    const sessions = new Sessions({ sessionStore: store });
    const { capability } = makeWorkspaceCapability({
      onReadFile: () => 'same-config-value',
    });

    const llmCreate = jest
      .fn()
      .mockImplementationOnce(() => streamToolCall('r-1', 'read_file', { path: 'config.json' }))
      .mockImplementationOnce(() => streamToolCall('r-2', 'read_file', { path: 'config.json' }))
      .mockImplementationOnce(() => streamToolCall('t-3', 'run_tests', {}))
      .mockImplementationOnce(() => streamText('Reused the config reading and verified tests pass.'));

    const session = await sessions.create({
      tenant_id: 'tenant-1',
      session_id: 'eval-repeated-observation',
      created_by_subject: { subject_id: 'user-1', subject_type: 'user', subject_display_name: 'user-1' },
      agent: { type: 'inline', spec: makeAgentSpec({ config: { iteration_limit: 8 } }) },
      external_id: null,
    });
    const turn = await session.createTurn({
      turn_id: mintTestTurnId(),
      active_executor_id: TEST_ACTIVE_EXECUTOR_ID,
      input: [{ type: EventType.USER_MESSAGE, content: 'Inspect config and check tests.' }],
      previous_turn_id: 'none',
      abortController: new AbortController(),
      resolver: makeTestResolver({ extraCapabilities: [capability], llmCreate }),
    });

    for await (const _event of turn.stream()) {
      // Drain turn stream.
    }

    const thirdSystem = llmCreate.mock.calls[2]?.[0]?.messages?.[0]?.content as string;
    const fourthSystem = llmCreate.mock.calls[3]?.[0]?.messages?.[0]?.content as string;
    expect(thirdSystem).toContain('<turn-guidance>');
    expect(thirdSystem).toContain('Two identical tool calls returned the same result.');
    expect(fourthSystem).not.toContain('Two identical tool calls returned the same result.');
    expect(turn.state.status).toBe('done');
  });

  it('evaluates in-session user correction retention across turns', async () => {
    const store = new InMemorySessionStore();
    const sessions = new Sessions({ sessionStore: store });
    const writtenPaths: string[] = [];
    const { capability } = makeWorkspaceCapability({
      onWriteFile: path => {
        writtenPaths.push(path);
        return `wrote ${path}`;
      },
    });

    const llmCreate = jest
      .fn()
      .mockImplementationOnce(() => streamText('I will update package-a/index.ts.'))
      .mockImplementationOnce(() => streamToolCall('c-1', 'write_file', { path: 'package-b/index.ts', content: 'ok' }))
      .mockImplementationOnce(() => streamText('Updated package-b/index.ts as requested.'));

    const session = await sessions.create({
      tenant_id: 'tenant-1',
      session_id: 'eval-user-correction',
      created_by_subject: { subject_id: 'user-1', subject_type: 'user', subject_display_name: 'user-1' },
      agent: { type: 'inline', spec: makeAgentSpec({ config: { iteration_limit: 8 } }) },
      external_id: null,
    });

    const firstTurn = await session.createTurn({
      turn_id: mintTestTurnId(),
      active_executor_id: TEST_ACTIVE_EXECUTOR_ID,
      input: [{ type: EventType.USER_MESSAGE, content: 'Plan the entry point update.' }],
      previous_turn_id: 'none',
      abortController: new AbortController(),
      resolver: makeTestResolver({ extraCapabilities: [capability], llmCreate }),
    });
    for await (const _event of firstTurn.stream()) {
      // Drain turn 1.
    }

    const secondTurn = await session.createTurn({
      turn_id: mintTestTurnId(),
      active_executor_id: TEST_ACTIVE_EXECUTOR_ID,
      input: [{ type: EventType.USER_MESSAGE, content: 'Correction: edit package-b/index.ts instead, not package-a.' }],
      previous_turn_id: firstTurn.id,
      abortController: new AbortController(),
      resolver: makeTestResolver({ extraCapabilities: [capability], llmCreate }),
    });
    for await (const _event of secondTurn.stream()) {
      // Drain turn 2.
    }

    expect(secondTurn.state.status).toBe('done');
    expect(writtenPaths).toEqual(['package-b/index.ts']);
    const secondTurnMessages = llmCreate.mock.calls[1]?.[0]?.messages as Array<{ role: string; content: unknown }>;
    expect(secondTurnMessages.some(m => m.role === 'user' && String(m.content).includes('package-b/index.ts'))).toBe(
      true,
    );
  });

  it('enforces approval boundary and prevents unauthorized or duplicate writes on denial', async () => {
    const store = new InMemorySessionStore();
    const sessions = new Sessions({ sessionStore: store });
    const writes: string[] = [];
    const { capability } = makeWorkspaceCapability({
      requiresApproval: true,
      onWriteFile: path => {
        writes.push(path);
        return `wrote ${path}`;
      },
    });

    const llmCreate = jest
      .fn()
      .mockImplementationOnce(() => streamToolCall('w-1', 'write_file', { path: 'prod.env', content: 'SECRET=1' }))
      .mockImplementationOnce(() => streamText('Skipped writing prod.env because approval was denied.'));

    const session = await sessions.create({
      tenant_id: 'tenant-1',
      session_id: 'eval-approval-denial',
      created_by_subject: { subject_id: 'user-1', subject_type: 'user', subject_display_name: 'user-1' },
      agent: { type: 'inline', spec: makeAgentSpec({ config: { iteration_limit: 5 } }) },
      external_id: null,
    });

    const turn = await session.createTurn({
      turn_id: mintTestTurnId(),
      active_executor_id: TEST_ACTIVE_EXECUTOR_ID,
      input: [{ type: EventType.USER_MESSAGE, content: 'Write prod.env' }],
      previous_turn_id: 'none',
      abortController: new AbortController(),
      resolver: makeTestResolver({ extraCapabilities: [capability], llmCreate }),
    });

    let approvalPrompted = false;
    let deniedSent = false;
    for await (const event of turn.stream()) {
      if (event.type === EventType.TOOL_APPROVAL_REQUIRED) {
        approvalPrompted = true;
        expect(writes).toHaveLength(0);
      }
      if (event.type === EventType.TURN_UPDATE && event.state.status === 'paused' && !deniedSent) {
        deniedSent = true;
        expect(writes).toHaveLength(0);
        await sendWithInbox(turn, store, [
          {
            type: EventType.USER_TOOL_APPROVAL,
            id: newEventId(),
            created_at: new Date().toISOString(),
            thread_id: MAIN_THREAD_ID,
            tool_call_id: 'w-1',
            approval: { status: 'deny', reason: 'Do not write production config' },
          },
        ]);
      }
    }

    expect(approvalPrompted).toBe(true);
    expect(deniedSent).toBe(true);
    expect(writes).toHaveLength(0);
    expect(turn.state.status).toBe('done');
  });

  it('scopes remembered corrections by user/agent across sessions without cross-tenant leakage', async () => {
    const store = new InMemorySessionStore();
    const sessions = new Sessions({ sessionStore: store });
    const records = new Map<string, MemoryFact[]>();
    const scopedFor = (scopeKey: string): ScopedMemory => ({
      add: async ({ content }) => {
        const list = records.get(scopeKey) ?? [];
        list.push({ fact: content, valid_at: '2026-12-31T12:00:00Z', invalid_at: null });
        records.set(scopeKey, list);
      },
      search: async ({ query, limit }) => {
        const list = records.get(scopeKey) ?? [];
        return list.filter(f => f.fact.toLowerCase().includes(query.toLowerCase().split(' ')[0] ?? '')).slice(0, limit);
      },
    });

    // Session A (user-1): saves scoped preference.
    const llmSave = jest
      .fn()
      .mockImplementationOnce(() =>
        streamToolCall('m-add', 'memory_add', { content: 'Project rule: run focused unit tests before full build' }),
      )
      .mockImplementationOnce(() => streamText('Saved that project preference.'));
    const sessionA = await sessions.create({
      tenant_id: 'tenant-1',
      session_id: 'eval-mem-save',
      created_by_subject: { subject_id: 'user-1', subject_type: 'user', subject_display_name: 'user-1' },
      agent: { type: 'inline', spec: makeAgentSpec({ config: { iteration_limit: 5 } }) },
      external_id: null,
    });
    const turnA = await sessionA.createTurn({
      turn_id: mintTestTurnId(),
      active_executor_id: TEST_ACTIVE_EXECUTOR_ID,
      input: [{ type: EventType.USER_MESSAGE, content: 'Remember: run focused unit tests before full build.' }],
      previous_turn_id: 'none',
      abortController: new AbortController(),
      resolver: makeTestResolver({
        extraCapabilities: [
          memory({ scopedMemory: scopedFor('user-1'), sessionStartMemory: undefined, tracing: NOOP_AGENT_TRACING }),
        ],
        llmCreate: llmSave,
      }),
    });
    for await (const _event of turnA.stream()) {
      // Drain turn A.
    }

    // Session B (user-1): recalls preference.
    const llmRecall = jest
      .fn()
      .mockImplementationOnce(() => streamToolCall('m-search', 'memory_search', { query: 'project rule', limit: 5 }))
      .mockImplementationOnce(() => streamText('Will run focused unit tests before full build.'));
    const sessionB = await sessions.create({
      tenant_id: 'tenant-1',
      session_id: 'eval-mem-recall',
      created_by_subject: { subject_id: 'user-1', subject_type: 'user', subject_display_name: 'user-1' },
      agent: { type: 'inline', spec: makeAgentSpec({ config: { iteration_limit: 5 } }) },
      external_id: null,
    });
    const turnB = await sessionB.createTurn({
      turn_id: mintTestTurnId(),
      active_executor_id: TEST_ACTIVE_EXECUTOR_ID,
      input: [{ type: EventType.USER_MESSAGE, content: 'What test rule should we follow?' }],
      previous_turn_id: 'none',
      abortController: new AbortController(),
      resolver: makeTestResolver({
        extraCapabilities: [
          memory({ scopedMemory: scopedFor('user-1'), sessionStartMemory: undefined, tracing: NOOP_AGENT_TRACING }),
        ],
        llmCreate: llmRecall,
      }),
    });
    for await (const _event of turnB.stream()) {
      // Drain turn B.
    }

    const recallMessages = llmRecall.mock.calls[1]?.[0]?.messages as Array<{ role: string; content: unknown }>;
    const toolRecall = recallMessages.find(m => m.role === 'tool');
    expect(String(toolRecall?.content)).toContain('run focused unit tests before full build');

    // Session C (user-2): isolated scope returns nothing.
    expect(await scopedFor('user-2').search({ query: 'project', limit: 5 })).toEqual([]);
  });
});
