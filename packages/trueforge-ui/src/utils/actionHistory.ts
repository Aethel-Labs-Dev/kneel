import type { SessionEventItem } from '../server/types.js';

type Decision = 'Not recorded' | 'Requested' | 'Approved' | 'Rejected' | 'Conflicting decisions';
type ToolActivity = {
  key: string;
  name: string;
  target: string;
  decision: Decision;
  response: boolean;
  incomplete: boolean;
  turnId: string;
  threadId: string;
  callId: string;
  createdAt: string;
  evidence: { id: string; at: string; label: string }[];
};

// Keep raw arguments, free-text denial reasons and tool output out of the view model.
// Only the fixed, non-sensitive release-notes destination is safe to display verbatim.
function targetLabel(args: string) {
  try {
    const input: unknown = JSON.parse(args);
    if (input && typeof input === 'object' && 'target' in input && input.target === 'release-notes.md') {
      return 'release-notes.md';
    }
  } catch {
    return 'Arguments unavailable';
  }
  return 'Hidden';
}

export function actionHistory(items: readonly SessionEventItem[]) {
  const actions: ToolActivity[] = [];
  const active = new Map<string, ToolActivity>();
  const sources = new Map<string, ToolActivity>();
  const seen = new Set<string>();
  const starts = new Set<string>();
  let incomplete = false;
  for (const { turnId, event } of items) {
    const identity = JSON.stringify([turnId, event.id]);
    if (seen.has(identity)) continue;
    seen.add(identity);
    if (event.type === 'turn.created') starts.add(turnId);
    if (
      event.type !== 'model.message' &&
      event.type !== 'tool.approval_required' &&
      event.type !== 'user.tool_approval' &&
      event.type !== 'tool.response'
    )
      continue;
    const threadId = event.threadId;
    const at = event.createdAt;
    const eventId = event.id;
    function create(callId: string, name: string, target: string, missing: boolean) {
      const key = JSON.stringify([turnId, eventId, threadId, callId]);
      const item: ToolActivity = {
        key,
        callId,
        name,
        target,
        threadId,
        turnId,
        createdAt: at,
        decision: 'Not recorded',
        response: false,
        incomplete: missing,
        evidence: [],
      };
      actions.push(item);
      active.set(JSON.stringify([turnId, threadId, callId]), item);
      return item;
    }
    if (event.type === 'model.message' || event.type === 'tool.approval_required') {
      for (const call of event.toolCalls ?? []) {
        const sourceId = 'sourceEventId' in call ? call.sourceEventId : eventId;
        const sourceKey = JSON.stringify([turnId, threadId, sourceId, call.id]);
        let item = sources.get(sourceKey);
        if (!item) {
          item =
            'function' in call
              ? create(call.id, call.toolInfo?.name ?? call.function.name, targetLabel(call.function.arguments), false)
              : create(call.id, 'Unresolved tool', 'Unavailable', true);
          sources.set(sourceKey, item);
        }
        if (event.type === 'tool.approval_required' && item.decision === 'Not recorded') item.decision = 'Requested';
        item.evidence.push({
          id: eventId,
          at,
          label: event.type === 'model.message' ? 'Tool requested' : 'Approval requested',
        });
      }
      continue;
    }
    const callId = event.toolCallId;
    const item =
      active.get(JSON.stringify([turnId, threadId, callId])) ?? create(callId, 'Unresolved tool', 'Unavailable', true);
    if (event.type === 'user.tool_approval') {
      const choice = event.approval.status === 'allow' ? 'Approved' : 'Rejected';
      if (item.decision !== 'Requested' && item.decision !== 'Not recorded' && item.decision !== choice) {
        item.decision = 'Conflicting decisions';
        item.incomplete = true;
      } else item.decision = choice;
      item.evidence.push({ id: eventId, at, label: choice });
    } else {
      item.response = true;
      item.evidence.push({ id: eventId, at, label: 'Response recorded' });
    }
  }
  for (const item of actions) {
    if (!starts.has(item.turnId)) item.incomplete = true;
    if (item.incomplete) incomplete = true;
  }
  return { actions, incomplete };
}
