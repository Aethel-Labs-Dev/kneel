export type Project = { root: string; name: string; branch: string; branches: string[]; worktrees: string[] };
export type ProjectState = { active: Project | null; recent: string[] };
export type ProjectEntry = { path: string; name: string; directory: boolean };
export type ProjectHit = { path: string; line: number; preview: string; score: number };
export type ProjectNote = { id: string; kind: 'decision' | 'convention' | 'correction'; text: string };
export type CommandResult = { exitCode: number; output: string };

export interface KneelProjects {
  state(): Promise<ProjectState>;
  open(): Promise<ProjectState>;
  clone(url: string): Promise<ProjectState>;
  switchProject(root: string): Promise<ProjectState>;
  closeProject(): Promise<ProjectState>;
  checkout(root: string, branch: string, create: boolean): Promise<ProjectState>;
  worktree(root: string, newBranch: string): Promise<ProjectState>;
  list(root: string, dir?: string): Promise<ProjectEntry[]>;
  read(root: string, path: string): Promise<string>;
  run(root: string, command: string): Promise<CommandResult>;
  stop(root: string): Promise<void>;
  edit(root: string, path: string, before: string | null, after: string): Promise<void>;
  context(root: string, query: string): Promise<string>;
  search(root: string, query: string): Promise<ProjectHit[]>;
  memoryList(root: string): Promise<ProjectNote[]>;
  memorySave(root: string, note: Omit<ProjectNote, 'id'>): Promise<ProjectNote[]>;
  memoryRemove(root: string, id: string): Promise<ProjectNote[]>;
}

declare global {
  interface Window {
    kneelProjects?: KneelProjects;
  }
}

export function getKneelProjects() {
  return typeof window === 'undefined' ? undefined : window.kneelProjects;
}

export const projectChanged = 'kneel-project-changed';
