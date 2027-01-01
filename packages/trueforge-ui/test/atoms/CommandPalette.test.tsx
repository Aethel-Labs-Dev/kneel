import { fireEvent, render, screen } from '@testing-library/react';
import { describe, expect, it, vi } from 'vitest';

import { CommandPalette, fuzzyMatchCommand, type CommandPaletteItem } from '@/atoms/primitives/CommandPalette.js';
import { CommandPaletteProvider } from '@/containers/CommandPaletteContainer.js';
import { ThemeProvider, useTheme } from '@/theme/ThemeProvider.js';
import { RuntimeHarness } from '../containers/RuntimeHarness.js';

describe('fuzzyMatchCommand', () => {
  it('ranks contiguous matches above spread subsequence matches and rejects misses', () => {
    const exact = fuzzyMatchCommand('Appearance Settings', 'appear');
    const subseq = fuzzyMatchCommand('All Sessions', 'asn');
    const miss = fuzzyMatchCommand('New Session', 'xyz');
    expect(exact).not.toBeNull();
    expect(subseq).not.toBeNull();
    expect(miss).toBeNull();
    expect(exact!.score).toBeLessThan(subseq!.score);
  });
});

describe('CommandPalette', () => {
  it('opens with Cmd/Ctrl+K, filters by query, navigates by keyboard, and runs selection', () => {
    const onFirst = vi.fn();
    const onSecond = vi.fn();
    const items: CommandPaletteItem[] = [
      {
        id: 'first',
        group: 'Workspace',
        title: 'New Session',
        subtitle: 'Start fresh',
        onSelect: onFirst,
      },
      {
        id: 'second',
        group: 'Settings',
        title: 'Appearance Settings',
        subtitle: 'Dark or light mode',
        preview: { description: 'Switch Obsidian or Paper mode.', details: [['Shortcut', 'D']] },
        onSelect: onSecond,
      },
    ];

    render(<CommandPalette items={items} />);
    expect(screen.queryByRole('dialog', { name: 'Command palette' })).toBeNull();

    fireEvent.keyDown(window, { key: 'k', ctrlKey: true });
    const dialog = screen.getByRole('dialog', { name: 'Command palette' });
    expect(screen.getByRole('combobox', { name: 'Search commands' })).toBeInTheDocument();

    fireEvent.keyDown(dialog, { key: 'ArrowDown' });
    fireEvent.keyDown(dialog, { key: 'Enter' });
    expect(onSecond).toHaveBeenCalledOnce();
    expect(screen.queryByRole('dialog', { name: 'Command palette' })).toBeNull();

    fireEvent.click(screen.getByRole('button', { name: 'Open command palette' }));
    expect(screen.getByRole('dialog', { name: 'Command palette' })).toBeInTheDocument();
    fireEvent.change(screen.getByRole('combobox', { name: 'Search commands' }), { target: { value: 'newsess' } });
    expect(screen.queryByText(/Appearance Settings/)).toBeNull();
    fireEvent.keyDown(screen.getByRole('dialog', { name: 'Command palette' }), { key: 'Enter' });
    expect(onFirst).toHaveBeenCalledOnce();
  });

  it('closes cleanly on Escape', () => {
    render(<CommandPalette items={[{ id: 'a', group: 'Nav', title: 'Home' }]} defaultOpen />);
    const dialog = screen.getByRole('dialog', { name: 'Command palette' });
    fireEvent.keyDown(dialog, { key: 'Escape' });
    expect(screen.queryByRole('dialog', { name: 'Command palette' })).toBeNull();
  });
});

function ThemeProbe() {
  const { preference } = useTheme();
  return <span data-testid="theme-pref">{preference}</span>;
}

describe('CommandPaletteProvider', () => {
  it('connects workspace appearance and session items on Cmd+K', () => {
    render(
      <ThemeProvider>
        <RuntimeHarness messages={[]}>
          <CommandPaletteProvider>
            <ThemeProbe />
          </CommandPaletteProvider>
        </RuntimeHarness>
      </ThemeProvider>,
    );

    fireEvent.keyDown(window, { key: 'k', metaKey: true });
    const input = screen.getByRole('combobox', { name: 'Search commands' });
    fireEvent.change(input, { target: { value: 'Dark theme' } });
    fireEvent.keyDown(screen.getByRole('dialog', { name: 'Command palette' }), { key: 'Enter' });
    expect(screen.getByTestId('theme-pref')).toHaveTextContent('dark');
  });
});
