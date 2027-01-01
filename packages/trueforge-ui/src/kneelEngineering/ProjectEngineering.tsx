'use client';

import { useAui, useAuiState } from '@assistant-ui/react';
import { useEffect, useRef, useState } from 'react';
import { useTrackAnalytics } from '../analytics/AnalyticsProvider.js';
import { AnalyticsEvents } from '../analytics/events.js';
import { Button } from '../atoms/primitives/Button.js';
import {
  getKneelProjects,
  projectChanged,
  type KneelProjects,
  type Project,
} from '../containers/ProjectWorkspace/bridge.js';
import { useComposerBusyState } from '../hooks/useComposerBusyState.js';
import { getErrorMessage } from '../utils/getErrorMessage.js';
import {
  armRequest,
  clipEvidence,
  consumeRequest,
  pendingAction,
  performAction,
  prepareContext,
  reviewCommand,
  taskPrompt,
} from './workflow.js';

type Props = { canStart: boolean; busy: boolean };

export function ProjectEngineering(props: Props) {
  const bridge = getKneelProjects();
  return bridge ? <DesktopEngineering {...props} bridge={bridge} /> : null;
}

function DesktopEngineering({ bridge, ...props }: Props & { bridge: KneelProjects }) {
  const [project, setProject] = useState<Project | null>(null);
  const session = useAuiState(s => s.threadListItem.remoteId);
  useEffect(() => {
    let revision = 0;
    async function refresh() {
      const current = ++revision;
      try {
        const state = await bridge.state();
        if (current === revision) setProject(state.active);
      } catch {
        if (current === revision) setProject(null);
      }
    }
    void refresh();
    window.addEventListener(projectChanged, refresh);
    return () => {
      revision++;
      window.removeEventListener(projectChanged, refresh);
    };
  }, [bridge]);
  return project ? (
    <TaskControls
      key={JSON.stringify([project.root, project.branch, session])}
      {...props}
      project={project}
      bridge={bridge}
    />
  ) : null;
}

function TaskControls({ bridge, project, canStart, busy }: Props & { project: Project; bridge: KneelProjects }) {
  const aui = useAui();
  const { send } = useComposerBusyState();
  const track = useTrackAnalytics();
  const { root, name, branch } = project;
  const binding = JSON.stringify([root, branch]);
  const last = useAuiState(s => (s.thread.isRunning ? undefined : s.thread.messages.at(-1)?.id));
  const messages = aui.thread().getState().messages;
  const pending = last ? pendingAction({ root: binding, messages }) : null;
  const [autoSearch, setAutoSearch] = useState(false);
  const [searching, setSearching] = useState(false);
  const [commandActive, setCommandActive] = useState(false);
  const [working, setWorking] = useState(false);
  const [error, setError] = useState('');
  const [preview, setPreview] = useState<{ task: string; context: string; at?: string } | null>(null);
  const [result, setResult] = useState<{ at: string; text: string } | null>(null);
  const lock = useRef(false);
  const record = (action: string) => track(AnalyticsEvents.Project.ACTION, { action });
  const action = pending?.action;
  const isCommand = action?.action === 'run' || action?.action === 'review';
  const shown = result?.at === last ? result : null;
  const searchId = pending?.action.action === 'search' && pending.searches > 0 ? pending.id : undefined;
  const searchQuery = action?.action === 'search' ? action.query : undefined;
  const remaining = pending?.searches ?? 0;
  const [paused, setPaused] = useState<string>();
  useEffect(() => {
    if (!searchId || !searchQuery || busy || paused === searchId || !last) return;
    let current = true;
    setSearching(true);
    async function investigate({ id, query }: { id: string; query: string }) {
      try {
        const hits = await bridge.search(root, query);
        if (!current || aui.thread().getState().messages.at(-1)?.id !== last || !consumeRequest(id)) return;
        const context = clipEvidence(JSON.stringify(hits.slice(0, 10), null, 2));
        const text = taskPrompt({
          id: armRequest(binding, remaining - 1),
          task: 'Continue from these indexed matches. Propose the next change or ask for missing evidence.',
          context,
        });
        send(() => aui.thread().append(text));
      } catch (err) {
        if (current) {
          setError(getErrorMessage(err, 'Search stopped.'));
          setPaused(id);
        }
      } finally {
        if (current) setSearching(false);
      }
    }
    void investigate({ id: searchId, query: searchQuery });
    return () => {
      current = false;
      setSearching(false);
    };
  }, [aui, binding, bridge, busy, last, paused, remaining, root, searchId, searchQuery, send]);
  function pauseSearch() {
    record('pause_search');
    setPaused(searchId);
  }
  async function operate(fn: () => Promise<void>) {
    if (lock.current) return;
    lock.current = true;
    setWorking(true);
    setError('');
    try {
      await fn();
    } catch (err) {
      setError(getErrorMessage(err, 'Project action failed.'));
    } finally {
      lock.current = false;
      setWorking(false);
    }
  }
  async function prepare() {
    const task = aui.composer().getState().text.trim();
    if (!task || !canStart || busy) return;
    record('prepare');
    await operate(async () => {
      const context = await prepareContext({ bridge, root, task });
      setPreview({ task, context, at: last });
    });
  }
  async function execute() {
    if (!last || !pending || busy || !consumeRequest(pending.id)) return;
    record('execute_' + pending.action.action);
    setCommandActive(isCommand || (pending.action.action === 'edit' && Boolean(pending.action.verify)));
    await operate(async () => {
      try {
        const evidence = await performAction({ bridge, root, action: pending.action });
        setResult({ at: last, text: clipEvidence(evidence) });
        window.dispatchEvent(new Event(projectChanged));
      } catch (err) {
        setResult({
          at: last,
          text:
            'Action did not return a confirmed result. Verify the current state before retrying. ' +
            getErrorMessage(err, 'Cancelled or unavailable.'),
        });
      }
    });
    setCommandActive(false);
  }
  function updateEvidence(text: string) {
    if (preview) setPreview({ ...preview, context: text });
    else if (shown) setResult({ ...shown, text });
  }
  function dismiss() {
    record('dismiss');
    if (pending) consumeRequest(pending.id);
    setPreview(null);
    setResult(null);
    setError('');
    setWorking(false);
    setAutoSearch(false);
    setDismissed(last);
  }
  const [dismissed, setDismissed] = useState<string>();
  function submit() {
    if (busy || working) return;
    const task =
      preview?.task ??
      'Continue the current task using this desktop result. If a check failed, diagnose and repair it before reviewing.';
    if (preview && (!canStart || preview.task !== aui.composer().getState().text.trim() || preview.at !== last)) {
      setError('The draft or conversation changed. Close this preview and prepare a new one.');
      return;
    }
    if (!preview && !shown) return;
    record(preview ? 'send_task' : 'send_result');
    const text = taskPrompt({
      id: armRequest(binding, preview && autoSearch ? 3 : 0),
      task,
      context: preview?.context ?? shown?.text ?? '',
    });
    if (preview) aui.composer().setText('');
    setAutoSearch(false);
    setPreview(null);
    setResult(null);
    setError('');
    send(() => aui.thread().append(text));
  }
  async function stop() {
    record('stop');
    try {
      await bridge.stop(root);
    } catch (err) {
      setError(getErrorMessage(err, 'Unable to stop command.'));
    }
  }
  const showAction = action && dismissed !== last && !shown && !preview;
  return (
    <section
      aria-label="Project coding"
      className="text-text-secondary mb-1 min-w-0 rounded-lg border border-input-border p-2 text-xs"
    >
      <div className="flex flex-wrap items-center gap-2">
        <span className="min-w-0 flex-1 truncate" title={root}>
          {name} · {branch || 'Local files'}
        </span>
        {searching ? (
          <Button.Secondary type="button" size="small" onClick={pauseSearch}>
            Stop automatic search
          </Button.Secondary>
        ) : null}
        {working ? <span role="status">Working…</span> : null}
        {working && commandActive ? (
          <Button.Secondary type="button" size="small" onClick={stop}>
            Stop command
          </Button.Secondary>
        ) : null}
        {!working && !showAction && !shown && !preview ? (
          <Button.Secondary
            type="button"
            size="small"
            disabled={!canStart || busy}
            title="Type a task without attachments, then review the context before sharing"
            onClick={prepare}
          >
            Code with project
          </Button.Secondary>
        ) : null}
      </div>
      {error ? <p role="alert">{error}</p> : null}
      {preview || shown ? (
        <div className="mt-2 grid min-w-0 gap-2">
          <p>Review what will be saved in this chat and sent to your model. Remove sensitive details.</p>
          {preview ? (
            <label className="flex items-start gap-2">
              <input
                type="checkbox"
                checked={autoSearch}
                onChange={event => setAutoSearch(event.currentTarget.checked)}
              />
              Automatically share up to three follow-up searches with this model, including indexed code snippets.
            </label>
          ) : null}
          <textarea
            aria-label="Project evidence"
            className="text-text-primary max-h-[22vh] min-h-20 w-full rounded border border-input-border bg-transparent p-2 font-mono"
            value={preview?.context ?? shown?.text ?? ''}
            onChange={event => updateEvidence(event.currentTarget.value)}
          />
          <div className="flex flex-wrap gap-2">
            <Button type="button" size="small" disabled={working || busy} onClick={submit}>
              {preview ? 'Send task and context' : 'Share result and continue'}
            </Button>
            <Button.Ghost type="button" size="small" onClick={dismiss}>
              Discard
            </Button.Ghost>
          </div>
        </div>
      ) : null}
      {showAction && !working && !searching ? (
        <div className="mt-2 grid min-w-0 gap-2">
          <p>
            {isCommand
              ? 'This command runs on your computer with your user permissions.'
              : action.action === 'edit'
                ? 'Review the exact replacement before applying it.'
                : 'Review the result before sharing it.'}
          </p>
          <pre className="text-text-primary max-h-[22vh] overflow-auto whitespace-pre-wrap break-all rounded border border-input-border p-2">
            {action.action === 'edit'
              ? action.path +
                '\n− ' +
                (action.before ?? '(new file)') +
                '\n+ ' +
                action.after +
                (action.verify ? '\n\nThen confirm a separate check on your computer\n' + action.verify : '')
              : action.action === 'run'
                ? action.command
                : action.action === 'review'
                  ? reviewCommand
                  : action.action === 'read'
                    ? action.path
                    : action.query}
          </pre>
          <div className="flex flex-wrap gap-2">
            <Button.Secondary type="button" size="small" disabled={busy} onClick={execute}>
              {isCommand ? 'Review command' : action.action === 'edit' ? 'Review edit' : 'Load evidence'}
            </Button.Secondary>
            <Button.Ghost type="button" size="small" onClick={dismiss}>
              Reject
            </Button.Ghost>
          </div>
        </div>
      ) : null}
    </section>
  );
}
