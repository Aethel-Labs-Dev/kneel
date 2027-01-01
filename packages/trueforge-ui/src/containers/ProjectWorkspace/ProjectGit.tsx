import { useState } from 'react';
import { auiInputClass } from '../../atoms/lib/inputClasses.js';
import { Button } from '../../atoms/primitives/Button.js';
import { SelectableList } from '../../atoms/primitives/SelectableList.js';
import type { KneelProjects, Project, ProjectState } from './bridge.js';

export type ChangeProject = (action: string, task: () => Promise<ProjectState>) => Promise<void>;

export function ProjectGit({ api, project, change }: { api: KneelProjects; project: Project; change: ChangeProject }) {
  const [branch, setBranch] = useState('');
  const { root } = project;
  function checkout(name: string) {
    if (name !== project.branch) return change('checkout', () => api.checkout(root, name, false));
  }
  if (!project.branch)
    return <p className="text-text-secondary">Open a Git repository to manage branches and worktrees.</p>;
  return (
    <>
      <h3 className="font-medium">New branch</h3>
      <div className="flex flex-wrap gap-2">
        <input
          className={auiInputClass('h-8 min-w-0 flex-auto md:w-auto')}
          aria-label="New branch name"
          value={branch}
          placeholder="feature/my-fix"
          onChange={e => setBranch(e.target.value)}
        />
        <Button.Primary
          disabled={!branch.trim()}
          onClick={() => change('create-branch', () => api.checkout(root, branch.trim(), true))}
        >
          Create and switch
        </Button.Primary>
        <Button.Secondary
          disabled={!branch.trim()}
          onClick={() => change('worktree', () => api.worktree(root, branch.trim()))}
        >
          Create in new worktree
        </Button.Secondary>
      </div>
      <div className="grid min-h-0 gap-4 md:grid-cols-2">
        <section className="min-w-0">
          <h3 className="mb-1 font-medium">Local branches</h3>
          <SelectableList
            items={project.branches}
            selectedKey={project.branch}
            getKey={name => name}
            aria-label="Local branches"
            renderOption={name => (
              <span className="truncate font-mono text-xs" title={name}>
                {name}
              </span>
            )}
            onSelect={checkout}
            noDataPlaceholder="No local branches."
          />
        </section>
        <section className="min-w-0">
          <h3 className="mb-1 font-medium">Worktrees</h3>
          <SelectableList
            items={project.worktrees}
            selectedKey={root}
            getKey={path => path}
            aria-label="Worktrees"
            renderOption={path => <span className="break-all font-mono text-xs">{path}</span>}
            onSelect={path => path !== root && change('switch-worktree', () => api.switchProject(path))}
            noDataPlaceholder="No worktrees."
          />
        </section>
      </div>
    </>
  );
}
