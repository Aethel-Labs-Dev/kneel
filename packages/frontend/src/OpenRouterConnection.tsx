import { AnalyticsEvents, Button, ThemeProvider, useTrackAnalytics, type ThemeConfig } from '@truefoundry/trueforge-ui';
import { useState } from 'react';
import './authScreens.css';
import { apiPath, UI_BASE_PATH } from './publicPath';

const callbackPath = apiPath('/connect/openrouter');
const endpoint = '/api/internal/model-provider-accounts/openrouter';

async function post(action: 'start' | 'finish', body: Record<string, string>): Promise<unknown> {
  const response = await fetch(apiPath(`${endpoint}/${action}`), {
    method: 'POST',
    credentials: 'same-origin',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify(body),
    signal: AbortSignal.timeout(35_000),
  });
  const result: unknown = await response.json().catch(() => undefined);
  if (!response.ok) {
    if (
      result &&
      typeof result === 'object' &&
      'error' in result &&
      result.error &&
      typeof result.error === 'object' &&
      'message' in result.error &&
      typeof result.error.message === 'string'
    ) {
      throw new Error(result.error.message);
    }
    throw new Error('Kneel could not connect your OpenRouter account. Try again.');
  }
  return result;
}

export function OpenRouterConnectButton() {
  const track = useTrackAnalytics();
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');

  async function connect() {
    setBusy(true);
    setError('');
    try {
      const result = await post('start', {});
      if (
        !result ||
        typeof result !== 'object' ||
        !('state' in result) ||
        typeof result.state !== 'string' ||
        !('code_challenge' in result) ||
        typeof result.code_challenge !== 'string'
      ) {
        throw new Error('Kneel could not start the connection. Try again.');
      }
      const callback = new URL(callbackPath, window.location.origin);
      const provider = new URL('https://openrouter.ai/auth');
      provider.searchParams.set('callback_url', callback.href);
      provider.searchParams.set('state', result.state);
      provider.searchParams.set('key_label', 'Kneel');
      provider.searchParams.set('code_challenge', result.code_challenge);
      provider.searchParams.set('code_challenge_method', 'S256');
      track(AnalyticsEvents.Settings.MODEL_PROVIDER_ACCOUNT_CONNECT_STARTED, { provider_name: 'openrouter' });
      window.location.assign(provider);
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Could not start the connection.');
      setBusy(false);
    }
  }

  return (
    <div className="space-y-2">
      <Button.Secondary type="button" onClick={() => void connect()} disabled={busy}>
        {busy ? 'Opening OpenRouter…' : 'Connect OpenRouter'}
      </Button.Secondary>
      <p className="text-sm text-text-secondary">
        Optional. Authorize OpenRouter to import chat models that output text and support tools, including free models.
      </p>
      {error ? (
        <p role="alert" className="text-sm text-failure-bg">
          {error}
        </p>
      ) : null}
    </div>
  );
}

export function isOpenRouterReturn() {
  return window.location.pathname === callbackPath;
}

export function readOpenRouterReturn() {
  if (!isOpenRouterReturn()) {
    return undefined;
  }
  const url = new URL(window.location.href);
  const code = url.searchParams.get('code');
  const state = url.searchParams.get('state');
  window.history.replaceState(window.history.state, '', UI_BASE_PATH);
  return { code, state };
}

export function OpenRouterReturn({
  callback,
  theme,
}: {
  callback: NonNullable<ReturnType<typeof readOpenRouterReturn>>;
  theme: ThemeConfig;
}) {
  const [status, setStatus] = useState<'ready' | 'busy' | 'done' | 'failed'>('ready');
  const [message, setMessage] = useState('');
  const { code, state } = callback;
  const canFinish = Boolean(code && state) && status === 'ready';

  async function finish() {
    if (!code || !state || !canFinish) {
      return;
    }
    setStatus('busy');
    try {
      await post('finish', { code, state });
      setStatus('done');
    } catch (err) {
      setMessage(err instanceof Error ? err.message : 'Could not connect OpenRouter.');
      setStatus('failed');
    }
  }

  return (
    <ThemeProvider theme={theme}>
      <main className="auth-screen">
        <div className="auth-screen-card">
          <h1 className="auth-screen-title">{status === 'done' ? 'OpenRouter is connected' : 'Connect OpenRouter'}</h1>
          {code && state ? null : (
            <p className="auth-screen-message">
              OpenRouter did not return an authorization. You can start again in Kneel.
            </p>
          )}
          {status === 'ready' && canFinish ? (
            <p className="auth-screen-message">
              Finish importing the chat models available to this OpenRouter account.
            </p>
          ) : null}
          {status === 'busy' ? (
            <p role="status" className="auth-screen-message">
              Finding your chat models…
            </p>
          ) : null}
          {status === 'done' ? (
            <p role="status" className="auth-screen-message">
              Choose a model in chat or edit provider settings under Models.
            </p>
          ) : null}
          {status === 'failed' ? (
            <p role="alert" className="auth-screen-message">
              {message}
            </p>
          ) : null}
          {canFinish ? (
            <Button.Primary type="button" onClick={() => void finish()}>
              Finish connecting
            </Button.Primary>
          ) : null}
          {status !== 'busy' ? <a href={UI_BASE_PATH}>Return to Kneel</a> : null}
        </div>
      </main>
    </ThemeProvider>
  );
}
