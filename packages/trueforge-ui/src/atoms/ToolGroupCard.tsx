import type { ReactNode } from 'react';

import { useSlot } from '../theme/SlotsProvider.js';
import { AgentStepRow, type AgentStepStatus } from './agent-chat/AgentStepRow.js';
import { cn } from './lib/cn.js';

export type ToolGroupCardProps = {
  toolCallCount: number;
  readCount?: number | undefined;
  durationText?: string | undefined;
  expanded: boolean;
  status?: AgentStepStatus;
  /** @deprecated Use `status="running"`. Kept because older slot overrides still pass `active`. */
  active?: boolean;
  onToggle: () => void;
  children: ReactNode;
  className?: string;
  dataTestPrefix?: string;
};

export function ToolGroupCard({
  toolCallCount,
  readCount,
  durationText,
  expanded,
  status,
  active = false,
  onToggle,
  children,
  className,
  dataTestPrefix,
}: ToolGroupCardProps) {
  const StepTree = useSlot('StepTree');
  const label = readCount == null ? `${toolCallCount} tool calls in parallel` : `Read ${readCount} files`;
  const resolvedStatus: AgentStepStatus = status ?? (active ? 'running' : 'idle');
  const readStatusLabel = { idle: '', running: 'Running', error: 'Failed', success: 'Done' }[resolvedStatus];
  const statusText =
    readCount == null ? undefined : [readStatusLabel, durationText].filter(Boolean).join(' · ') || undefined;

  return (
    <div
      data-slot="tool-group-card"
      className={cn('aui-tool-group-card min-w-0', className)}
      data-testid={dataTestPrefix ? `${dataTestPrefix}-tool-group-card` : undefined}
    >
      <AgentStepRow
        icon={readCount == null ? 'wrench' : 'file-text'}
        iconVariant="muted"
        title={label}
        titleClassName="text-text-secondary"
        expandable
        expanded={expanded}
        onToggle={onToggle}
        status={resolvedStatus}
        statusText={statusText}
        showConnector={false}
        dataTestPrefix={dataTestPrefix}
      />
      {/* The tree renders outside the row's indented body so its line sits under this row's chevron; its branches
          reach under the wrench so each child's chevron lines up with the group icon. */}
      {expanded && (
        <StepTree className="mt-1" branchesReachParentIcon>
          {children}
        </StepTree>
      )}
    </div>
  );
}

declare module '../theme/SlotsProvider.js' {
  interface AtomSlots {
    ToolGroupCard: typeof ToolGroupCard;
  }
}
