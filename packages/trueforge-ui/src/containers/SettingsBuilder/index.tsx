'use client';

import { lazy, Suspense, useCallback, useEffect, useMemo, type ReactNode } from 'react';

import { useTrackAnalytics } from '@/analytics/AnalyticsProvider.js';
import { AnalyticsEvents } from '@/analytics/events.js';

import { useDraftCatalog } from '@/atoms/draft/DraftCatalogProvider.js';
import { auiButtonClass, shellSelectedClassName } from '@/atoms/lib/buttonClasses.js';
import { cn } from '@/atoms/lib/cn.js';
import { useCompactLayout } from '@/atoms/lib/CompactLayoutContext.js';
import { isMobileNavDrawerOpen } from '@/atoms/lib/isMobileNavDrawerOpen.js';
import { useIsMobile } from '@/atoms/lib/useIsMobile.js';
import { PageHeader } from '@/atoms/PageHeader.js';
import { Spinner } from '@/atoms/primitives/Spinner.js';
import { Icon } from '@/icons/Icon.js';
import { isEnvironmentsChromeEnabled, isSettingsSectionEnabled } from '@/server/serverChrome.js';
import {
  useOptionalCatalogServer,
  useOptionalConfigurationServer,
  useOptionalRefreshServerCapabilities,
  useOptionalSandboxEnvironmentServer,
  useServerCapabilities,
} from '@/server/ServerContext.js';
import { useShellMode, type SettingsSection } from '@/server/ShellModeContext.js';
import type { SettingsCapability } from '@/server/types.js';

// Section modules (and their list/catalog APIs) load only when that tab mounts.
const AppearanceSettings = lazy(() => import('./AppearanceSettings.js'));
const ModelSettings = lazy(() => import('./ModelSettings.js'));
const ConnectorSettings = lazy(() => import('./ConnectorSettings.js'));
const SkillSettings = lazy(() => import('./SkillSettings.js'));
const SandboxSettings = lazy(() => import('./SandboxSettings.js'));
const WebSearchSettings = lazy(() => import('./WebSearchSettings.js'));
const MemorySettings = lazy(() => import('./MemorySettings.js'));
const EnvironmentsPage = lazy(() =>
  import('../../atoms/environments/EnvironmentsPage.js').then(m => ({ default: m.EnvironmentsPage })),
);

type SettingsGroup = 'Workspace' | 'Execution & Safety' | 'Behavior & UI';

type SettingsSectionItem = {
  id: SettingsSection;
  label: string;
  group: SettingsGroup;
  icon: 'type' | 'cpu' | 'plug' | 'lightbulb' | 'cube' | 'monitor' | 'search' | 'brain';
  /** Client-only / non-settings-capability sections omit a capability and stay visible when mounted. */
  capability?: keyof SettingsCapability | undefined;
};

const SETTINGS_GROUPS: readonly SettingsGroup[] = ['Workspace', 'Execution & Safety', 'Behavior & UI'];

function SettingsSectionFallback() {
  return (
    <div className="flex flex-1 items-center justify-center py-8" role="status" aria-live="polite" aria-busy="true">
      <Spinner size={20} className="text-text-secondary" />
      <span className="sr-only">Loading</span>
    </div>
  );
}

const TruefoundrySettingsBuilder = ({ headerStart }: { headerStart?: ReactNode } = {}) => {
  const { settingsOpen, settingsSection: section, setSettingsOpen } = useShellMode();
  const catalog = useOptionalCatalogServer();
  const configuration = useOptionalConfigurationServer();
  const sandboxEnvironmentServer = useOptionalSandboxEnvironmentServer();
  const capabilities = useServerCapabilities();
  const settings = capabilities?.settings;
  // The Models tab also hosts the tenant Auto switch, which the catalog capability does not gate.
  const hasAutoModelRouting = capabilities != null && capabilities.autoModelRouting.status !== 'not_supported';
  const refreshServerCapabilities = useOptionalRefreshServerCapabilities();
  const track = useTrackAnalytics();
  const { refresh: refreshDraftCatalog } = useDraftCatalog();
  // dock/widget panels are ~mobile width even on a wide viewport — keep Settings stacked.
  // SidebarLayout mobile is not under CompactLayoutProvider, so treat it the same.
  const compactLayout = useCompactLayout();
  const isMobile = useIsMobile();
  const compact = compactLayout || isMobile;
  const hasSkills = catalog?.skillCatalog != null;
  const hasSandbox = catalog?.sandboxCatalog != null;
  const hasEnvironments = isEnvironmentsChromeEnabled({
    sandboxEnvironments: sandboxEnvironmentServer,
    capabilities,
  });
  // The tab also hosts the tenant switch, so a catalog with no web-search provider
  // list still shows it whenever the host wires the configuration port.
  const hasWebSearch = catalog?.webSearchCatalog != null || configuration != null;
  const hasMemory = catalog?.memoryCatalog != null || configuration != null;

  const closeSettings = useCallback(() => {
    track(AnalyticsEvents.Settings.CLOSED, { section });
    setSettingsOpen(false);
  }, [section, setSettingsOpen, track]);

  // Refresh catalogs whenever settings are closed or navigated away from.
  useEffect(() => {
    if (!settingsOpen) return;
    return () => {
      refreshDraftCatalog();
      refreshServerCapabilities?.();
    };
  }, [settingsOpen, refreshDraftCatalog, refreshServerCapabilities]);

  useEffect(() => {
    if (!settingsOpen) return;
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.key !== 'Escape') return;
      // Let the mobile nav drawer consume Escape when it is open on top.
      if (isMobileNavDrawerOpen()) return;
      event.stopImmediatePropagation();
      closeSettings();
    };
    // Capture so layout Escape handlers (sessions drawer / widget) do not also fire.
    window.addEventListener('keydown', onKeyDown, true);
    return () => window.removeEventListener('keydown', onKeyDown, true);
  }, [closeSettings, settingsOpen]);

  const sections = useMemo<SettingsSectionItem[]>(() => {
    // Models opens for provider management, or for the Auto switch when the caller may change it.
    const modelsOpen =
      isSettingsSectionEnabled({ settings, section: 'modelProviders' }) ||
      (hasAutoModelRouting && isSettingsSectionEnabled({ settings, section: 'autoModelRouting' }));
    const mounted: SettingsSectionItem[] = [
      { id: 'connectors', label: 'Connectors', group: 'Workspace', icon: 'plug', capability: 'mcpServers' },
    ];
    if (modelsOpen) {
      mounted.unshift({ id: 'models', label: 'Models', group: 'Workspace', icon: 'cpu' });
    }
    if (hasSkills) {
      mounted.push({ id: 'skills', label: 'Skills', group: 'Workspace', icon: 'lightbulb', capability: 'skills' });
    }
    if (hasSandbox) {
      mounted.push({
        id: 'sandbox',
        label: 'Sandbox providers',
        group: 'Execution & Safety',
        icon: 'cube',
        capability: 'sandboxProviders',
      });
    }
    if (hasEnvironments) {
      mounted.push({ id: 'environments', label: 'Environments', group: 'Execution & Safety', icon: 'monitor' });
    }
    if (hasWebSearch) {
      mounted.push({
        id: 'web-search',
        label: 'Web search',
        group: 'Workspace',
        icon: 'search',
        capability: 'webSearch',
      });
    }
    if (hasMemory) {
      mounted.push({
        id: 'memory',
        label: 'Memory',
        group: 'Behavior & UI',
        icon: 'brain',
        capability: 'memoryProviders',
      });
    }
    // Appearance is local chrome (theme mode + typeface) — always available when Settings is open.
    mounted.push({ id: 'appearance', label: 'Appearance', group: 'Behavior & UI', icon: 'type' });
    return mounted.filter(
      item => item.capability == null || isSettingsSectionEnabled({ settings, section: item.capability }),
    );
  }, [hasAutoModelRouting, hasSkills, hasSandbox, hasEnvironments, hasWebSearch, hasMemory, settings]);

  const groupedSections = useMemo(
    () =>
      SETTINGS_GROUPS.map(group => ({
        group,
        items: sections.filter(item => item.group === group),
      })).filter(entry => entry.items.length > 0),
    [sections],
  );

  // A section the caller may not open (or the host never mounted) hands over to the first it may.
  const activeSection = sections.find(item => item.id === section);
  useEffect(() => {
    const fallback = sections[0];
    if (activeSection !== undefined || fallback === undefined) return;
    setSettingsOpen(settingsOpen, fallback.id);
  }, [activeSection, sections, settingsOpen, setSettingsOpen]);

  if (!settingsOpen || !catalog) return null;

  return (
    <div className="flex h-full min-h-0 w-full min-w-0 flex-col overflow-x-hidden bg-card-bg">
      <PageHeader
        title="Settings"
        start={
          headerStart ?? (
            <button
              type="button"
              aria-label="Back"
              title="Back"
              className={auiButtonClass({ variant: 'ghost', size: 'icon' })}
              onClick={closeSettings}
            >
              <Icon name="arrow-left" />
            </button>
          )
        }
      />

      <div className={cn('flex min-h-0 min-w-0 flex-1 flex-col', !compact && 'md:flex-row')}>
        <nav
          aria-label="Settings sections"
          className={cn(
            'flex w-full min-w-0 border-b border-border bg-card-bg p-2',
            compact
              ? 'flex-wrap gap-1.5'
              : 'flex-col gap-4 md:w-56 md:shrink-0 md:overflow-y-auto md:border-b-0 md:border-r md:p-3',
          )}
        >
          {compact
            ? sections.map(item => (
                <button
                  key={item.id}
                  type="button"
                  aria-current={section === item.id ? 'page' : undefined}
                  className={cn(
                    'flex min-h-8 cursor-pointer items-center gap-1.5 rounded-md px-2.5 py-1 text-xs font-medium transition-colors',
                    'focus-visible:outline-none focus-visible:ring-1 focus-visible:ring-focus-ring',
                    section === item.id
                      ? shellSelectedClassName
                      : 'text-text-secondary hover:bg-ghost-button-hover/60 hover:text-text-primary',
                  )}
                  onClick={() => {
                    track(AnalyticsEvents.Settings.SECTION_CHANGED, { section: item.id });
                    setSettingsOpen(true, item.id);
                  }}
                >
                  <Icon name={item.icon} className="h-3.5 w-3.5 shrink-0" />
                  <span>{item.label}</span>
                </button>
              ))
            : groupedSections.map(({ group, items }) => (
                <div key={group} className="flex flex-col gap-1">
                  <p className="px-2 pb-0.5 text-[0.6875rem] font-semibold uppercase tracking-wider text-text-secondary">
                    {group}
                  </p>
                  {items.map(item => (
                    <button
                      key={item.id}
                      type="button"
                      aria-current={section === item.id ? 'page' : undefined}
                      className={cn(
                        'flex min-h-9 shrink-0 cursor-pointer items-center gap-2 rounded-md px-2.5 text-sm font-medium transition-colors',
                        'focus-visible:outline-none focus-visible:ring-1 focus-visible:ring-focus-ring',
                        section === item.id
                          ? // Same fill + gradient stroke as an active chat-history row.
                            shellSelectedClassName
                          : 'text-text-secondary hover:bg-ghost-button-hover/60 hover:text-text-primary',
                      )}
                      onClick={() => {
                        track(AnalyticsEvents.Settings.SECTION_CHANGED, { section: item.id });
                        setSettingsOpen(true, item.id);
                      }}
                    >
                      <Icon name={item.icon} className="h-4 w-4 shrink-0" />
                      <span className="truncate">{item.label}</span>
                    </button>
                  ))}
                </div>
              ))}
        </nav>

        <section
          className={cn(
            'flex min-h-0 min-w-0 flex-1 flex-col overflow-x-hidden bg-card-bg',
            activeSection?.id === 'environments' ? 'h-full overflow-y-hidden p-0' : 'overflow-y-auto px-4 py-4 sm:px-6',
          )}
        >
          <div
            className={cn(
              'mx-auto flex w-full min-w-0 flex-col',
              activeSection?.id === 'environments' ? 'h-full min-h-0 max-w-none' : 'min-h-0 max-w-210',
            )}
          >
            <Suspense fallback={<SettingsSectionFallback />}>
              {activeSection?.id === 'models' ? <ModelSettings /> : null}
              {activeSection?.id === 'connectors' ? <ConnectorSettings /> : null}
              {activeSection?.id === 'skills' ? <SkillSettings /> : null}
              {activeSection?.id === 'sandbox' ? <SandboxSettings /> : null}
              {activeSection?.id === 'environments' ? <EnvironmentsPage embedded /> : null}
              {activeSection?.id === 'web-search' ? <WebSearchSettings /> : null}
              {activeSection?.id === 'memory' ? <MemorySettings /> : null}
              {activeSection?.id === 'appearance' ? <AppearanceSettings /> : null}
            </Suspense>
          </div>
        </section>
      </div>
    </div>
  );
};

export default TruefoundrySettingsBuilder;
