import { ComposerBusyProvider } from '@/hooks/useComposerBusyState.js';
import { ProjectEngineering } from '@/kneelEngineering/ProjectEngineering.js';
import {
  MAX_ACTION_BATCH,
  armRequest,
  clipEvidence,
  parseAction,
  parseActions,
  performAction,
  performActions,
  prepareContext,
  projectTranscript,
  replacement,
  taskPrompt,
} from '@/kneelEngineering/workflow.js';
import { fireEvent, render, screen, waitFor } from '@testing-library/react';
import { afterEach, expect, it, vi } from 'vitest';
import { bridge } from '../containers/ProjectWorkspace/fixture.js';
import { RuntimeHarness } from '../containers/RuntimeHarness.js';

afterEach(() => {
  delete window.kneelProjects;
});
const edit = { action: 'edit', path: 'lib.ts', before: 'x = 1', after: 'x = 2', verify: 'pnpm test' } as const;
function block(action: unknown) {
  return '```kneel-action\n' + JSON.stringify(action) + '\n```';
}

it('rejects incomplete, duplicate, oversized and unexpected actions', () => {
  expect(parseAction(block(edit))).toEqual(edit);
  for (const text of [
    block(edit) + '\n' + block(edit),
    block({ action: 'read', path: 'a', command: 'x' }),
    block({ action: 'run', command: ' ' }),
    block({ action: 'shell' }),
    block(edit).slice(0, -1),
    'x'.repeat(150001),
  ])
    expect(parseAction(text)).toBeNull();
});
it('matches exact original text once and uses literal replacements', () => {
  for (const original of ['no match', 'x = 1 x = 1'])
    expect(() => replacement({ original, action: edit })).toThrow('exactly once');
  expect(replacement({ original: 'x = 1', action: { ...edit, after: '$&' } })).toBe('$&');
});
it('combines project notes, context and available checks without executing scripts', async () => {
  const api = bridge();
  api.context.mockResolvedValue('Use the shared parser');
  api.list.mockResolvedValue(['package.json', 'pnpm-lock.yaml'].map(name => ({ name, path: name, directory: false })));
  api.read.mockResolvedValue('{"scripts":{"test":"danger","typecheck":"tsc"}}');
  const context = await prepareContext({ bridge: api, root: '/repo', task: 'repair' });
  expect(context).toContain('pnpm run test, pnpm run typecheck');
  expect(context).toContain('Use the shared parser');
  expect(api.run).not.toHaveBeenCalled();
  expect(projectTranscript(taskPrompt({ id: crypto.randomUUID(), task: 'repair', context }))?.task).toBe('repair');
});
it('reports a failed test separately from a successful edit and never checks rejected edits', async () => {
  const api = bridge();
  const request = { bridge: api, root: '/repo', action: edit };
  expect(await performAction(request)).toContain('Verification exit code 1');
  expect(api.edit).toHaveBeenCalledWith(
    '/repo',
    'lib.ts',
    'first line\nexport const x = 1;',
    'first line\nexport const x = 2;',
  );
  api.run.mockRejectedValueOnce(new Error('declined'));
  expect(await performAction(request)).toContain('Do not repeat');
  api.edit.mockRejectedValueOnce(new Error('changed'));
  await expect(performAction(request)).rejects.toThrow('changed');
  expect(api.run).toHaveBeenCalledTimes(2);
  expect(clipEvidence('a'.repeat(19000) + 'last')).toMatch(/omitted[\s\S]*last$/);
});

async function mount(root = '/repo', proposal: unknown = edit, searches = 0) {
  const api = bridge();
  await api.open();
  window.kneelProjects = api;
  const onNew = vi.fn(() => Promise.resolve());
  const id = armRequest(JSON.stringify([root, 'main']), searches);
  const content = taskPrompt({ id, task: 'fix', context: 'source' });
  const view = render(
    <RuntimeHarness
      messages={[
        { role: 'user', content },
        { role: 'assistant', content: block(proposal), status: { type: 'complete', reason: 'stop' } },
      ]}
      onNew={onNew}
    >
      <ComposerBusyProvider>
        <ProjectEngineering canStart={false} busy={false} />
      </ComposerBusyProvider>
    </RuntimeHarness>,
  );
  await screen.findByLabelText('Project coding');
  return { api, onNew, view };
}
it('keeps proposed changes local until review, then allows redaction before continuing', async () => {
  const { api, onNew } = await mount();
  expect(api.edit).not.toHaveBeenCalled();
  fireEvent.click(await screen.findByText('Review edit'));
  const evidence = await screen.findByLabelText('Project evidence');
  expect(api.edit).toHaveBeenCalledOnce();
  expect(onNew).not.toHaveBeenCalled();
  fireEvent.change(evidence, { target: { value: 'redacted result' } });
  fireEvent.click(screen.getByText('Share result and continue'));
  await waitFor(() => expect(onNew).toHaveBeenCalledOnce());
  expect(JSON.stringify(onNew.mock.calls)).toContain('redacted result');
  expect(JSON.stringify(onNew.mock.calls)).not.toContain('one failed');
});
it('never offers an action from a different project', async () => {
  const { api } = await mount('/other');
  expect(screen.queryByText('Review edit')).toBeNull();
  expect(api.edit).not.toHaveBeenCalled();
});
it('discards a rejected action without executing it', async () => {
  const { api } = await mount();
  fireEvent.click(await screen.findByText('Reject'));
  expect(screen.queryByText('Review edit')).toBeNull();
  expect(api.edit).not.toHaveBeenCalled();
});
it('only follows indexed searches when opted in and never follows a write automatically', async () => {
  const { api, onNew, view } = await mount('/repo', { action: 'search', query: 'sum' }, 2);
  await waitFor(() => expect(onNew).toHaveBeenCalledOnce());
  expect(api.search).toHaveBeenCalledWith('/repo', 'sum');
  expect(api.edit).not.toHaveBeenCalled();
  expect(JSON.stringify(onNew.mock.calls)).toContain('src/lib.ts');
  view.unmount();
  const manual = await mount('/repo', { action: 'search', query: 'sum' });
  expect(await screen.findByText('Load evidence')).toBeDefined();
  expect(manual.api.search).not.toHaveBeenCalled();
  manual.view.unmount();
  const gated = await mount('/repo', edit, 2);
  expect(await screen.findByText('Review edit')).toBeDefined();
  expect(gated.api.edit).not.toHaveBeenCalled();
});
it('parses and gates batched actions cleanly without auto-running edits', async () => {
  const batch = [{ action: 'read', path: 'lib.ts' }, edit] as const;
  expect(parseAction(block(batch))).toBeNull();
  expect(parseActions(block(batch))).toEqual([...batch]);
  expect(
    parseActions(block(Array.from({ length: MAX_ACTION_BATCH + 1 }, () => ({ action: 'read', path: 'a.ts' })))),
  ).toBeNull();
  expect(parseActions(block([]))).toBeNull();

  const api = bridge();
  const out = await performActions({ bridge: api, root: '/repo', actions: [...batch] });
  expect(out).toContain('[1/2] read lib.ts');
  expect(out).toContain('[2/2] edit lib.ts');
  expect(out).toContain('Verification exit code 1');
  expect(api.edit).toHaveBeenCalledOnce();

  const failingBatch = [
    { action: 'edit', path: 'lib.ts', before: 'x = 1', after: 'x = 2' },
    { action: 'edit', path: 'lib.ts', before: 'missing-substr', after: 'x = 3' },
  ] as const;
  await expect(performActions({ bridge: api, root: '/repo', actions: [...failingBatch] })).rejects.toThrow(
    /\[1\/2\] edit lib\.ts[\s\S]*\[2\/2\] edit lib\.ts failed/,
  );

  const uiBatch = [edit, { ...edit, path: 'other.ts', before: 'x = 1', after: 'x = 3' }] as const;
  const { api: uiApi } = await mount('/repo', uiBatch, 2);
  expect(await screen.findByText('Review edits')).toBeDefined();
  expect(uiApi.edit).not.toHaveBeenCalled();
});
