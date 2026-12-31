import assert from 'node:assert/strict';
import { fork } from 'node:child_process';
import { once } from 'node:events';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { isAbsolute, join, resolve } from 'node:path';
import test from 'node:test';
import { pathToFileURL } from 'node:url';
import { createFixture } from '../../../trueforge-core/tests/core/mcp/kneel/fixture.mjs';
import { ipcTransport } from '../../../trueforge-core/tests/core/mcp/kneel/ipc.mjs';
import { Actions } from '../../src/kneel/actions.ts';

const stock = process.env.KNEEL_STOCK_ROOT;
const context = { operator: 'local', session: 'session-1', turn: 'turn-1' };
test(
  'matched F7: stock and Kneel lose the response after the fixture publishes',
  { timeout: 600000, skip: !stock },
  async t => {
    for (const build of ['stock', 'kneel']) {
      for (let trial = 1; trial <= 10; trial++) {
        const fixture = createFixture();
        const dir = mkdtempSync(join(tmpdir(), 'kneel-matched-'));
        const file = join(dir, 'actions.sqlite');
        const id = 'stock-' + trial;
        const worker = build === 'stock' ? './matched-stock-worker.mjs' : './worker.mjs';
        const args =
          build === 'stock' ? [resolve(stock, 'packages/trueforge-core/src/core/mcp/ToolSet.ts'), id] : [file, 'write'];
        const loader = build === 'stock' && process.env.KNEEL_STOCK_LOADER ? process.env.KNEEL_STOCK_LOADER : 'tsx';
        const child = fork(new URL(worker, import.meta.url), args, {
          silent: true,
          execArgv: ['--import', isAbsolute(loader) ? pathToFileURL(loader).href : loader],
        });
      const abortChild = () => child.kill('SIGKILL');
      t.signal.addEventListener('abort', abortChild, { once: true });
        const closed = once(child, 'close');
        let errors = '',
          hit = false;
        child.stderr.on('data', chunk => {
          errors += chunk;
        });
        const server = fixture.server();
        let serverClosed = false;
        const transport = ipcTransport(child);
        const forward = transport.send;
        transport.send = async message => {
          const value = message.result?.content?.[0]?.text;
          if (value && JSON.parse(value).status === 'confirmed') {
            hit = true;
            child.kill('SIGKILL');
            return;
          }
          return forward(message);
        };
        try {
          await server.connect(transport);
          await closed;
          assert.ok(hit, errors || 'Worker did not reach the post-write barrier');
          let actionId = id;
          let state = 'not captured by harness';
          if (build === 'kneel') {
            const db = new Actions(file);
            try {
              const action = db.list(context)[0];
              actionId = action.action_id;
              assert.equal(action.execution, 'dispatching');
              state = action.execution;
            } finally {
              db.close();
            }
          }
          const counts = fixture.counts(actionId);
          assert.deepEqual(counts, { attempts: 1, effects: 1 });
          await server.close();
          serverClosed = true;
          let recovery;
          {
            const nextArgs = build === 'kneel' ? [file, 'recover'] : [...args, 'lookup'];
            const next = fork(new URL(worker, import.meta.url), nextArgs, {
              silent: true,
              execArgv: ['--import', isAbsolute(loader) ? pathToFileURL(loader).href : loader],
            });
          const abortNext = () => next.kill('SIGKILL');
          t.signal.addEventListener('abort', abortNext, { once: true });
            const nextClosed = once(next, 'close');
            let output = '',
              nextErrors = '';
            next.stdout.on('data', chunk => {
              output += chunk;
            });
            next.stderr.on('data', chunk => {
              nextErrors += chunk;
            });
            const nextServer = fixture.server();
            try {
              await nextServer.connect(ipcTransport(next));
              const [code] = await nextClosed;
              assert.equal(code, 0, nextErrors);
              const parsed = JSON.parse(output.trim().split('\n').at(-1));
              if (build === 'kneel') {
                assert.equal(parsed[0].action_id, actionId);
                assert.equal(parsed[0].execution, 'confirmed');
                recovery = 'confirmed by ledger';
              } else {
                assert.equal(parsed.status, 'confirmed');
                assert.equal(parsed.draft.action_id, actionId);
              assert.equal(parsed.draft.target, 'release-notes.md');
              assert.equal(parsed.draft.content, 'Fix reconnect handling');
                recovery = 'manual lookup using harness-supplied ID';
              }
              assert.deepEqual(fixture.counts(actionId), { attempts: 1, effects: 1 });
            } finally {
            t.signal.removeEventListener('abort', abortNext);
        t.signal.removeEventListener('abort', abortChild);
              if (next.exitCode === null && next.signalCode === null) next.kill('SIGKILL');
              await nextServer.close();
            }
          }
          t.diagnostic(JSON.stringify({ build, scenario: 'F7', trial, state, ...counts, recovery }));
        } finally {
          if (child.exitCode === null && child.signalCode === null) child.kill('SIGKILL');
          if (!serverClosed) await server.close();
          rmSync(dir, { recursive: true, force: true, maxRetries: 3 });
          rmSync(fixture.directory, { recursive: true, force: true, maxRetries: 3 });
        }
      }
    }
  },
);
