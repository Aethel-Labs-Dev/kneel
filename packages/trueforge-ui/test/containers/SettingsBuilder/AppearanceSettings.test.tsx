// @vitest-environment jsdom
import { fireEvent, render, screen, within } from '@testing-library/react';
import { afterEach, describe, expect, it } from 'vitest';

import AppearanceSettings from '@/containers/SettingsBuilder/AppearanceSettings.js';
import { ThemeProvider } from '@/theme/ThemeProvider.js';
import { DEFAULT_TYPEFACE_ID, TYPEFACE_OPTIONS } from '@/theme/typefaces.js';

describe('AppearanceSettings', () => {
  afterEach(() => {
    localStorage.removeItem('aui-typeface');
    localStorage.removeItem('aui-theme-preference');
    for (const option of TYPEFACE_OPTIONS) {
      document.getElementById(`trueforge-ui-typeface-${option.id}`)?.remove();
    }
  });

  it('switches between System, Light, and Dark theme preferences', () => {
    const { container } = render(
      <ThemeProvider theme={{ preset: 'trueforge' }}>
        <AppearanceSettings />
      </ThemeProvider>,
    );

    const group = screen.getByRole('group', { name: 'Theme' });
    const systemButton = within(group).getByRole('button', { name: 'System' });
    const lightButton = within(group).getByRole('button', { name: 'Light' });
    const darkButton = within(group).getByRole('button', { name: 'Dark' });

    expect(systemButton).toHaveAttribute('aria-pressed', 'true');

    fireEvent.click(darkButton);
    expect(darkButton).toHaveAttribute('aria-pressed', 'true');
    expect(localStorage.getItem('aui-theme-preference')).toBe('dark');
    expect(container.querySelector('.aui-theme-root')).toHaveAttribute('data-theme', 'dark');

    fireEvent.click(lightButton);
    expect(lightButton).toHaveAttribute('aria-pressed', 'true');
    expect(localStorage.getItem('aui-theme-preference')).toBe('light');
    expect(container.querySelector('.aui-theme-root')).toHaveAttribute('data-theme', 'light');

    fireEvent.click(systemButton);
    expect(systemButton).toHaveAttribute('aria-pressed', 'true');
    expect(localStorage.getItem('aui-theme-preference')).toBe('system');
  });

  it('opens an alphabetical typeface dropdown, marks the default, and supports reset', () => {
    const { container } = render(
      <ThemeProvider theme={{ preset: 'trueforge', mode: 'light' }}>
        <AppearanceSettings />
      </ThemeProvider>,
    );

    expect(screen.getByRole('heading', { name: 'Appearance' })).toBeInTheDocument();
    expect(screen.getByRole('heading', { name: 'Visual style' })).toBeInTheDocument();
    expect(DEFAULT_TYPEFACE_ID).toBe('ibm-plex-sans');

    const trigger = screen.getByRole('button', { name: 'Typeface' });
    expect(trigger).toHaveTextContent('IBM Plex Sans (Default)');
    expect(screen.queryByRole('button', { name: 'Reset typeface to default' })).not.toBeInTheDocument();

    fireEvent.click(trigger);
    const menu = screen.getByRole('menu');
    const optionLabels = within(menu)
      .getAllByRole('menuitem')
      .map(option => option.getAttribute('aria-label') ?? '');
    expect(optionLabels).toEqual(
      [...optionLabels].sort((a, b) => a.localeCompare(b, undefined, { sensitivity: 'base' })),
    );
    expect(within(menu).getByRole('menuitem', { name: 'IBM Plex Sans (Default)' })).toHaveAttribute(
      'aria-selected',
      'true',
    );

    fireEvent.click(within(menu).getByRole('menuitem', { name: 'Inter' }));
    expect(trigger).toHaveTextContent('Inter');
    expect(localStorage.getItem('aui-typeface')).toBe('inter');
    expect(container.querySelector('.aui-theme-root')).toHaveAttribute('data-typeface', 'inter');

    const reset = screen.getByRole('button', { name: 'Reset typeface to default' });
    fireEvent.click(reset);
    expect(localStorage.getItem('aui-typeface')).toBeNull();
    expect(container.querySelector('.aui-theme-root')).not.toHaveAttribute('data-typeface');
    expect(trigger).toHaveTextContent('IBM Plex Sans (Default)');
    expect(screen.queryByRole('button', { name: 'Reset typeface to default' })).not.toBeInTheDocument();
  });
});
