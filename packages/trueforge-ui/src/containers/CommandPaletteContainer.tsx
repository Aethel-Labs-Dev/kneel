'use client';

import {
  Bot,
  CalendarClock,
  FolderGit2,
  History,
  MessageSquarePlus,
  Monitor,
  Moon,
  Palette,
  Settings,
  SlidersHorizontal,
  Sparkles,
  Sun,
} from 'lucide-react';
import { createContext, useCallback, useContext, useMemo, useState, type ReactNode } from 'react';

import { useAui, useAuiState } from '../assistant-ui.js';
import { CommandPalette, type CommandPaletteItem } from '../atoms/primitives/CommandPalette.js';
import {
  buildStarterAgentSpec,
  resolveStarterDefaultModel,
  STARTER_WORKFLOW_AGENTS,
} from '../atoms/starterWorkflowAgents.js';
import { CATALOG_STALE_TIME_MS, useServerQueryClient } from '../server/queryClient.js';
import { queryKeys } from '../server/queryKeys.js';
import { isSchedulesChromeEnabled, isSessionsChromeEnabled, isSettingsChromeEnabled } from '../server/serverChrome.js';
import {
  useOptionalAgentSessionsServer,
  useOptionalCatalogServer,
  useOptionalScheduleServer,
  useOptionalServer,
  useServerCapabilities,
} from '../server/ServerContext.js';
import { useOptionalShellMode, type SettingsSection } from '../server/ShellModeContext.js';
import type { ModelSelection } from '../server/types.js';
import { useTheme } from '../theme/ThemeProvider.js';
import { useOptionalProjectWorkspace } from './ProjectWorkspace/index.js';

type CommandPaletteContextValue = {
  open: boolean;
  openPalette: () => void;
};

const CommandPaletteContext = createContext<CommandPaletteContextValue | null>(null);

export function useOptionalCommandPalette() {
  return useContext(CommandPaletteContext);
}

/**
 * Provides workspace-wide Cmd/Ctrl+K quick navigation across sessions,
 * desktop project workspace, settings sections, and appearance modes.
 */
export function CommandPaletteProvider({ children }: { children: ReactNode }) {
  const aui = useAui();
  const threadItems = useAuiState(s => s.threads.threadItems);
  const shell = useOptionalShellMode();
  const server = useOptionalServer();
  const queryClient = useServerQueryClient();
  const catalog = useOptionalCatalogServer();
  const sessions = useOptionalAgentSessionsServer();
  const schedules = useOptionalScheduleServer();
  const capabilities = useServerCapabilities();
  const project = useOptionalProjectWorkspace();
  const { mode, preference, setTheme } = useTheme();
  const [open, setOpen] = useState(false);

  const openPalette = useCallback(() => setOpen(true), []);

  const clearOverlays = useCallback(() => {
    shell?.setSettingsOpen(false);
    shell?.setLibraryOpen(false);
    shell?.setSessionsOpen(false);
    shell?.setSchedulesOpen(false);
    shell?.setEnvironmentsOpen(false);
    shell?.setArtifactsOpen(false);
  }, [shell]);

  const items = useMemo<CommandPaletteItem[]>(() => {
    const out: CommandPaletteItem[] = [];

    if (shell?.isNewChatEnabled !== false) {
      out.push({
        id: 'nav-new-session',
        group: 'Workspace',
        title: 'New Session',
        subtitle: 'Start a fresh conversation',
        icon: <MessageSquarePlus className="size-4" />,
        shortcut: 'N',
        keywords: 'chat draft thread prompt',
        preview: {
          description: 'Opens a clean conversation thread with your default model and agent instructions.',
        },
        onSelect: () => {
          clearOverlays();
          shell?.openDraft();
          void Promise.resolve(aui.threads().switchToNewThread()).catch(() => undefined);
        },
      });
    }

    if (shell?.isComposerEnabled) {
      out.push({
        id: 'nav-new-agent',
        group: 'Workspace',
        title: 'New Agent',
        subtitle: 'Configure custom instructions and tools',
        icon: <Sparkles className="size-4" />,
        keywords: 'builder create agent',
        preview: {
          description: 'Launch the agent builder to customize instructions, MCP tools, and model settings.',
        },
        onSelect: () => {
          clearOverlays();
          shell.openAgentBuilder();
        },
      });
    }

    if (project) {
      out.push({
        id: 'nav-project-workspace',
        group: 'Workspace',
        title: project.label,
        subtitle: 'Browse files, git status, terminal, and project memory',
        icon: <FolderGit2 className="size-4" />,
        keywords: 'repo repository folder files git terminal memory',
        preview: {
          description: 'Inspect or switch your local repository, run commands, and manage persistent project notes.',
        },
        onSelect: () => {
          project.show();
        },
      });
    }

    if (shell?.isLibraryEnabled) {
      out.push({
        id: 'nav-agents',
        group: 'Workspace',
        title: 'Agents',
        subtitle: 'Browse saved agents',
        icon: <Bot className="size-4" />,
        keywords: 'library catalog',
        onSelect: () => {
          clearOverlays();
          shell.setLibraryOpen(true);
        },
      });
    }

    if (isSessionsChromeEnabled({ sessions }) && shell) {
      out.push({
        id: 'nav-sessions',
        group: 'Workspace',
        title: 'All Sessions',
        subtitle: 'Search past runs and transcripts',
        icon: <History className="size-4" />,
        keywords: 'history threads transcripts',
        onSelect: () => {
          clearOverlays();
          shell.setSessionsOpen(true);
        },
      });
    }

    if (isSchedulesChromeEnabled({ schedules }) && shell) {
      out.push({
        id: 'nav-schedules',
        group: 'Workspace',
        title: 'Schedules',
        subtitle: 'Manage recurring agent runs',
        icon: <CalendarClock className="size-4" />,
        keywords: 'cron jobs automation',
        onSelect: () => {
          clearOverlays();
          shell.setSchedulesOpen(true);
        },
      });
    }

    const recentThreads = threadItems.filter(item => item.remoteId != null).slice(0, 8);
    for (const item of recentThreads) {
      const title = item.title?.trim() || 'Untitled session';
      out.push({
        id: `session-${item.id}`,
        group: 'Recent sessions',
        title,
        subtitle: 'Jump to session transcript',
        icon: <History className="size-4" />,
        keywords: 'chat thread recent',
        preview: {
          description: 'Switch directly to this saved session timeline and approvals.',
          details: [
            ['Session', title],
            ['Status', item.status ?? 'regular'],
          ],
        },
        onSelect: () => {
          clearOverlays();
          void Promise.resolve(aui.threads().switchToThread(item.id)).catch(() => undefined);
        },
      });
    }

    if (shell?.isComposerEnabled) {
      for (const template of STARTER_WORKFLOW_AGENTS) {
        out.push({
          id: `workflow-${template.name}`,
          group: 'Starter Workflows',
          title: template.title,
          subtitle: `${template.category} · ${template.description}`,
          icon: <Sparkles className="size-4" />,
          keywords: `${template.name} ${template.category} ${template.keywords} workflow template`,
          preview: {
            description: template.description,
            details: [
              ['Category', template.category],
              ['Sandbox', template.recommendedSandbox ? 'Enabled when available' : 'Off'],
              ['Web search', template.recommendedWebSearch ? 'Enabled when available' : 'Off'],
            ],
          },
          onSelect: () => {
            clearOverlays();
            void (async () => {
              let models: ModelSelection[] =
                queryClient.getQueryData<ModelSelection[]>(queryKeys.catalog.models()) ?? [];
              if (models.length === 0 && server != null) {
                try {
                  models = await queryClient.ensureQueryData({
                    queryKey: queryKeys.catalog.models(),
                    queryFn: () => server.getModels(),
                    staleTime: CATALOG_STALE_TIME_MS,
                  });
                } catch {
                  models = [];
                }
              }
              const defaultModel = resolveStarterDefaultModel({ models });
              shell.selectLibraryAgent({
                isMutable: true,
                isCreateAgent: true,
                agentName: template.name,
                description: template.description,
                agentSpec: buildStarterAgentSpec({
                  template,
                  model: defaultModel,
                  capabilities,
                }),
              });
            })();
          },
        });
      }
    }

    if (isSettingsChromeEnabled({ catalog, capabilities }) && shell) {
      const openSettingsSection = (section: SettingsSection) => {
        clearOverlays();
        shell.setSettingsOpen(true, section);
      };
      out.push(
        {
          id: 'settings-models',
          group: 'Settings',
          title: 'Models & Providers',
          subtitle: 'API keys, model routing, and defaults',
          icon: <SlidersHorizontal className="size-4" />,
          keywords: 'openai anthropic gemini api key',
          onSelect: () => openSettingsSection('models'),
        },
        {
          id: 'settings-connectors',
          group: 'Settings',
          title: 'Connectors & MCPs',
          subtitle: 'External tools and integrations',
          icon: <Settings className="size-4" />,
          keywords: 'mcp tools servers',
          onSelect: () => openSettingsSection('connectors'),
        },
        {
          id: 'settings-appearance',
          group: 'Settings',
          title: 'Appearance Settings',
          subtitle: 'Theme mode and application typeface',
          icon: <Palette className="size-4" />,
          keywords: 'dark light obsidian zinc font theme',
          onSelect: () => openSettingsSection('appearance'),
        },
      );
    }

    out.push(
      {
        id: 'theme-dark',
        group: 'Appearance',
        title: 'Switch to Dark theme',
        subtitle: preference === 'dark' ? 'Currently active' : 'Obsidian & Forged Zinc dark surfaces',
        icon: <Moon className="size-4" />,
        keywords: 'theme dark obsidian charcoal',
        preview: {
          description: 'Apply high-contrast Obsidian & Forged Zinc dark workspace surfaces.',
          details: [
            ['Current mode', mode],
            ['Preference', preference],
          ],
        },
        onSelect: () => setTheme('dark'),
      },
      {
        id: 'theme-light',
        group: 'Appearance',
        title: 'Switch to Light theme',
        subtitle: preference === 'light' ? 'Currently active' : 'Clean neutral zinc paper surfaces',
        icon: <Sun className="size-4" />,
        keywords: 'theme light paper bright',
        preview: {
          description: 'Switch to clean neutral light surfaces.',
          details: [
            ['Current mode', mode],
            ['Preference', preference],
          ],
        },
        onSelect: () => setTheme('light'),
      },
      {
        id: 'theme-system',
        group: 'Appearance',
        title: 'Follow System theme',
        subtitle: preference === 'system' ? 'Currently active' : 'Match OS light or dark appearance',
        icon: <Monitor className="size-4" />,
        keywords: 'theme system auto os',
        onSelect: () => setTheme('system'),
      },
    );

    return out;
  }, [
    aui,
    capabilities,
    catalog,
    clearOverlays,
    mode,
    preference,
    project,
    queryClient,
    schedules,
    server,
    sessions,
    setTheme,
    shell,
    threadItems,
  ]);

  return (
    <CommandPaletteContext.Provider value={{ open, openPalette }}>
      {children}
      <CommandPalette
        items={items}
        open={open}
        onOpenChange={setOpen}
        renderTrigger={() => null}
        placeholder="Search commands, sessions, settings, or themes…"
      />
    </CommandPaletteContext.Provider>
  );
}
