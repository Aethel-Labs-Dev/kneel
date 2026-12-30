# Kneel

Workspace admins can choose **Connect Grok with OpenRouter** during setup or under **Settings → Models**. After authorizing on OpenRouter, choose **Finish connecting** in Kneel. The available Grok chat models appear in the model picker. Use **Edit** on the OpenRouter provider and expand a model’s **Advanced** settings to change its context length, output limit or reasoning effort. This connection shares the OpenRouter account’s credits with the workspace. The direct xAI API key option is also available.

## Controlled recovery demo

The active implementation is inside the `trueforge` checkout. Keep that checkout in place. The import and stage commands below are for the original branding bootstrap only and do not reproduce the recovery work.

From this folder, run `npm run demo` and open the loopback URL printed by the process. The local review page lets you approve or reject a single release-notes draft. It uses temporary fixture storage and requires no real provider or credentials. Use Ctrl+C to stop the demo. A new launch creates a new draft.

Run `npm run test:kneel` for the isolated recovery, consent and provider connection tests. See [progress and evidence](docs/KNEEL_PROGRESS.md) for the separate TrueForge timeout and UI replay checks.

## Original prototype

Open preview.html directly for three offline review scenarios. Decisions exist only in memory. This prototype is separate from the live host.

The upstream folder contains 25 selected files from truefoundry/trueforge commit 4bcd57a509fb339b44edb0465eb3e286888b358b under upstream/LICENSE. Keep the originals unchanged. npm run stage creates a disposable branded host sample in staged. It does not contain the monorepo dependencies.

With GitHub and npm connectivity, run npm run import on a fresh checkout, then pnpm --dir trueforge install --frozen-lockfile and npm run dev. Use Node 24 and the pnpm version pinned in upstream/package.json. The import prepares a separate detached checkout with uncommitted branding edits and refuses a dirty checkout. It does not publish anything. The full host still uses TrueForge UI, approvals, server, SDK, storage and authentication. The session inspector prototype is not registered as a live route.
