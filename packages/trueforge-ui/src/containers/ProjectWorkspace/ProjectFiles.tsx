import { useEffect, useRef, useState, type FormEvent } from 'react';
import { auiInputClass } from '../../atoms/lib/inputClasses.js';
import { Button } from '../../atoms/primitives/Button.js';
import { Icon } from '../../icons/Icon.js';
import type { KneelProjects, ProjectEntry, ProjectHit } from './bridge.js';
import { useProjectTask } from './useProjectTask.js';

export function ProjectFiles({ api, root }: { api: KneelProjects; root: string }) {
  const [query, setQuery] = useState('');
  const [folder, setFolder] = useState('');
  const [entries, setEntries] = useState<ProjectEntry[]>([]);
  const [hits, setHits] = useState<ProjectHit[] | null>(null);
  const [file, setFile] = useState<{ path: string; content: string; line?: number } | null>(null);
  const selectedLine = useRef<HTMLElement>(null);
  const { busy, error, runTask } = useProjectTask();

  useEffect(() => {
    void runTask('load', () => api.list(root, ''), setEntries);
  }, [api, root, runTask]);

  useEffect(() => {
    selectedLine.current?.scrollIntoView?.({ block: 'center' });
  }, [file]);

  function browse(dir: string) {
    return runTask(
      'browse',
      () => api.list(root, dir),
      items => {
        setFolder(dir);
        setEntries(items);
        setHits(null);
        setQuery('');
        setFile(null);
      },
    );
  }

  function search(event: FormEvent) {
    event.preventDefault();
    const term = query.trim();
    if (!term) return browse(folder);
    return runTask(
      'search',
      () => api.search(root, term),
      matches => {
        setHits(matches);
        setFile(null);
      },
    );
  }

  function preview(path: string, line?: number) {
    return runTask(
      'read',
      () => api.read(root, path),
      content => setFile({ path, content, line }),
    );
  }

  const lines = file?.line ? file.content.split('\n') : [];
  const index = (file?.line ?? 1) - 1;
  return (
    <>
      <form className="flex items-center gap-2" onSubmit={search}>
        <input
          aria-label="Search project"
          type="search"
          placeholder="Find symbols, references or related code"
          className={auiInputClass('h-9 min-w-0')}
          value={query}
          onChange={e => setQuery(e.target.value)}
        />
        <Button.Secondary type="submit" disabled={busy}>
          <Icon name="search" />
          Search
        </Button.Secondary>
      </form>
      {error && (
        <p role="alert" className="text-failure-text break-words">
          {error}
        </p>
      )}
      {busy && (
        <p role="status" className="text-text-secondary">
          Loading project files…
        </p>
      )}
      <div className="grid min-h-0 grow gap-3 md:grid-cols-[minmax(0,2fr)_minmax(0,3fr)]">
        <section className="flex min-h-0 flex-col gap-1">
          <div className="flex items-center gap-1">
            {hits !== null || folder ? (
              <Button.Ghost
                size="small"
                onClick={() => browse(hits ? folder : folder.split('/').slice(0, -1).join('/'))}
              >
                <Icon name="chevron-left" />
                Back
              </Button.Ghost>
            ) : null}
            <span className="min-w-0 flex-1 truncate text-xs text-text-secondary">
              {hits ? 'Search results' : folder || 'Project root'}
            </span>
            <Button.Ghost size="icon" title="Refresh files" aria-label="Refresh files" onClick={() => browse(folder)}>
              <Icon name="refresh-cw" />
            </Button.Ghost>
          </div>
          <div className="max-h-52 overflow-y-auto md:max-h-none">
            {hits
              ? hits.map(hit => (
                  <Button.Ghost
                    key={hit.path + ':' + hit.line}
                    className="h-auto w-full flex-col items-start gap-1 py-2"
                    onClick={() => preview(hit.path, hit.line)}
                  >
                    <span className="w-full truncate text-left">
                      {hit.path}:{hit.line}
                    </span>
                    <span className="w-full truncate text-left font-mono text-xs text-text-secondary">
                      {hit.preview}
                    </span>
                  </Button.Ghost>
                ))
              : entries.map(entry => (
                  <Button.Ghost
                    key={entry.path}
                    className="w-full justify-start"
                    onClick={() => (entry.directory ? browse(entry.path) : preview(entry.path))}
                  >
                    <Icon name={entry.directory ? 'folder' : 'file'} className="shrink-0" />
                    <span className="truncate">{entry.name}</span>
                  </Button.Ghost>
                ))}
            {!busy && !error && (hits ?? entries).length === 0 && (
              <p className="py-3 text-text-secondary">{hits ? 'No matching code.' : 'No files to show.'}</p>
            )}
          </div>
        </section>
        <section className="flex min-h-32 min-w-0 flex-col rounded-lg border border-border bg-secondary-bg">
          {file ? (
            <>
              <div className="truncate border-b border-border p-2 font-mono text-xs" title={file.path}>
                {file.path}
              </div>
              <pre
                tabIndex={0}
                aria-label="File contents"
                className="max-h-64 overflow-auto p-3 font-mono text-xs leading-5 md:max-h-none"
              >
                {lines[index] != null ? (
                  <>
                    {lines.slice(0, index).join('\n')}
                    {index > 0 && '\n'}
                    <mark ref={selectedLine}>{lines[index]}</mark>
                    {'\n'}
                    {lines.slice(index + 1).join('\n')}
                  </>
                ) : (
                  file.content || 'Empty file'
                )}
              </pre>
            </>
          ) : (
            <p className="m-auto p-3 text-sm text-text-secondary">Select a file to preview it.</p>
          )}
        </section>
      </div>
    </>
  );
}
