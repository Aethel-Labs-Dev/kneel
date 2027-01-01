'use client';

import { useQuery } from '@tanstack/react-query';
import { Check, Download, Sparkles } from 'lucide-react';
import { useState } from 'react';

import { useToasterOptional } from '../containers/ToasterContainer.js';
import { useCanCreateAgent } from '../hooks/useCanCreateAgent.js';
import { CATALOG_STALE_TIME_MS, useServerQueryClient } from '../server/queryClient.js';
import { queryKeys } from '../server/queryKeys.js';
import { useOptionalServer, useServerCapabilities } from '../server/ServerContext.js';
import { useShellMode } from '../server/ShellModeContext.js';
import type { AgentSpec } from '../server/types.js';
import { getErrorMessage } from '../utils/getErrorMessage.js';
import { cn } from './lib/cn.js';
import { Button } from './primitives/Button.js';
import {
  buildStarterAgentSpec,
  resolveStarterDefaultModel,
  STARTER_WORKFLOW_AGENTS,
  type StarterWorkflowAgent,
  type StarterWorkflowCategory,
} from './starterWorkflowAgents.js';

export type StarterWorkflowAgentsSectionProps = {
  savedAgentNames: ReadonlySet<string>;
  canMutate: boolean;
  onSelectTemplate: (template: StarterWorkflowAgent, agentSpec: AgentSpec) => void;
};

const CATEGORY_FILTERS: readonly ('All' | StarterWorkflowCategory)[] = [
  'All',
  'Explore',
  'Build',
  'Quality',
  'Ops & Docs',
];

/**
 * Starter workflow templates shown in Agents Registry so new users can launch
 * or save ready-made agents for every core workflow in one click.
 */
export function StarterWorkflowAgentsSection({
  savedAgentNames,
  canMutate,
  onSelectTemplate,
}: StarterWorkflowAgentsSectionProps) {
  const server = useOptionalServer();
  const capabilities = useServerCapabilities();
  const shell = useShellMode();
  const queryClient = useServerQueryClient();
  const toaster = useToasterOptional();
  const { canCreateAgent, loading: permissionLoading } = useCanCreateAgent();
  const [category, setCategory] = useState<'All' | StarterWorkflowCategory>('All');
  const [savingName, setSavingName] = useState<string | null>(null);
  const [installingAll, setInstallingAll] = useState(false);
  const [sessionSavedNames, setSessionSavedNames] = useState<ReadonlySet<string>>(() => new Set());
  const [inlineNotice, setInlineNotice] = useState<string | null>(null);

  const modelsQuery = useQuery(
    {
      queryKey: queryKeys.catalog.models(),
      queryFn: () => (server == null ? Promise.reject(new Error('Server unavailable.')) : server.getModels()),
      enabled: server != null,
      staleTime: CATALOG_STALE_TIME_MS,
    },
    queryClient,
  );
  const models = modelsQuery.data ?? [];
  const defaultModel = resolveStarterDefaultModel({ models });
  const canSaveToRegistry = canMutate && server != null && canCreateAgent && !permissionLoading;
  const hasUsableModel = defaultModel.type === 'auto' || defaultModel.name.trim().length > 0;

  const isSaved = (name: string) => savedAgentNames.has(name) || sessionSavedNames.has(name);
  const missingTemplates = STARTER_WORKFLOW_AGENTS.filter(template => !isSaved(template.name));
  const filteredTemplates =
    category === 'All'
      ? STARTER_WORKFLOW_AGENTS
      : STARTER_WORKFLOW_AGENTS.filter(template => template.category === category);

  const buildSpecFor = (template: StarterWorkflowAgent) =>
    buildStarterAgentSpec({ template, model: defaultModel, capabilities });

  const handleSaveOne = async (template: StarterWorkflowAgent) => {
    if (!canSaveToRegistry || installingAll || savingName !== null) return;
    if (!hasUsableModel) {
      setInlineNotice('Connect a model provider in Settings -> Models before saving starter agents.');
      return;
    }
    setInlineNotice(null);
    setSavingName(template.name);
    try {
      await server.saveAgent({
        agentName: template.name,
        description: template.description,
        agentSpec: buildSpecFor(template),
        intent: 'create',
      });
      setSessionSavedNames(prev => new Set([...prev, template.name]));
      shell.invalidateAgentsList();
      toaster?.showSuccess({
        title: 'Starter agent saved',
        description: `Added "${template.name}" to your Agents Registry.`,
      });
    } catch (caught) {
      setInlineNotice(getErrorMessage(caught, `Could not save "${template.name}".`));
    } finally {
      setSavingName(null);
    }
  };

  const handleInstallAll = async () => {
    if (!canSaveToRegistry || installingAll || savingName !== null || missingTemplates.length === 0) return;
    if (!hasUsableModel) {
      setInlineNotice('Connect a model provider in Settings -> Models before installing starter agents.');
      return;
    }
    setInlineNotice(null);
    setInstallingAll(true);
    let installedCount = 0;
    const newlySaved: string[] = [];
    try {
      for (const template of missingTemplates) {
        try {
          await server.saveAgent({
            agentName: template.name,
            description: template.description,
            agentSpec: buildSpecFor(template),
            intent: 'create',
          });
          installedCount += 1;
          newlySaved.push(template.name);
        } catch (caught) {
          const message = getErrorMessage(caught, '');
          if (message.toLowerCase().includes('already exists') || message.toLowerCase().includes('conflict')) {
            newlySaved.push(template.name);
            continue;
          }
          setInlineNotice(message || `Could not install "${template.name}".`);
          break;
        }
      }
      if (newlySaved.length > 0) {
        setSessionSavedNames(prev => new Set([...prev, ...newlySaved]));
        shell.invalidateAgentsList();
      }
      if (installedCount > 0) {
        toaster?.showSuccess({
          title: 'Starter workflow agents added',
          description: `Saved ${installedCount} starter ${installedCount === 1 ? 'agent' : 'agents'} to your registry.`,
        });
      }
    } finally {
      setInstallingAll(false);
    }
  };

  return (
    <section
      aria-labelledby="starter-workflow-agents-heading"
      className="border-t border-border bg-primary-bg/35 px-4 py-6 sm:px-6"
    >
      <div className="mx-auto max-w-6xl space-y-4">
        <div className="flex flex-wrap items-start justify-between gap-3">
          <div>
            <div className="flex items-center gap-2">
              <Sparkles className="size-4 text-text-secondary" aria-hidden="true" />
              <h2 id="starter-workflow-agents-heading" className="text-sm font-semibold text-text-primary">
                Prebuilt Workflow Agents
              </h2>
            </div>
            <p className="mt-1 text-xs text-text-secondary">
              Ready-to-run agent presets for exploring repos, planning features, reviewing diffs, debugging, tests,
              docs, and release checks.
            </p>
          </div>
          {canSaveToRegistry && missingTemplates.length > 0 ? (
            <Button.Secondary
              type="button"
              size="small"
              disabled={installingAll || savingName !== null}
              onClick={() => {
                void handleInstallAll();
              }}
            >
              <Download className="size-3.5" aria-hidden="true" />
              {installingAll ? 'Adding starter agents…' : `Add all starter agents (${missingTemplates.length})`}
            </Button.Secondary>
          ) : null}
        </div>

        <div className="flex flex-wrap items-center gap-1.5" role="group" aria-label="Filter workflow presets">
          {CATEGORY_FILTERS.map(option => {
            const active = category === option;
            return (
              <button
                key={option}
                type="button"
                aria-pressed={active}
                onClick={() => setCategory(option)}
                className={cn(
                  'rounded-lg border px-2.5 py-1 text-xs font-medium transition-colors',
                  active
                    ? 'border-border bg-secondary-bg text-text-primary'
                    : 'border-transparent bg-transparent text-text-secondary hover:border-border hover:bg-card-bg hover:text-text-primary',
                )}
              >
                {option}
              </button>
            );
          })}
        </div>

        {inlineNotice ? (
          <div
            role="status"
            className="flex flex-wrap items-center justify-between gap-2 rounded-xl border border-border bg-card-bg px-3 py-2 text-xs text-text-secondary"
          >
            <span>{inlineNotice}</span>
            {!hasUsableModel ? (
              <Button.Secondary
                type="button"
                size="small"
                onClick={() => {
                  shell.setLibraryOpen(false);
                  shell.setSettingsOpen(true, 'models');
                }}
              >
                Open Model Settings
              </Button.Secondary>
            ) : null}
          </div>
        ) : null}

        <div className="grid gap-3 sm:grid-cols-2 lg:grid-cols-4">
          {filteredTemplates.map(template => {
            const saved = isSaved(template.name);
            const busy = installingAll || savingName === template.name;
            return (
              <article
                key={template.name}
                className="flex flex-col justify-between gap-3 rounded-xl border border-border bg-card-bg p-3.5 transition-colors hover:bg-secondary-bg/40"
              >
                <div className="space-y-1.5">
                  <div className="flex items-center justify-between gap-2">
                    <span className="rounded-md border border-border bg-secondary-bg px-2 py-0.5 text-[11px] font-medium text-text-secondary">
                      {template.category}
                    </span>
                    {saved ? (
                      <span className="inline-flex items-center gap-1 text-[11px] font-medium text-text-secondary">
                        <Check className="size-3" aria-hidden="true" />
                        Saved
                      </span>
                    ) : null}
                  </div>
                  <h3 className="text-sm font-semibold text-text-primary">{template.title}</h3>
                  <p className="text-xs leading-relaxed text-text-secondary">{template.description}</p>
                </div>

                <div className="flex items-center gap-2 pt-1">
                  {canMutate ? (
                    <Button.Primary
                      type="button"
                      size="small"
                      className="flex-1"
                      onClick={() => onSelectTemplate(template, buildSpecFor(template))}
                    >
                      Use template
                    </Button.Primary>
                  ) : null}
                  {canSaveToRegistry && !saved ? (
                    <Button.Secondary
                      type="button"
                      size="small"
                      disabled={busy}
                      aria-label={`Save ${template.title}`}
                      onClick={() => {
                        void handleSaveOne(template);
                      }}
                    >
                      {savingName === template.name ? 'Saving…' : 'Save'}
                    </Button.Secondary>
                  ) : null}
                </div>
              </article>
            );
          })}
        </div>
      </div>
    </section>
  );
}
