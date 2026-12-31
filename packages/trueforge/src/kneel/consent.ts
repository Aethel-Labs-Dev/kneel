import { Hono } from 'hono';
import { html } from 'hono/html';
import { randomUUID } from 'node:crypto';
import { z } from 'zod';
import type { Actions } from './actions';

type Scope = Parameters<Actions['propose']>[0];
type Send = Parameters<Actions['recover']>[0];

// Wrap the fixture source, downstream of TrueForge's session-wide approval handling.
export function protectedCall(actions: Actions, context: Scope, id: string, send: Send) {
  return async (name: string, input: unknown) => {
    if (name === 'read_history') {
      return send(name, z.strictObject({}).parse(input));
    }
    if (name !== 'create_draft') {
      throw new Error('Operation is outside the protected fixture');
    }
    return actions.dispatch(context, id, input, send);
  };
}

const decision = z.strictObject({
  choice: z.enum(['approved', 'rejected', 'check', 'continue']),
  digest: z.string(),
  nonce: z.string(),
});

// Internal operator surface for the single-user local fixture. The caller binds the
// scope and action ID once, independently of the request body or model arguments.
export function reviewApp(
  actions: Actions,
  context: Scope,
  id: string,
  send: Send,
  execute: (input: unknown) => Promise<unknown>,
) {
  const app = new Hono();
  const nonce = randomUUID();
  const path = '/api/v1/kneel-actions/' + id;
  app.use('*', async (c, next) => {
    if (new URL(c.req.url).hostname !== '127.0.0.1') {
      return c.text('Local only', 403);
    }
    c.header('Cache-Control', 'no-store');
    c.header(
      'Content-Security-Policy',
      "default-src 'none'; connect-src 'self'; style-src 'unsafe-inline'; script-src 'nonce-" +
        nonce +
        "'; frame-ancestors 'none'; form-action 'self'",
    );
    await next();
    return undefined;
  });
  app.get('/', c => c.redirect(path));
  app.get(path + '/record', c => {
    const action = actions.get(context, id);
    return c.json({
      action_id: action.action_id,
      authorization: action.authorization,
      execution: action.execution,
      evidence: action.evidence,
    });
  });
  app.get(path, c => {
    const a = actions.get(context, id);
    const data = z.object({ target: z.string(), content: z.string() }).parse(JSON.parse(a.args));
    const pending = a.authorization === 'pending';
    const resume = a.authorization === 'approved' && a.execution === 'not_started';
    const unknown = a.execution === 'unknown';
    return c.html(
      html`<!doctype html>
        <html lang="en">
          <head>
            <meta charset="utf-8" />
            <meta name="viewport" content="width=device-width,initial-scale=1" />
            <title>Kneel · Review draft</title>
            <style>
              body {
                margin: 8vh auto;
                padding: 0 22px;
                max-width: 640px;
                color: #172e29;
                background: #f6f8f6;
                font: 16px/1.55 system-ui;
              }
              h1 {
                letter-spacing: -0.04em;
              }
              small {
                color: #41655c;
              }
              pre {
                background: white;
                padding: 22px;
                border: 1px solid #cddad4;
                border-radius: 10px;
                white-space: pre-wrap;
                overflow-wrap: anywhere;
              }
              button {
                font: inherit;
                padding: 9px 16px;
                border: 1px solid #12604f;
                border-radius: 7px;
                color: white;
                background: #12604f;
                margin: 4px 8px 4px 0;
              }
              button + button {
                background: white;
                color: #12604f;
              }
              button:disabled {
                opacity: 0.55;
              }
            </style>
          </head>
          <body>
            <small>KNEEL / LOCAL FIXTURE</small>
            <h1>Review release notes</h1>
            <p>Write one draft to <b>${data.target}</b> on ${a.server}.</p>
            <pre>${data.content}</pre>
            <p>
              Consent · <span id="authorization">${a.authorization}</span><br />Execution ·
              <span id="execution">${a.execution}</span>
            </p>
            <p id="evidence" role="status">${a.evidence}</p>
            <button type="button" id="refresh">Refresh action record</button>
            ${pending || resume ? html`<small>Expires ${new Date(a.expires).toISOString()}</small>` : ''}
            <form method="post" action="${path}/decision">
              <input type="hidden" name="digest" value="${a.digest}" /><input
                type="hidden"
                name="nonce"
                value="${nonce}"
              />
              ${pending ? html`<button name="choice" value="approved">Approve once</button><button name="choice" value="rejected">Reject</button>` : ''}
              ${resume ? html`<button name="choice" value="continue">Continue approved action</button>` : ''}
              ${unknown ? html`<button name="choice" value="check">Check action record</button>` : ''}
            </form>
            <script nonce="${nonce}">
              const refresh = document.querySelector('#refresh');
              refresh.addEventListener('click', async () => {
                refresh.disabled = true;
                try {
                  const response = await fetch(location.pathname + '/record', { cache: 'no-store' });
                  if (!response.ok) throw new Error('Record unavailable');
                  const record = await response.json();
                  document.querySelector('#authorization').textContent = record.authorization;
                  document.querySelector('#execution').textContent = record.execution;
                  document.querySelector('#evidence').textContent = record.evidence;
                  // Reload to synchronize the available decision controls with the record.
                  location.reload();
                } catch {
                  document.querySelector('#evidence').textContent = 'Could not refresh the action record. Try again.';
                  refresh.disabled = false;
                }
              });
              const form = document.querySelector('form');
              form.addEventListener('submit', event => {
                if (form.dataset.busy) {
                  event.preventDefault();
                  return;
                }
                const field = document.createElement('input');
                field.type = 'hidden';
                field.name = 'choice';
                field.value = event.submitter.value;
                form.append(field);
                form.dataset.busy = 'true';
                for (const button of form.querySelectorAll('button')) button.disabled = true;
              });
              window.addEventListener('pageshow', event => {
                if (event.persisted) location.reload();
              });
            </script>
          </body>
        </html>`,
    );
  });
  app.post(path + '/decision', async c => {
    const origin = c.req.header('origin');
    if (origin && origin !== new URL(c.req.url).origin) {
      return c.text('Invalid origin', 403);
    }
    const result = decision.safeParse(await c.req.parseBody({ all: true }));
    if (!result.success || result.data.nonce !== nonce) {
      return c.text('Invalid decision', 403);
    }
    const { choice, digest } = result.data;
    const action = actions.get(context, id);
    if (digest !== action.digest) {
      return c.text('Stale draft', 409);
    }
    if (choice === 'check') {
      if (action.execution !== 'unknown') {
        return c.text('Already resolved', 409);
      }
      await actions.check(context, id, send);
    } else {
      if (choice === 'continue') {
        if (action.authorization !== 'approved' || action.execution !== 'not_started') {
          return c.text('Not resumable', 409);
        }
      } else {
        try {
          actions.decide(context, id, choice, digest);
        } catch {
          return c.text('Decision is stale. Refresh the action.', 409);
        }
      }
      if (choice !== 'rejected') {
        await execute(JSON.parse(action.args));
      }
    }
    return c.redirect(path, 303);
  });
  return app;
}
