import json
import os
from pathlib import Path
import subprocess
import sys
import tempfile
import unittest

RUNNER = Path(__file__).with_name("review_gate.py").resolve()


class GateTest(unittest.TestCase):
    def setUp(self):
        tmp = tempfile.TemporaryDirectory()
        self.addCleanup(tmp.cleanup)
        self.root = Path(tmp.name)
        self.config = self.root / ".paseo/checks.json"
        self.config.parent.mkdir()
        self.tracked = self.root / "tracked"
        self.tracked.write_text("initial")
        (self.root / ".gitignore").write_text("cache/\n")
        for args in (["init", "-q"], ["add", "tracked", ".gitignore"],
                     ["-c", "user.email=test@example.org", "-c", "user.name=test", "commit", "-qm", "init"]):
            subprocess.run(["git", *args], cwd=self.root, check=True)

    def declare(self, *commands):
        self.config.write_text(json.dumps({"schema": "paseo-checks/1", "gate": {"commands": commands}}))

    def python(self, code, **kwargs):
        return {"name": "check", "run": [sys.executable, "-c", code], **kwargs}

    def check(self, status, local=False):
        p = subprocess.run([sys.executable, RUNNER, *(["--local"] if local else [])],
                           env={**os.environ, "PLAYBOOK_WORKSPACE": str(self.root), "PLAYBOOK_RUN_ID": "test"},
                           capture_output=True, text=True, timeout=25)
        self.assertEqual(p.returncode, {"error": 3, "fail": 1}.get(status, 0) if local else 0, p.stderr)
        report = p.stdout.strip()
        if not local:
            result = json.loads(report.splitlines()[-1])
            self.assertEqual(result["outcome"], "success")
            self.assertEqual(result["outputs"]["gate_status"], status, report[:500])
            report = result["outputs"]["gate_report"]
        self.assertLessEqual(len(report), 12000)
        self.assertTrue(report.startswith("审查前门禁：" + status))
        self.assertTrue(report.endswith("review_gate.py --local"))
        return report

    def test_optional(self):
        self.check("skipped")
        self.config.write_text('{"schema":"paseo-checks/1"}')
        self.check("skipped", True)

    def test_invalid(self):
        for raw in ["{", "[]", '{"schema":"wrong"}', '{"schema":"paseo-checks/1","extra":1}',
                    '{"schema":"paseo-checks/1","ui":{}}', '{"schema":"paseo-checks/1","gate":{}}']:
            self.config.write_text(raw)
            self.check("error")
        self.declare()
        self.check("error", True)
        for invalid in ({"name": "../x"}, {"run": []}, {"timeout_s": True}, {"timeout_s": 2401},
                        {"infra_exit_codes": [0]}, {"infra_exit_codes": [256]}):
            self.declare({**self.python("print(1)"), **invalid})
            self.check("error")

    def test_success(self):
        self.declare(self.python("import os; assert os.environ['REVIEW_GATE']=='1'"))
        self.check("pass")
        self.check("pass", True)
        self.assertEqual(len(list(self.root.glob(".git/paseo-gate/test/*/01-check.log"))), 2)

    def test_fail_and_tail(self):
        self.declare(self.python("print('x'*15000+'end1'); exit(1)", name="first"),
                     self.python("import sys; print('y'*15000+'end2',file=sys.stderr); exit(3)",
                                 name="second", infra_exit_codes=[3]))
        report = self.check("fail")
        for tail in ("end1", "end2"):
            self.assertIn(tail, report)
        # Each failed command log section must carry a command-name heading and truncation mark
        h1 = report.index("--- first")
        h2 = report.index("--- second")
        self.assertLess(h1, report.index("end1"))
        self.assertLess(report.index("end1"), h2)
        self.assertLess(h2, report.index("end2"))
        self.assertIn("已截断", report[h1:h2])
        self.assertIn("已截断", report[h2:])
        self.check("fail", True)

    def test_short_fail_log_has_header_without_truncation_mark(self):
        self.declare(self.python("print('short-err-alpha'); exit(1)", name="alpha"),
                     self.python("print('short-err-beta'); exit(1)", name="beta"))
        report = self.check("fail")
        h1 = report.index("--- alpha")
        h2 = report.index("--- beta")
        self.assertLess(h1, report.index("short-err-alpha"))
        self.assertLess(report.index("short-err-alpha"), h2)
        self.assertLess(h2, report.index("short-err-beta"))
        self.assertNotIn("已截断", report[h1:])

    def test_infra(self):
        self.declare(self.python("exit(3)", infra_exit_codes=[3]))
        self.check("error")
        self.declare({"name": "absent", "run": ["./missing"]})
        self.check("error")
        self.declare({"name": "permission", "run": ["./tracked"]})
        self.check("error")

    def test_timeout_kills_group(self):
        child = "import signal; signal.signal(signal.SIGTERM,signal.SIG_IGN); signal.pause()"
        self.declare(self.python("import subprocess,sys; p=subprocess.Popen([sys.executable,'-c',"
                                 + repr(child) + "]); print(p.pid,flush=True); p.wait()", timeout_s=1))
        self.assertIn("超时", self.check("fail"))
        pid = int(next(self.root.glob(".git/paseo-gate/test/*/01-check.log")).read_text())
        stat = Path(f"/proc/{pid}/stat")
        if stat.exists():
            self.assertEqual(stat.read_text().split()[2], "Z")

    def test_mutation(self):
        for name, data in (("tracked", "new"), ("tracked", "again"), ("extra", "other"), ("extra", "updated")):
            self.declare(self.python(f"open('{name}','w').write('{data}')"))
            self.assertIn(name, self.check("fail"))
        self.declare(self.python("import os; os.mkdir('cache'); open('cache/out','w').write('ok')"))
        self.check("pass")

    def test_head_change_without_content_change(self):
        self.declare({"name": "new-head", "run": [
            "git", "-c", "user.email=test@example.org", "-c", "user.name=test",
            "commit", "--allow-empty", "-qm", "changed",
        ]})
        self.assertIn("HEAD 变化", self.check("fail"))

    def commit(self, name="work"):
        for args in (["add", "-A"], ["-c", "user.email=test@example.org", "-c", "user.name=test",
                                     "commit", "--allow-empty", "-qm", name]):
            subprocess.run(["git", *args], cwd=self.root, check=True)

    def set_base(self, ref="HEAD"):
        subprocess.run(["git", "update-ref", "refs/remotes/origin/main", ref], cwd=self.root, check=True)

    def runs(self):
        return len(self.counter.read_text().splitlines()) if self.counter.exists() else 0

    def counted(self, code="", **kwargs):
        """Declare and commit a check that records every real execution outside the work tree."""
        self.set_base()
        self.counter = self.root / ".git/count"
        self.declare(self.python("open('.git/count','a').write('run\\n'); " + code, **kwargs))
        self.commit()

    def assert_runs_again(self, status="pass"):
        before = self.runs()
        self.assertNotIn("复用", self.check(status))
        self.assertEqual(self.runs(), before + 1)

    def test_reuses_local_pass(self):
        self.counted()
        self.assertNotIn("复用", self.check("pass", True))
        report = self.check("pass")
        self.assertEqual(self.runs(), 1)
        self.assertIn("复用", report)
        head = subprocess.check_output(["git", "rev-parse", "HEAD"], cwd=self.root, text=True).strip()
        self.assertIn(head, report)
        self.assertIn("01-check.log", report)
        # An explicit local run is a reproduction and never reuses.
        self.assertNotIn("复用", self.check("pass", True))
        self.assertEqual(self.runs(), 2)

    def test_no_reuse_after_content_change(self):
        self.counted()
        self.check("pass", True)
        self.tracked.write_text("changed")
        self.commit()
        self.assert_runs_again()

    def test_no_reuse_after_baseline_change(self):
        self.counted()
        self.check("pass", True)
        self.set_base()
        self.assert_runs_again()

    def test_no_reuse_when_only_baseline_tip_moves(self):
        self.counted()
        self.check("pass", True)
        tip = subprocess.check_output(["git", "-c", "user.email=test@example.org", "-c", "user.name=test",
                                       "commit-tree", "-m", "other", "-p", "origin/main", "origin/main^{tree}"],
                                      cwd=self.root, text=True).strip()
        self.set_base(tip)
        self.assert_runs_again()

    def test_no_reuse_after_config_change(self):
        self.counted()
        self.check("pass", True)
        config = json.loads(self.config.read_text())
        config["gate"]["commands"][0]["timeout_s"] = 60
        self.config.write_text(json.dumps(config))
        self.assert_runs_again()
        self.commit()
        self.assert_runs_again()

    def test_no_reuse_on_dirty_tree(self):
        self.counted()
        self.check("pass", True)
        for name in ("tracked", "untracked"):
            path = self.root / name
            old = path.read_text() if path.exists() else None
            path.write_text("dirty")
            self.assert_runs_again()
            path.write_text(old) if old else path.unlink()
        self.assert_runs_again()

    def test_dirty_pass_is_not_recorded(self):
        self.counted()
        self.tracked.write_text("dirty")
        self.check("pass", True)
        self.commit()
        self.assert_runs_again()

    def test_no_reuse_when_runner_or_settings_differ(self):
        self.counted()
        self.check("pass", True)
        proof = self.root / ".git/paseo-gate/pass.json"
        data = json.loads(proof.read_text())
        for key, value in (("runner", "other"), ("env", {})):
            changed = {**data, "subject": {**data["subject"], key: value}}
            proof.write_text(json.dumps(changed))
            self.assert_runs_again()

    def test_no_reuse_without_baseline_or_logs(self):
        self.counted()
        self.check("pass", True)
        for log in self.root.glob(".git/paseo-gate/test/*/01-check.log"):
            log.unlink()
        self.assert_runs_again()
        proof = self.root / ".git/paseo-gate/pass.json"
        proof.unlink()
        subprocess.run(["git", "update-ref", "-d", "refs/remotes/origin/main"], cwd=self.root, check=True)
        subprocess.run(["git", "branch", "-m", "work"], cwd=self.root, check=True)
        self.check("pass", True)
        self.assertFalse(proof.exists())

    def test_only_pass_is_reused(self):
        self.counted("exit(1)")
        self.check("fail", True)
        self.assertFalse((self.root / ".git/paseo-gate/pass.json").exists())
        self.assert_runs_again("fail")
        self.declare(self.python("open('.git/count','a').write('run\\n'); exit(3)", infra_exit_codes=[3]))
        self.commit()
        self.check("error", True)
        self.assert_runs_again("error")
        self.config.write_text('{"schema":"paseo-checks/1"}')
        self.commit()
        self.check("skipped", True)
        self.assertNotIn("复用", self.check("skipped"))
        self.assertFalse((self.root / ".git/paseo-gate/pass.json").exists())

    def test_later_failure_revokes_pass(self):
        self.counted("import os; exit(os.path.exists('.git/broken'))")
        self.check("pass", True)
        (self.root / ".git/broken").touch()
        self.check("fail", True)
        self.assert_runs_again("fail")

    def test_forged_status_is_ignored(self):
        self.counted()
        self.check("pass", True)
        proof = self.root / ".git/paseo-gate/pass.json"
        proof.write_text(json.dumps({**json.loads(proof.read_text()), "status": "fail"}))
        self.assert_runs_again()
        proof.write_text("{")
        self.assert_runs_again()

    def test_nested_cwd_and_no_shell(self):
        self.declare({"name": "literal", "run": [
            sys.executable, "-c", "import sys; print(sys.argv[1]); exit(1)", "$HOME",
        ]})
        env = os.environ.copy()
        env.pop("PLAYBOOK_WORKSPACE", None)
        env.pop("PLAYBOOK_RUN_ID", None)
        result = subprocess.run([sys.executable, RUNNER, "--local"], cwd=self.config.parent,
                                env=env, capture_output=True, text=True, timeout=10)
        self.assertEqual(result.returncode, 1)
        self.assertIn("paseo-gate/local", result.stdout)
        self.assertIn("$HOME", result.stdout)
