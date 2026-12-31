'use client';

import { useRef, type ReactNode } from 'react';

import { useOptionalApprovalFocus, useRegisterApprovalTarget } from '../containers/approvalFocus.js';
import { AgentStepRow, type AgentStepStatus } from './agent-chat/AgentStepRow.js';
import { cn } from './lib/cn.js';

export type ToolCallStatus = 'running' | 'success' | 'error';

export type ToolCallCardProps = {
  icon?: string;
  iconClassName?: string;
  iconVariant?: 'primary' | 'muted';
  toolName: string;
  activitySummary?: string;
  rejected?: boolean;
  expanded?: boolean;
  onToggle?: () => void;
  awaiting?: boolean;
  awaitingText?: string;
  /** Shown once the call is no longer awaiting, e.g. how long it took. */
  finishedText?: string;
  status?: ToolCallStatus;
  exitCode?: number | null;
  showExpandChevron?: boolean;
  showResponseLine?: boolean;
  responseIcon?: ReactNode;
  approvalSlot?: ReactNode;
  /** When set, this card is the scroll/flash target for approval banner navigation. */
  approvalId?: string;
  requestSlot?: ReactNode;
  responseSlot?: ReactNode;
  highlightCard?: boolean;
  className?: string;
  mcpServerName?: string;
  dataTestPrefix?: string;
};

const DEFAULT_AWAITING_TEXT = 'Running';

export function ToolCallCard({
  icon = 'mcp-server',
  iconClassName,
  iconVariant,
  toolName,
  activitySummary,
  rejected = false,
  expanded = false,
  onToggle,
  awaiting = false,
  awaitingText = DEFAULT_AWAITING_TEXT,
  finishedText,
  status: explicitStatus,
  exitCode,
  showExpandChevron = true,
  showResponseLine = false,
  approvalSlot,
  approvalId,
  requestSlot,
  responseSlot,
  highlightCard = false,
  className,
  mcpServerName: _mcpServerName,
  dataTestPrefix,
}: ToolCallCardProps) {
  const rootRef = useRef<HTMLDivElement>(null);
  const focusApi = useOptionalApprovalFocus();
  useRegisterApprovalTarget(approvalId, rootRef);

  const hasApproval = !!approvalSlot;
  const hasRequest = !!requestSlot;
  const hasResponse = !!responseSlot;
  const showConnector = hasApproval || hasRequest || hasResponse;
  const isExpandable = showExpandChevron && (hasRequest || hasResponse);
  const isFlashing = approvalId != null && focusApi?.flashingApprovalId === approvalId;

  let derivedStatus: AgentStepStatus = 'idle';
  if (explicitStatus) derivedStatus = explicitStatus;
  else if (awaiting) derivedStatus = 'running';
  else if (exitCode === 0) derivedStatus = 'success';
  else if (exitCode != null) derivedStatus = 'error';
  else if (showResponseLine) derivedStatus = 'success';

  if (rejected) derivedStatus = 'idle';
  else if (exitCode != null && exitCode !== 0) derivedStatus = 'error';
  const state = hasApproval
    ? 'Waiting for approval'
    : rejected
      ? 'Rejected'
      : derivedStatus === 'error'
        ? 'Failed'
        : derivedStatus === 'success'
          ? 'Done'
          : awaiting
            ? awaitingText
            : undefined;
  const statusText = [state, awaiting ? undefined : finishedText].filter(Boolean).join(' · ') || undefined;
  const isCubeIcon = icon === 'cube';
  const derivedIconVariant = iconVariant || (isCubeIcon ? 'primary' : 'muted');
  const derivedIconSize = isCubeIcon ? '0.75em' : undefined;

  return (
    <div
      ref={rootRef}
      data-slot="tool-activity"
      data-approval-id={approvalId}
      tabIndex={approvalId ? -1 : undefined}
      className={cn(
        'aui-tool-call-card my-1 flex min-w-0 flex-col rounded-md border border-border/60 bg-primary-bg px-2 py-1',
        (hasApproval || highlightCard) && 'border-border',
        isFlashing && 'aui-approval-flash',
        className,
      )}
      data-testid={dataTestPrefix ? `${dataTestPrefix}-tool-call-card` : undefined}
    >
      <AgentStepRow
        icon={icon}
        iconClassName={iconClassName}
        iconVariant={derivedIconVariant}
        iconSize={derivedIconSize}
        title={activitySummary ?? toolName}
        expandable={isExpandable}
        expanded={expanded}
        onToggle={onToggle}
        status={derivedStatus}
        statusText={statusText}
        {...(!awaiting && finishedText != null ? { statusTextClassName: 'font-normal text-text-secondary/70' } : {})}
        showConnector={showConnector}
        showContentConnector={true}
        showPersistentContentConnector={!hasApproval}
        dataTestPrefix={dataTestPrefix ? `${dataTestPrefix}-header` : undefined}
        persistentChildren={
          <>
            {approvalSlot}
            {expanded && showResponseLine && responseSlot && (
              <div data-testid={dataTestPrefix ? `${dataTestPrefix}-response` : undefined}>{responseSlot}</div>
            )}
          </>
        }
      >
        {requestSlot && (
          <div className="py-2 pt-0" data-testid={dataTestPrefix ? `${dataTestPrefix}-request` : undefined}>
            {requestSlot}
          </div>
        )}
      </AgentStepRow>
    </div>
  );
}

declare module '../theme/SlotsProvider.js' {
  interface AtomSlots {
    ToolCallCard: typeof ToolCallCard;
  }
}
