'use client';

import { useAuiState } from '@assistant-ui/react';
import { useTrueForgeApprovals, useTrueForgeResumeUnavailable } from '@truefoundry/trueforge-assistant-ui-runtime';
import { useCallback, useEffect, useId, useMemo, useState } from 'react';

import { useTrackAnalytics } from '../analytics/AnalyticsProvider.js';
import { AnalyticsEvents } from '../analytics/events.js';
import { Button } from '../atoms/primitives/Button.js';
import { useOptionalAgentSessionsServer } from '../server/ServerContext.js';
import type { SessionActionExecution, SessionActionRecord } from '../server/types.js';
import { useSlot } from '../theme/SlotsProvider.js';
import { getErrorMessage } from '../utils/getErrorMessage.js';
import { collectTimelineInspectorEntries, type TimelineInspectorTarget } from '../utils/timelineInspector.js';
import { summarizeToolActivity } from '../utils/toolActivitySummary.js';
import { mcpDisplayName, parseMcpToolArgs } from '../utils/toolCallParsing.js';
import { TrackedToolApproval } from './ToolApprovalContainer.js';

type Navigate = (target: TimelineInspectorTarget) => void;

const EXECUTION_LABELS: Record<SessionActionExecution, string> = {
  not_started: 'Not started',
  dispatching: 'Dispatching',
  unknown: 'Outcome unknown',
  confirmed: 'Confirmed',
  failed: 'Failed',
};

function InspectorEntries({ onNavigate, sessionId: explicitSessionId }: { onNavigate: Navigate; sessionId?: string }) {
  const approvalsLabel = useId();
  const recoveryLabel = useId();
  const actionsLabel = useId();
  const messages = useAuiState(s => s.thread.messages);
  const remoteId = useAuiState(s => s.threadListItem.remoteId);
  const sessionId = explicitSessionId ?? remoteId;
  const sessionsServer = useOptionalAgentSessionsServer();
  const listSessionActions = sessionsServer?.listSessionActions;
  const checkSessionAction = sessionsServer?.checkSessionAction;
  const { pending } = useTrueForgeApprovals();
  const resumeUnavailable = useTrueForgeResumeUnavailable();
  const { approvals, recovery } = useMemo(() => collectTimelineInspectorEntries(messages), [messages]);
  const pendingById = new Map(pending.map(item => [item.approvalId, item]));

  const [actions, setActions] = useState<SessionActionRecord[]>([]);
  const [actionsLoading, setActionsLoading] = useState(false);
  const [actionsError, setActionsError] = useState<string | null>(null);
  const [checkingActionId, setCheckingActionId] = useState<string | null>(null);
  const [checkError, setCheckError] = useState<string | null>(null);

  const loadActions = useCallback(
    async (targetSessionId: string) => {
      if (!listSessionActions) return;
      setActionsLoading(true);
      setActionsError(null);
      try {
        const records = await listSessionActions({ sessionId: targetSessionId });
        setActions(records);
      } catch (err) {
        setActionsError(getErrorMessage(err, 'Could not load action records.'));
      } finally {
        setActionsLoading(false);
      }
    },
    [listSessionActions],
  );

  useEffect(() => {
    if (!sessionId || !listSessionActions) {
      setActions([]);
      return;
    }
    void loadActions(sessionId);
  }, [loadActions, listSessionActions, messages.length, pending.length, sessionId]);

  async function handleCheckAction(actionId: string) {
    if (!sessionId || !checkSessionAction) return;
    setCheckingActionId(actionId);
    setCheckError(null);
    try {
      const updated = await checkSessionAction({ sessionId, actionId });
      setActions(prev => prev.map(item => (item.actionId === updated.actionId ? updated : item)));
    } catch (err) {
      setCheckError(getErrorMessage(err, 'Could not check action record.'));
    } finally {
      setCheckingActionId(null);
    }
  }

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
      {sessionId != null && listSessionActions != null && (
        <section aria-labelledby={actionsLabel}>
          <div className="mb-2 flex items-center justify-between gap-2">
            <h3 id={actionsLabel} className="font-semibold">
              Durable action records
            </h3>
            <Button.Ghost
              type="button"
              size="small"
              disabled={actionsLoading}
              onClick={() => void loadActions(sessionId)}
            >
              {actionsLoading ? 'Refreshing…' : 'Refresh'}
            </Button.Ghost>
          </div>
          {actionsError && (
            <p
              role="alert"
              className="mb-2 rounded-lg border border-failure-bg/30 bg-failure-bg/10 p-3 text-failure-bg"
            >
              {actionsError}
            </p>
          )}
          {checkError && (
            <p
              role="alert"
              className="mb-2 rounded-lg border border-failure-bg/30 bg-failure-bg/10 p-3 text-failure-bg"
            >
              {checkError}
            </p>
          )}
          {!actionsLoading && !actionsError && actions.length === 0 && (
            <p className="text-text-secondary">No durable action records recorded for this session yet.</p>
          )}
          <ul className="flex flex-col gap-2">
            {actions.map(record => (
              <li key={record.actionId} className="min-w-0 rounded-lg border border-border bg-primary-bg p-3">
                <div className="flex flex-wrap items-start justify-between gap-x-3 gap-y-1">
                  <p className="min-w-0 break-words font-medium">
                    {record.toolName} · <span className="font-normal text-text-secondary">{record.serverName}</span>
                  </p>
                  <span className="text-xs text-text-secondary">{EXECUTION_LABELS[record.execution]}</span>
                </div>
                <p className="mt-1 break-words text-xs text-text-secondary">{record.evidence}</p>
                <p className="mt-1 font-mono text-[0.6875rem] text-text-secondary">
                  auth: {record.authorization} · digest: {record.argsDigest.slice(0, 12)}
                </p>
                {record.execution === 'unknown' && checkSessionAction != null && (
                  <Button.Secondary
                    type="button"
                    size="small"
                    className="mt-2"
                    disabled={checkingActionId === record.actionId}
                    onClick={() => void handleCheckAction(record.actionId)}
                  >
                    {checkingActionId === record.actionId ? 'Checking…' : 'Check action record'}
                  </Button.Secondary>
                )}
              </li>
            ))}
          </ul>
        </section>
      )}
    </div>
  );
}

export function TimelineInspectorContainer({ onNavigate, sessionId }: { onNavigate: Navigate; sessionId?: string }) {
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
      {open && <InspectorEntries onNavigate={handleNavigate} sessionId={sessionId} />}
    </Inspector>
  );
}
