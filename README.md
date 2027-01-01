# Kneel

The `main` branch contains the desktop launcher. The active app is on `keel` and belongs in a separate checkout at `trueforge/` inside this folder. On a fresh launcher checkout, run these commands with Node 24 and the pnpm version pinned by the app.

```sh
git clone --branch keel --single-branch https://github.com/Aethel-Labs-Dev/kneel.git trueforge
pnpm --dir trueforge install --frozen-lockfile
cp trueforge/packages/trueforge/.env.example trueforge/packages/trueforge/.env
pnpm --dir trueforge build
npm install
npm run desktop
```

The desktop shell starts the local server and UI when they are not already running.

Connect any model provider under **Settings → Models** to start. Tools are optional.

Direct xAI and OpenRouter remain available alongside the other providers. For a direct xAI key, configure **xAI** in Models or during onboarding. For OpenRouter, choose **Connect OpenRouter**, authorize the account, then choose **Finish connecting** in Kneel. That flow imports eligible OpenRouter chat models that output text and support tools, including free models when the account can use them. Grok is optional. Use **Edit** on a provider and expand a model’s **Advanced** settings to change its context length, output limit or reasoning effort. OpenRouter usage is billed to the connected OpenRouter account.

## Work on an existing project

Build the matching `keel` checkout first. In the desktop sidebar choose **Open project**, select a trusted local folder or clone an HTTPS GitHub URL, and confirm the folder in the native dialog. For a private clone, configure your Git credential manager first. Recent folders require approval again when reopened. The browser-only app has no native filesystem bridge.

- **Files** browses text and searches for symbols, references and related code. The local index updates on demand. It uses lexical and concept matching, import relationships and feature hashing. It can miss dynamic imports, aliases and unfamiliar terminology. It indexes up to 2,000 files of at most 256 KiB each and flags truncated project context.
- **Git** switches local branches and creates branches or worktrees. Use a separate worktree for risky changes. Review uncommitted changes before switching.
- **Terminal** runs one command at a time with Stop and bounded output on completion. It uses the system shell, including cmd.exe on Windows. It has no interactive stdin. Each command starts in the project folder and runs with your OS permissions, including access outside the folder and to the network. This is separate from the server sandbox.
- **Memory** stores verified decisions, conventions and corrections on this device under the canonical folder path. A new worktree has its own notes. Remove stale notes here. Filtering cannot identify every secret.

### Ask the agent to change code

Type a task in the chat composer and select **Code with project**. Review and redact the excerpts and notes, then select **Send task and context**. Normal Send leaves the project out. Optionally allow up to three follow-up indexed searches to share snippets with the model automatically. Use a new chat when changing projects if previous code should stay out of the model context. Previously shared information stays in the chat.

The model can propose searches, file reads, exact text replacements, new files, commands and Git reviews. Each proposal appears above the composer. Inspect it before proceeding. Edits and commands also require native approval, including a separate prompt for a suggested verification command. Review the result before sharing it for diagnosis or repair. When requested, the agent can propose Git commits and GitHub CLI pull requests through this same command flow. Git and an authenticated `gh` are required for those operations. Review the remote, branch, files and proposed publication carefully.

If an operation is interrupted, inspect Git status and the affected files before continuing. Desktop actions do not use the server action journal. Reopening a transcript does not replay actions. If the model responds with plain text or malformed proposals, ask again using **Code with project**.

### Verify the workspace

Run `npm run test:projects` for desktop and evaluation tests. With the app built, run `npm run smoke:projects` (under `xvfb-run -a` on headless Linux) for a sandboxed Electron test using temporary files and simulated native dialog responses. Run `npm run eval:projects` to validate the five reference solutions. The reference score measures the harness. See [coding evaluations](benchmark-project/README.md) for comparing actual agent commands on disposable fixtures.

## Controlled recovery demo

The active implementation is inside the `trueforge` checkout. Keep that checkout in place. The import and stage commands below are for the original branding bootstrap only and do not reproduce the recovery work.

From this folder, run `npm run demo` and open the loopback URL printed by the process. The local review page lets you approve or reject a single release-notes draft. It uses temporary fixture storage and requires no real provider or credentials. Use Ctrl+C to stop the demo. A new launch creates a new draft.

Run `npm run test:kneel` for the isolated recovery, consent and provider connection tests. See [progress and evidence](docs/KNEEL_PROGRESS.md) for the separate TrueForge timeout and UI replay checks.

## Original prototype

Open preview.html directly for three offline review scenarios. Decisions exist only in memory. This prototype is separate from the live host.

The upstream folder contains 25 selected files from truefoundry/trueforge commit 4bcd57a509fb339b44edb0465eb3e286888b358b under upstream/LICENSE. Keep the originals unchanged. npm run stage creates a disposable branded host sample in staged. It does not contain the monorepo dependencies.

To reproduce the original branding bootstrap, run npm run import on a fresh checkout, then pnpm --dir trueforge install --frozen-lockfile and npm run dev. Use Node 24 and the pnpm version pinned in upstream/package.json. The import prepares a separate detached checkout with uncommitted branding edits and refuses a dirty checkout. It does not publish anything. The full host still uses TrueForge UI, approvals, server, SDK, storage and authentication. The session inspector prototype is not registered as a live route.
