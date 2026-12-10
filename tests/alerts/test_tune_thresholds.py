"""Verdict logic of scripts/tune_thresholds.py (pure functions, no stack needed)."""
import pathlib
import sys
import unittest

sys.path.insert(0, str(pathlib.Path(__file__).resolve().parents[2] / "scripts"))
import tune_thresholds as t  # noqa: E402

GT = {"comparator": "gt", "threshold": 0.4}
LT = {"comparator": "lt", "threshold": 0.8}


class Assess(unittest.TestCase):
    def test_threshold_between_is_ok(self):
        verdict, suggestion = t.assess(GT, healthy=0.2, fault=0.6)
        self.assertTrue(verdict.startswith("OK"))
        self.assertIsNone(suggestion)

    def test_healthy_above_threshold_is_false_positive_risk(self):
        verdict, suggestion = t.assess(GT, healthy=0.45, fault=0.9)
        self.assertTrue(verdict.startswith("FALSE-POSITIVE"))
        self.assertEqual(suggestion, 0.68)

    def test_fault_below_threshold_misses(self):
        verdict, suggestion = t.assess(GT, healthy=0.1, fault=0.3)
        self.assertTrue(verdict.startswith("MISSES"))
        self.assertEqual(suggestion, 0.2)

    def test_thin_margin_gets_midpoint(self):
        verdict, suggestion = t.assess(GT, healthy=0.397, fault=0.437)
        self.assertTrue(verdict.startswith("THIN MARGIN"))
        self.assertEqual(suggestion, 0.42)

    def test_overlap_gives_no_suggestion(self):
        verdict, suggestion = t.assess(GT, healthy=0.5, fault=0.48)
        self.assertTrue(verdict.startswith("NO SEPARATION"))
        self.assertIsNone(suggestion)

    def test_binary_signal_at_zero_is_ok(self):
        verdict, suggestion = t.assess({"comparator": "gt", "threshold": 0.0}, healthy=0.0, fault=1.0)
        self.assertTrue(verdict.startswith("OK"))
        self.assertIsNone(suggestion)

    def test_lt_comparator_mirrors(self):
        self.assertTrue(t.assess(LT, healthy=0.97, fault=0.5)[0].startswith("OK"))
        self.assertTrue(t.assess(LT, healthy=0.7, fault=0.3)[0].startswith("FALSE-POSITIVE"))
        self.assertTrue(t.assess(LT, healthy=0.97, fault=0.85)[0].startswith("MISSES"))


class Parse(unittest.TestCase):
    def test_reads_every_rule_from_terraform(self):
        rules = t.parse_rules(t.TF_PATH.read_text())
        self.assertIn("handoff-spike", rules)
        self.assertEqual(rules["handoff-spike"]["threshold"], 0.75)
        self.assertIn('outcome="handoff"', t.promql(rules["handoff-spike"]))  # escaped quotes restored
        self.assertEqual(t.promql(rules["hallucination"]), "max(max_over_time(llm_eval_hallucination_rate[20m]))")


if __name__ == "__main__":
    unittest.main(verbosity=2)
