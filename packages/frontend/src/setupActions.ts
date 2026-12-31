export interface SetupState {
  model: boolean;
  tools: boolean;
}

export interface SetupAction {
  href: string;
  label: string;
  optional: boolean;
  section: 'models' | 'connectors';
}

export interface SetupLookupResult {
  model: boolean | null;
  tools: boolean | null;
  modelError: string | null;
  toolsError: string | null;
}

export function setupNextAction(state: SetupState): SetupAction | null {
  if (!state.model) {
    return { href: '/settings?section=models', label: 'Connect a model provider', optional: false, section: 'models' };
  }
  if (!state.tools) {
    return { href: '/settings?section=connectors', label: 'Connect tools', optional: true, section: 'connectors' };
  }
  return null;
}

function lookupErrorMessage(error: unknown, fallback: string): string {
  return error instanceof Error && error.message.trim().length > 0 ? error.message : fallback;
}

export async function resolveSetupLookups({
  listModels,
  listTools,
}: {
  listModels: () => Promise<readonly unknown[]>;
  listTools: () => Promise<readonly unknown[]>;
}): Promise<SetupLookupResult> {
  const [modelsResult, toolsResult] = await Promise.allSettled([listModels(), listTools()]);
  return {
    model: modelsResult.status === 'fulfilled' ? modelsResult.value.length > 0 : null,
    tools: toolsResult.status === 'fulfilled' ? toolsResult.value.length > 0 : null,
    modelError:
      modelsResult.status === 'rejected'
        ? lookupErrorMessage(modelsResult.reason, 'Could not load model providers.')
        : null,
    toolsError:
      toolsResult.status === 'rejected' ? lookupErrorMessage(toolsResult.reason, 'Could not load connectors.') : null,
  };
}

export function setupCardModel({
  lookup,
}: {
  lookup: SetupLookupResult;
}):
  | { kind: 'hidden' }
  | { kind: 'error'; message: string }
  | { kind: 'action'; action: SetupAction; toolsUnknown: boolean } {
  if (lookup.model === null) {
    return { kind: 'error', message: lookup.modelError ?? 'Could not load model providers.' };
  }
  if (!lookup.model) {
    return {
      kind: 'action',
      action: setupNextAction({ model: false, tools: lookup.tools === true }) ?? {
        href: '/settings?section=models',
        label: 'Connect a model provider',
        optional: false,
        section: 'models',
      },
      toolsUnknown: lookup.tools === null,
    };
  }
  if (lookup.tools === null) {
    return { kind: 'error', message: lookup.toolsError ?? 'Could not load connectors.' };
  }
  const action = setupNextAction({ model: true, tools: lookup.tools });
  return action == null ? { kind: 'hidden' } : { kind: 'action', action, toolsUnknown: false };
}
