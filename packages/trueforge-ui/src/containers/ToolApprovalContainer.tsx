'use client';

import {
  useTrueForgeRespondToToolApproval,
  type RespondToToolApprovalOptions,
} from '@truefoundry/trueforge-assistant-ui-runtime';
import { useCallback, useMemo, useState } from 'react';

import { useTrackAnalytics } from '../analytics/AnalyticsProvider.js';
import { AnalyticsEvents } from '../analytics/events.js';
import type { ApprovalOption } from '../atoms/ToolApprovalBar.js';

import {
  approvalChoicesForTool,
  approvalResponseForChoice,
  TOOL_APPROVAL_CHOICES,
  TOOL_APPROVAL_OPTION_ID,
  type ToolApprovalChoice,
} from '@/utils/toolApprovalOptions.js';
import { parseMcpToolArgs } from '@/utils/toolCallParsing.js';
import { useActiveSessionCanManage } from '../hooks/useResourcePermissions.js';
import { useSlot } from '../theme/SlotsProvider.js';
import { summarizeToolActivity } from '../utils/toolActivitySummary.js';

export type ToolApprovalOption = {
  id: string;
  label: string;
  isAllow: boolean;
  grants?: readonly string[];
  confirm?: {
    title?: string;
    description?: string;
  };
};

type ToolApprovalContainerProps = {
  approvalId: string;
  toolName?: string;
  argsText?: string;
  /** Offer "for 10 minutes" / "in this session"; true when the runtime resolved a policy target. */
  supportsSessionPolicy?: boolean;
  /** Deadline the answer stops being accepted; only Code Mode approvals carry one. */
  expiresAt?: string;
  onRespond: (response: RespondToToolApprovalOptions) => Promise<void>;
};

export function ToolApprovalContainer({
  approvalId,
  toolName = '',
  argsText,
  supportsSessionPolicy = false,
  expiresAt,
  onRespond,
}: ToolApprovalContainerProps) {
  const ToolApprovalBar = useSlot('ToolApprovalBar');
  const canManageSession = useActiveSessionCanManage();
  const { mcpServer, innerToolName } = parseMcpToolArgs(argsText);
  const displayToolName = innerToolName && mcpServer ? `${innerToolName} (${mcpServer})` : toolName;
  const [selectedDenyOptionId, setSelectedDenyOptionId] = useState<string | null>(null);
  const [denialReason, setDenialReason] = useState('');
  const [isSubmitting, setIsSubmitting] = useState(false);
  const [responseError, setResponseError] = useState(false);
  const activity = summarizeToolActivity({ toolName, argsText });
  const risk =
    activity?.kind === 'read'
      ? 'Can read files the tool can access.'
      : activity?.kind === 'edit'
        ? 'Can change workspace files.'
        : activity?.kind === 'command'
          ? 'Can start processes or change files in the sandbox.'
          : 'Uses the permissions granted to this tool.';
  const options = useMemo<ToolApprovalOption[]>(
    () =>
      approvalChoicesForTool({ supportsSessionPolicy }).map(option => ({
        ...option,
        ...(option.id === TOOL_APPROVAL_OPTION_ID.DENY ? { confirm: {} } : {}),
      })),
    [supportsSessionPolicy],
  );
  const approveOptions = useMemo<ApprovalOption[]>(
    () =>
      options
        .filter(option => option.isAllow)
        .map((option, index) => ({
          ...option,
          variant: index === 0 ? 'primary' : 'secondary',
          requiresReason: false,
        })),
    [options],
  );
  const denyOptions = useMemo<ApprovalOption[]>(
    () =>
      options
        .filter(option => !option.isAllow)
        .map(option => ({
          ...option,
          variant: 'secondary',
          requiresReason: option.confirm != null,
        })),
    [options],
  );
  const selectedDenyOption = denyOptions.find(option => option.id === selectedDenyOptionId);

  const onDenyOptionChange = useCallback((optionId: string | null) => {
    setSelectedDenyOptionId(optionId);
    setDenialReason('');
  }, []);
  const onDenialReasonChange = useCallback((reason: string) => {
    setDenialReason(reason);
  }, []);
  const submitResponse = useCallback(
    async (option: ToolApprovalChoice, reason?: string): Promise<boolean> => {
      if (!canManageSession || isSubmitting) return false;
      setIsSubmitting(true);
      setResponseError(false);
      try {
        await onRespond(
          approvalResponseForChoice({
            approvalId,
            optionId: option.id,
            ...(reason == null ? {} : { reason }),
          }),
        );
        return true;
      } catch {
        setResponseError(true);
        return false;
      } finally {
        setIsSubmitting(false);
      }
    },
    [approvalId, canManageSession, isSubmitting, onRespond],
  );
  const onReasonSubmit = useCallback(() => {
    if (!canManageSession || isSubmitting) return;
    const reason = denialReason.trim();
    const option = TOOL_APPROVAL_CHOICES.find(item => item.id === selectedDenyOptionId);
    if (option != null) {
      void submitResponse(option, reason === '' ? undefined : reason).then(submitted => {
        if (submitted) onDenyOptionChange(null);
      });
    }
  }, [canManageSession, denialReason, isSubmitting, onDenyOptionChange, selectedDenyOptionId, submitResponse]);

  return (
    <ToolApprovalBar
      toolName={displayToolName}
      risk={risk}
      responseError={responseError}
      expiresAt={expiresAt}
      approveOptions={approveOptions.length > 0 ? approveOptions : undefined}
      denyOptions={denyOptions.length > 0 ? denyOptions : undefined}
      selectedDenyOption={selectedDenyOption}
      denialReason={denialReason}
      disabled={!canManageSession || isSubmitting}
      onSelect={optionId => {
        const option = TOOL_APPROVAL_CHOICES.find(item => item.id === optionId);
        if (option != null) void submitResponse(option);
      }}
      onDenyOptionChange={onDenyOptionChange}
      onDenialReasonChange={onDenialReasonChange}
      onReasonSubmit={onReasonSubmit}
    />
  );
}

export function TrackedToolApproval({
  nested,
  ...props
}: Omit<ToolApprovalContainerProps, 'onRespond'> & { nested: boolean }) {
  const respond = useTrueForgeRespondToToolApproval();
  const track = useTrackAnalytics();

  async function handleRespond(response: RespondToToolApprovalOptions) {
    track(AnalyticsEvents.Tool.APPROVAL_RESOLVED, {
      tool_name: props.toolName,
      option_id: response.optionId ?? (response.approved ? '__allow' : '__deny'),
      approved: response.approved,
      has_reason: response.reason != null && response.reason.trim().length > 0,
      nested,
    });
    await respond(response);
  }

  return <ToolApprovalContainer {...props} onRespond={handleRespond} />;
}
