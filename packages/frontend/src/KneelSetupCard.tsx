import { useOptionalShellMode, useServerCapabilities } from '@truefoundry/trueforge-ui';
import {
  createTrueForgeClient,
  listConfiguredMcpServers,
  listModels,
} from '@truefoundry/trueforge-ui/plugins/trueforge-agent-server-adapter';
import { useCallback, useEffect, useRef, useState, type MouseEvent } from 'react';
import { createAuthAwareFetch } from './authFetch';
import { API_BASE_URL } from './publicPath';
import { resolveSetupLookups, setupCardModel, type SetupLookupResult } from './setupActions';

const pendingLookup: SetupLookupResult = {
  model: null,
  tools: null,
  modelError: null,
  toolsError: null,
};

export function KneelSetupCard() {
  const shell = useOptionalShellMode();
  const capabilities = useServerCapabilities();
  const [lookup, setLookup] = useState<SetupLookupResult>(pendingLookup);
  const [loading, setLoading] = useState(true);
  const settingsOpen = shell?.settingsOpen ?? false;
  const wasSettingsOpenRef = useRef(settingsOpen);
  const card = setupCardModel({ lookup });

  const load = useCallback((cancelled: { current: boolean }) => {
    const client = createTrueForgeClient({ baseUrl: API_BASE_URL, fetch: createAuthAwareFetch() });
    void resolveSetupLookups({
      listModels: () => listModels(client),
      listTools: () => listConfiguredMcpServers(client),
    }).then(result => {
      if (cancelled.current) {
        return;
      }
      setLookup(result);
      setLoading(false);
    });
  }, []);

  useEffect(() => {
    const cancelled = { current: false };
    load(cancelled);
    return () => {
      cancelled.current = true;
    };
  }, [capabilities, load]);

  useEffect(() => {
    const wasOpen = wasSettingsOpenRef.current;
    wasSettingsOpenRef.current = settingsOpen;
    if (!wasOpen || settingsOpen) {
      return;
    }
    const cancelled = { current: false };
    load(cancelled);
    return () => {
      cancelled.current = true;
    };
  }, [load, settingsOpen]);

  function retry() {
    setLoading(true);
    load({ current: false });
  }

  if (loading && lookup.model === null && lookup.tools === null && lookup.modelError == null) {
    return null;
  }

  if (card.kind === 'hidden') {
    return null;
  }

  if (card.kind === 'error') {
    return (
      <section className="kneel-setup" aria-label="Setup status unavailable">
        <div className="kneel-setup-head">
          <span>Setup status unavailable</span>
        </div>
        <p className="kneel-setup-copy">{card.message}</p>
        <button type="button" className="kneel-setup-retry" onClick={retry}>
          Retry
        </button>
      </section>
    );
  }

  const section = card.action.section;

  function openSection(event: MouseEvent<HTMLAnchorElement>) {
    if (shell == null) {
      return;
    }
    event.preventDefault();
    shell.setSettingsOpen(true, section);
  }

  return (
    <section className="kneel-setup" aria-label={card.action.optional ? 'Optional setup' : 'Get started'}>
      <div className="kneel-setup-head">
        <span>{card.action.optional ? 'Optional' : 'Get started'}</span>
      </div>
      <p className="kneel-setup-copy">
        {card.action.optional
          ? 'A model provider is connected. Tools are optional and can be added when you need them.'
          : 'Connect any model provider to start. Tools can be added later.'}
      </p>
      {card.toolsUnknown ? <p className="kneel-setup-copy">Connector status could not be loaded.</p> : null}
      <a href={card.action.href} onClick={openSection}>
        {card.action.label}
      </a>
    </section>
  );
}
