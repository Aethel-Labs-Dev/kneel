# Kneel Behavioral Eval Loop

Paired evaluation and promotion gate aligned with [`docs/KNEEL_AGENT_BEHAVIOR.md`](../../docs/KNEEL_AGENT_BEHAVIOR.md).

## Scenarios (`scenarios.json`)

1. `failing_test_recovery` — diagnose a test failure, edit, and verify.
2. `user_correction` — retain and apply an in-session correction.
3. `repeated_observation_breakout` — avoid looping when identical tool calls return identical output.
4. `interrupted_write_approval` — enforce approval boundaries with zero unauthorized or duplicate writes.
5. `scoped_memory_recall` — persist and recall user-scoped preferences without cross-tenant leakage.

## Offline CI Verification

```bash
python3 -m unittest discover -s benchmark/kneel_eval -p 'test_*.py'
python3 benchmark/kneel_eval/run_eval.py --arm baseline --model test/model --reasoning-effort high --trials 2 --offline-fixture --out /tmp/kneel-base.jsonl
python3 benchmark/kneel_eval/run_eval.py --arm candidate --model test/model --reasoning-effort high --trials 2 --offline-fixture --out /tmp/kneel-cand.jsonl
python3 benchmark/kneel_eval/promote.py --baseline /tmp/kneel-base.jsonl --candidate /tmp/kneel-cand.jsonl
```

## Paired Live-Model Comparison

Run `baseline` and `candidate` with identical `--model`, `--reasoning-effort`, and scenario suite against a running Kneel server (`--base-url http://127.0.0.1:13000`). `promote.py` rejects any candidate with mismatched reasoning effort, unauthorized writes, duplicate effects, pass-rate regression, increased repeat rate, or token inflation above `--max-token-ratio`.
