import { useState, type FormEvent } from 'react';
import { auiInputClass } from '../../atoms/lib/inputClasses.js';
import { Button } from '../../atoms/primitives/Button.js';
import { projectChanged, type CommandResult, type KneelProjects } from './bridge.js';
import { useProjectTask } from './useProjectTask.js';

export function ProjectTerminal({
  api,
  root,
  onRunning,
}: {
  api: KneelProjects;
  root: string;
  onRunning: (running: boolean) => void;
}) {
  const [command, setCommand] = useState('');
  const [result, setResult] = useState<CommandResult | null>(null);
  const { busy, error, runTask } = useProjectTask();
  const stop = useProjectTask();
  async function submit(event: FormEvent) {
    event.preventDefault();
    if (!command.trim() || busy) return;
    onRunning(true);
    setResult(null);
    await runTask('run', () => api.run(root, command.trim()), setResult);
    onRunning(false);
    window.dispatchEvent(new Event(projectChanged));
  }
  function editCommand(next: string) {
    setCommand(next);
    setResult(null);
  }
  return (
    <>
      <p className="text-text-secondary">
        Each command starts in the project folder. Review it in the desktop confirmation before running.
      </p>
      <form className="flex items-center gap-2" onSubmit={submit}>
        <input
          className={auiInputClass('h-9 min-w-0 font-mono')}
          aria-label="Shell command"
          autoComplete="off"
          spellCheck={false}
          placeholder="git status"
          readOnly={busy}
          value={command}
          onChange={e => editCommand(e.target.value)}
        />
        {busy ? (
          <Button.Secondary
            key="stop"
            type="button"
            disabled={stop.busy}
            onClick={() =>
              stop.runTask(
                'stop',
                () => api.stop(root),
                () => undefined,
              )
            }
          >
            Stop
          </Button.Secondary>
        ) : (
          <Button.Primary key="run" type="submit" disabled={!command.trim()}>
            Run
          </Button.Primary>
        )}
      </form>
      {(error || (busy && stop.error)) && (
        <p role="alert" className="text-failure-text">
          {error || stop.error}
        </p>
      )}
      <div className="flex min-h-40 flex-1 flex-col rounded-lg border border-border bg-secondary-bg p-3 font-mono text-xs">
        <p role="status" className="mb-2 text-text-secondary">
          {busy ? 'Waiting for command to finish…' : result ? 'Exit code ' + result.exitCode : 'Command output'}
        </p>
        {result && (
          <pre tabIndex={0} className="overflow-auto whitespace-pre-wrap break-words">
            {result.output || 'No output'}
          </pre>
        )}
      </div>
    </>
  );
}
