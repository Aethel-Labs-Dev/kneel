import type { CommandResult } from '@/containers/ProjectWorkspace/bridge.js';
import { ProjectButton, ProjectWorkspace } from '@/containers/ProjectWorkspace/index.js';
import { fireEvent, render, screen, waitFor } from '@testing-library/react';
import { afterEach, beforeAll, describe, expect, it } from 'vitest';
import { bridge } from './fixture.js';

beforeAll(() => {
  HTMLDialogElement.prototype.showModal = function showModal() {
    this.setAttribute('open', '');
  };
  HTMLDialogElement.prototype.close = function close() {
    this.removeAttribute('open');
    this.dispatchEvent(new Event('close'));
  };
});
afterEach(() => {
  delete window.kneelProjects;
});

function mount() {
  render(
    <ProjectWorkspace>
      <ProjectButton className="" />
    </ProjectWorkspace>,
  );
}
async function clickButton(name: string | RegExp) {
  const button = await screen.findByRole('button', { name });
  await waitFor(() => expect(button).toBeEnabled());
  fireEvent.click(button);
}
async function setup() {
  const api = bridge();
  window.kneelProjects = api;
  mount();
  await clickButton('Open project');
  return api;
}
async function openFolder() {
  const api = await setup();
  await clickButton('Open folder');
  await screen.findByText('src');
  return api;
}

describe('Project workspace', () => {
  it('leaves browser hosts unchanged without the desktop bridge', () => {
    mount();
    expect(screen.queryByRole('button')).not.toBeInTheDocument();
    expect(document.querySelector('dialog')).toBeNull();
  });
  it('opens a trusted folder, navigates directories and highlights indexed matches', async () => {
    const api = await openFolder();
    await clickButton('src');
    await clickButton('lib.ts');
    expect(await screen.findByLabelText('File contents')).toHaveTextContent('export const x');
    expect(api.read).toHaveBeenCalledWith('/repo', 'src/lib.ts');
    fireEvent.change(screen.getByLabelText('Search project'), { target: { value: 'export' } });
    await clickButton('Search');
    await clickButton(/src\/lib.ts:2/);
    await waitFor(() => expect(document.querySelector('mark')).toHaveTextContent('export const x'));
    expect(api.search).toHaveBeenCalledWith('/repo', 'export');
  });
  it('clones, closes and reopens a recent project', async () => {
    const api = await setup();
    const url = 'https://github.com/example/repo';
    fireEvent.change(screen.getByLabelText('GitHub repository URL'), { target: { value: url } });
    await clickButton('Clone');
    await clickButton('Projects');
    expect(api.clone).toHaveBeenCalledWith(url);
    await clickButton('Close project');
    await waitFor(() => expect(screen.queryByRole('navigation', { name: 'Project tools' })).toBeNull());
    const recent = screen.getByRole('option', { name: '/repo' });
    await waitFor(() => expect(recent).toBeEnabled());
    fireEvent.click(recent);
    await screen.findByText('src');
    expect(api.switchProject).toHaveBeenCalledWith('/repo');
  });
  it('retains a pending folder selection when the dialog is closed and reopened', async () => {
    const api = await setup();
    const open = api.open.getMockImplementation();
    if (!open) throw new Error('Expected a folder picker');
    let finish: (() => void) | undefined;
    api.open.mockImplementationOnce(
      () =>
        new Promise(resolve => {
          finish = () => resolve(open());
        }),
    );
    await clickButton('Open folder');
    await clickButton('Close');
    await clickButton('Open project');
    expect(screen.getByRole('button', { name: 'Open folder' })).toBeDisabled();
    finish?.();
    await screen.findByText('src');
    expect(api.open).toHaveBeenCalledTimes(1);
  });
  it('does not enter files after a cancelled folder selection', async () => {
    const api = await setup();
    api.open.mockResolvedValueOnce(await api.state());
    await clickButton('Open folder');
    await waitFor(() => expect(screen.getByRole('button', { name: 'Open folder' })).toBeEnabled());
    expect(api.list).not.toHaveBeenCalled();
    expect(screen.queryByRole('navigation', { name: 'Project tools' })).toBeNull();
  });
  it('uses scoped branch and worktree actions and exposes errors', async () => {
    const api = await openFolder();
    api.checkout.mockRejectedValueOnce(new Error('Dirty working tree'));
    await clickButton('Git');
    fireEvent.click(screen.getByRole('option', { name: 'develop' }));
    expect(await screen.findByRole('alert')).toHaveTextContent('Dirty working tree');
    expect(api.checkout).toHaveBeenCalledWith('/repo', 'develop', false);
    fireEvent.change(screen.getByLabelText('New branch name'), { target: { value: 'new-fix' } });
    await clickButton('Create in new worktree');
    await waitFor(() => expect(api.worktree).toHaveBeenCalledWith('/repo', 'new-fix'));
  });
  it('keeps the command stoppable and disables Git changes until it finishes', async () => {
    const api = await openFolder();
    let complete: ((result: CommandResult) => void) | undefined;
    api.run.mockImplementationOnce(
      () =>
        new Promise(resolve => {
          complete = resolve;
        }),
    );
    await clickButton('Terminal');
    fireEvent.change(screen.getByLabelText('Shell command'), { target: { value: 'npm test' } });
    await clickButton('Run');
    expect(api.run).toHaveBeenCalledWith('/repo', 'npm test');
    await clickButton('Git');
    expect(screen.getByRole('option', { name: 'develop' })).toBeDisabled();
    await clickButton(/Terminal/);
    await clickButton('Close');
    const snapshot = await api.state();
    if (!snapshot.active) throw new Error('Expected the test project to be open');
    snapshot.active.branch = 'develop';
    await clickButton('Project · repo');
    await screen.findByText('develop');
    await clickButton('Stop');
    expect(api.stop).toHaveBeenCalledWith('/repo');
    complete?.({ exitCode: 130, output: 'Stopped' });
    expect(await screen.findByText('Stopped')).toBeInTheDocument();
    expect(screen.getByText('Exit code 130')).toBeInTheDocument();
  });
  it('saves and removes only explicitly validated project guidance', async () => {
    const api = await openFolder();
    await clickButton('Memory');
    await screen.findByText('No saved guidance yet.');
    fireEvent.change(screen.getByLabelText('Note type'), { target: { value: 'correction' } });
    fireEvent.change(screen.getByLabelText('Project note'), { target: { value: '  Use pnpm  ' } });
    expect(api.memorySave).not.toHaveBeenCalled();
    await clickButton('Save verified note');
    await screen.findByText('Use pnpm');
    expect(api.memorySave).toHaveBeenCalledWith('/repo', { kind: 'correction', text: 'Use pnpm' });
    await clickButton('Remove');
    await screen.findByText('No saved guidance yet.');
    expect(api.memoryRemove).toHaveBeenCalledWith('/repo', 'a');
  });
});
