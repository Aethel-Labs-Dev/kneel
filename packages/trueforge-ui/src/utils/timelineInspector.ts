import type { ThreadAssistantMessagePart, ThreadMessage } from '@assistant-ui/core';

export const RECOVERY_CHECKPOINT_PART = 'kneel-recovery';

export type TimelineInspectorTarget = {
  messageId: string;
  approvalId?: string;
  recovery?: boolean;
};

export type TimelineApprovalEntry = {
  target: TimelineInspectorTarget & { approvalId: string };
  toolName: string;
  argsText: string;
  nested: boolean;
  outcome: 'Approved' | 'Rejected' | 'Expired' | 'Cancelled' | undefined;
  reason?: string;
};

export type TimelineRecoveryEntry = {
  target: TimelineInspectorTarget;
  label: 'Recovered from here' | 'Response stopped';
  recoveredAt?: string;
};

export function collectTimelineInspectorEntries(messages: readonly ThreadMessage[]) {
  const approvals: TimelineApprovalEntry[] = [];
  const recovery: TimelineRecoveryEntry[] = [];

  function collectApprovals(parts: readonly ThreadAssistantMessagePart[], messageId: string, nested: boolean) {
    for (const part of parts) {
      if (part.type !== 'tool-call') continue;
      const approval = part.approval;
      if (approval) {
        const outcome =
          approval.resolution === 'expired'
            ? 'Expired'
            : approval.resolution === 'cancelled'
              ? 'Cancelled'
              : approval.approved === true
                ? 'Approved'
                : approval.approved === false
                  ? 'Rejected'
                  : undefined;
        approvals.push({
          target: { messageId, approvalId: approval.id },
          toolName: part.toolName,
          argsText: part.argsText,
          nested,
          outcome,
          ...(approval.reason ? { reason: approval.reason } : {}),
        });
      }
      for (const message of part.messages ?? []) {
        if (message.role === 'assistant') collectApprovals(message.content, messageId, true);
      }
    }
  }

  for (const message of messages) {
    if (message.role !== 'assistant') continue;
    collectApprovals(message.content, message.id, false);
    const checkpoint = message.content.find(part => part.type === 'data' && part.name === RECOVERY_CHECKPOINT_PART);
    if (checkpoint?.type === 'data') {
      const data: unknown = checkpoint.data;
      const recoveredAt =
        typeof data === 'object' &&
        data !== null &&
        'recoveredAt' in data &&
        typeof data.recoveredAt === 'string' &&
        Number.isFinite(Date.parse(data.recoveredAt))
          ? data.recoveredAt
          : undefined;
      recovery.push({
        target: { messageId: message.id, recovery: true },
        label: 'Recovered from here',
        ...(recoveredAt ? { recoveredAt } : {}),
      });
    }
    if (message.status.type === 'incomplete' && message.status.reason === 'cancelled') {
      recovery.push({ target: { messageId: message.id }, label: 'Response stopped' });
    }
  }

  return { approvals: approvals.reverse(), recovery: recovery.reverse() };
}
