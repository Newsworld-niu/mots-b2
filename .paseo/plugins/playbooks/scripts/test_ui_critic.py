"""The screenshot critique: when it runs, when it is skipped, and that it never becomes a vote."""
import json
import os
from pathlib import Path
import re
import subprocess
import sys
import tempfile
import unittest

import test_arbiter

ROOT = Path(__file__).resolve().parents[1]
SCOPE = Path(__file__).with_name("ui_critic_scope.py").resolve()


def step(name, text=None):
    parts = re.split(r"^  - id: (\w+)\n", text or (ROOT / "t123.yaml").read_text(), flags=re.M)
    return dict(zip(parts[1::2], parts[2::2]))[name]


class ScopeTest(unittest.TestCase):
    def setUp(self):
        tmp = tempfile.TemporaryDirectory()
        self.addCleanup(tmp.cleanup)
        self.root = Path(tmp.name)
        self.loop = 0
        self.git("init", "-q")
        self.write("src/App.tsx", "base")
        self.commit()
        self.git("update-ref", "refs/remotes/origin/main", "HEAD")

    def git(self, *args):
        subprocess.run(["git", "-c", "user.email=test@example.org", "-c", "user.name=test", *args],
                       cwd=self.root, check=True)

    def write(self, name, text):
        path = self.root / name
        path.parent.mkdir(parents=True, exist_ok=True)
        path.write_text(text)

    def commit(self):
        self.git("add", "-A")
        self.git("commit", "-qm", "work")

    def triage(self, lane="frontend_hard", verdicts="changes_requested", ok=True, **submit):
        """One real triage decision: the prompt's own start and commit scripts."""
        case = test_arbiter.Rework()
        case.root, case.dir, case.lane, case.loop = self.root, self.root / ".git/paseo-rework/run_test", lane, self.loop
        opened = case.run_code("RESTORED=1")
        item = "R" + re.search(r"NEXT_ITEM=(\d+)", opened)[1]
        run_code = case.run_code
        votes = {"{{ inputs.verdict_a }}": verdicts, "{{ inputs.verdict_b }}": verdicts}
        case.run_code = lambda token, ok=True, **values: run_code(token, ok, **values, **votes)
        out = case.submit([item], ok=ok, **({"nonblocking": [item]} if verdicts == "approved" else {}), **submit)
        if ok:
            self.loop += 1
        return out

    @property
    def history(self):
        return self.root / ".git/paseo-rework/run_test/history.json"

    def run_step(self, step, **env):
        result = subprocess.run([sys.executable, SCOPE], capture_output=True, text=True, timeout=20,
                                env={**os.environ, "PLAYBOOK_WORKSPACE": str(self.root), "PLAYBOOK_RUN_ID": "run_test",
                                     "PLAYBOOK_STEP_ID": "t3_ui_critic." + step, **env})
        self.assertEqual(result.returncode, 0, result.stderr)
        data = json.loads(result.stdout.splitlines()[-1])
        self.assertIn(data["outcome"], ("success", "violation") if step == "guard" else ("success",))
        return data

    def record(self, notes):
        return self.run_step("record", PLAYBOOK_INPUT_NOTES=notes)["outputs"]["notes"]

    def scope(self, critic):
        data = self.run_step("scope")
        self.assertEqual(data["outputs"]["critic"], critic, data)
        self.assertEqual(data["outputs"]["note"].startswith("已跳过："), critic == "skip")
        return data["outputs"]

    def test_skips_without_interface_change(self):
        for name in ("docs/a.md", "scripts/a.ts", "worker/index.ts", "src/App.test.tsx", ".paseo/x.html"):
            self.write(name, "x")
        self.commit()
        self.assertIn("没有界面改动", self.scope("skip")["note"])

    def test_two_rounds_then_skips(self):
        for count in range(2):
            self.write("src/App.tsx", f"round {count}")
            self.commit()
            out = self.scope("run")
            self.assertIn(f"第 {count + 1} 轮", out["note"])
            self.assertEqual(out["files"], "src/App.tsx")
            self.record(f"意见 {count + 1}")
            self.triage()
        self.write("src/App.tsx", "round 2")
        self.commit()
        out = self.scope("skip")
        self.assertIn("第 3 轮起不再挑刺", out["note"])
        # The final output can still show every earlier round.
        for text in ("第 1 轮审查：", "意见 1", "第 2 轮审查：", "意见 2"):
            self.assertIn(text, out["earlier"])

    def test_same_pass_can_repeat(self):
        self.write("src/App.tsx", "new")
        self.commit()
        first = self.scope("run")
        self.assertEqual(first, self.scope("run"))
        self.record("看过")
        self.triage()
        self.write("src/other.css", "new")
        self.commit()
        out = self.scope("run")
        self.assertIn("第 2 轮", out["note"])
        self.assertEqual(out["files"], "src/other.css")
        self.assertEqual(out, self.scope("run"))

    def test_rework_without_interface_change_is_skipped(self):
        self.write("src/App.tsx", "new")
        self.commit()
        self.scope("run")
        self.record("看过")
        self.triage()
        self.write("docs/a.md", "x")
        self.commit()
        self.assertIn("没有界面改动", self.scope("skip")["note"])

    def test_n1_unavailable_round_is_reported_and_looked_at_again(self):
        self.write("src/App.tsx", "new")
        self.commit()
        self.scope("run")
        self.assertTrue(self.record("").startswith("挑刺不可用："))
        self.triage()
        self.write("docs/a.md", "x")
        self.commit()
        # Nobody has seen the first change yet, so the second round still covers it.
        out = self.scope("run")
        self.assertEqual(out["files"], "src/App.tsx")
        self.assertIn("挑刺不可用：", out["earlier"])

    def test_n1_script_error_skips_with_reason(self):
        self.git("update-ref", "-d", "refs/remotes/origin/main")
        self.assertIn("挑刺不可用：CalledProcessError", self.scope("skip")["note"])
        self.assertIn("重要意见", self.record("重要意见"))

    def test_b5_skipped_rounds_count(self):
        self.write("src/App.tsx", "one")
        self.commit()
        self.scope("run")
        self.record("看过")
        self.triage()
        self.write("docs/a.md", "x")
        self.commit()
        self.scope("skip")
        self.triage()
        self.write("src/App.tsx", "three")
        self.commit()
        self.assertIn("第 3 轮审查", self.scope("skip")["note"])

    def test_b5_rounds_on_another_lane_count(self):
        self.triage("backend_hard")
        self.triage("backend_hard")
        self.write("src/App.tsx", "after replan")
        self.commit()
        self.scope("skip")

    def test_b5_rebuilt_history_does_not_restart_the_count(self):
        for count in range(2):
            self.write("src/App.tsx", f"round {count}")
            self.commit()
            self.scope("run")
            if count:
                self.history.write_text("{")
            self.triage()
        self.write("src/App.tsx", "round 3")
        self.commit()
        self.scope("skip")

    def test_r3_history_damaged_before_scope(self):
        """The reviewer's case: critique and critic-only rework, damaged history, then a third round."""
        self.write("src/App.tsx", "one")
        self.commit()
        self.scope("run")
        self.record("意见")
        self.assertIn("OUTCOME changes_requested", self.triage(verdicts="approved"))
        self.history.write_text("{")
        self.write("src/App.tsx", "two")
        self.commit()
        self.run_step("scope")
        self.triage()
        self.assertTrue(list(self.history.parent.glob("history.corrupt-*.json")))
        self.write("src/App.tsx", "three")
        self.commit()
        with self.subTest("third round"):
            self.scope("skip")
        with self.subTest("second critic-only rework"):
            self.assertIn("critic-only rework limit", self.triage(verdicts="approved", ok=False))

    def test_r3_other_lane_rounds_survive_a_rebuild(self):
        self.triage("backend_hard")
        self.history.write_text("{")
        self.triage("backend_hard")
        self.write("src/App.tsx", "after replan")
        self.commit()
        self.scope("skip")

    def test_r3_missing_or_damaged_counts_are_used_up(self):
        self.write("src/App.tsx", "one")
        self.commit()
        counts = self.root / ".git/paseo-ui-critic/run_test/counts.json"
        self.assertFalse(counts.exists())
        self.assertIn("第 1 轮", self.scope("run")["note"])  # A first run has no file yet.
        self.record("意见")
        self.triage()
        for damage in (counts.unlink, lambda: counts.write_text("{"), lambda: counts.write_text("[]"),
                       lambda: counts.write_text('{"reviews": -1, "open": false, "critic_only": null, "triage": null}')):
            damage()
            self.assertIn("按两轮已用完处理", self.scope("skip")["note"])
            damage()
            self.assertIn("critic-only rework limit", self.triage(verdicts="approved", ok=False))
        # An ordinary rework still goes through, and does not make the counts trusted again.
        self.assertIn("COMMIT OK", self.triage())
        self.scope("skip")
        self.assertIn("critic-only rework limit", self.triage(verdicts="approved", ok=False))

    def test_r3_repeated_triage_counts_once(self):
        self.write("src/App.tsx", "one")
        self.commit()
        self.scope("run")
        for _ in range(2):  # The second one replaces the first, so its critic-only rework is still the only one.
            self.assertIn("COMMIT OK", self.triage(verdicts="approved"))
            self.loop = 0
        self.loop = 1
        self.write("src/App.tsx", "two")
        self.commit()
        self.assertIn("第 2 轮", self.scope("run")["note"])

    def guard(self, scope):
        return self.run_step("guard", PLAYBOOK_INPUT_CRITIC=scope["critic"], PLAYBOOK_INPUT_STATE=scope["state"])["outcome"]

    def test_r2_guard_stops_on_a_changed_checkout(self):
        def commit_nothing():
            self.git("commit", "--allow-empty", "-qm", "by critic")

        def stage_and_hide():
            self.write("src/App.tsx", "staged")
            self.git("add", "-A")
            self.write("src/App.tsx", "new")

        self.write("src/App.tsx", "new")
        self.commit()
        for change in (lambda: self.write("src/App.tsx", "by critic"), lambda: self.write("shot.png", "x"),
                       stage_and_hide, commit_nothing):
            scope = self.run_step("scope")["outputs"]
            self.assertEqual(self.guard(scope), "success")
            change()
            self.assertEqual(self.guard(scope), "violation")
            self.git("reset", "-q", "--hard")
            self.git("clean", "-fdq")

    def test_r2_guard_accepts_what_was_there_before(self):
        self.write("src/App.tsx", "not committed")
        self.write("notes.txt", "one")
        scope = self.scope("run")
        self.assertEqual(self.guard(scope), "success")
        self.write("notes.txt", "two")
        self.assertEqual(self.guard(scope), "violation")

    def test_r2_guard_without_a_recorded_state(self):
        # scope failed: no critique ran, so only a clean tree can be confirmed.
        self.assertEqual(self.guard({"critic": "", "state": ""}), "success")
        self.assertEqual(self.guard({"critic": "run", "state": ""}), "violation")
        self.write("src/App.tsx", "changed")
        self.assertEqual(self.guard({"critic": "", "state": ""}), "violation")

    def test_b6_rename_out_of_interface(self):
        (self.root / "docs").mkdir()
        self.git("mv", "src/App.tsx", "docs/App.tsx")
        self.commit()
        self.assertEqual(self.scope("run")["files"], "src/App.tsx")

    def test_uncommitted_and_deleted_files_count(self):
        self.write("src/新 页.tsx", "new")
        (self.root / "src/App.tsx").unlink()
        self.assertEqual(self.scope("run")["files"].splitlines(), ["src/App.tsx", "src/新 页.tsx"])


class Wiring(unittest.TestCase):
    def test_only_on_frontend_lane(self):
        text = (ROOT / "t123.yaml").read_text()
        self.assertEqual(text.count("name: ui_critic }"), 1)
        self.assertNotIn("ui_critic", (ROOT / "quick.yaml").read_text())
        when = "when: { steps.t1_finalize_plan.outputs.lane: frontend_hard }"
        # The loader only lets a step read conditional outputs from a step with the same `when`.
        self.assertIn(when, step("t3_ui_critic"))
        self.assertIn(when, step("t3_triage_frontend"))
        self.assertIn("needs: [t3_review_frontend_codex, t3_review_frontend_neon, t3_ui_critic]", step("t3_triage_frontend"))
        for lane in ("backend", "routine", "complex"):
            self.assertRegex(step("t3_triage_" + lane), r"ui_notes: [&*]ui_notes_none")
            self.assertNotIn("t3_ui_critic", step("t3_triage_" + lane))

    def test_critic_has_no_verdict(self):
        child = (ROOT / "ui_critic.yaml").read_text()
        critique = step("critique", child)
        outputs = re.search(r"^    outputs:\n((?: {6}.*\n)+)", critique, re.M)[1]
        self.assertEqual(re.findall(r"^ {6}(\w+):", outputs, re.M), ["notes"])
        for word in ("verdict", "approved", "changes_requested"):
            self.assertNotIn(word, critique)
        self.assertIn("when: { steps.scope.outputs.critic: run }", critique)
        role = (ROOT / "roles/ui_critic/role.yaml").read_text()
        self.assertIn("readonly: true", role)
        self.assertIn("tier: opus_high", role)
        self.assertIn("没有参与这次编码", (ROOT / "roles/ui_critic/instructions.md").read_text())

    def test_r2_only_unavailability_is_tolerated(self):
        child = (ROOT / "ui_critic.yaml").read_text()
        critique = step("critique", child)
        self.assertIn("    outcomes: [success, unavailable, failure]\n    on: { unavailable: complete }\n    retries: 0\n", critique)
        guard = step("guard", child)
        self.assertNotIn("when:", guard)
        self.assertIn("needs: [record]", guard)
        self.assertIn("    outcomes: [success, violation, failure]\n    on: { violation: fail }\n", guard)
        for name in ("scope", "record"):
            self.assertIn("    outcomes: [success, failure]\n    on: { failure: complete }\n", step(name, child))

    def test_n6_final_output_keeps_every_round(self):
        text = (ROOT / "t123.yaml").read_text()
        for field in ("earlier", "status", "notes"):
            self.assertIn("{{ steps.t3_ui_critic.outputs." + field + " }}", text[:text.index("\nsteps:")])

    def test_critic_does_not_see_the_coder_report(self):
        child = (ROOT / "ui_critic.yaml").read_text()
        for text in (step("t3_ui_critic"), child):
            self.assertNotRegex(text, r"t2_impl|t2_fix|t2_report|test_report|summary")

    def test_triage_still_has_two_reviewers(self):
        block = step("t3_triage_frontend")
        self.assertEqual(re.findall(r"^      (verdict_\w+):", block, re.M), ["verdict_a", "verdict_b"])
        for phrase in ("不是第三张审查票", "blocking 记 false", "全 run 只准一次", "没有意见可核实，照常分诊"):
            self.assertIn(phrase, block)


if __name__ == "__main__":
    unittest.main()
