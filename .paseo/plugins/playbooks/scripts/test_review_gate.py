import fcntl
import json
import os
from pathlib import Path
import subprocess
import sys
import tempfile
import time
import unittest
import unittest.mock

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
        (self.root / ".gitignore").write_text("cache/\nnode_modules/\n")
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
        self.install()
        self.counter = self.root / ".git/count"
        self.declare(self.python("open('.git/count','a').write('run\\n'); " + code, **kwargs))
        self.commit()

    def install(self):
        (self.root / "package-lock.json").write_text("{}")
        (self.root / "node_modules/.bin").mkdir(parents=True, exist_ok=True)
        (self.root / "node_modules/.package-lock.json").write_text("{}")
        (self.root / "node_modules/tool.js").write_text("tool")
        link = self.root / "node_modules/.bin/tool"
        if not link.is_symlink():
            link.symlink_to("../tool.js")

    @property
    def proof(self):
        return self.root / ".git/paseo-gate/pass.json"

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
        self.assertIn(subprocess.check_output(["git", "rev-parse", "HEAD"], cwd=self.root, text=True).strip(), report)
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

    def test_no_reuse_when_settings_differ(self):
        self.counted()
        self.check("pass", True)
        os.environ["LT_URL"] = "http://127.0.0.1:1"
        self.addCleanup(os.environ.pop, "LT_URL", None)
        self.assert_runs_again()

    def test_no_reuse_when_runner_differs(self):
        self.counted()
        self.check("pass", True)
        copy = self.root / ".git/review_gate.py"
        copy.write_text(RUNNER.read_text() + "\n# changed\n")
        with unittest.mock.patch(__name__ + ".RUNNER", copy):
            self.assert_runs_again()

    def test_no_reuse_without_baseline_or_logs(self):
        self.counted()
        self.check("pass", True)
        for log in self.root.glob(".git/paseo-gate/test/*/01-check.log"):
            log.unlink()
        self.assert_runs_again()
        subprocess.run(["git", "update-ref", "-d", "refs/remotes/origin/main"], cwd=self.root, check=True)
        self.check("pass", True)
        self.assertFalse(self.proof.exists())

    def test_only_pass_is_reused(self):
        self.counted("exit(1)")
        self.check("fail", True)
        self.assertFalse(self.proof.exists())
        self.assert_runs_again("fail")
        self.declare(self.python("open('.git/count','a').write('run\\n'); exit(3)", infra_exit_codes=[3]))
        self.commit()
        self.check("error", True)
        self.assert_runs_again("error")
        self.config.write_text('{"schema":"paseo-checks/1"}')
        self.commit()
        self.check("skipped", True)
        self.assertNotIn("复用", self.check("skipped"))
        self.assertFalse(self.proof.exists())

    def test_b1_dependency_change_prevents_reuse(self):
        self.counted()
        modules = self.root / "node_modules"
        changes = {
            "bin removed": lambda: (modules / ".bin/tool").unlink(),
            "bin added": lambda: (modules / ".bin/other").symlink_to("../tool.js"),
            "bin target changed": lambda: (modules / "tool.js").write_text("longer tool"),
            "bin target touched": lambda: os.utime(modules / "tool.js", (1, 1)),
            "installed lock changed": lambda: (modules / ".package-lock.json").write_text('{"a":1}'),
            "installed lock missing": lambda: (modules / ".package-lock.json").unlink(),
            "bin target missing": lambda: (modules / "tool.js").unlink(),
        }
        for name, change in changes.items():
            with self.subTest(name):
                self.install()
                self.check("pass", True)
                self.assertIn("复用", self.check("pass"))
                change()
                self.assert_runs_again()

    def test_b1_no_reuse_without_dependencies(self):
        self.counted()
        (self.root / "node_modules/.package-lock.json").unlink()
        self.check("pass", True)
        self.assert_runs_again()

    def test_b2_staged_change_hidden_by_worktree(self):
        self.counted()
        self.check("pass", True)
        self.tracked.write_text("staged")
        subprocess.run(["git", "add", "tracked"], cwd=self.root, check=True)
        self.tracked.write_text("initial")
        self.assert_runs_again()

    def test_b2_ignores_repository_status_settings(self):
        self.counted()
        self.check("pass", True)
        subprocess.run(["git", "config", "status.showUntrackedFiles", "no"], cwd=self.root, check=True)
        (self.root / "new").mkdir()
        (self.root / "new/file").write_text("x")
        self.assert_runs_again()

    def test_b3_older_pass_cannot_cover_newer_failure(self):
        # The first execution waits for `release` and passes. Every later one fails.
        self.counted("import os,time\nif len(open('.git/count').readlines()) > 1: exit(1)\n"
                     "while not os.path.exists('.git/release'): time.sleep(0.02)")
        env = {**os.environ, "PLAYBOOK_WORKSPACE": str(self.root), "PLAYBOOK_RUN_ID": "test"}

        def start():
            return subprocess.Popen([sys.executable, RUNNER, "--local"], env=env, stdout=subprocess.PIPE, text=True)

        first = start()
        deadline = time.monotonic() + 10
        while self.runs() < 1 and time.monotonic() < deadline:
            time.sleep(0.02)
        self.assertEqual(self.runs(), 1)
        second = start()
        try:
            second.wait(timeout=1)
        except subprocess.TimeoutExpired:
            pass  # Waiting for the first run to finish is the fixed behaviour.
        (self.root / ".git/release").touch()
        first.communicate(timeout=20)
        second.communicate(timeout=20)
        self.assertEqual((first.returncode, second.returncode), (0, 1))
        self.assert_runs_again("fail")

    def test_r1_config_changed_while_waiting_for_lock(self):
        self.counted()
        env = {**os.environ, "PLAYBOOK_WORKSPACE": str(self.root), "PLAYBOOK_RUN_ID": "test"}
        (self.root / ".git/paseo-gate").mkdir()
        with (self.root / ".git/paseo-gate/lock").open("w") as held:
            fcntl.flock(held, fcntl.LOCK_EX)
            waiting = subprocess.Popen([sys.executable, RUNNER, "--local"], env=env, stdout=subprocess.PIPE, text=True)
            with self.assertRaises(subprocess.TimeoutExpired):
                waiting.wait(timeout=1)
            self.declare(self.python("open('.git/count','a').write('run\\n'); exit(1)"))
            self.commit()
        waiting.communicate(timeout=20)
        self.assertFalse(self.proof.exists())
        self.assertEqual(waiting.returncode, 1)
        self.assert_runs_again("fail")

    def test_r1_config_changed_while_running_is_not_recorded(self):
        self.counted()
        change = {"schema": "paseo-checks/1", "gate": {"commands": [self.python("exit(1)")]}}
        code = ("import subprocess; open('.paseo/checks.json','w').write(" + repr(json.dumps(change)) + "); "
                "subprocess.run(['git','-c','user.email=t@e.org','-c','user.name=t','commit','-qam','x'],check=True)")
        self.declare(self.python(code))
        self.commit()
        self.check("fail", True)
        self.assertFalse(self.proof.exists())

    def test_b4_damaged_proof_is_discarded(self):
        self.counted()
        self.check("pass", True)
        good = json.loads(self.proof.read_text())
        for field in good:
            for value in (None, 0, "", [], [0], [""], {}, ["x"] * 3):
                with self.subTest(field=field, value=value):
                    self.proof.write_text(json.dumps({**good, field: value}))
                    self.assert_runs_again()
        for raw in ("{", "[]", "null", "1", json.dumps({**good, "extra": 1}), "\udcff"):
            with self.subTest(raw=raw):
                self.proof.write_bytes(raw.encode(errors="surrogateescape"))
                self.assert_runs_again()

    def test_later_failure_revokes_pass(self):
        self.counted("import os; exit(os.path.exists('.git/broken'))")
        self.check("pass", True)
        (self.root / ".git/broken").touch()
        self.check("fail", True)
        self.assert_runs_again("fail")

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
