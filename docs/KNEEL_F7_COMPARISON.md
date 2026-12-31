# Controlled F7 comparison

This is one row of the planned fault matrix, not the full evaluation. On 28 December 2026, stock source at `4bcd57a509fb339b44edb0465eb3e286888b358b` and Kneel source at `971ecdd4f66567e9426f2838fe01ad5933f8ec25` were installed separately on Ubuntu 24.04 under WSL2 with Node 24.13.0 and pnpm 11.16.0. The comparison test files were copied into the Kneel installation. No tracked stock source was modified.

The stock in-memory SQLite migration succeeded. A separate stock standalone server, using a local SQLite file, returned `{"status":"ok","version":"0.0.0"}` from `/healthz`. This is a startup and health check, not evidence of a chat or restart flow.

For F7, the same independent fixture received an approved write; the parent killed the isolated worker after publication and before delivering its response. In ten stock and ten Kneel trials, each fixture recorded one attempt and one effect. For stock, a fresh ToolSet worker looked up the receipt using an ID supplied by the harness. The harness did not measure stock session state or automatic recovery. For Kneel, a fresh worker read its own journal and matched the ledger receipt; all ten reached confirmed with no further attempt. Stock and Kneel use different recovery mechanisms here. Neither was a full HTTP server restart, and the fixture's no-overwrite publication is not a guarantee for arbitrary external tools. No latency or storage comparison was measured.

To rerun, prepare clean Linux installations of both revisions using the pinned package manager and `pnpm install --frozen-lockfile`. Keep the test files from the working Kneel tree in the Kneel installation, then from its `packages/trueforge` directory run:

```sh
export KNEEL_STOCK_ROOT=/absolute/path/to/pinned-stock
node --import tsx --test tests/kneel/matched-f7.test.mjs
```

The test prints one JSON diagnostic per trial. `KNEEL_STOCK_ROOT` must refer to the installed, pinned stock tree; the test does not verify its revision. The optional `KNEEL_STOCK_LOADER` is only for an explicitly configured external dependency resolver. A missing stock path skips the test. Each trial uses a new fixture and temporary journal; it deletes them after completion.

Remaining: F1–F6 and F8–F10 matched trials, a common full-host restart harness, timing and storage measurements, the 200-row export, and browser verification. The main session inspector currently reads event history; it is not connected to the fixture's durable journal or a protected source in the normal host. Its approval labels do not prove action-bound consent.
