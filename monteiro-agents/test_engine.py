import json
import unittest
from pathlib import Path
from engine import run

class Tests(unittest.TestCase):
    def setUp(self):
        self.data = json.loads(Path(__file__).with_name("demo.json").read_text())

    def test_demo(self):
        report = run(self.data)
        self.assertEqual(report["confirmed_cents"], 100000)
        self.assertEqual(report["supervisor"]["alta"], 2)
        self.assertEqual(report["supervisor"]["media"], 4)
        self.assertEqual(report["supervisor"]["baixa"], 1)

    def test_duplicate_is_excluded(self):
        self.data["payments"].append(self.data["payments"][0])
        self.assertEqual(run(self.data)["confirmed_cents"], 0)

    def test_unknown_not_debt(self):
        findings = run(self.data)["findings"]
        item = next(f for f in findings if f["code"] == "DEMO-03")
        self.assertEqual(item["priority"], "media")
        self.assertIn("não prova", item["message"])

    def test_missing_source(self):
        del self.data["payments"]
        report = run(self.data)
        self.assertIsNone(report["confirmed_cents"])
        self.assertEqual(report["coverage"]["financeiro"], "sem dados")

    def test_due_day(self):
        self.data["as_of"] = "2026-12-05"
        self.assertFalse(any(f["code"] == "DEMO-02" for f in run(self.data)["findings"]))

    def test_select_agents(self):
        self.assertEqual(set(run(self.data, ["contratos"])["coverage"]), {"contratos"})

    def test_personal_field_rejected(self):
        self.data["payments"][0]["name"] = "not allowed"
        with self.assertRaises(ValueError):
            run(self.data)

    def test_float_rejected(self):
        self.data["payments"][0]["amount_cents"] = 99.99
        with self.assertRaises(ValueError):
            run(self.data)
