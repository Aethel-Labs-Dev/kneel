// @vitest-environment jsdom
import type { ThreadMessageLike } from '@assistant-ui/react';
import { fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';

import { TimelineInspectorContainer } from '@/containers/TimelineInspectorContainer.js';
import { ServerProvider } from '@/server/ServerContext.js';
import type { SessionActionRecord } from '@/server/types.js';
import { createMockAgentSessionsServer, createMockAgentUIServer } from '../server/mockServer.js';
import { RuntimeHarness } from './RuntimeHarness.js';

const { respond, pendingApprovals, resumeUnavailable } = vi.hoisted(() => ({
  respond: vi.fn(),
  pendingApprovals: vi.fn(),
  resumeUnavailable: vi.fn(),
}));

vi.mock('@truefoundry/trueforge-assistant-ui-runtime', async importOriginal => ({
  ...(await importOriginal<typeof import('@truefoundry/trueforge-assistant-ui-runtime')>()),
  useTrueForgeApprovals: () => ({ pending: pendingApprovals() }),
  useTrueForgeRespondToToolApproval: () => respond,
  useTrueForgeResumeUnavailable: () => resumeUnavailable(),
}));

const messages: ThreadMessageLike[] = [
  {
    id: 'first',
    role: 'assistant',
    content: [
      {
        type: 'tool-call',
        toolCallId: 'edit-1',
        toolName: 'edit_file',
        args: {},
        argsText: '{"path":"auth.ts"}',
        approval: { id: 'past', approved: false, reason: 'Keep the existing authentication flow' },
      },
    ],
  },
  {
    id: 'latest',
    role: 'assistant',
    content: [
      { type: 'data', name: 'kneel-recovery', data: { recoveredAt: '2026-12-31T10:00:00.000Z' } },
      {
        type: 'tool-call',
        toolCallId: 'edit-2',
        toolName: 'edit_file',
        args: {},
        argsText: '{"path":"session.ts"}',
        approval: { id: 'pending' },
      },
    ],
  },
];

function showInspector(history: ThreadMessageLike[] = messages) {
  const onNavigate = vi.fn();
  render(
    <RuntimeHarness messages={history}>
      <TimelineInspectorContainer onNavigate={onNavigate} />
    </RuntimeHarness>,
  );
  fireEvent.click(screen.getByRole('button', { name: /Approvals & recovery/ }));
  return { dialog: screen.getByRole('dialog', { name: 'Approvals & recovery' }), onNavigate };
}

beforeAll(() => {
  HTMLDialogElement.prototype.showModal = function showModal() {
    this.open = true;
  };
  HTMLDialogElement.prototype.close = function close() {
    this.open = false;
  };
});

beforeEach(() => {
  respond.mockReset().mockResolvedValue(undefined);
  resumeUnavailable.mockReturnValue(false);
  pendingApprovals.mockReturnValue([
    {
      approvalId: 'pending',
      threadId: 'main',
      toolName: 'edit_file',
      argsText: '{"path":"session.ts"}',
      args: {},
    },
  ]);
});

describe('Timeline inspector', () => {
  it('shows existing decisions and responds only to the active approval', async () => {
    const { dialog } = showInspector();
    expect(within(dialog).getByText('Rejected')).toBeInTheDocument();
    expect(within(dialog).getByText('Keep the existing authentication flow')).toBeInTheDocument();
    expect(within(dialog).getByText('Can change workspace files.')).toBeInTheDocument();
    fireEvent.click(within(dialog).getByRole('button', { name: 'Approve once' }));
    await waitFor(() =>
      expect(respond).toHaveBeenCalledExactlyOnceWith(
        expect.objectContaining({
          approvalId: 'pending',
          approved: true,
        }),
      ),
    );
  });

  it('links to the historical turn and the recovery checkpoint', () => {
    const { dialog, onNavigate } = showInspector();
    expect(within(dialog).getByText('Recovered from here')).toBeInTheDocument();
    fireEvent.click(within(dialog).getByRole('button', { name: 'Go to checkpoint' }));
    expect(onNavigate).toHaveBeenCalledWith({ messageId: 'latest', recovery: true });
    expect(screen.queryByRole('dialog')).not.toBeInTheDocument();
    fireEvent.click(screen.getByRole('button', { name: /Approvals & recovery/ }));
    fireEvent.click(screen.getAllByRole('button', { name: 'Go to tool turn' })[1]!);
    expect(onNavigate).toHaveBeenLastCalledWith({ messageId: 'first', approvalId: 'past' });
  });

  it('does not offer approval controls when the runtime no longer has a pending decision', () => {
    pendingApprovals.mockReturnValue([]);
    resumeUnavailable.mockReturnValue(true);
    const { dialog } = showInspector();
    expect(within(dialog).queryByRole('button', { name: 'Approve once' })).not.toBeInTheDocument();
    expect(within(dialog).getByText('No decision recorded')).toBeInTheDocument();
    expect(within(dialog).getByRole('status')).toHaveTextContent('Live updates are unavailable');
  });

  it('explains empty approval and recovery history', () => {
    pendingApprovals.mockReturnValue([]);
    const { dialog } = showInspector([]);
    expect(within(dialog).getByText('No tool approvals in the loaded conversation.')).toBeInTheDocument();
    expect(
      within(dialog).getByText('No recovery checkpoints or stopped responses in the loaded conversation.'),
    ).toBeInTheDocument();
  });

  it('lists durable action records and reconciles unknown actions without re-dispatching', async () => {
    const unknownAction: SessionActionRecord = {
      actionId: 'act-1',
      sessionId: 'session-1',
      turnId: 'turn-1',
      toolCallId: 'edit-2',
      serverName: 'workspace',
      toolName: 'edit_file',
      argsDigest: 'abcdef1234567890',
      authorization: 'approved',
      execution: 'unknown',
      evidence: 'Interrupted dispatch during server restart. Check the action record before retrying.',
      expiresAt: '2026-12-31T10:15:00.000Z',
      createdAt: '2026-12-31T10:00:00.000Z',
      updatedAt: '2026-12-31T10:01:00.000Z',
    };
    const listSessionActions = vi.fn(async () => [unknownAction]);
    const checkSessionAction = vi.fn(async () => ({
      ...unknownAction,
      execution: 'confirmed' as const,
      evidence: 'Matched persisted tool response receipt',
    }));
    const server = createMockAgentUIServer({
      sessions: {
        ...createMockAgentSessionsServer(),
        listSessionActions,
        checkSessionAction,
      },
    });

    render(
      <ServerProvider server={server}>
        <RuntimeHarness messages={messages}>
          <TimelineInspectorContainer onNavigate={vi.fn()} sessionId="session-1" />
        </RuntimeHarness>
      </ServerProvider>,
    );

    fireEvent.click(screen.getByRole('button', { name: /Approvals & recovery/ }));
    const dialog = screen.getByRole('dialog', { name: 'Approvals & recovery' });
    expect(await within(dialog).findByText('Outcome unknown')).toBeInTheDocument();
    expect(within(dialog).getByText(/Interrupted dispatch during server restart/)).toBeInTheDocument();

    fireEvent.click(within(dialog).getByRole('button', { name: 'Check action record' }));
    await waitFor(() => expect(checkSessionAction).toHaveBeenCalledWith({ sessionId: 'session-1', actionId: 'act-1' }));
    expect(await within(dialog).findByText('Confirmed')).toBeInTheDocument();
    expect(within(dialog).getByText('Matched persisted tool response receipt')).toBeInTheDocument();
  });
});
