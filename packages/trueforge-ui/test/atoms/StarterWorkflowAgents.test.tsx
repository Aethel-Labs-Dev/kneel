import { fireEvent, render, screen, waitFor } from '@testing-library/react';
import { describe, expect, it, vi } from 'vitest';

import { AgentsLibrary } from '@/atoms/AgentsLibrary.js';
import { buildStarterAgentSpec, STARTER_WORKFLOW_AGENTS } from '@/atoms/starterWorkflowAgents.js';
import { ServerProvider } from '@/server/ServerContext.js';
import { ShellModeProvider, useShellMode } from '@/server/ShellModeContext.js';
import { SlotsProvider } from '@/theme/SlotsProvider.js';
import { createMockAgentUIServer } from '../server/mockServer.js';

function LibraryProbe({ server }: { server: ReturnType<typeof createMockAgentUIServer> }) {
  return (
    <SlotsProvider>
      <ServerProvider server={server}>
        <ShellModeProvider>
          <LibraryInner />
        </ShellModeProvider>
      </ServerProvider>
    </SlotsProvider>
  );
}

function LibraryInner() {
  const shell = useShellMode();
  return (
    <>
      <button type="button" onClick={() => shell.setLibraryOpen(true)}>
        Open library
      </button>
      <span data-testid="agent-name">{shell.mode.status === 'active' ? (shell.mode.agentName ?? '') : ''}</span>
      <span data-testid="agent-instructions">
        {shell.mode.status === 'active' && 'agentSpec' in shell.mode && shell.mode.agentSpec?.instructions
          ? shell.mode.agentSpec.instructions
          : ''}
      </span>
      <AgentsLibrary />
    </>
  );
}

describe('StarterWorkflowAgents catalog', () => {
  it('defines valid hyphenated workflow presets with non-empty instructions and respects capabilities', () => {
    expect(STARTER_WORKFLOW_AGENTS.length).toBeGreaterThanOrEqual(8);
    const seen = new Set<string>();
    for (const template of STARTER_WORKFLOW_AGENTS) {
      expect(template.name).toMatch(/^[a-z0-9-]+$/);
      expect(seen.has(template.name)).toBe(false);
      seen.add(template.name);
      expect(template.description.length).toBeGreaterThan(20);
      expect(template.instructions.length).toBeGreaterThan(40);
    }

    const debuggerTemplate = STARTER_WORKFLOW_AGENTS.find(item => item.name === 'bug-debugger')!;
    const spec = buildStarterAgentSpec({
      template: debuggerTemplate,
      model: { type: 'fixed', name: 'openai/gpt-4.1' },
      capabilities: {
        sandbox: { enabled: false },
        webSearch: { enabled: false },
      },
    });
    expect(spec.config?.sandbox?.enabled).toBe(false);
    expect(spec.config?.webSearch?.enabled).toBe(false);
    expect(spec.instructions).toContain('Bug & Failure Debugger');
  });
});

describe('StarterWorkflowAgentsSection in AgentsLibrary', () => {
  it('renders prebuilt workflow agents, launches them in builder, and saves all missing presets', async () => {
    const saveAgent = vi.fn(async ({ agentName }: { agentName: string }) => ({ agentId: `id-${agentName}` }));
    const server = createMockAgentUIServer({
      searchAgents: vi.fn(async () => ({
        data: [{ name: 'codebase-explorer', agentId: 'existing-explorer' }],
      })),
      getModels: vi.fn(async () => [
        { id: 'gpt-4.1', name: 'openai/gpt-4.1', provider: { name: 'OpenAI' }, properties: {} },
      ]),
      saveAgent,
    });

    render(<LibraryProbe server={server} />);
    fireEvent.click(screen.getByRole('button', { name: 'Open library' }));

    await waitFor(() => {
      expect(screen.getByRole('heading', { name: 'Prebuilt Workflow Agents' })).toBeInTheDocument();
    });

    expect(screen.getByRole('button', { name: /Add all starter agents \(7\)/ })).toBeInTheDocument();

    fireEvent.click(screen.getByRole('button', { name: 'Save Feature Architect' }));
    await waitFor(() => {
      expect(saveAgent).toHaveBeenCalledWith(
        expect.objectContaining({
          agentName: 'feature-planner',
          intent: 'create',
        }),
      );
    });

    fireEvent.click(screen.getByRole('button', { name: /Add all starter agents \(6\)/ }));
    await waitFor(() => {
      expect(saveAgent).toHaveBeenCalledTimes(7);
    });

    const useButtons = screen.getAllByRole('button', { name: 'Use template' });
    fireEvent.click(useButtons[0]!);
    await waitFor(() => {
      expect(screen.getByTestId('agent-name')).toHaveTextContent('codebase-explorer');
      expect(screen.getByTestId('agent-instructions')).toHaveTextContent('Codebase Explorer');
    });
  });
});
