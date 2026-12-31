# Kneel step 1 — stock TrueForge on Windows

Pin 4bcd57a509fb339b44edb0465eb3e286888b358b, detached trueforge-baseline worktree. The main trueforge worktree contains existing Kneel changes and was excluded from the application sources. No changes to tracked upstream code, license or database schema.

Node v24.24.0, pnpm 11.8.0 available. The upstream pin requests pnpm 11.16.0. The existing dependency tree was installed with 11.16.0 and includes tsx 4.23.15 and better-sqlite3 13.0.3.

## Reproduction

From the project root in PowerShell, with the two adjacent worktrees present:

```powershell
Set-Location trueforge-baseline
git rev-parse HEAD
git status -sb
node -v
$env:npm_config_manage_package_manager_versions='false'
$env:pnpm_config_pm_on_fail='ignore'
pnpm.cmd -v
$env:HUSKY='0'
pnpm.cmd install --offline --frozen-lockfile --store-dir E:\.pnpm-store
```

Offline installation failed with "[ERR_SQLITE_ERROR] unable to open database file" in pnpm's store index. This is separate from the application migration failure. A dependency junction was denied. The fallback below uses the adjacent installation for external modules. The temporary resolver maps workspace imports back to the stock tree. This verifies the pinned source under a shared dependency installation. It does not establish that a fresh installation succeeds.

The root dev script forces STANDALONE=false. For local SQLite, use the generation commands and server entry point from the package scripts. No credentials or external model are needed for startup. The resolver was saved under the ignored .keel-local directory. Its exact contents are included below.

```powershell
node packages/trueforge-core/scripts/generate-sandbox-scripts.mjs
node packages/trueforge/scripts/generate-local-sandbox-scripts.mjs
node packages/trueforge/scripts/generate-catalog.mjs
$env:STANDALONE='true'
$env:HOST='127.0.0.1'
$env:PORT='18792'
$env:APP_DATA_DIR_SUFFIX='keel-stock'
$env:SQLITE_PATH=(Join-Path (Resolve-Path ..) '.keel-local\stock.sqlite')
$env:NODE_ENV='development'
$env:NODE_PATH=(Resolve-Path ../trueforge/packages/trueforge/node_modules).Path
Set-Location packages/trueforge
node --conditions=trueforge-dev --import ../../../.keel-local/stock-deps.mjs --trace-uncaught src/main.ts
node --conditions=trueforge-dev --import ../../../.keel-local/stock-deps.mjs --input-type=module -e "import {createSqliteDb} from './src/db/sqlite/client.ts';import {migrateSqliteToLatest} from './src/db/migrateSqlite.ts';const db=createSqliteDb(':memory:');try{await migrateSqliteToLatest(db)}finally{await db.destroy()}"
```

## Resolver

```js
import { registerHooks } from 'node:module';
import { register } from '../trueforge/packages/trueforge/node_modules/tsx/dist/esm/api/index.mjs';
const stock = new URL('../trueforge-baseline/', import.meta.url).href;
const installed = new URL('../trueforge/', import.meta.url).href;
const seen = new Set();
registerHooks({
  resolve(spec, ctx, next) {
    if (!ctx.parentURL?.startsWith(stock) || !/^(@|[a-zA-Z])/.test(spec) || spec.includes(':')) return next(spec, ctx);
    const r = next(spec, { ...ctx, parentURL: ctx.parentURL.replace(stock, installed) });
    if (r.url.startsWith(installed + 'packages/') && !r.url.includes('/node_modules/')) {
      const url = r.url.replace(installed, stock);
      const name = url.slice(stock.length).split('/')[1];
      if (!seen.has(name)) {
        console.log('Stock workspace import', url);
        seen.add(name);
      }
      return { ...r, url };
    }
    return r;
  },
});
register();
```

## Observed behavior

First launch without NODE_PATH stopped at a CommonJS lookup for @anthropic-ai/sandbox-runtime/package.json. The final command above uses NODE_PATH for that lookup. The resolver logged trueforge-baseline/packages/trueforge-core/src/core/index.ts and trueforge-baseline/packages/trueforge-sdk/src/index.ts. Stock server exit code 1. The independent in-memory migration test also exited 1 with ERR_UNSUPPORTED_ESM_URL_SCHEME.

```text
17:44:03 warn Local sandbox fallback is unavailable {"reason":"LocalSandboxProvider supports macOS and Linux only (got win32)"}
Failed to start server: Only URLs with a scheme in: file, data, and node are supported by the default ESM loader. On Windows, absolute paths must be valid file:// URLs. Received protocol 'e:'
```

The startup warning concerns the optional local sandbox. The fatal issue is the raw drive-letter TypeScript import in packages/trueforge/src/util/crossPlatform.ts called by the SQLite migration provider. The existing Kneel branch already contains the Windows pathToFileURL adjustment in 7c79168. Keep stock untouched and use Linux for matched unmodified comparisons, or disclose and apply the same platform adjustment on both sides in separate worktrees. The stock frontend dev script also uses POSIX trap. No stock web, chat, approval or recovery result can be inferred from this failed startup. No step 2 work performed.

## Linux follow-up

On 28 December 2026 a clean archive of the same stock pin was installed separately under Ubuntu 24.04 WSL2 with Node 24.13.0 and pnpm 11.16.0. The stock in-memory SQLite migration succeeded and a standalone stock server returned `{"status":"ok","version":"0.0.0"}` from `/healthz` against a local SQLite database. The server was stopped after the check. This does not establish browser, chat, approval or full-server recovery behavior. The narrow F7 fixture comparison and its limits are recorded in [KNEEL_F7_COMPARISON.md](KNEEL_F7_COMPARISON.md).
