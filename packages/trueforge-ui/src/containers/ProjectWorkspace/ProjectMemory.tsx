import { useEffect, useState, type FormEvent } from 'react';
import { auiInputClass } from '../../atoms/lib/inputClasses.js';
import { Button } from '../../atoms/primitives/Button.js';
import { projectChanged, type KneelProjects, type ProjectNote } from './bridge.js';
import { useProjectTask } from './useProjectTask.js';

export function ProjectMemory({ api, root }: { api: KneelProjects; root: string }) {
  const [notes, setNotes] = useState<ProjectNote[]>([]);
  const [kind, setKind] = useState<ProjectNote['kind']>('decision');
  const [text, setText] = useState('');
  const { busy, error, runTask } = useProjectTask();
  useEffect(() => {
    void runTask('load', () => api.memoryList(root), setNotes);
  }, [api, root, runTask]);

  function update(items: ProjectNote[]) {
    setNotes(items);
    window.dispatchEvent(new Event(projectChanged));
  }
  function save(event: FormEvent) {
    event.preventDefault();
    if (!text.trim() || busy) return;
    return runTask(
      'save-note',
      () => api.memorySave(root, { kind, text: text.trim() }),
      items => {
        update(items);
        setText('');
      },
    );
  }
  function selectKind(value: string) {
    if (value === 'decision' || value === 'convention' || value === 'correction') setKind(value);
  }
  return (
    <>
      <p className="text-text-secondary">
        Save only guidance you’ve verified. Kneel can share these notes with the model when working in this project.
        Leave out secrets.
      </p>
      <form className="space-y-2" onSubmit={save}>
        <textarea
          aria-label="Project note"
          rows={3}
          placeholder="e.g. Keep schema migrations backward compatible."
          maxLength={1000}
          value={text}
          onChange={e => setText(e.target.value)}
          className={auiInputClass('py-2')}
        />
        <div className="flex flex-wrap items-center gap-2">
          <select
            className={auiInputClass('h-8 w-auto')}
            aria-label="Note type"
            value={kind}
            onChange={e => selectKind(e.target.value)}
          >
            <option value="decision">Decision</option>
            <option value="convention">Convention</option>
            <option value="correction">Correction</option>
          </select>
          <Button.Primary type="submit" disabled={busy || !text.trim()}>
            Save verified note
          </Button.Primary>
        </div>
      </form>
      {error && (
        <p role="alert" className="text-failure-text">
          {error}
        </p>
      )}
      {busy ? (
        <p role="status">Updating notes…</p>
      ) : (
        !notes.length && !error && <p className="text-text-secondary">No saved guidance yet.</p>
      )}
      <ul className="divide-y divide-border">
        {notes.map(note => (
          <li key={note.id} className="flex items-start justify-between gap-3 py-3">
            <div className="min-w-0">
              <div className="mb-1 text-xs capitalize text-text-secondary">{note.kind}</div>
              <p className="whitespace-pre-wrap break-words">{note.text}</p>
            </div>
            <Button.Ghost
              disabled={busy}
              onClick={() => runTask('remove-note', () => api.memoryRemove(root, note.id), update)}
            >
              Remove
            </Button.Ghost>
          </li>
        ))}
      </ul>
    </>
  );
}
