import type { KneelProjects, ProjectState } from '@/containers/ProjectWorkspace/bridge.js';
import { vi } from 'vitest';
export function bridge() {
  const project = {
    root: '/repo',
    name: 'repo',
    branch: 'main',
    branches: ['main', 'develop'],
    worktrees: ['/repo', '/test'],
  };
  let state: ProjectState = { active: null, recent: ['/repo'] };
  const open = () => {
    state = { ...state, active: project };
    return Promise.resolve(state);
  };
  return {
    state: () => Promise.resolve(state),
    open: vi.fn(open),
    switchProject: vi.fn(open),
    clone: vi.fn(open),
    closeProject: vi.fn(() => {
      state = { ...state, active: null };
      return Promise.resolve(state);
    }),
    list: vi.fn((_root: string, dir?: string) =>
      Promise.resolve(
        dir
          ? [{ path: 'src/lib.ts', name: 'lib.ts', directory: false }]
          : [{ path: 'src', name: 'src', directory: true }],
      ),
    ),
    read: vi.fn(() => Promise.resolve('first line\nexport const x = 1;')),
    search: vi.fn(() => Promise.resolve([{ path: 'src/lib.ts', line: 2, preview: 'export const x', score: 2 }])),
    memoryList: vi.fn(() => Promise.resolve([])),
    memorySave: vi.fn<KneelProjects['memorySave']>((_root, note) => Promise.resolve([{ id: 'a', ...note }])),
    memoryRemove: vi.fn(() => Promise.resolve([])),
    checkout: vi.fn(open),
    worktree: vi.fn(open),
    stop: vi.fn(() => Promise.resolve()),
    run: vi.fn<KneelProjects['run']>(() => Promise.resolve({ exitCode: 1, output: 'one failed' })),
    context: vi.fn(() => Promise.resolve('')),
    edit: vi.fn(() => Promise.resolve()),
  } satisfies KneelProjects;
}
