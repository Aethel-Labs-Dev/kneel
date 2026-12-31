'use client';

import { useId, type ReactNode } from 'react';
import { Icon } from '../icons/Icon.js';
import { Button } from './primitives/Button.js';
import { Dialog, DialogContent, DialogHeader, DialogTitle } from './primitives/Dialog.js';
import { IconButton } from './primitives/IconButton.js';

export type TimelineInspectorProps = {
  open: boolean;
  pendingCount: number;
  onOpen: () => void;
  onOpenChange: (open: boolean) => void;
  children: ReactNode;
};

export function TimelineInspector({ open, pendingCount, onOpen, onOpenChange, children }: TimelineInspectorProps) {
  const titleId = useId();

  return (
    <>
      <Button.Ghost
        type="button"
        size="small"
        className="self-end text-text-secondary"
        aria-haspopup="dialog"
        aria-expanded={open}
        onClick={onOpen}
      >
        <Icon name="shield-check" size={14} />
        Approvals &amp; recovery
        {pendingCount > 0 && (
          <span className="rounded-full bg-warning-bg/15 px-1.5 text-text-primary">
            {pendingCount}
            <span className="sr-only"> pending</span>
          </span>
        )}
      </Button.Ghost>
      {open && (
        <Dialog
          open
          onOpenChange={onOpenChange}
          aria-labelledby={titleId}
          className="inset-y-0 right-0 left-auto m-0 ml-auto h-dvh max-h-dvh max-w-[29rem] rounded-none border-l border-border"
        >
          <DialogContent className="min-h-0 flex-1 gap-0 p-0">
            <DialogHeader className="flex shrink-0 flex-row items-center justify-between gap-3 border-b border-border px-5 py-3">
              <DialogTitle id={titleId}>Approvals &amp; recovery</DialogTitle>
              <IconButton variant="ghost" aria-label="Close inspector" onClick={() => onOpenChange(false)}>
                <Icon name="xmark" size={16} />
              </IconButton>
            </DialogHeader>
            <div className="min-h-0 flex-1 overflow-y-auto overscroll-contain p-4">{children}</div>
          </DialogContent>
        </Dialog>
      )}
    </>
  );
}

declare module '../theme/SlotsProvider.js' {
  interface AtomSlots {
    TimelineInspector: typeof TimelineInspector;
  }
}
