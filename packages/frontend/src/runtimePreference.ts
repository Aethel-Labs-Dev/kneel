export type RuntimeMode = 'local' | 'cloud';

export interface RuntimePreference {
  mode: RuntimeMode;
  environmentName: string | undefined;
}

export const RUNTIME_PREFERENCE_KEY = 'kneel.runtime.v1';

export const defaultRuntimePreference: RuntimePreference = {
  mode: 'local',
  environmentName: undefined,
};

function isRuntimeMode(value: unknown): value is RuntimeMode {
  return value === 'local' || value === 'cloud';
}

export function parseRuntimePreference(raw: string | null): RuntimePreference {
  if (raw == null || raw.length === 0) {
    return defaultRuntimePreference;
  }
  try {
    const parsed: unknown = JSON.parse(raw);
    if (parsed == null || typeof parsed !== 'object') {
      return defaultRuntimePreference;
    }
    const mode = 'mode' in parsed ? parsed.mode : undefined;
    const environmentName = 'environmentName' in parsed ? parsed.environmentName : undefined;
    return {
      mode: isRuntimeMode(mode) ? mode : defaultRuntimePreference.mode,
      environmentName:
        typeof environmentName === 'string' && environmentName.trim().length > 0 ? environmentName : undefined,
    };
  } catch {
    return defaultRuntimePreference;
  }
}

export function readRuntimePreference(storage: Pick<Storage, 'getItem'> | undefined): RuntimePreference {
  if (storage == null) {
    return defaultRuntimePreference;
  }
  return parseRuntimePreference(storage.getItem(RUNTIME_PREFERENCE_KEY));
}

export function writeRuntimePreference(
  storage: Pick<Storage, 'setItem'> | undefined,
  preference: RuntimePreference,
): void {
  if (storage == null) {
    return;
  }
  storage.setItem(
    RUNTIME_PREFERENCE_KEY,
    JSON.stringify({
      mode: preference.mode,
      environmentName: preference.environmentName ?? null,
    }),
  );
}
