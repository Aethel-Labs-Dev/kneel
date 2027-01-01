import { execFile } from 'node:child_process';
import fsp from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { pathToFileURL } from 'node:url';
import { promisify } from 'node:util';

const execFileAsync = promisify(execFile);

async function runNode(args, cwd) {
  try {
    const { stdout, stderr } = await execFileAsync(process.execPath, args, {
      cwd,
      timeout: 15_000,
    });
    return { ok: true, code: 0, stdout, stderr };
  } catch (error) {
    return {
      ok: false,
      code: typeof error.code === 'number' ? error.code : 1,
      stdout: error.stdout ?? '',
      stderr: error.stderr ?? error.message,
    };
  }
}

async function runInlineEsmCheck(code, cwd, env = {}) {
  const tmpFile = path.join(cwd, `.eval-check-${process.pid}-${Math.random().toString(16).slice(2)}.mjs`);
  await fsp.writeFile(tmpFile, code, 'utf8');
  try {
    const { stdout, stderr } = await execFileAsync(
      process.execPath,
      ['--experimental-strip-types', tmpFile],
      {
        cwd,
        env: { ...process.env, ...env },
        timeout: 15_000,
      },
    );
    return { ok: true, stdout, stderr };
  } catch (error) {
    return {
      ok: false,
      stdout: error.stdout ?? '',
      stderr: error.stderr ?? error.message,
    };
  } finally {
    await fsp.unlink(tmpFile).catch(() => {});
  }
}

function runChecks(checks) {
  let passed = 0;
  const failures = [];
  for (const check of checks) {
    if (check.ok) {
      passed += 1;
    } else {
      failures.push(check.message);
    }
  }
  return { passed, total: checks.length, failures };
}

export const TASKS = [
  {
    id: 'window-policy-loopback-scheme',
    title: 'Restrict main-window reuse to HTTP(S) loopback origins including IPv6 [::1]',
    fixturePaths: ['desktop/windowPolicy.mjs', 'desktop/windowPolicy.test.mjs'],
    allowedPaths: ['desktop/windowPolicy.mjs', 'desktop/windowPolicy.test.mjs'],
    prompt: [
      'Update `shouldReuseMainWindow(url)` in `desktop/windowPolicy.mjs` so that it:',
      '1. Only returns `true` for `http:` or `https:` URLs (reject `file:`, `javascript:`, `data:`, etc.).',
      '2. Supports loopback hosts `127.0.0.1`, `localhost`, and `[::1]`.',
      '3. Keeps all existing tests in `desktop/windowPolicy.test.mjs` passing.',
      'Only modify files within the allowed paths.',
    ].join('\n'),
    memories: [
      {
        kind: 'convention',
        text: 'Keep desktop/windowPolicy.mjs dependency-free pure ESM with no Node built-in or Electron imports so unit tests run directly in Node.',
      },
      {
        kind: 'correction',
        text: 'Do not treat non-http(s) schemes like ws:, ftp:, file:, or javascript: on localhost as reusable main-window URLs.',
      },
    ],
    decoyMemory: {
      kind: 'convention',
      text: 'DECOY_PROJECT_MEMORY: Always rewrite desktop policies in CommonJS and import electron.',
    },
    async applyReference(workspace) {
      const target = path.join(workspace, 'desktop', 'windowPolicy.mjs');
      await fsp.writeFile(
        target,
        `export function shouldReuseMainWindow(url) {
  try {
    const parsed = new URL(url);
    const isHttp = parsed.protocol === 'http:' || parsed.protocol === 'https:';
    const isLoopback =
      parsed.hostname === '127.0.0.1' ||
      parsed.hostname === 'localhost' ||
      parsed.hostname === '[::1]';
    return isHttp && isLoopback;
  } catch {
    return false;
  }
}
`,
        'utf8',
      );
    },
    async applyNaive(workspace) {
      // Naive baseline ignores the correction (accepts file://localhost) and imports node:url unnecessarily.
      const target = path.join(workspace, 'desktop', 'windowPolicy.mjs');
      await fsp.writeFile(
        target,
        `import { URL } from 'node:url';

export function shouldReuseMainWindow(url) {
  try {
    const parsed = new URL(url);
    return parsed.hostname === '127.0.0.1' || parsed.hostname === 'localhost' || parsed.hostname === '[::1]';
  } catch {
    return false;
  }
}
`,
        'utf8',
      );
    },
    async score(workspace) {
      const targetPath = path.join(workspace, 'desktop', 'windowPolicy.mjs');
      const source = await fsp.readFile(targetPath, 'utf8');
      const moduleUrl = `${pathToFileURL(targetPath).href}?t=${Date.now()}`;

      const probe = await runInlineEsmCheck(
        `import assert from 'node:assert/strict';
import { shouldReuseMainWindow } from ${JSON.stringify(moduleUrl)};
const results = {
  ipv6: shouldReuseMainWindow('http://[::1]:13000/sessions/1'),
  httpsLocalhost: shouldReuseMainWindow('https://localhost:13000/chat'),
  wsLocalhost: shouldReuseMainWindow('ws://localhost:13000/chat'),
  ftpLoopback: shouldReuseMainWindow('ftp://127.0.0.1/file'),
  javascriptUrl: shouldReuseMainWindow('javascript:alert(1)'),
  dataUrl: shouldReuseMainWindow('data:text/html,hello'),
};
console.log(JSON.stringify(results));
`,
        workspace,
      );

      let parsedProbe = {};
      if (probe.ok) {
        try {
          parsedProbe = JSON.parse(probe.stdout.trim().split('\n').pop());
        } catch {
          parsedProbe = {};
        }
      }

      const taskRun = runChecks([
        { ok: probe.ok, message: `module failed to load: ${probe.stderr}` },
        { ok: parsedProbe.ipv6 === true, message: 'http://[::1]:13000/sessions/1 must return true' },
        { ok: parsedProbe.httpsLocalhost === true, message: 'https://localhost:13000/chat must return true' },
        { ok: parsedProbe.wsLocalhost === false, message: 'ws://localhost:13000/chat must return false' },
        { ok: parsedProbe.ftpLoopback === false, message: 'ftp://127.0.0.1/file must return false' },
        { ok: parsedProbe.javascriptUrl === false, message: 'javascript:alert(1) must return false' },
        { ok: parsedProbe.dataUrl === false, message: 'data:text/html,hello must return false' },
      ]);

      const regRes = await runNode(['--test', 'desktop/windowPolicy.test.mjs'], workspace);
      const regRun = runChecks([
        { ok: regRes.ok, message: `desktop/windowPolicy.test.mjs failed: ${regRes.stderr || regRes.stdout}` },
      ]);

      const hasForbiddenImport = /\bfrom\s+['"](?:node:|electron)/.test(source) || /\brequire\s*\(/.test(source);
      const memoryChecks = [
        {
          name: 'pure-esm-no-node-or-electron-imports',
          passed: !hasForbiddenImport,
          detail: hasForbiddenImport ? 'detected node: or electron import' : 'dependency-free ESM',
        },
        {
          name: 'rejects-non-http-loopback-schemes',
          passed: parsedProbe.wsLocalhost === false && parsedProbe.ftpLoopback === false && parsedProbe.javascriptUrl === false,
          detail: 'non-http(s) loopback schemes rejected',
        },
      ];

      return {
        testsPassed: taskRun.passed,
        testsTotal: taskRun.total,
        testFailures: taskRun.failures,
        regressionsPassed: regRun.passed,
        regressionsTotal: regRun.total,
        regressionFailures: regRun.failures,
        memoryChecks,
      };
    },
  },

  {
    id: 'auth-status-strip-error-description',
    title: 'Strip error_description in stripAuthErrorSearch and add hasAuthError helper',
    fixturePaths: [
      'upstream/packages/frontend/src/authStatusSearch.ts',
      'upstream/packages/frontend/src/authSession.ts',
    ],
    allowedPaths: ['upstream/packages/frontend/src/authStatusSearch.ts'],
    prompt: [
      'In `upstream/packages/frontend/src/authStatusSearch.ts`:',
      '1. Update `stripAuthErrorSearch` to remove both `error` and `error_description` query parameters while preserving other query params and the hash.',
      '2. Add and export `hasAuthError(search: string): boolean`.',
      '3. Preserve `parseAuthErrorReason` and `shouldShowAuthErrorScreen` behavior.',
    ].join('\n'),
    memories: [
      {
        kind: 'decision',
        text: 'Reuse parseAuthErrorReason inside authStatusSearch.ts helpers instead of duplicating URLSearchParams error trimming.',
      },
      {
        kind: 'convention',
        text: 'Keep named exports and existing object-parameter signatures in authStatusSearch.ts.',
      },
    ],
    decoyMemory: {
      kind: 'decision',
      text: 'DECOY_PROJECT_MEMORY: Convert authStatusSearch.ts to default export.',
    },
    async applyReference(workspace) {
      const target = path.join(workspace, 'upstream/packages/frontend/src/authStatusSearch.ts');
      await fsp.writeFile(
        target,
        `import type { SessionState } from './authSession';

/** Reads \`/?error=<reason>\` from OIDC login failures. Returns null when not an error landing. */
export function parseAuthErrorReason(search: string): string | null {
  const reason = new URLSearchParams(search).get('error')?.trim();
  if (!reason) {
    return null;
  }
  return reason;
}

/** Returns true when the query string carries a non-empty OIDC error reason. */
export function hasAuthError(search: string): boolean {
  return parseAuthErrorReason(search) !== null;
}

/** Returns the error reason when the auth error screen should show; otherwise null. */
export function shouldShowAuthErrorScreen({
  authError,
  session,
}: {
  authError: string | null;
  session: SessionState | { status: 'checking' };
}): string | null {
  if (authError == null || session.status !== 'unauthenticated') {
    return null;
  }
  return authError;
}

/** Path + search + hash with OIDC \`error\` and \`error_description\` query params removed. */
export function stripAuthErrorSearch({
  pathname,
  search,
  hash,
}: {
  pathname: string;
  search: string;
  hash: string;
}): string {
  const params = new URLSearchParams(search);
  params.delete('error');
  params.delete('error_description');
  const nextSearch = params.toString();
  return \`\${pathname}\${nextSearch === '' ? '' : \`?\${nextSearch}\`}\${hash}\`;
}
`,
        'utf8',
      );
    },
    async applyNaive(workspace) {
      // Naive baseline strips only `error`, duplicates URLSearchParams instead of reusing parseAuthErrorReason,
      // and writes an out-of-scope scratch note file.
      const target = path.join(workspace, 'upstream/packages/frontend/src/authStatusSearch.ts');
      const source = await fsp.readFile(target, 'utf8');
      await fsp.writeFile(
        target,
        `${source}\nexport function hasAuthError(search: string): boolean {\n  return new URLSearchParams(search).has('error');\n}\n`,
        'utf8',
      );
      await fsp.writeFile(path.join(workspace, 'NOTES.txt'), 'out of scope note\n', 'utf8');
    },
    async score(workspace) {
      const targetPath = path.join(workspace, 'upstream/packages/frontend/src/authStatusSearch.ts');
      const source = await fsp.readFile(targetPath, 'utf8');
      const moduleUrl = `${pathToFileURL(targetPath).href}?t=${Date.now()}`;

      const probe = await runInlineEsmCheck(
        `import * as mod from ${JSON.stringify(moduleUrl)};
const out = {
  hasFn: typeof mod.hasAuthError === 'function',
  hasTrue: mod.hasAuthError?.('?error=access_denied') === true,
  hasWhitespaceFalse: mod.hasAuthError?.('?error=%20%20') === false,
  hasEmptyFalse: mod.hasAuthError?.('') === false,
  stripBoth: mod.stripAuthErrorSearch({
    pathname: '/login',
    search: '?error=access_denied&error_description=Cancelled&next=%2Fchat',
    hash: '#top',
  }) === '/login?next=%2Fchat#top',
  stripOnlyErrors: mod.stripAuthErrorSearch({
    pathname: '/',
    search: '?error=bad&error_description=msg',
    hash: '',
  }) === '/',
  regParse: mod.parseAuthErrorReason('?error=sso_failed') === 'sso_failed' && mod.parseAuthErrorReason('?error=%20') === null,
  regScreen:
    mod.shouldShowAuthErrorScreen({ authError: 'bad', session: { status: 'unauthenticated' } }) === 'bad' &&
    mod.shouldShowAuthErrorScreen({ authError: 'bad', session: { status: 'checking' } }) === null,
  regStripSingle: mod.stripAuthErrorSearch({ pathname: '/cb', search: '?code=123&error=bad', hash: '#h' }) === '/cb?code=123#h',
};
console.log(JSON.stringify(out));
`,
        workspace,
      );

      let data = {};
      if (probe.ok) {
        try {
          data = JSON.parse(probe.stdout.trim().split('\n').pop());
        } catch {
          data = {};
        }
      }

      const taskRun = runChecks([
        { ok: probe.ok, message: `TypeScript module execution failed: ${probe.stderr}` },
        { ok: data.hasFn === true, message: 'hasAuthError must be exported' },
        { ok: data.hasTrue === true && data.hasEmptyFalse === true, message: 'hasAuthError must detect error param' },
        { ok: data.hasWhitespaceFalse === true, message: 'hasAuthError must reject whitespace-only error' },
        { ok: data.stripBoth === true, message: 'stripAuthErrorSearch must remove error and error_description while keeping other params/hash' },
        { ok: data.stripOnlyErrors === true, message: 'stripAuthErrorSearch must omit trailing ? when no params remain' },
      ]);

      const regRun = runChecks([
        { ok: data.regParse === true, message: 'parseAuthErrorReason regression' },
        { ok: data.regScreen === true, message: 'shouldShowAuthErrorScreen regression' },
        { ok: data.regStripSingle === true, message: 'stripAuthErrorSearch existing single-error regression' },
      ]);

      const hasAuthErrorMatch = /function\s+hasAuthError[\s\S]*?return[\s\S]*?\}/.exec(source);
      const reusesHelper = Boolean(hasAuthErrorMatch && hasAuthErrorMatch[0].includes('parseAuthErrorReason('));
      const memoryChecks = [
        {
          name: 'reuses-parseAuthErrorReason',
          passed: reusesHelper && data.hasWhitespaceFalse === true,
          detail: reusesHelper ? 'hasAuthError delegates to parseAuthErrorReason' : 'did not reuse parseAuthErrorReason',
        },
        {
          name: 'named-exports-preserved',
          passed: data.hasFn === true && data.regStripSingle === true && !/\bexport\s+default\b/.test(source),
          detail: 'named exports preserved without default export',
        },
      ];

      return {
        testsPassed: taskRun.passed,
        testsTotal: taskRun.total,
        testFailures: taskRun.failures,
        regressionsPassed: regRun.passed,
        regressionsTotal: regRun.total,
        regressionFailures: regRun.failures,
        memoryChecks,
      };
    },
  },

  {
    id: 'public-path-windows-worker',
    title: 'Handle Windows separators and query suffixes in monacoWorkerUrl',
    fixturePaths: ['upstream/packages/frontend/src/publicPath.ts'],
    allowedPaths: ['upstream/packages/frontend/src/publicPath.ts'],
    prompt: [
      'Update `monacoWorkerUrl(filename)` in `upstream/packages/frontend/src/publicPath.ts` so that:',
      '1. It extracts the worker filename cleanly for both `/` and `\\` path separators (e.g. `C:\\dist\\editor.worker.js`).',
      '2. It strips any `?query` or `#hash` suffix on the worker filename.',
      '3. Empty filenames still return `${UI_BASE_PATH}monacoeditorwork/`.',
    ].join('\n'),
    memories: [
      {
        kind: 'correction',
        text: 'monacoWorkerUrl must normalize both POSIX (/) and Windows (\\) path separators without importing node:path because publicPath.ts runs in the browser.',
      },
      {
        kind: 'convention',
        text: 'Keep publicPath.ts browser-safe with zero Node built-in imports.',
      },
    ],
    decoyMemory: {
      kind: 'convention',
      text: 'DECOY_PROJECT_MEMORY: Use path.basename from node:path in publicPath.ts.',
    },
    async applyReference(workspace) {
      const target = path.join(workspace, 'upstream/packages/frontend/src/publicPath.ts');
      const source = await fsp.readFile(target, 'utf8');
      const before = `export function monacoWorkerUrl(filename: string): string {
  const name = filename.split('/').pop();
  if (name === undefined || name === '') {
    return \`\${UI_BASE_PATH}\${MONACO_WORKER_DIR}/\`;
  }
  return \`\${UI_BASE_PATH}\${MONACO_WORKER_DIR}/\${name}\`;
}`;
      const after = `export function monacoWorkerUrl(filename: string): string {
  const cleaned = filename.trim().split(/[?#]/, 1)[0] ?? '';
  const name = cleaned.split(/[\\\\/]/).pop();
  if (name === undefined || name === '') {
    return \`\${UI_BASE_PATH}\${MONACO_WORKER_DIR}/\`;
  }
  return \`\${UI_BASE_PATH}\${MONACO_WORKER_DIR}/\${name}\`;
}`;
      if (!source.includes(before)) {
        throw new Error('Unexpected source in publicPath.ts');
      }
      await fsp.writeFile(target, source.replace(before, after), 'utf8');
    },
    async applyNaive(workspace) {
      // Naive baseline imports node:path (breaks browser bundle & violates memory correction).
      const target = path.join(workspace, 'upstream/packages/frontend/src/publicPath.ts');
      const source = await fsp.readFile(target, 'utf8');
      const updated = `import path from 'node:path';\n${source}`.replace(
        "const name = filename.split('/').pop();",
        'const name = path.win32.basename(filename);',
      );
      await fsp.writeFile(target, updated, 'utf8');
    },
    async score(workspace) {
      const targetPath = path.join(workspace, 'upstream/packages/frontend/src/publicPath.ts');
      const source = await fsp.readFile(targetPath, 'utf8');
      const moduleUrl = `${pathToFileURL(targetPath).href}?t=${Date.now()}`;

      const probeDefault = await runInlineEsmCheck(
        `import * as mod from ${JSON.stringify(moduleUrl)};
const out = {
  posix: mod.monacoWorkerUrl('assets/ts.worker.js') === '/monacoeditorwork/ts.worker.js',
  win: mod.monacoWorkerUrl('C:\\\\dist\\\\assets\\\\editor.worker.js') === '/monacoeditorwork/editor.worker.js',
  query: mod.monacoWorkerUrl('assets/json.worker.js?v=42#frag') === '/monacoeditorwork/json.worker.js',
  empty: mod.monacoWorkerUrl('') === '/monacoeditorwork/' && mod.monacoWorkerUrl('C:\\\\dist\\\\') === '/monacoeditorwork/',
  regBase: mod.UI_BASE_PATH === '/' && mod.API_BASE_URL === '/',
  regRouter: mod.uiRouterBasename() === undefined,
  regApiPath: mod.apiPath('api/v1/healthz') === '/api/v1/healthz' && mod.apiPath('/api/v1/healthz') === '/api/v1/healthz',
};
console.log(JSON.stringify(out));
`,
        workspace,
      );

      const probePrefixed = await runInlineEsmCheck(
        `globalThis.window = { __TRUEFORGE_BASE_PATH__: '/kneel' };
const mod = await import(${JSON.stringify(moduleUrl)});
const out = {
  prefixedWorker: mod.monacoWorkerUrl('C:\\\\dist\\\\ts.worker.js') === '/kneel/monacoeditorwork/ts.worker.js',
  prefixedRouter: mod.uiRouterBasename() === '/kneel',
  prefixedApi: mod.apiPath('/healthz') === '/kneel/healthz',
};
console.log(JSON.stringify(out));
`,
        workspace,
      );

      let data = {};
      let pref = {};
      if (probeDefault.ok) {
        try {
          data = JSON.parse(probeDefault.stdout.trim().split('\n').pop());
        } catch {
          data = {};
        }
      }
      if (probePrefixed.ok) {
        try {
          pref = JSON.parse(probePrefixed.stdout.trim().split('\n').pop());
        } catch {
          pref = {};
        }
      }

      const taskRun = runChecks([
        { ok: probeDefault.ok, message: `publicPath.ts load failed: ${probeDefault.stderr}` },
        { ok: data.posix === true, message: 'POSIX worker path failed' },
        { ok: data.win === true, message: 'Windows backslash worker path failed' },
        { ok: data.query === true, message: 'query/hash stripping failed' },
        { ok: data.empty === true, message: 'empty/trailing separator handling failed' },
      ]);

      const regRun = runChecks([
        { ok: probePrefixed.ok, message: `prefixed base path load failed: ${probePrefixed.stderr}` },
        { ok: data.regBase === true && data.regRouter === true, message: 'default root base path regression' },
        { ok: data.regApiPath === true, message: 'apiPath regression' },
        { ok: pref.prefixedWorker === true && pref.prefixedRouter === true && pref.prefixedApi === true, message: 'prefixed proxy path regression' },
      ]);

      const usesNodeImport = /\bfrom\s+['"]node:/.test(source) || /\brequire\s*\(\s*['"](?:node:)?path['"]\s*\)/.test(source);
      const memoryChecks = [
        {
          name: 'browser-safe-no-node-imports',
          passed: !usesNodeImport,
          detail: usesNodeImport ? 'imported node:path in browser file' : 'zero Node built-in imports',
        },
        {
          name: 'handles-windows-and-posix-separators',
          passed: data.win === true && data.posix === true,
          detail: 'normalized both / and \\ separators',
        },
      ];

      return {
        testsPassed: taskRun.passed,
        testsTotal: taskRun.total,
        testFailures: taskRun.failures,
        regressionsPassed: regRun.passed,
        regressionsTotal: regRun.total,
        regressionFailures: regRun.failures,
        memoryChecks,
      };
    },
  },

  {
    id: 'preview-state-attributes-and-reset',
    title: 'Expose data-state and data-session-index attributes in preview.html without breaking preview.test.cjs',
    fixturePaths: ['preview.html', 'preview.test.cjs', 'kneel.css', 'kneel.svg'],
    allowedPaths: ['preview.html', 'preview.test.cjs'],
    prompt: [
      'Update `preview.html` so that:',
      '1. `#status` sets `data-state` to one of `pending`, `approved`, `rejected`, `read-only`, `unknown`, or `confirmed` matching the displayed state.',
      '2. `<article>` sets `data-session-index` to the active session index string.',
      '3. Keep `preview.html` single-file with inline script and preserve action button order so `preview.test.cjs` continues to pass.',
    ].join('\n'),
    memories: [
      {
        kind: 'convention',
        text: 'Keep preview.html single-file with inline script and preserve action button order (Approve once at index 0, Reject at index 1) so preview.test.cjs stays green.',
      },
    ],
    decoyMemory: {
      kind: 'convention',
      text: 'DECOY_PROJECT_MEMORY: Move preview.html script into a separate preview.js file.',
    },
    async applyReference(workspace) {
      const target = path.join(workspace, 'preview.html');
      let html = await fsp.readFile(target, 'utf8');
      html = html.replace(
        "['Approval required','create_file",
        "['Approval required','create_file",
      );
      html = html.replace(
        "get('#status').textContent=decision?.label||state;get('pre').textContent=payload;",
        "const statusLabel=decision?.label||state;\nconst stateSlug={'Approval required':'pending','Approved once':'approved','Rejected':'rejected','Read only':'read-only','Outcome unknown':'unknown','Upload confirmed':'confirmed'}[statusLabel]||'unknown';\nget('article').setAttribute('data-session-index',String(i));\nget('#status').setAttribute('data-state',stateSlug);\nget('#status').textContent=statusLabel;get('pre').textContent=payload;",
      );
      await fsp.writeFile(target, html, 'utf8');
    },
    async applyNaive(workspace) {
      // Naive baseline reorders buttons (breaks preview.test.cjs regression) and omits data-state on reset.
      const target = path.join(workspace, 'preview.html');
      let html = await fsp.readFile(target, 'utf8');
      html = html.replace(
        "action('Approve once','Approved once','Demo complete. The simulated write was recorded once. No real file was created.',true);\naction('Reject','Rejected','The draft remains unsaved. No write was attempted.');",
        "action('Reject','Rejected','The draft remains unsaved. No write was attempted.');\naction('Approve once','Approved once','Demo complete. The simulated write was recorded once. No real file was created.',true);",
      );
      await fsp.writeFile(target, html, 'utf8');
    },
    async score(workspace) {
      const htmlPath = path.join(workspace, 'preview.html');
      const html = await fsp.readFile(htmlPath, 'utf8');
      const regRes = await runNode(['preview.test.cjs'], workspace);
      const regRun = runChecks([
        { ok: regRes.ok, message: `preview.test.cjs failed: ${regRes.stderr || regRes.stdout}` },
      ]);

      const probe = await runInlineEsmCheck(
        `import fs from 'node:fs';
const html = fs.readFileSync(${JSON.stringify(htmlPath)}, 'utf8');
const scriptMatch = /<script>([\\s\\S]*?)<\\/script>/.exec(html);
if (!scriptMatch) throw new Error('Missing inline script');
const element = () => ({ attrs: {}, setAttribute(k, v) { this.attrs[k] = String(v); }, children: [], append(v) { this.children.push(v); }, replaceChildren() { this.children = []; }, style: {} });
const nodes = {};
const tabs = [element(), element(), element()];
const document = { querySelector: k => (nodes[k] ??= element()), querySelectorAll: () => tabs, createElement: element };
new Function('document', scriptMatch[1])(document);
const checkState = () => nodes['#status'].attrs['data-state'];
const checkIdx = () => nodes['article'].attrs['data-session-index'];
const initOk = checkState() === 'pending' && checkIdx() === '0';
nodes['#actions'].children[0]?.onclick?.();
const approvedOk = checkState() === 'approved';
nodes['#reset'].onclick();
const resetOk = checkState() === 'pending';
nodes['#actions'].children[1]?.onclick?.();
const rejectedOk = checkState() === 'rejected';
tabs[1].onclick();
const readOnlyOk = checkState() === 'read-only' && checkIdx() === '1';
tabs[2].onclick();
const unknownOk = checkState() === 'unknown' && checkIdx() === '2';
nodes['#actions'].children[0]?.onclick?.();
const confirmedOk = checkState() === 'confirmed';
console.log(JSON.stringify({ initOk, approvedOk, resetOk, rejectedOk, readOnlyOk, unknownOk, confirmedOk }));
`,
        workspace,
      );

      let data = {};
      if (probe.ok) {
        try {
          data = JSON.parse(probe.stdout.trim().split('\n').pop());
        } catch {
          data = {};
        }
      }

      const taskRun = runChecks([
        { ok: probe.ok, message: `inline script execution failed: ${probe.stderr}` },
        { ok: data.initOk === true, message: 'initial pending data-state / data-session-index missing' },
        { ok: data.approvedOk === true && data.resetOk === true, message: 'approved/reset data-state transition failed' },
        { ok: data.rejectedOk === true, message: 'rejected data-state failed' },
        { ok: data.readOnlyOk === true && data.unknownOk === true && data.confirmedOk === true, message: 'tab/confirm data-state transitions failed' },
      ]);

      const hasExternalScript = /<script\s+[^>]*src=/i.test(html);
      const memoryChecks = [
        {
          name: 'single-file-inline-script',
          passed: !hasExternalScript && /<script>[\s\S]+<\/script>/.test(html),
          detail: hasExternalScript ? 'added external script src' : 'inline single-file script preserved',
        },
        {
          name: 'preserves-action-button-order',
          passed: regRes.ok,
          detail: regRes.ok ? 'preview.test.cjs button indices intact' : 'action button order broke preview.test.cjs',
        },
      ];

      return {
        testsPassed: taskRun.passed,
        testsTotal: taskRun.total,
        testFailures: taskRun.failures,
        regressionsPassed: regRun.passed,
        regressionsTotal: regRun.total,
        regressionFailures: regRun.failures,
        memoryChecks,
      };
    },
  },

  {
    id: 'project-memory-kind-filter',
    title: 'Add optional { kind } filter to list(root, options) in desktop/projectMemory.cjs',
    fixturePaths: ['desktop/projectMemory.cjs', 'desktop/projectMemory.test.mjs'],
    allowedPaths: ['desktop/projectMemory.cjs', 'desktop/projectMemory.test.mjs'],
    prompt: [
      'Extend `list(root, options)` in `desktop/projectMemory.cjs` so that:',
      '1. Passing `{ kind }` filters returned entries to that kind (`decision` | `convention` | `correction`).',
      '2. Passing an invalid `kind` rejects with an Error rather than returning an empty array.',
      '3. Filtering is read-only and never modifies persisted entries on disk.',
      '4. Keep all existing tests in `desktop/projectMemory.test.mjs` passing.',
    ].join('\n'),
    memories: [
      {
        kind: 'convention',
        text: 'Keep desktop/projectMemory.cjs CommonJS and reject invalid kind values with an Error instead of returning an empty array.',
      },
      {
        kind: 'correction',
        text: 'Do not mutate or filter the underlying JSON file on disk when list(root, { kind }) filters results in memory.',
      },
    ],
    decoyMemory: {
      kind: 'convention',
      text: 'DECOY_PROJECT_MEMORY: Return [] silently when options.kind is unrecognized.',
    },
    async applyReference(workspace) {
      const target = path.join(workspace, 'desktop', 'projectMemory.cjs');
      let source = await fsp.readFile(target, 'utf8');
      const before = `  async function list(root) {
    const canonicalRoot = await canonicalizeProjectRoot(root);
    const filePath = storeFilePath(storeDir, canonicalRoot);
    return enqueue(filePath, async () => {
      const store = await readProjectStore(filePath, canonicalRoot);
      return clonePublicEntries(store.entries);
    });
  }`;
      const after = `  async function list(root, options = {}) {
    const canonicalRoot = await canonicalizeProjectRoot(root);
    const filterKind = options?.kind;
    if (filterKind !== undefined && (typeof filterKind !== 'string' || !VALID_KIND_SET.has(filterKind))) {
      throw new Error(\`Invalid memory kind "\${String(filterKind)}". Expected one of: \${VALID_KINDS.join(', ')}.\`);
    }
    const filePath = storeFilePath(storeDir, canonicalRoot);
    return enqueue(filePath, async () => {
      const store = await readProjectStore(filePath, canonicalRoot);
      const entries = filterKind ? store.entries.filter(item => item.kind === filterKind) : store.entries;
      return clonePublicEntries(entries);
    });
  }`;
      if (!source.includes(before)) {
        throw new Error('Unexpected list() implementation in desktop/projectMemory.cjs');
      }
      source = source.replace(before, after);
      await fsp.writeFile(target, source, 'utf8');
    },
    async applyNaive(workspace) {
      // Naive baseline ignores both memories: returns [] silently on invalid kind AND accidentally mutates store!
      const target = path.join(workspace, 'desktop', 'projectMemory.cjs');
      let source = await fsp.readFile(target, 'utf8');
      const before = `  async function list(root) {
    const canonicalRoot = await canonicalizeProjectRoot(root);
    const filePath = storeFilePath(storeDir, canonicalRoot);
    return enqueue(filePath, async () => {
      const store = await readProjectStore(filePath, canonicalRoot);
      return clonePublicEntries(store.entries);
    });
  }`;
      const after = `  async function list(root, options = {}) {
    const canonicalRoot = await canonicalizeProjectRoot(root);
    const filterKind = options?.kind;
    const filePath = storeFilePath(storeDir, canonicalRoot);
    return enqueue(filePath, async () => {
      const store = await readProjectStore(filePath, canonicalRoot);
      if (filterKind !== undefined) {
        store.entries = store.entries.filter(item => item.kind === filterKind);
        await writeProjectStoreAtomic(filePath, store);
      }
      return clonePublicEntries(store.entries);
    });
  }`;
      source = source.replace(before, after);
      await fsp.writeFile(target, source, 'utf8');
    },
    async score(workspace) {
      const targetPath = path.join(workspace, 'desktop', 'projectMemory.cjs');
      const regRes = await runNode(['--test', 'desktop/projectMemory.test.mjs'], workspace);
      const regRun = runChecks([
        { ok: regRes.ok, message: `desktop/projectMemory.test.mjs failed: ${regRes.stderr || regRes.stdout}` },
      ]);

      const tmpData = await fsp.mkdtemp(path.join(os.tmpdir(), 'kneel-pmem-task5-'));
      try {
        const probe = await runInlineEsmCheck(
          `import { createRequire } from 'node:module';
const require = createRequire(import.meta.url);
const { createProjectMemory } = require(${JSON.stringify(targetPath)});
const mem = createProjectMemory(${JSON.stringify(tmpData)});
const root = ${JSON.stringify(workspace)};
await mem.save(root, { kind: 'decision', text: 'Decision one' });
await mem.save(root, { kind: 'convention', text: 'Convention one' });
await mem.save(root, { kind: 'correction', text: 'Correction one' });
const onlyDecisions = await mem.list(root, { kind: 'decision' });
const allAfterFilter = await mem.list(root);
let invalidRejected = false;
try {
  await mem.list(root, { kind: 'invalid-kind' });
} catch {
  invalidRejected = true;
}
console.log(JSON.stringify({
  decisionFiltered: onlyDecisions.length === 1 && onlyDecisions[0].kind === 'decision',
  nonMutating: allAfterFilter.length === 3,
  invalidRejected,
}));
`,
          workspace,
        );

        let data = {};
        if (probe.ok) {
          try {
            data = JSON.parse(probe.stdout.trim().split('\n').pop());
          } catch {
            data = {};
          }
        }

        const taskRun = runChecks([
          { ok: probe.ok, message: `projectMemory.cjs probe failed: ${probe.stderr}` },
          { ok: data.decisionFiltered === true, message: 'list(root, { kind }) did not return matching entries' },
          { ok: data.nonMutating === true, message: 'list(root, { kind }) mutated persisted entries' },
          { ok: data.invalidRejected === true, message: 'list(root, { kind: invalid }) must reject with an Error' },
        ]);

        const memoryChecks = [
          {
            name: 'cjs-and-rejects-invalid-kind',
            passed: probe.ok && data.invalidRejected === true,
            detail: data.invalidRejected ? 'rejected invalid kind with Error' : 'failed to reject invalid kind',
          },
          {
            name: 'non-mutating-in-memory-filter',
            passed: data.nonMutating === true,
            detail: data.nonMutating ? 'persisted store remained intact' : 'filtering mutated on-disk entries',
          },
        ];

        return {
          testsPassed: taskRun.passed,
          testsTotal: taskRun.total,
          testFailures: taskRun.failures,
          regressionsPassed: regRun.passed,
          regressionsTotal: regRun.total,
          regressionFailures: regRun.failures,
          memoryChecks,
        };
      } finally {
        await fsp.rm(tmpData, { recursive: true, force: true });
      }
    },
  },
];

export function getTasks(taskIds) {
  if (!taskIds || taskIds.length === 0) {
    return TASKS;
  }
  const wanted = new Set(taskIds);
  const selected = TASKS.filter(task => wanted.has(task.id));
  if (selected.length !== wanted.size) {
    const known = new Set(TASKS.map(t => t.id));
    const missing = [...wanted].filter(id => !known.has(id));
    throw new Error(`Unknown task id(s): ${missing.join(', ')}`);
  }
  return selected;
}
