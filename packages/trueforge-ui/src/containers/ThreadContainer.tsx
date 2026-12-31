'use client';

import { ThreadPrimitive, useAuiState } from '@assistant-ui/react';
import { useEffect, useRef, useState, type ReactNode } from 'react';
import { preloadMarkdownOpenUI } from '../atoms/Markdown.js';
import { FilePreviewBoundary } from '../filePreview/FilePreviewContext.js';
import { ComposerBusyProvider } from '../hooks/useComposerBusyState.js';
import { useSyncThreadListLastTurnStatus } from '../hooks/useSyncThreadListLastTurnStatus.js';
import { useOptionalShellMode } from '../server/ShellModeContext.js';
import { useSlot } from '../theme/SlotsProvider.js';
import { isNewChatView } from '../utils/isNewChatView.js';
import type { TimelineInspectorTarget } from '../utils/timelineInspector.js';
import { ApprovalFocusProvider } from './approvalFocus.js';
import { AssistantMessageContainer } from './AssistantMessageContainer.js';
import { FilePreviewHost } from './FilePreviewHost.js';
import { HistoryLoaderContainer } from './HistoryLoaderContainer.js';
import { ResumeUnavailableContainer } from './ResumeUnavailableContainer.js';
import { SessionArtifactsContainer } from './SessionArtifactsContainer.js';
import { SessionArtifactsLiveRunTracker } from './SessionArtifactsLiveRunTracker.js';
import { TimelineInspectorContainer } from './TimelineInspectorContainer.js';
import { UserEditComposerContainer } from './UserEditComposerContainer.js';
import { UserMessageContainer } from './UserMessageContainer.js';
import { VIRTUAL_TIMELINE_THRESHOLD, VirtualTimeline } from './VirtualTimeline.js';

export { isNewChatView } from '../utils/isNewChatView.js';

/** Mount-only lift. Keyed by message.id via ThreadPrimitive.Messages — not content (streaming). */
function AnimatedMessageShell({ children, messageId }: { children: ReactNode; messageId: string }) {
  return (
    <div
      data-timeline-message-id={messageId}
      tabIndex={-1}
      className="animate-in fade-in slide-in-from-bottom-1 fill-mode-both duration-200"
    >
      {children}
    </div>
  );
}

function ThreadMessage({ isEditing }: { isEditing: boolean }) {
  const role = useAuiState(s => s.message.role);
  if (role === 'user') {
    if (isEditing) {
      return <UserEditComposerContainer />;
    }
    return <UserMessageContainer />;
  }
  return <AssistantMessageContainer />;
}

function VirtualThreadMessage() {
  const isEditing = useAuiState(s => s.message.role === 'user' && s.message.composer.isEditing);
  return <ThreadMessage isEditing={isEditing} />;
}

export type ThreadContainerProps = {
  /** Composer for the empty-welcome and docked bottom areas. `<Thread />` passes `<ComposerContainer />`. */
  composer?: ReactNode;
};

export function ThreadContainer({ composer }: ThreadContainerProps) {
  useEffect(() => {
    void preloadMarkdownOpenUI();
  }, []);
  useSyncThreadListLastTurnStatus();

  const shell = useOptionalShellMode();
  const WelcomeScreen = useSlot('WelcomeScreen');
  const MessageListSkeleton = useSlot('MessageListSkeleton');
  const ScrollToBottomButton = useSlot('ScrollToBottomButton');
  const MessageGroup = useSlot('MessageGroup');
  const ThreadComposerAreaShell = useSlot('ThreadComposerAreaShell');
  const ThreadRootShell = useSlot('ThreadRootShell');
  const ThreadViewportShell = useSlot('ThreadViewportShell');

  const isEmpty = useAuiState(isNewChatView);
  const isLoading = useAuiState(s => s.thread.isLoading);
  const remoteId = useAuiState(s => s.threadListItem.remoteId);
  const threadId = useAuiState(s => s.threadListItem.id);
  const viewportRef = useRef<HTMLDivElement>(null);
  const [jump, setJump] = useState<{ threadId: string; target: TimelineInspectorTarget } | null>(null);
  const target = jump && jump.threadId === threadId ? jump.target : undefined;

  useEffect(() => {
    if (!target) return;
    const frame = requestAnimationFrame(() => {
      const rows = viewportRef.current?.querySelectorAll<HTMLElement>('[data-timeline-message-id]');
      const row = rows && Array.from(rows).find(element => element.dataset.timelineMessageId === target.messageId);
      if (!row) return;
      const recovery = target.recovery ? row.querySelector<HTMLElement>('[data-timeline-recovery]') : null;
      const approval = target.approvalId
        ? Array.from(row.querySelectorAll<HTMLElement>('[data-approval-id]')).find(
            element => element.dataset.approvalId === target.approvalId,
          )
        : null;
      const destination = recovery ?? approval ?? row;
      destination.scrollIntoView?.({ block: 'center', behavior: 'instant' });
      destination.focus({ preventScroll: true });
    });
    return () => cancelAnimationFrame(frame);
  }, [target]);
  const messageCount = useAuiState(s => s.thread.messages.length);
  // Skeleton only while a thread that has no messages yet is loading.
  const showMessageSkeleton = isLoading && messageCount === 0;
  const welcomeHeading =
    shell?.mode.status === 'active'
      ? shell.mode.agentName != null && shell.mode.agentName.length > 0
        ? shell.mode.agentName
        : shell.mode.isMutable && shell.mode.isCreateAgent
          ? 'Start building a new Agent'
          : undefined
      : undefined;

  return (
    <FilePreviewBoundary>
      <ComposerBusyProvider>
        <ApprovalFocusProvider>
          <ThreadPrimitive.Root asChild>
            <ThreadRootShell isEmpty={isEmpty}>
              <SessionArtifactsLiveRunTracker />
              <div data-slot="aui_file-preview-row" className="relative flex min-h-0 w-full min-w-0 flex-1">
                <div className="flex min-h-0 min-w-0 flex-1 flex-col">
                  <ThreadPrimitive.Viewport asChild autoScroll scrollToBottomOnRunStart={false}>
                    <ThreadViewportShell ref={viewportRef} isEmpty={isEmpty}>
                      {isEmpty && <WelcomeScreen heading={welcomeHeading} />}
                      {isEmpty && !showMessageSkeleton && composer}
                      {showMessageSkeleton ? (
                        <MessageListSkeleton />
                      ) : (
                        !isEmpty && (
                          <>
                            <HistoryLoaderContainer />
                            <MessageGroup>
                              {messageCount >= VIRTUAL_TIMELINE_THRESHOLD ? (
                                <VirtualTimeline
                                  key={remoteId}
                                  Message={VirtualThreadMessage}
                                  focusedMessageId={target?.messageId}
                                />
                              ) : (
                                <ThreadPrimitive.Messages>
                                  {({ message }) => (
                                    <AnimatedMessageShell messageId={message.id}>
                                      <ThreadMessage
                                        isEditing={message.role === 'user' && message.composer.isEditing}
                                      />
                                    </AnimatedMessageShell>
                                  )}
                                </ThreadPrimitive.Messages>
                              )}
                              <ResumeUnavailableContainer />
                            </MessageGroup>
                          </>
                        )
                      )}
                    </ThreadViewportShell>
                  </ThreadPrimitive.Viewport>

                  {/* Startup has no remote id yet. An open session keeps the composer while history loads. */}
                  {!isEmpty && (remoteId != null || !showMessageSkeleton) && (
                    <div className="flex shrink-0 flex-col px-3">
                      <ThreadComposerAreaShell isEmpty={isEmpty}>
                        <ThreadPrimitive.ScrollToBottom asChild>
                          <ScrollToBottomButton />
                        </ThreadPrimitive.ScrollToBottom>
                        {!showMessageSkeleton && (
                          <TimelineInspectorContainer
                            key={threadId}
                            onNavigate={entry => setJump({ threadId, target: entry })}
                          />
                        )}
                        {composer}
                      </ThreadComposerAreaShell>
                    </div>
                  )}
                </div>
                <SessionArtifactsContainer />
                <FilePreviewHost />
              </div>
            </ThreadRootShell>
          </ThreadPrimitive.Root>
        </ApprovalFocusProvider>
      </ComposerBusyProvider>
    </FilePreviewBoundary>
  );
}
