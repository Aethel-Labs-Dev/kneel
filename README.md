<p align="center">
  <img src="desktop/icon.png" alt="Kneel logo" width="88" />
</p>

<h1 align="center">Kneel</h1>

<p align="center">
  <strong>A desktop-first coding &amp; operator agent harness built for supervised execution, deep repository context, and safe recovery.</strong>
</p>

<p align="center">
  <a href="https://github.com/Aethel-Labs-Dev/kneel/releases/tag/v0.1.0">Download Desktop v0.1.0 (macOS &amp; Windows)</a> •
  <a href="#why-kneel">Why Kneel</a> •
  <a href="#key-features">Key Features</a> •
  <a href="#run-locally">Run Locally</a> •
  <a href="#verify--evaluate">Verify &amp; Evaluate</a>
</p>

---

## Why Kneel

Most AI coding tools force a bad trade-off: either copy-paste snippets into a stateless chat window, or hand an autonomous agent unchecked shell access and hope nothing breaks mid-run.

**Kneel** gives operators and engineers a native Electron desktop harness where agents understand large codebases deeply, work across local folders, git worktrees, and sandboxes, and surface every consequential action—file edits, shell commands, branch changes, and external context—for explicit review before execution. If a long-running session pauses or fails, Kneel keeps transcripts, recovery state, and repository checks inspectable instead of silently replaying side effects.

---

## Desktop Installers (`v0.1.0`)

Prebuilt desktop installers are published on the [v0.1.0 GitHub Release](https://github.com/Aethel-Labs-Dev/kneel/releases/tag/v0.1.0):

| Platform | Architecture | Artifacts |
| --- | --- | --- |
| **macOS** | Apple Silicon (`arm64`) | `Kneel-0.1.0-arm64.dmg`, `Kneel-0.1.0-arm64-mac.zip` |
| **Windows** | `x64` | `Kneel.Setup.0.1.0.exe` (NSIS installer), `Kneel.0.1.0.exe` (Portable) |

> **Note:** `v0.1.0` builds are currently unsigned (`CSC_IDENTITY_AUTO_DISCOVERY=false`), so macOS Gatekeeper or Windows SmartScreen may prompt for confirmation on first launch.

---

## Key Features

### 1. Eight Prebuilt Workflow Agents
Start productive work on day one with curated starter templates across four categories in the agent library (`starterWorkflowAgents.ts`):

| Category | Agent | Purpose |
| --- | --- | --- |
| **Explore** | `Codebase Explorer` | Read-only mapping of entry points, modules, symbols, and data flow |
| **Build** | `Feature Architect` | Scoped implementation plans, interface contracts, edge cases, and test plans |
| **Build** | `Refactor & Cleanup` | Shared helper extraction, tighter types, and behavior-preserving cleanup |
| **Quality** | `Code & PR Reviewer` | Audits diffs and branches for correctness bugs, regressions, and security gaps |
| **Quality** | `Bug & Failure Debugger` | Reproduces errors from logs/tests, isolates root causes, and verifies minimal fixes |
| **Quality** | `Test & Eval Author` | Authors unit, integration, contract, and recovery tests |
| **Ops & Docs** | `Docs & API Writer` | Writes concise READMEs, onboarding guides, and API specs grounded in source |
| **Ops & Docs** | `CI & Release Ops` | Runs build, lint, typecheck, and smoke checks (ideal for scheduled health runs) |

### 2. Obsidian Workspace, Prompt Composer & Command Palette
- **Prompt Composer (`KneelComposerShell`)**: Guided workflow prompt ideas, runtime/sandbox selector (`KneelRuntimePicker`), and streamlined **Code with project** handoff.
- **Command Palette (`Cmd/Ctrl+K`)**: Jump across sessions, agents, projects, and workspace actions cleanly without leaving the keyboard.

### 3. Local Repository Bridge & Large-Scale Code Intelligence
Open a trusted local folder or clone an HTTPS GitHub URL directly inside the desktop sidebar (`desktop/projects.mjs`, `desktop/preload.cjs`). Folder access and recent workspaces require explicit native dialog confirmation.

- **Files & Hybrid Code Index (`50,000` files)**: Indexes up to **50,000 files** (`256 KiB` per file) combining BM25 lexical search, symbol & reference extraction, import dependency graphs, feature hashing, optional OpenAI-compatible neural embeddings (`2,500`-file batch cap), and `git grep` fallback (`src/kneel/projectIndex.ts`).
- **Git & Worktree Isolation**: Inspect branch state, switch branches, or create isolated git worktrees before risky edits.
- **Project Terminal**: Run bounded commands in the project root with native `Stop` cancellation.
- **On-Device Project Memory**: Store verified project decisions, conventions, and corrections per canonical folder path (`desktop/projectMemory.cjs`), with credential filtering and easy cleanup for stale notes or separate worktrees.

### 4. Consent-First Context & Action Supervision
- **Inspect Before Sharing**: Choosing **Code with project** shows exact code excerpts and device memory notes for review and redaction before clicking **Send task and context**. Normal **Send** keeps repository files out of the prompt.
- **Inspect Before Running**: Proposed file reads, edits, exact replacements, commands, and Git/PR proposals appear above the composer (`src/kneel/consent.ts`). Edits and commands require explicit native approval, including separate confirmation for suggested verification commands.
- **Safe Interruption Handling**: Desktop actions do not silently replay on transcript reload (`src/kneel/actionJournal.ts`), leaving Git status and modified files cleanly inspectable after an interruption.

### 5. Cross-Platform Sandboxes & Multi-Provider Models
- **Local & Cloud Sandboxes**: `LocalSandboxProvider` runs across **macOS**, **Linux** (SRT / Bubblewrap isolation), and **Windows** (`win32`), alongside cloud sandboxes (Daytona).
- **Flexible Model Providers**: Configure providers under **Settings → Models**, including direct API keys (OpenAI, Anthropic, Gemini, xAI, and OpenAI-compatible endpoints) and **OpenRouter** OAuth (**Connect OpenRouter** → **Finish connecting**) to import eligible chat and tool-capable models (including free tiers). Adjust context length, output tokens, and reasoning effort per model under **Advanced**.

---

## Repository Architecture

Kneel splits cleanly into two coordinated branches:

- **`main` (this branch)**: Electron desktop shell (`desktop/main.mjs`, `desktop/preload.cjs`, `desktop/projects.mjs`, `desktop/projectMemory.cjs`), self-contained runtime staging (`desktop/stage-runtime.mjs`, `desktop/rebuild-runtime.mjs`), benchmarks (`benchmark-project/`), and cross-platform CI release workflow (`.github/workflows/release-desktop.yml`).
- **`keel` (`trueforge/`)**: Kneel backend server, Hono HTTP API, SQLite/Postgres persistence, sandbox providers, prebuilt agents, and React frontend (`packages/trueforge`, `packages/trueforge-core`, `packages/trueforge-ui`, `packages/frontend`).

---

## Run Locally

### Prerequisites
- **Node.js 24**
- **pnpm `11.16.0`** (pinned by `trueforge/package.json`)
- *(Optional on Linux for local SRT sandboxing)* `bubblewrap`, `socat`, and `ripgrep`

### Launch Desktop App from Source
```sh
git clone --branch keel --single-branch https://github.com/Aethel-Labs-Dev/kneel.git trueforge
pnpm --dir trueforge install --frozen-lockfile
cp trueforge/packages/trueforge/.env.example trueforge/packages/trueforge/.env
pnpm --dir trueforge build
npm install
npm run desktop
```

The Electron launcher automatically starts the local Kneel server and UI on loopback (`127.0.0.1`) when they are not already running and persists its SQLite database (`db.sqlite`) locally.

### Build Standalone Desktop Installers
After building `trueforge/`:

```sh
npm run build:desktop:runtime
node desktop/rebuild-runtime.mjs
npm run dist:mac   # macOS arm64 (.dmg + .zip in dist-electron/)
npm run dist:win   # Windows x64 (NSIS + Portable .exe in dist-electron/)
```

---

## Verify & Evaluate

- **Desktop & project bridge unit tests:** `npm run test:projects` (or `node --test desktop/*.test.mjs`)
- **Electron desktop smoke test:** `npm run smoke:projects` (wrap with `xvfb-run -a` on headless Linux)
- **Coding harness reference evaluation:** `npm run eval:projects` (see [benchmark-project/README.md](benchmark-project/README.md))
- **Recovery, consent & provider tests:** `npm run test:kneel`
- **No-key controlled recovery demo:** `npm run demo` (launches a temporary loopback draft review flow with fixture storage)

---

## Documentation & Origins

- [Kneel Progress & Evidence](docs/KNEEL_PROGRESS.md)
- [Kneel Scope](docs/KNEEL_SCOPE.md) & [Implementation Plan](docs/KNEEL_IMPLEMENTATION_PLAN.md)
- [Coding Benchmark Harness](benchmark-project/README.md)
- `preview.html`: Standalone offline prototype covering three static review scenarios in memory.
- `upstream/`: Reference baseline from `truefoundry/trueforge` (`4bcd57a509fb339b44edb0465eb3e286888b358b`) under `upstream/LICENSE`; `npm run stage` and `npm run import` preserve the original bootstrap utilities.
