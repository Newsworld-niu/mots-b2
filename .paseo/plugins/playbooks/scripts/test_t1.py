"""Check the repository's step/inline-map conventions without a YAML dependency.

The native loader remains responsible for YAML validation and block expansion.
"""
import itertools
import re
import unittest
from pathlib import Path

ROOT = Path(__file__).resolve().parents[1]


def steps(name):
    parts = re.split(r"^  - id: (\w+)\n", (ROOT / name).read_text(), flags=re.M)
    return dict(zip(parts[1::2], parts[2::2]))


def field(block, key, indent=4):
    match = re.search(rf"^{' ' * indent}{re.escape(key)}: (.+)$", block, re.M)
    if not match:
        raise AssertionError(f"missing {key} at indent {indent}")
    return match[1]


def items(value):
    return [item.strip() for item in value.strip("[]").split(",")]


T1 = {k: v for k, v in steps("t123.yaml").items() if k.startswith("t1_")}
FINAL = T1["t1_finalize_plan"]
LEVELS = ("draft_divergence", "neon_divergence", "opus_divergence")
MATERIAL = {"request", "constraints", "draft_plan", "draft_root_cause",
            "critique_neon", "critique_opus", *LEVELS}
CHILD = "t1_arbitration.yaml"


class ExistingContract(unittest.TestCase):
    def test_final_outputs(self):
        for name in ("final_plan", "verification_commands", "root_cause"):
            self.assertRegex(field(FINAL, name, 6), r"\btype: string\b")
        for name, values in (("fix_type", "root_fix, workaround"),
                             ("lane", "frontend_hard, backend_hard, routine, complex")):
            definition = field(FINAL, name, 6)
            self.assertIn("type: enum", definition)
            self.assertIn(f"values: [{values}]", definition)

    def test_no_t1_loop(self):
        blocks = list(T1.values())
        if (ROOT / CHILD).exists():
            blocks.extend(steps(CHILD).values())
        for block in blocks:
            self.assertNotRegex(block, r"\b(?:goto|ask):")


class ConditionalRuling(unittest.TestCase):
    def child(self):
        self.assertIn("t1_arbitration", T1.keys())
        self.assertIn("name: t1_arbitration", field(T1["t1_arbitration"], "playbook"))
        return steps(CHILD)

    def test_planners(self):
        expected = {"t1_draft": "codex", "t1_finalize_plan": "codex",
                    "t1_critique_neon": "neon", "t1_critique_opus": "opus"}
        tiers = dict(codex="codex_persistent", neon="neon_xhigh", opus="opus_high",
                     fable="fable_high")
        for step, planner in expected.items():
            with self.subTest(step=step):
                self.assertIn(step, T1.keys())
                self.assertEqual(field(T1[step], "name", 6), "planner_" + planner)
        child = self.child()
        self.assertEqual(set(T1), {*expected, "t1_arbitration"})
        self.assertEqual(set(child), {"route", "fable"})
        self.assertNotIn("role:", child["route"])
        self.assertEqual(field(child["fable"], "name", 6), "planner_fable")
        self.assertNotIn("retries:", child["fable"])
        for planner, tier in tiers.items():
            role = (ROOT / "roles" / ("planner_" + planner) / "role.yaml").read_text()
            self.assertEqual(field(role, "tier", 2), tier)
            self.assertEqual(field(role, "readonly", 0), "true")

    def test_independent_reviews_and_join(self):
        reviews = {"t1_critique_neon", "t1_critique_opus"}
        self.assertTrue(reviews <= T1.keys())
        for name in reviews:
            block = T1[name]
            self.assertEqual(field(block, "needs"), "[t1_draft]")
            self.assertNotRegex(block, r"(?m)^    when:")
            self.assertEqual(set(items(field(block, "inputs"))),
                             {"request", "constraints", "draft_plan", "draft_root_cause"})
        self.assertEqual(set(items(field(T1["t1_arbitration"], "needs"))), reviews)
        self.assertEqual(field(FINAL, "needs"), "[t1_arbitration]")

    def test_route_truth_table(self):
        child = self.child()
        cases = re.findall(r"- \{ name: (\w+), if: \{ (\w+): (\w+) \} \}", child["route"])
        fallback = re.findall(r"- \{ name: (\w+) \}", child["route"])
        self.assertEqual(len(fallback), 1)
        self.assertEqual(field(child["fable"], "needs"), "[route]")
        when = field(child["fable"], "when")
        self.assertRegex(when, r"^\{ steps\.route\.outcome: \[.*\] \}$")
        allowed = items(when.split(": ")[1].split(" }")[0])
        choices = ("none", "minor", "major")
        for values in itertools.product(("none", "major"), choices, choices):
            levels = dict(zip(LEVELS, values))
            chosen = next((label for label, key, value in cases if levels[key] == value),
                          fallback[0])
            self.assertEqual(chosen in allowed, "major" in values, levels)

    def test_shared_scale(self):
        self.assertIn("values: [none, major]", field(T1["t1_draft"], LEVELS[0], 6))
        neon = T1["t1_critique_neon"]
        self.assertEqual(field(neon, LEVELS[1], 6), "&review_scale")
        self.assertIn("values: [none, minor, major]", neon)
        self.assertEqual(field(T1["t1_critique_opus"], LEVELS[2], 6), "*review_scale")

    def test_ruling_material(self):
        fable = self.child()["fable"]
        self.assertEqual(set(items(field(fable, "inputs"))), MATERIAL)
        self.assertEqual(set(re.findall(r"{{ inputs\.(\w+) }}", fable)), MATERIAL)

    def test_finalize_adopts_ruling(self):
        self.assertNotIn("以证据更完整的一方为准", FINAL)
        self.assertEqual(set(items(field(FINAL, "inputs"))), MATERIAL | {"ruling"})
        for name in ("ruling", *LEVELS):
            self.assertIn("{{ inputs." + name + " }}", FINAL)
        for phrase in ("必须采纳", "疑似漏报 major", "failure"):
            self.assertIn(phrase, FINAL)
        self.assertIn("type: string", field(FINAL, "adoption", 6))

    def test_opus_without_ui(self):
        for phrase in ("未涉及界面", "核验根因", "治本", "惯例", "破坏半径", "测试覆盖"):
            self.assertIn(phrase, T1["t1_critique_opus"])
