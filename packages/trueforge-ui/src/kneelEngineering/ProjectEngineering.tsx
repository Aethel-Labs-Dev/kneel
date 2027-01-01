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
  pendingActions,
  performActions,
  prepareContext,
  reviewCommand,
  taskPrompt,
  type ProjectAction,
} from './workflow.js';

function formatActionPreview(action: ProjectAction): string {
  if (action.action === 'edit') {
    return (
      action.path +
      '\n− ' +
      (action.before ?? '(new file)') +
      '\n+ ' +
      action.after +
      (action.verify ? '\n\nThen confirm a separate check on your computer\n' + action.verify : '')
    );
  }
  if (action.action === 'run') return action.command;
  if (action.action === 'review') return reviewCommand;
  if (action.action === 'read') return action.path;
  return action.query;
}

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
  const pending = last ? pendingActions({ root: binding, messages }) : null;
  const [autoSearch, setAutoSearch] = useState(false);
  const [searching, setSearching] = useState(false);
  const [commandActive, setCommandActive] = useState(false);
  const [working, setWorking] = useState(false);
  const [error, setError] = useState('');
  const [preview, setPreview] = useState<{ task: string; context: string; at?: string } | null>(null);
  const [result, setResult] = useState<{ at: string; text: string } | null>(null);
  const lock = useRef(false);
  const record = (action: string) => track(AnalyticsEvents.Project.ACTION, { action });
  const actions = pending?.actions ?? [];
  const hasActions = actions.length > 0;
  const isCommand = actions.some(a => a.action === 'run' || a.action === 'review');
  const hasEdit = actions.some(a => a.action === 'edit');
  const hasVerify = actions.some(a => a.action === 'edit' && Boolean(a.verify));
  const shown = result?.at === last ? result : null;
  const onlySearches = hasActions && actions.every(a => a.action === 'search');
  const searchId = onlySearches && (pending?.searches ?? 0) > 0 ? pending?.id : undefined;
  const searchQueries = onlySearches ? actions.map(a => (a.action === 'search' ? a.query : '')).filter(Boolean) : [];
  const searchKey = searchQueries.join('\0');
  const remaining = pending?.searches ?? 0;
  const [paused, setPaused] = useState<string>();
  useEffect(() => {
    if (!searchId || !searchKey || busy || paused === searchId || !last) return;
    const queries = searchKey.split('\0').filter(Boolean);
    let current = true;
    setSearching(true);
    async function investigate({ id, list }: { id: string; list: string[] }) {
      try {
        const hitGroups = await Promise.all(list.map(q => bridge.search(root, q)));
        if (!current || aui.thread().getState().messages.at(-1)?.id !== last || !consumeRequest(id)) return;
        const payload =
          list.length === 1
            ? (hitGroups[0] ?? []).slice(0, 10)
            : list.map((q, i) => ({ query: q, hits: (hitGroups[i] ?? []).slice(0, 8) }));
        const context = clipEvidence(JSON.stringify(payload, null, 2));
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
    void investigate({ id: searchId, list: queries });
    return () => {
      current = false;
      setSearching(false);
    };
  }, [aui, binding, bridge, busy, last, paused, remaining, root, searchId, searchKey, send]);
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
    const actionLabel = pending.actions.length === 1 ? (pending.actions[0]?.action ?? 'batch') : 'batch';
    record('execute_' + actionLabel);
    setCommandActive(isCommand || hasVerify);
    await operate(async () => {
      try {
        const evidence = await performActions({ bridge, root, actions: pending.actions });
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
  const showAction = hasActions && dismissed !== last && !shown && !preview;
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
              : hasEdit
                ? 'Review the exact replacement before applying it.'
                : 'Review the result before sharing it.'}
          </p>
          <pre className="text-text-primary max-h-[22vh] overflow-auto whitespace-pre-wrap break-all rounded border border-input-border p-2">
            {actions.length === 1 && actions[0]
              ? formatActionPreview(actions[0])
              : actions
                  .map((item, idx) => `[${idx + 1}/${actions.length}] ${item.action}\n${formatActionPreview(item)}`)
                  .join('\n\n')}
          </pre>
          <div className="flex flex-wrap gap-2">
            <Button.Secondary type="button" size="small" disabled={busy} onClick={execute}>
              {isCommand
                ? 'Review command'
                : hasEdit
                  ? actions.length > 1
                    ? 'Review edits'
                    : 'Review edit'
                  : 'Load evidence'}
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
