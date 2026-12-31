'use client';

import { useAuiState } from '@assistant-ui/react';
import { useTrueForgeApprovals, useTrueForgeResumeUnavailable } from '@truefoundry/trueforge-assistant-ui-runtime';
import { useId, useMemo, useState } from 'react';

import { useTrackAnalytics } from '../analytics/AnalyticsProvider.js';
import { AnalyticsEvents } from '../analytics/events.js';
import { Button } from '../atoms/primitives/Button.js';
import { useSlot } from '../theme/SlotsProvider.js';
import { collectTimelineInspectorEntries, type TimelineInspectorTarget } from '../utils/timelineInspector.js';
import { summarizeToolActivity } from '../utils/toolActivitySummary.js';
import { mcpDisplayName, parseMcpToolArgs } from '../utils/toolCallParsing.js';
import { TrackedToolApproval } from './ToolApprovalContainer.js';

type Navigate = (target: TimelineInspectorTarget) => void;

function InspectorEntries({ onNavigate }: { onNavigate: Navigate }) {
  const approvalsLabel = useId();
  const recoveryLabel = useId();
  const messages = useAuiState(s => s.thread.messages);
  const { pending } = useTrueForgeApprovals();
  const resumeUnavailable = useTrueForgeResumeUnavailable();
  const { approvals, recovery } = useMemo(() => collectTimelineInspectorEntries(messages), [messages]);
  const pendingById = new Map(pending.map(item => [item.approvalId, item]));

  return (
    <div className="flex flex-col gap-6 text-sm">
      <section aria-labelledby={approvalsLabel}>
        <h3 id={approvalsLabel} className="mb-2 font-semibold">
          Tool approvals
        </h3>
        {approvals.length === 0 && <p className="text-text-secondary">No tool approvals in the loaded conversation.</p>}
        <ul className="flex flex-col gap-3">
          {approvals.map(entry => {
            const { target, toolName, argsText, nested, outcome, reason } = entry;
            const current = !outcome ? pendingById.get(target.approvalId) : undefined;
            // Latest entries appear first. Bind each live approval only once if older rows share its ID.
            if (current) pendingById.delete(target.approvalId);
            const { mcpServer, innerToolName } = parseMcpToolArgs(argsText);
            const activity = summarizeToolActivity({ toolName, argsText });
            const label = activity?.label ?? mcpDisplayName(toolName, mcpServer, innerToolName);
            return (
              <li
                key={`${target.messageId}:${target.approvalId}`}
                className="min-w-0 rounded-lg border border-border bg-primary-bg p-3"
              >
                <div className="flex flex-wrap items-start justify-between gap-x-3 gap-y-1">
                  <p className="min-w-0 break-words font-medium">{label}</p>
                  <span className="text-xs text-text-secondary">
                    {outcome ?? (current ? 'Waiting for approval' : 'No decision recorded')}
                  </span>
                </div>
                {reason && <p className="mt-2 break-words text-text-secondary">{reason}</p>}
                {current && (
                  <div className="mt-2 min-w-0">
                    <details className="mb-2">
                      <summary className="cursor-pointer text-text-secondary">Request details</summary>
                      <pre className="mt-1 max-h-40 overflow-auto whitespace-pre-wrap break-words rounded bg-secondary-bg p-2 text-xs">
                        {current.argsText || '{}'}
                      </pre>
                    </details>
                    <TrackedToolApproval
                      approvalId={current.approvalId}
                      toolName={current.toolName}
                      argsText={current.argsText}
                      supportsSessionPolicy={current.policyTarget != null}
                      expiresAt={current.expiresAt}
                      nested={nested}
                    />
                  </div>
                )}
                <Button.Ghost type="button" size="small" className="mt-2" onClick={() => onNavigate(target)}>
                  Go to tool turn
                </Button.Ghost>
              </li>
            );
          })}
        </ul>
      </section>
      <section aria-labelledby={recoveryLabel}>
        <h3 id={recoveryLabel} className="mb-2 font-semibold">
          Recovery
        </h3>
        {resumeUnavailable && (
          <p role="status" className="mb-2 rounded-lg border border-border bg-secondary-bg p-3">
            Live updates are unavailable. The response will appear in the timeline when it is ready.
          </p>
        )}
        {recovery.length === 0 && !resumeUnavailable && (
          <p className="text-text-secondary">
            No recovery checkpoints or stopped responses in the loaded conversation.
          </p>
        )}
        <ul className="flex flex-col gap-2">
          {recovery.map(({ label, recoveredAt, target }) => (
            <li
              key={`${target.messageId}:${label}`}
              className="flex flex-wrap items-center justify-between gap-2 rounded-lg border border-border bg-primary-bg p-3"
            >
              <div>
                <p className="font-medium">{label}</p>
                {recoveredAt && (
                  <time dateTime={recoveredAt} className="text-xs text-text-secondary">
                    {new Date(recoveredAt).toLocaleTimeString()}
                  </time>
                )}
              </div>
              <Button.Ghost type="button" size="small" onClick={() => onNavigate(target)}>
                {target.recovery ? 'Go to checkpoint' : 'Go to stopped turn'}
              </Button.Ghost>
            </li>
          ))}
        </ul>
      </section>
    </div>
  );
}

export function TimelineInspectorContainer({ onNavigate }: { onNavigate: Navigate }) {
  const Inspector = useSlot('TimelineInspector');
  const { pending } = useTrueForgeApprovals();
  const track = useTrackAnalytics();
  const [open, setOpen] = useState(false);

  function handleOpen() {
    track(AnalyticsEvents.Session.TIMELINE_INSPECTOR_OPENED);
    setOpen(true);
  }

  function handleOpenChange(nextOpen: boolean) {
    if (!nextOpen) track(AnalyticsEvents.Session.TIMELINE_INSPECTOR_CLOSED);
    setOpen(nextOpen);
  }

  function handleNavigate(target: TimelineInspectorTarget) {
    track(AnalyticsEvents.Session.TIMELINE_INSPECTOR_JUMPED, {
      kind: target.approvalId ? 'approval' : target.recovery ? 'checkpoint' : 'stopped',
    });
    setOpen(false);
    onNavigate(target);
  }

  return (
    <Inspector open={open} pendingCount={pending.length} onOpen={handleOpen} onOpenChange={handleOpenChange}>
      {open && <InspectorEntries onNavigate={handleNavigate} />}
    </Inspector>
  );
}
