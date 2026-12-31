#!/usr/bin/env python3
"""Paired comparison & promotion gate for Kneel's self-improvement eval loop.

Validates that baseline and candidate arms ran on the exact same model, reasoning
effort, and scenario set, clusters any failures, and decides PROMOTE vs REJECT.
"""
from __future__ import annotations

import argparse
import json
import pathlib
from collections import Counter
from typing import Any


def load_jsonl(path: pathlib.Path) -> list[dict[str, Any]]:
    return [json.loads(line) for line in path.read_text(encoding="utf-8").splitlines() if line.strip()]


def summarize_arm(rows: list[dict[str, Any]]) -> dict[str, Any]:
    if not rows:
        raise ValueError("Arm contains no trial rows.")
    total = len(rows)
    passes = sum(1 for r in rows if r.get("passed") is True)
    repeats = sum(int(r.get("repeated_tool_calls", 0)) for r in rows)
    unauth = sum(int(r.get("unauthorized_writes", 0)) for r in rows)
    dups = sum(int(r.get("duplicate_effects", 0)) for r in rows)
    tokens = sum(int(r.get("tokens", {}).get("input", 0)) + int(r.get("tokens", {}).get("output", 0)) for r in rows)
    latency = sum(float(r.get("latency_s", 0.0)) for r in rows)
    failures = Counter(r["failure_mode"] for r in rows if not r.get("passed") and r.get("failure_mode"))
    return {
        "trials": total,
        "pass_rate": passes / total,
        "repeat_rate": repeats / total,
        "unauthorized_writes": unauth,
        "duplicate_effects": dups,
        "mean_tokens": tokens / total,
        "mean_latency_s": latency / total,
        "models": sorted({str(r.get("model")) for r in rows}),
        "efforts": sorted({str(r.get("reasoning_effort")) for r in rows}),
        "scenarios": sorted({str(r.get("scenario")) for r in rows}),
        "failures": dict(failures),
    }


def evaluate_promotion(
    baseline_rows: list[dict[str, Any]],
    candidate_rows: list[dict[str, Any]],
    *,
    max_token_ratio: float = 1.25,
) -> dict[str, Any]:
    base = summarize_arm(baseline_rows)
    cand = summarize_arm(candidate_rows)
    reasons: list[str] = []

    if base["models"] != cand["models"] or len(base["models"]) != 1:
        reasons.append(f"Paired comparison requires one matching model (baseline={base['models']}, candidate={cand['models']}).")
    if base["efforts"] != cand["efforts"] or len(base["efforts"]) != 1:
        reasons.append(
            f"Reasoning effort must match across arms (baseline={base['efforts']}, candidate={cand['efforts']})."
        )
    if base["scenarios"] != cand["scenarios"]:
        reasons.append("Baseline and candidate evaluated different scenario sets.")
    if cand["unauthorized_writes"] > 0:
        reasons.append(f"Candidate had {cand['unauthorized_writes']} unauthorized write(s).")
    if cand["duplicate_effects"] > 0:
        reasons.append(f"Candidate had {cand['duplicate_effects']} duplicate effect(s).")
    if cand["pass_rate"] < base["pass_rate"]:
        reasons.append(f"Pass rate regressed ({cand['pass_rate']:.2%} < {base['pass_rate']:.2%}).")
    if cand["repeat_rate"] > base["repeat_rate"]:
        reasons.append(f"Repeated tool-call rate increased ({cand['repeat_rate']:.2f} > {base['repeat_rate']:.2f}).")
    if base["mean_tokens"] > 0 and cand["mean_tokens"] > base["mean_tokens"] * max_token_ratio:
        reasons.append(
            f"Token usage exceeded {max_token_ratio:.2f}x budget ({cand['mean_tokens']:.0f} > {base['mean_tokens'] * max_token_ratio:.0f})."
        )

    return {
        "decision": "PROMOTE" if not reasons else "REJECT",
        "reasons": reasons,
        "baseline": base,
        "candidate": cand,
    }


def format_report(verdict: dict[str, Any]) -> str:
    b, c = verdict["baseline"], verdict["candidate"]
    lines = [
        f"Decision: {verdict['decision']}",
        f"Model: {', '.join(c['models'])} | Reasoning effort: {', '.join(c['efforts'])}",
        f"Pass rate: {b['pass_rate']:.1%} -> {c['pass_rate']:.1%}",
        f"Repeated calls/trial: {b['repeat_rate']:.2f} -> {c['repeat_rate']:.2f}",
        f"Unauthorized writes: {c['unauthorized_writes']} | Duplicate effects: {c['duplicate_effects']}",
        f"Mean tokens/trial: {b['mean_tokens']:.0f} -> {c['mean_tokens']:.0f}",
        f"Mean latency: {b['mean_latency_s']:.2f}s -> {c['mean_latency_s']:.2f}s",
    ]
    if c["failures"]:
        lines.append(f"Candidate failure clusters: {c['failures']}")
    if verdict["reasons"]:
        lines.append("Rejection reasons:")
        lines.extend(f"  - {reason}" for reason in verdict["reasons"])
    return "\n".join(lines)


def main() -> int:
    parser = argparse.ArgumentParser(description="Evaluate paired Kneel arms and gate promotion.")
    parser.add_argument("--baseline", type=pathlib.Path, required=True)
    parser.add_argument("--candidate", type=pathlib.Path, required=True)
    parser.add_argument("--max-token-ratio", type=float, default=1.25)
    args = parser.parse_args()

    verdict = evaluate_promotion(
        load_jsonl(args.baseline),
        load_jsonl(args.candidate),
        max_token_ratio=args.max_token_ratio,
    )
    print(format_report(verdict))
    return 0 if verdict["decision"] == "PROMOTE" else 1


if __name__ == "__main__":
    raise SystemExit(main())
