'use client';

import { createContext, useContext, useEffect, useRef, useState, type FormEvent, type ReactNode } from 'react';
import { useTrackAnalytics } from '../../analytics/AnalyticsProvider.js';
import { AnalyticsEvents } from '../../analytics/events.js';
import { cn } from '../../atoms/lib/cn.js';
import { auiInputClass } from '../../atoms/lib/inputClasses.js';
import { Button } from '../../atoms/primitives/Button.js';
import { CenteredModal } from '../../atoms/primitives/CenteredModal.js';
import { SelectableList } from '../../atoms/primitives/SelectableList.js';
import { Icon } from '../../icons/Icon.js';
import { getKneelProjects, projectChanged, type KneelProjects, type ProjectState } from './bridge.js';
import { ProjectFiles } from './ProjectFiles.js';
import { ProjectGit, type ChangeProject } from './ProjectGit.js';
import { ProjectMemory } from './ProjectMemory.js';
import { ProjectTerminal } from './ProjectTerminal.js';
import { useProjectTask } from './useProjectTask.js';

const ProjectContext = createContext<{ label: string; show: () => void } | null>(null);

export function useOptionalProjectWorkspace() {
  return useContext(ProjectContext);
}
const sections = ['Projects', 'Files', 'Git', 'Terminal', 'Memory'] as const;
type Section = (typeof sections)[number];

export function ProjectButton({ compact = false, className }: { compact?: boolean; className: string }) {
  const context = useContext(ProjectContext);
  if (!context) return null;
  return (
    <Button.Ghost
      className={className}
      title={context.label}
      aria-label={context.label}
      aria-haspopup="dialog"
      onClick={context.show}
    >
      <Icon name="folder" />
      {!compact && <span className="truncate">{context.label}</span>}
    </Button.Ghost>
  );
}

function ProjectPicker({ api, state, change }: { api: KneelProjects; state: ProjectState; change: ChangeProject }) {
  const [url, setUrl] = useState('');
  function clone(event: FormEvent) {
    event.preventDefault();
    if (url.trim()) return change('clone', () => api.clone(url.trim()));
  }
  return (
    <>
      <div className="flex flex-wrap items-center justify-between gap-3">
        <p className="max-w-lg text-text-secondary">
          Choose a trusted folder. When you use the project with an agent, relevant code and saved notes can be sent to
          your model provider.
        </p>
        <Button.Primary onClick={() => change('open', () => api.open())}>
          <Icon name="folder" />
          Open folder
        </Button.Primary>
      </div>
      <form onSubmit={clone} className="flex items-center gap-2">
        <input
          type="url"
          required
          className={auiInputClass('h-9 min-w-0')}
          autoComplete="off"
          aria-label="GitHub repository URL"
          placeholder="https://github.com/owner/repository"
          value={url}
          onChange={e => setUrl(e.target.value)}
        />
        <Button.Secondary type="submit" disabled={!url.trim()}>
          <Icon name="github" />
          Clone
        </Button.Secondary>
      </form>
      <div className="mt-2 flex flex-wrap items-center justify-between gap-2 border-t border-border pt-3">
        <h3 className="font-medium">Recent projects</h3>
        {state.active && (
          <Button.Secondary onClick={() => change('close', () => api.closeProject())}>Close project</Button.Secondary>
        )}
      </div>
      <SelectableList
        aria-label="Recent projects"
        items={state.recent}
        selectedKey={state.active?.root}
        getKey={path => path}
        renderOption={path => (
          <>
            <Icon name="folder" className="shrink-0" />
            <span className="break-all">{path}</span>
          </>
        )}
        onSelect={path => change('switch', () => api.switchProject(path))}
        noDataPlaceholder={<p className="text-text-secondary">Projects you open will appear here.</p>}
      />
    </>
  );
}

function DesktopWorkspace({ api, children }: { api: KneelProjects; children: ReactNode }) {
  const [open, setOpen] = useState(false);
  const changing = useRef(false);
  const [running, setRunning] = useState(false);
  const [state, setState] = useState<ProjectState>({ active: null, recent: [] });
  const [section, setSection] = useState<Section>('Projects');
  const { active } = state;
  const { busy, error, runTask } = useProjectTask();
  const track = useTrackAnalytics();

  useEffect(() => {
    const load = () => {
      if (!changing.current) void runTask('load', () => api.state(), setState);
    };
    load();
    window.addEventListener(projectChanged, load);
    return () => window.removeEventListener(projectChanged, load);
  }, [api, runTask]);

  function show() {
    track(AnalyticsEvents.Project.ACTION, { action: 'show' });
    setOpen(true);
    if (!changing.current) void runTask('load', () => api.state(), setState);
  }

  const change: ChangeProject = async (action, task) => {
    if (busy || running || changing.current) return;
    // Reopening during a native picker or clone must not supersede its result with a stale snapshot.
    changing.current = true;
    try {
      await runTask(action, task, next => {
        setState(next);
        if (!next.active) setSection('Projects');
        else if (next.active.root !== active?.root) setSection('Files');
        if (next.active?.root !== active?.root || next.active?.branch !== active?.branch) {
          window.dispatchEvent(new Event(projectChanged));
        }
      });
    } finally {
      changing.current = false;
    }
  };

  function navigate(next: Section) {
    track(AnalyticsEvents.Project.ACTION, { action: 'show-' + next.toLowerCase() });
    setSection(next);
  }
  const current = active ? section : 'Projects';
  const label = active ? 'Project · ' + active.name : 'Open project';
  return (
    <ProjectContext.Provider value={{ label, show }}>
      {children}
      <CenteredModal
        open={open}
        onOpenChange={setOpen}
        title={active?.name ?? 'Open a project'}
        headerIcon={<Icon name="folder" />}
      >
        {active && (
          <>
            <div className="flex flex-wrap items-center gap-2 px-4 pt-3 text-xs text-text-secondary">
              <span title={active.root} className="min-w-0 truncate">
                {active.root}
              </span>
              {active.branch && (
                <span className="max-w-full truncate rounded-md bg-secondary-bg px-2 py-1 font-mono">
                  {active.branch}
                </span>
              )}
            </div>
            <nav aria-label="Project tools" className="flex flex-wrap gap-1 border-b border-border p-3">
              {sections.map(item => (
                <Button.Ghost
                  key={item}
                  className={cn(current === item && 'bg-secondary-bg text-text-primary')}
                  aria-pressed={current === item}
                  onClick={() => navigate(item)}
                >
                  {item}
                  {item === 'Terminal' && running && ' · Running'}
                </Button.Ghost>
              ))}
            </nav>
          </>
        )}
        {busy && (
          <p className="px-4 pt-2 text-sm text-text-secondary" role="status">
            Loading project…
          </p>
        )}
        {error && (
          <p role="alert" className="break-words px-4 pt-2 text-sm text-failure-text">
            {error}
          </p>
        )}
        {running && (current === 'Projects' || current === 'Git') && (
          <p role="status" className="px-4 pt-2 text-sm">
            Stop the running command in Terminal before switching projects or branches.
          </p>
        )}
        <fieldset
          key={active?.root}
          className="flex min-w-0 flex-1 flex-col gap-3 p-4 text-sm md:min-h-0"
          disabled={busy || (running && (current === 'Projects' || current === 'Git'))}
        >
          {open && current === 'Projects' && <ProjectPicker api={api} state={state} change={change} />}
          {active && (
            <>
              {open && current === 'Files' && <ProjectFiles key={active.branch} api={api} root={active.root} />}
              {open && current === 'Git' && (
                <ProjectGit key={active.branch} api={api} project={active} change={change} />
              )}
              {open && current === 'Memory' && <ProjectMemory api={api} root={active.root} />}
              <div className={current === 'Terminal' ? 'flex min-h-0 flex-1 flex-col gap-3' : 'hidden'}>
                <ProjectTerminal api={api} root={active.root} onRunning={setRunning} />
              </div>
            </>
          )}
        </fieldset>
      </CenteredModal>
    </ProjectContext.Provider>
  );
}

export function ProjectWorkspace({ children }: { children: ReactNode }) {
  const api = getKneelProjects();
  return api ? <DesktopWorkspace api={api}>{children}</DesktopWorkspace> : children;
}
