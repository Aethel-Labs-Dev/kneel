import { Icon } from '@truefoundry/trueforge-ui';
import { useEffect, useId, useRef, useState } from 'react';
import { createAuthAwareFetch } from './authFetch';
import { apiPath } from './publicPath';
import {
  readRuntimePreference,
  writeRuntimePreference,
  type RuntimeMode,
  type RuntimePreference,
} from './runtimePreference';

interface EnvironmentOption {
  name: string;
}

function browserStorage(): Storage | undefined {
  try {
    return window.localStorage;
  } catch {
    return undefined;
  }
}

function environmentNames(payload: unknown): EnvironmentOption[] {
  if (payload == null || typeof payload !== 'object' || !('data' in payload) || !Array.isArray(payload.data)) {
    return [];
  }
  return payload.data.flatMap((item: unknown) => {
    if (item == null || typeof item !== 'object' || !('name' in item) || typeof item.name !== 'string') {
      return [];
    }
    const name = item.name.trim();
    return name.length > 0 ? [{ name }] : [];
  });
}

export function KneelRuntimePicker() {
  const modeMenuId = useId();
  const environmentMenuId = useId();
  const rootRef = useRef<HTMLDivElement>(null);
  const [preference, setPreference] = useState<RuntimePreference>(() => readRuntimePreference(browserStorage()));
  const [modeOpen, setModeOpen] = useState(false);
  const [environmentOpen, setEnvironmentOpen] = useState(false);
  const [environments, setEnvironments] = useState<EnvironmentOption[]>([]);

  useEffect(() => {
    writeRuntimePreference(browserStorage(), preference);
  }, [preference]);

  useEffect(() => {
    if (preference.mode !== 'cloud') {
      return;
    }
    const fetchImpl = createAuthAwareFetch();
    let cancelled = false;
    void fetchImpl(apiPath('/api/v1/sandbox-environments?limit=1000'))
      .then(async response => {
        if (!response.ok) {
          return [];
        }
        return environmentNames(await response.json());
      })
      .then(next => {
        if (!cancelled) {
          setEnvironments(next);
        }
      })
      .catch(() => {
        if (!cancelled) {
          setEnvironments([]);
        }
      });
    return () => {
      cancelled = true;
    };
  }, [preference.mode]);

  useEffect(() => {
    if (!modeOpen && !environmentOpen) {
      return;
    }
    function onPointerDown(event: PointerEvent) {
      const target = event.target;
      if (!(target instanceof Node) || rootRef.current?.contains(target) !== true) {
        setModeOpen(false);
        setEnvironmentOpen(false);
      }
    }
    function onKeyDown(event: KeyboardEvent) {
      if (event.key === 'Escape') {
        setModeOpen(false);
        setEnvironmentOpen(false);
      }
    }
    document.addEventListener('pointerdown', onPointerDown);
    document.addEventListener('keydown', onKeyDown);
    return () => {
      document.removeEventListener('pointerdown', onPointerDown);
      document.removeEventListener('keydown', onKeyDown);
    };
  }, [modeOpen, environmentOpen]);

  function selectMode(mode: RuntimeMode) {
    setPreference(current => ({ ...current, mode }));
    setModeOpen(false);
    setEnvironmentOpen(false);
  }

  function selectEnvironment(environmentName: string) {
    setPreference(current => ({ ...current, environmentName }));
    setEnvironmentOpen(false);
  }

  const selectedEnvironment =
    preference.environmentName != null && environments.some(item => item.name === preference.environmentName)
      ? preference.environmentName
      : environments[0]?.name;
  const environmentLabel = selectedEnvironment ?? 'No environment';

  return (
    <div ref={rootRef} className="kneel-runtime" data-mode={preference.mode}>
      <div className="kneel-runtime-control">
        <button
          type="button"
          className="kneel-runtime-trigger"
          aria-haspopup="listbox"
          aria-expanded={modeOpen}
          aria-controls={modeMenuId}
          onClick={() => {
            setModeOpen(open => {
              return !open;
            });
            setEnvironmentOpen(false);
          }}
        >
          <Icon name={preference.mode === 'cloud' ? 'layers' : 'monitor'} className="kneel-runtime-icon" />
          <span>{preference.mode === 'cloud' ? 'Cloud' : 'Local'}</span>
          <Icon name="chevron-down" className="kneel-runtime-chevron" />
        </button>
        {modeOpen ? (
          <div id={modeMenuId} className="kneel-runtime-menu" role="listbox" aria-label="Runtime">
            <button
              type="button"
              role="option"
              aria-selected={preference.mode === 'local'}
              className="kneel-runtime-option"
              onClick={() => {
                selectMode('local');
              }}
            >
              <Icon name="monitor" className="kneel-runtime-icon" />
              <span>
                <strong>Local</strong>
                <small>Use this machine's files and tools</small>
              </span>
              {preference.mode === 'local' ? <span className="kneel-runtime-dot" aria-hidden="true" /> : null}
            </button>
            <button
              type="button"
              role="option"
              aria-selected={preference.mode === 'cloud'}
              className="kneel-runtime-option"
              onClick={() => {
                selectMode('cloud');
              }}
            >
              <Icon name="layers" className="kneel-runtime-icon" />
              <span>
                <strong>Cloud</strong>
                <small>An environment or Kneel sandbox</small>
              </span>
              {preference.mode === 'cloud' ? <span className="kneel-runtime-dot" aria-hidden="true" /> : null}
            </button>
          </div>
        ) : null}
      </div>
      {preference.mode === 'cloud' ? (
        <div className="kneel-runtime-control">
          <button
            type="button"
            className="kneel-runtime-trigger"
            aria-haspopup="listbox"
            aria-expanded={environmentOpen}
            aria-controls={environmentMenuId}
            onClick={() => {
              setEnvironmentOpen(open => {
                return !open;
              });
              setModeOpen(false);
            }}
          >
            <Icon name="layers" className="kneel-runtime-icon" />
            <span>{environmentLabel}</span>
            <Icon name="chevron-down" className="kneel-runtime-chevron" />
          </button>
          {environmentOpen ? (
            <div id={environmentMenuId} className="kneel-runtime-menu" role="listbox" aria-label="Cloud environment">
              {environments.length === 0 ? (
                <p className="kneel-runtime-empty">Cloud environments will appear here after they are connected.</p>
              ) : (
                environments.map(environment => (
                  <button
                    key={environment.name}
                    type="button"
                    role="option"
                    aria-selected={selectedEnvironment === environment.name}
                    className="kneel-runtime-option"
                    onClick={() => {
                      selectEnvironment(environment.name);
                    }}
                  >
                    <Icon name="layers" className="kneel-runtime-icon" />
                    <span>
                      <strong>{environment.name}</strong>
                    </span>
                    {selectedEnvironment === environment.name ? (
                      <span className="kneel-runtime-dot" aria-hidden="true" />
                    ) : null}
                  </button>
                ))
              )}
            </div>
          ) : null}
        </div>
      ) : null}
    </div>
  );
}
