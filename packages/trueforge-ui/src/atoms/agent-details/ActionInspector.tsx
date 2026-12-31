'use client';

import { useEffect, useMemo, useRef, useState } from 'react';
import type { SessionEventItem } from '../../server/types.js';
import { actionHistory } from '../../utils/actionHistory.js';
import { Button } from '../primitives/Button.js';
import { SideDrawer } from '../primitives/SideDrawer.js';

type Props = {
  sessionId: string;
  events: SessionEventItem[] | undefined;
  failed: boolean;
  refreshing: boolean;
  onRefresh: () => Promise<void>;
};

export function ActionInspector(props: Props) {
  return <SessionInspection key={props.sessionId} {...props} />;
}

function SessionInspection({ sessionId, events, failed, refreshing, onRefresh }: Props) {
  const [open, setOpen] = useState(false);
  const [offline, setOffline] = useState(() => typeof navigator !== 'undefined' && navigator.onLine === false);
  const button = useRef<HTMLButtonElement>(null);
  const { actions, incomplete } = useMemo(() => actionHistory(events ?? []), [events]);
  useEffect(() => {
    const disconnect = () => setOffline(true);
    const reconnect = () => setOffline(false);
    window.addEventListener('offline', disconnect);
    window.addEventListener('online', reconnect);
    return () => {
      window.removeEventListener('offline', disconnect);
      window.removeEventListener('online', reconnect);
    };
  }, []);
  function changeOpen(next: boolean) {
    setOpen(next);
    if (!next) button.current?.focus();
  }
  const message = offline
    ? 'Disconnected. Stored history may be out of date.'
    : failed
      ? events
        ? 'Refresh failed. Showing the last available history.'
        : 'Could not load action history.'
      : events === undefined
        ? 'Loading action history…'
        : refreshing
          ? 'Refreshing history…'
          : null;
  return (
    <>
      <Button.Secondary
        ref={button}
        type="button"
        size="small"
        aria-haspopup="dialog"
        aria-expanded={open}
        onClick={() => changeOpen(true)}
      >
        Inspect
      </Button.Secondary>
      <SideDrawer
        open={open}
        onOpenChange={changeOpen}
        title="Action history"
        description="Read-only session events"
        anchor="right"
        headerActions={
          <Button.Secondary type="button" size="small" disabled={offline || refreshing} onClick={onRefresh}>
            Refresh
          </Button.Secondary>
        }
      >
        {open ? (
          <div className="px-5 py-4 text-sm">
            <div className="break-all font-mono text-xs text-text-secondary">{sessionId}</div>
            {message ? (
              <p className="my-4 text-text-secondary" role="status">
                {message}
              </p>
            ) : null}
            {incomplete ? (
              <p className="my-4 text-text-secondary" role="status">
                Incomplete history. Some events could not be matched.
              </p>
            ) : null}
            {events !== undefined && actions.length === 0 ? (
              <p className="py-6">No evidence of tool actions in the available history.</p>
            ) : null}
            {actions.length > 0 ? (
              <>
                <p className="my-4 text-xs leading-5 text-text-secondary">
                  This view shows session events, not the durable action record. It cannot confirm an external change or
                  action-specific consent. Check the action record before repeating a write.
                </p>
                <ol className="divide-y divide-border border-t border-border">
                  {actions.map((item, index) => (
                    <li key={item.key} className="space-y-3 py-5">
                      <div className="flex items-baseline gap-3">
                        <span className="font-mono text-xs text-text-secondary">
                          {String(index + 1).padStart(2, '0')}
                        </span>
                        <h3 className="min-w-0 break-all font-semibold">{item.name}</h3>
                      </div>
                      <dl className="grid grid-cols-[6rem_minmax(0,1fr)] gap-y-1.5 text-xs leading-5">
                        <dt className="text-text-secondary">Target</dt>
                        <dd>{item.target}</dd>
                        <dt className="text-text-secondary">Approval event</dt>
                        <dd>{item.decision}</dd>
                        <dt className="text-text-secondary">Response</dt>
                        <dd>{item.response ? 'Recorded' : 'None recorded'}</dd>
                        <dt className="text-text-secondary">Effect</dt>
                        <dd>{item.incomplete ? 'Insufficient evidence' : 'Unverified'}</dd>
                      </dl>
                      <details className="text-xs">
                        <summary className="cursor-pointer py-1 font-medium">Evidence ({item.evidence.length})</summary>
                        <div className="mt-2 space-y-2 break-all rounded-md bg-secondary-bg p-3">
                          <p>Turn · {item.turnId}</p>
                          <p>Thread · {item.threadId}</p>
                          <p>Call · {item.callId}</p>
                          {item.evidence.map((event, i) => (
                            <div className="border-t border-border pt-2" key={event.id + '-' + i}>
                              <p>{event.label}</p>
                              <time className="text-text-secondary" dateTime={event.at}>
                                {event.at}
                              </time>
                              <p className="font-mono text-text-secondary">{event.id}</p>
                            </div>
                          ))}
                        </div>
                      </details>
                    </li>
                  ))}
                </ol>
              </>
            ) : null}
          </div>
        ) : null}
      </SideDrawer>
    </>
  );
}
