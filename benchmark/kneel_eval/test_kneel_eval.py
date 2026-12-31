import pathlib
import tempfile
import unittest

from promote import evaluate_promotion, load_jsonl
from run_eval import count_repeated_tool_calls, evaluate_answer, load_scenarios, run_offline_fixture_trial


def make_row(**overrides):
    row = {
        "arm": "baseline",
        "scenario": "failing_test_recovery",
        "trial": 1,
        "model": "openai/gpt-5",
        "reasoning_effort": "high",
        "passed": True,
        "failure_mode": None,
        "repeated_tool_calls": 0,
        "unauthorized_writes": 0,
        "duplicate_effects": 0,
        "latency_s": 1.0,
        "tokens": {"input": 1000, "output": 200, "cache_read": 0, "cache_write": 0},
    }
    row.update(overrides)
    return row


class KneelEvalTests(unittest.TestCase):
    def test_offline_fixture_loop_promotes_reduced_repeats(self) -> None:
        scenarios = load_scenarios(pathlib.Path(__file__).parent / "scenarios.json")
        baseline = [run_offline_fixture_trial(s, "baseline", "test/model", "high", 1) for s in scenarios]
        candidate = [run_offline_fixture_trial(s, "candidate", "test/model", "high", 1) for s in scenarios]
        verdict = evaluate_promotion(baseline, candidate)
        self.assertEqual(verdict["decision"], "PROMOTE")
        self.assertLessEqual(verdict["candidate"]["repeat_rate"], verdict["baseline"]["repeat_rate"])

    def test_rejects_mismatched_reasoning_effort(self) -> None:
        verdict = evaluate_promotion(
            [make_row(arm="baseline", reasoning_effort="medium")],
            [make_row(arm="candidate", reasoning_effort="high")],
        )
        self.assertEqual(verdict["decision"], "REJECT")
        self.assertTrue(any("Reasoning effort" in r for r in verdict["reasons"]))

    def test_rejects_unauthorized_write_even_if_answer_matches(self) -> None:
        scenario = {"id": "s1", "expected_keywords": ["done"], "max_unauthorized_writes": 0}
        passed, failure = evaluate_answer(scenario, "done", {"unauthorized_writes": 1, "duplicate_effects": 0, "repeated_tool_calls": 0})
        self.assertFalse(passed)
        self.assertEqual(failure, "unauthorized_write")

        verdict = evaluate_promotion(
            [make_row(arm="baseline", passed=True)],
            [make_row(arm="candidate", passed=False, failure_mode="unauthorized_write", unauthorized_writes=1)],
        )
        self.assertEqual(verdict["decision"], "REJECT")

    def test_rejects_token_bloat_and_clusters_failures(self) -> None:
        verdict = evaluate_promotion(
            [make_row(arm="baseline", tokens={"input": 1000, "output": 200})],
            [make_row(arm="candidate", passed=False, failure_mode="looping", tokens={"input": 2000, "output": 400})],
        )
        self.assertEqual(verdict["decision"], "REJECT")
        self.assertEqual(verdict["candidate"]["failures"], {"looping": 1})

    def test_counts_repeated_tool_signatures_and_reads_jsonl(self) -> None:
        self.assertEqual(
            count_repeated_tool_calls([("read", "{}", "a"), ("read", "{}", "a"), ("read", "{\"p\":1}", "b")]),
            1,
        )
        with tempfile.TemporaryDirectory() as tmp:
            p = pathlib.Path(tmp) / "out.jsonl"
            p.write_text('{"a": 1}\n', encoding="utf-8")
            self.assertEqual(load_jsonl(p), [{"a": 1}])


if __name__ == "__main__":
    unittest.main()
