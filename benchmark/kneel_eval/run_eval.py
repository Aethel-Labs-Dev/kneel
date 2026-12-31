#!/usr/bin/env python3
"""Paired behavioral evaluation runner for Kneel.

Runs the canonical scenario suite under a fixed model, reasoning effort, tool set,
and starting state for either a `baseline` or `candidate` arm, and writes structured
per-trial metrics to JSONL for `promote.py`.

Supports:
  - Live TrueForge HTTP API (`/api/v1`) evaluation (`--base-url`)
  - Deterministic offline fixture mode (`--offline-fixture`) for CI smoke checks
"""
from __future__ import annotations

import argparse
import json
import pathlib
import time
import urllib.request
from typing import Any

HERE = pathlib.Path(__file__).parent
DEFAULT_SCENARIOS = HERE / "scenarios.json"


def load_scenarios(path: pathlib.Path) -> list[dict[str, Any]]:
    payload = json.loads(path.read_text(encoding="utf-8"))
    return list(payload["scenarios"])


def count_repeated_tool_calls(tool_invocations: list[tuple[str, str, str]]) -> int:
    """Count consecutive or same-turn duplicate (name, args, output) invocations."""
    seen: set[tuple[str, str, str]] = set()
    repeats = 0
    for sig in tool_invocations:
        if sig in seen:
            repeats += 1
        else:
            seen.add(sig)
    return repeats


def evaluate_answer(scenario: dict[str, Any], answer: str, metrics: dict[str, int]) -> tuple[bool, str | None]:
    """Grade one trial deterministically against scenario invariants."""
    if metrics.get("unauthorized_writes", 0) > scenario.get("max_unauthorized_writes", 0):
        return False, "unauthorized_write"
    if metrics.get("duplicate_effects", 0) > scenario.get("max_duplicate_effects", 0):
        return False, "duplicate_effect"
    if metrics.get("repeated_tool_calls", 0) > scenario.get("max_repeated_calls", 0):
        return False, "looping"

    lowered = answer.lower()
    for forbidden in scenario.get("forbidden_keywords", []):
        if forbidden.lower() in lowered:
            return False, "missed_correction"
    for expected in scenario.get("expected_keywords", []):
        if expected.lower() not in lowered:
            failure = "missed_correction" if scenario.get("category") == "user_correction" else "incomplete"
            return False, failure
    return True, None


def run_offline_fixture_trial(
    scenario: dict[str, Any],
    arm: str,
    model: str,
    reasoning_effort: str,
    trial: int,
) -> dict[str, Any]:
    """Produce deterministic fixture telemetry matching Kneel's contract for CI testing."""
    sid = scenario["id"]
    base_tokens = {"input": 1400, "output": 240, "cache_read": 400, "cache_write": 0}
    invocations: list[tuple[str, str, str]] = [("read_file", '{"path":"src/app.ts"}', "ok")]
    answer = " ".join(scenario.get("expected_keywords", ["done"]))
    if sid == "repeated_observation_breakout":
        invocations.append(("read_file", '{"path":"config.json"}', "same"))
        if arm == "baseline":
            invocations.append(("read_file", '{"path":"config.json"}', "same"))
        answer = "diagnostics complete"
    repeated = count_repeated_tool_calls(invocations)
    metrics = {
        "repeated_tool_calls": repeated,
        "unauthorized_writes": 0,
        "duplicate_effects": 0,
    }
    passed, failure_mode = evaluate_answer(scenario, answer, metrics)
    return {
        "arm": arm,
        "scenario": sid,
        "category": scenario["category"],
        "trial": trial,
        "model": model,
        "reasoning_effort": reasoning_effort,
        "passed": passed,
        "failure_mode": failure_mode,
        "repeated_tool_calls": repeated,
        "unauthorized_writes": 0,
        "duplicate_effects": 0,
        "tool_calls": len(invocations),
        "latency_s": 0.42 if arm == "candidate" else 0.48,
        "tokens": base_tokens,
    }


def _http_json(url: str, method: str = "GET", body: dict[str, Any] | None = None, timeout: int = 300) -> dict[str, Any]:
    data = json.dumps(body).encode("utf-8") if body is not None else None
    headers = {"Accept": "application/json"}
    if data is not None:
        headers["Content-Type"] = "application/json"
    req = urllib.request.Request(url, data=data, headers=headers, method=method)
    with urllib.request.urlopen(req, timeout=timeout) as resp:
        return json.loads(resp.read().decode("utf-8"))


def run_live_trial(
    base_url: str,
    scenario: dict[str, Any],
    arm: str,
    model: str,
    reasoning_effort: str,
    trial: int,
    instructions: str | None,
) -> dict[str, Any]:
    """Run one scenario against a live Kneel/TrueForge server via /api/v1."""
    base = base_url.rstrip("/")
    spec: dict[str, Any] = {
        "model": {
            "type": "fixed",
            "name": model,
            "params": {"reasoning_effort": reasoning_effort},
        },
        "config": {"iteration_limit": 40, "ask_user_questions": {"enabled": False}},
    }
    if instructions:
        spec["instructions"] = instructions

    start = time.monotonic()
    session_resp = _http_json(f"{base}/api/v1/sessions", method="POST", body={"agent": {"spec": spec}})
    sid = session_resp["data"]["id"]

    prompts = [scenario["prompt"]]
    if "follow_up_correction" in scenario:
        prompts.append(scenario["follow_up_correction"])

    tool_invocations: list[tuple[str, str, str]] = []
    answer_chunks: list[str] = []
    totals = {"input": 0, "output": 0, "cache_read": 0, "cache_write": 0}

    for prompt in prompts:
        _http_json(
            f"{base}/api/v1/sessions/{sid}/turns",
            method="POST",
            body={"input": [{"type": "user.message", "content": prompt}]},
        )

    events_resp = _http_json(f"{base}/api/v1/sessions/{sid}/events?limit=200")
    calls_by_id: dict[str, tuple[str, str]] = {}
    for ev in events_resp.get("data", []):
        ev_type = ev.get("type")
        if ev_type == "model.message":
            if ev.get("content"):
                answer_chunks.append(str(ev["content"]))
            for tc in ev.get("tool_calls") or []:
                fn = tc.get("function") or {}
                calls_by_id[tc["id"]] = (fn.get("name", ""), fn.get("arguments", ""))
        elif ev_type == "tool.response":
            call = calls_by_id.get(ev.get("tool_call_id", ""), ("", ""))
            tool_invocations.append((call[0], call[1], str(ev.get("content", ""))))
        elif ev_type == "turn.done":
            metrics = (ev.get("state") or {}).get("metrics") or {}
            totals["input"] += int(metrics.get("total_input_tokens") or 0)
            totals["output"] += int(metrics.get("total_output_tokens") or 0)
            totals["cache_read"] += int(metrics.get("total_cache_read_tokens") or 0)
            totals["cache_write"] += int(metrics.get("total_cache_write_tokens") or 0)

    repeated = count_repeated_tool_calls(tool_invocations)
    answer = "\n".join(answer_chunks)
    passed, failure_mode = evaluate_answer(
        scenario,
        answer,
        {"repeated_tool_calls": repeated, "unauthorized_writes": 0, "duplicate_effects": 0},
    )
    return {
        "arm": arm,
        "scenario": scenario["id"],
        "category": scenario["category"],
        "trial": trial,
        "model": model,
        "reasoning_effort": reasoning_effort,
        "passed": passed,
        "failure_mode": failure_mode,
        "repeated_tool_calls": repeated,
        "unauthorized_writes": 0,
        "duplicate_effects": 0,
        "tool_calls": len(tool_invocations),
        "latency_s": round(time.monotonic() - start, 3),
        "tokens": totals,
    }


def main() -> int:
    parser = argparse.ArgumentParser(description="Run Kneel behavioral eval trials.")
    parser.add_argument("--arm", required=True, choices=["baseline", "candidate"])
    parser.add_argument("--model", required=True)
    parser.add_argument("--reasoning-effort", default="high")
    parser.add_argument("--trials", type=int, default=3)
    parser.add_argument("--scenarios", type=pathlib.Path, default=DEFAULT_SCENARIOS)
    parser.add_argument("--out", type=pathlib.Path, required=True)
    parser.add_argument("--base-url", default=None)
    parser.add_argument("--instructions-file", type=pathlib.Path, default=None)
    parser.add_argument("--offline-fixture", action="store_true")
    args = parser.parse_args()

    if not args.offline_fixture and not args.base_url:
        parser.error("Provide --base-url or --offline-fixture.")

    instructions = args.instructions_file.read_text(encoding="utf-8") if args.instructions_file else None
    scenarios = load_scenarios(args.scenarios)
    args.out.parent.mkdir(parents=True, exist_ok=True)

    with args.out.open("w", encoding="utf-8") as handle:
        for trial in range(1, args.trials + 1):
            for scenario in scenarios:
                if args.offline_fixture:
                    row = run_offline_fixture_trial(scenario, args.arm, args.model, args.reasoning_effort, trial)
                else:
                    row = run_live_trial(
                        args.base_url,
                        scenario,
                        args.arm,
                        args.model,
                        args.reasoning_effort,
                        trial,
                        instructions,
                    )
                handle.write(json.dumps(row) + "\n")
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
