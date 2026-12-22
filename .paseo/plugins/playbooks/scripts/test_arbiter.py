"""Run the snapshotted prompts verbatim in an isolated git directory."""
import json
from pathlib import Path
import re
import shlex
import subprocess
import sys
import tempfile
import textwrap
import unittest
import unittest.mock


ROOT = Path(__file__).resolve().parents[1]


def script(file, token):
    blocks = re.findall(r"python3 - (.*?) <<'PY'\n(.*?)\n *PY\b", (ROOT / file).read_text(), re.S)
    [(args, code)] = [(args, code) for args, code in blocks if token in code]
    return shlex.split(args), textwrap.dedent(code)


class Rework(unittest.TestCase):
    def setUp(self):
        tmp = tempfile.TemporaryDirectory()
        self.addCleanup(tmp.cleanup)
        self.root = Path(tmp.name).resolve()
        subprocess.run(["git", "init", "-q", self.root], check=True)
        self.dir = self.root / ".git/paseo-rework/run_abcdef"
        self.dir.mkdir(parents=True)
        self.lane = "quick"
        self.loop = 0

    @property
    def book(self):
        return "quick" if self.lane == "quick" else "t123"

    def run_code(self, token, ok=True, **values):
        file = "roles/arbiter/instructions.md" if token == "report_gate_decision" else self.book + ".yaml"
        args, code = script(file, token)
        variables = {"$REWORK_DIR": self.dir, "{{ run.id }}": self.dir.name, "{{ loop }}": self.loop,
                     "{{ inputs.lane }}": self.lane, "{{ inputs.gate_status }}": "pass",
                     "$BEFORE": "before", "$(git rev-parse HEAD)": "after", "$PASSED": "true"}
        variables.update(values)
        result = subprocess.run([sys.executable, "-", *[str(variables.get(a, a)) for a in args]],
                                input=code, text=True, capture_output=True, cwd=self.root)
        self.assertEqual(result.returncode == 0, ok, result.stdout + result.stderr)
        return result.stdout + result.stderr

    def read(self, name):
        return json.loads((self.dir / name).read_text())

    def write(self, name, data):
        (self.dir / name).write_text(json.dumps(data))

    def submit(self, native=(), fable=(), outcome=None, nonblocking=(), deferred=(), unassigned=(), ok=True,
               original="pass", gate_item="", rerun="", evidence="", **fields):
        if (self.dir / "history.json").exists():
            h = self.read("history.json")
        else:
            h = dict(schema="paseo-rework-history/1", run_id=self.dir.name, playbook=self.book,
                     rounds=[], epoch=1, items={}, next_item=1)
        seq = len(h["rounds"]) + 1
        for entry in h["items"].values():
            if entry["status"] == "open":
                entry["status"] = "fixed"
        for item in [*native, *fable, *nonblocking, *deferred, *unassigned]:
            entry = h["items"].setdefault(item, dict(first_seq=seq, title=item, location="src", requirement=item,
                                                      seen=0, note="", epoch=h["epoch"]))
            entry.update(status="deferred" if item in deferred else "open",
                         blocking=item not in nonblocking, seen=entry["seen"] + 1)
            h["next_item"] = max(h["next_item"], int(item[1:]) + 1)
        if outcome == "replan":
            h["epoch"] += 1
        row = dict(seq=seq, epoch=h["epoch"], lane=self.lane, triage_loop=self.loop,
                   baseline_head="abc", native_ids=list(native), fable_ids=list(fable),
                   outcome=outcome or ("escalate" if fable else "changes_requested"))
        d = dict(row, schema="paseo-rework-dispatch/1", kind="rework" if native or fable else "none",
                 run_id=self.dir.name, playbook=self.book)
        h["rounds"].append(dict(row, mode="full" if seq == 1 else "converge", new_deferred_ids=[], **fields))
        self.write("history.next.json", h)
        self.write("dispatch.next.json", d)
        if native or fable:
            (self.dir / f"native-{seq}.md").write_text(" ".join(native) or "无本线条目")
        if fable:
            (self.dir / f"fable-{seq}.md").write_text(" ".join(fable))
        return self.run_code("COMMIT OK", ok, **{"{{ inputs.gate_status }}": original, "$GATE_ITEM": gate_item,
                                                 "$RERUN": rerun, "$EVIDENCE": evidence})

    def receipt(self, items, role="native", ok=True):
        return self.run_code('role="' + role + '"', ok, **{"$ITEMS": json.dumps(items)})

    def test_edges(self):
        for book, count in [("quick", 1), ("t123", 7)]:
            edges = re.findall(r"^ +(?:changes_requested|escalate): .*goto: .*fix.*", (ROOT / (book + ".yaml")).read_text(), re.M)
            self.assertEqual(len(edges), count)
            for edge in edges:
                with self.subTest(edge=edge):
                    self.assertIn("decider:", edge)

    def test_quick_stays(self):
        self.assertTrue("loop≥2 仍有阻塞报 changes_requested" in (ROOT / "quick.yaml").read_text())

    def test_open_blocker(self):
        self.submit(["R1"])
        self.loop += 1
        self.assertIn("COMMIT FAILED", self.submit(outcome="approved", unassigned=["R1"], ok=False))

    def approved_twice(self, native, ok=True, **fields):
        """A rework although both reviewers approved. The marker is never written by the model here."""
        run_code = self.run_code
        verdicts = {"{{ inputs.verdict_a }}": "approved", "{{ inputs.verdict_b }}": "approved"}
        with unittest.mock.patch.object(self, "run_code", lambda token, ok=True, **values: run_code(token, ok, **values, **verdicts)):
            return self.submit(native, ok=ok, **fields)

    def critic_only(self, item, ok=True):
        return self.approved_twice([item], nonblocking=[item], ok=ok)

    def test_critic_only_rework_once_per_run(self):
        self.lane = "frontend_hard"
        self.assertIn("OUTCOME changes_requested", self.critic_only("R1"))
        self.assertIs(self.read("history.json")["rounds"][-1]["critic_only"], True)
        self.receipt({"R1": "fixed"})
        self.loop += 1
        self.assertIn("critic-only rework limit", self.critic_only("R2", ok=False))
        # The remaining opinion becomes a leftover and the run can end.
        self.assertIn("OUTCOME approved", self.submit(outcome="approved", deferred=["R2"], nonblocking=["R2"]))

    def test_critic_only_rework_never_exceeds_budget(self):
        self.lane = "frontend_hard"
        for seq in range(1, 5):
            self.submit([f"R{seq}"])
            self.receipt({f"R{seq}": "fixed"})
            self.loop += 1
        self.assertIn("critic-only rework limit", self.critic_only("R5", ok=False))

    def test_critic_item_cannot_be_dressed_up_as_blocker(self):
        self.lane = "frontend_hard"
        self.assertIn("critic-only rework limit", self.approved_twice(["R1"], ok=False))

    def test_critic_marker_is_derived_not_trusted(self):
        self.lane = "frontend_hard"
        # A reviewer asked for changes, so a marker written by hand is corrected and uses nothing up.
        self.submit(["R1"], critic_only=True)
        self.assertIs(self.read("history.json")["rounds"][-1]["critic_only"], False)
        self.receipt({"R1": "partial"})
        self.loop += 1
        # An unresolved earlier blocker is a normal rework even if both reviewers now approve.
        self.approved_twice(["R1"])
        self.assertIs(self.read("history.json")["rounds"][-1]["critic_only"], False)

    def test_withdrawn_receipt(self):
        self.submit(["R1"])
        self.assertIn("withdrawn", script("quick.yaml", 'role="native"')[1])
        self.receipt({"R1": "withdrawn"}, ok=False)

    def start(self, feedback="", part="native", expected="", human=""):
        return self.run_code("def confirm()", **{"$LANE": self.lane, "$PART": part, "$EXPECTED": expected,
                                                 "$FEEDBACK": feedback, "$HUMAN_SCOPES": human})

    def decide(self, gate, ok=True, **opts):
        assessment = dict(reason="核实清单和剩余目标", keep="保留独立模块")
        assessment.update(opts)
        info = self.read("history.json")["rounds"][-1]
        text = self.run_code("report_gate_decision", ok, **{
            "$RUN": self.dir.name, "$LANE": self.lane, "$LOOP": self.loop, "$SEQ": info["seq"],
            "$GATE": gate, "$ASSESS": json.dumps(assessment)})
        if not ok:
            return text
        result = json.loads(text)
        self.assertIn(result["decision"], ("approved", "answered", "escalate"))
        if result["decision"] != "escalate":
            self.assertEqual(result["decision"], "answered" if gate.startswith("ask-") else "approved")
        return result

    def activate(self, result=None, human=None):
        d = self.read("dispatch.json")
        origin = 'the role "arbiter"'
        if d["route"] == "ask":
            return self.start(human if human is not None else origin + " decided: " + result["comment"])
        first = f"REWORK_DIR={self.dir} lane={self.lane} triage_loop={self.loop} seq={d['seq']}"
        message = "the human said: " + human if human is not None else origin + " said: " + result["comment"]
        return self.start(first + "\n【预算】\n\nOn the loop limit, " + message)

    def rounds(self, count, ids=("R1",)):
        for _ in range(count):
            self.submit(ids)
            self.assertIn("MODE repair", self.start())
            self.receipt(dict.fromkeys(ids, "not_fixed"))
            self.loop += 1

    def test_two_extensions_then_narrow(self):
        self.rounds(2, ["R1", "R2"])
        for number, ids in enumerate([["R1"], ["R3"], ["R4"]], 1):
            self.submit(ids)
            gate = f"loop-q3_review-q2_fix-{number + 1}"
            result = self.decide(gate, scopes={ids[0]: "src/widget"})
            self.assertIn("规则1" if number < 3 else "规则2", result["comment"])
            mode = "repair" if number < 3 else "withdraw"
            self.assertIn("MODE " + mode, self.activate(result))
            self.assertIn("MODE " + mode, self.start())
            self.receipt({ids[0]: "fixed" if number < 3 else "withdrawn"})
            self.loop += 1
        output = self.submit(outcome="approved", deferred=["R4"], nonblocking=["R4"])
        self.assertIn("OUTCOME approved", output)
        self.assertEqual(output.count("裁决 loop-"), 3)
        self.assertTrue(self.read("history.json")["items"]["R4"]["was_blocking"])

    def test_retry_and_escalation(self):
        self.rounds(2)
        self.submit(["R1", "R2"], nonblocking=["R2"])
        gate = "loop-q3_review-q2_fix-2~2"
        scopes = {"R1": "module", "R2": "defer"}
        result = self.decide(gate, scopes=scopes)
        self.assertEqual(result, self.decide(gate, scopes=scopes))
        self.assertIn("冲突", self.decide(gate, ok=False, reason="变化", scopes=scopes))
        self.assertIn("withdraw", self.activate(result))
        self.receipt({"R1": "fixed", "R2": "skipped"}, ok=False)
        self.receipt({"R1": "withdrawn", "R2": "withdrawn"}, ok=False)
        self.receipt({"R1": "skipped", "R2": "skipped"})
        self.loop += 1
        self.submit(outcome="use_t123", ok=False)
        self.submit(["R1"])
        self.assertEqual(self.decide("loop-q3_review-q2_fix-3", scopes=scopes)["decision"], "escalate")

    def test_incomplete_or_unsafe(self):
        self.rounds(2)
        self.submit(["R1", "R2"])
        gate = "loop-q3_review-q2_fix-2"
        scopes = {"R1": "one", "R2": "two"}
        for index, opts in enumerate([dict(scopes={"R1": "one"}), dict(scopes=scopes, keep=""),
                                      dict(scopes=scopes, risk="需降级"), dict(scopes=dict.fromkeys(scopes, "defer"))], 2):
            self.assertEqual(self.decide(f"{gate}~{index}", **opts)["decision"], "escalate")
        (self.dir / "native-3.md").unlink()
        self.assertEqual(self.decide(gate, scopes=scopes)["decision"], "escalate")
        (self.dir / "dispatch.json").unlink()
        self.assertEqual(self.decide(gate + "~6")["decision"], "escalate")

    def test_human_first(self):
        self.rounds(2)
        self.submit(["R1"])
        self.decide("loop-q3_review-q2_fix-2", scopes={"R1": "module"})
        self.assertIn("MODE repair", self.activate(human="继续核实"))
        self.assertIn("继续核实", self.start())
        self.loop += 1
        self.submit(["R2"])
        result = self.decide("loop-q3_review-q2_fix-3")
        self.assertIn("累计加轮2", result["comment"])
        self.assertIn("MODE repair", self.activate(result))

    def test_missing_confirmation(self):
        self.rounds(2)
        self.submit(["R1"])
        result = self.decide("loop-q3_review-q2_fix-2", scopes={"R1": "module"})
        (self.dir / "decision-loop-q3_review-q2_fix-2.json").unlink()
        self.assertIn("MODE skip", self.activate(result))
        self.receipt({"R1": "skipped"})
        self.loop += 1
        self.submit(["R2"])
        self.assertEqual(self.decide("loop-q3_review-q2_fix-3")["decision"], "escalate")

    def test_environment_then_ask_and_loop(self):
        self.lane = "complex"
        self.submit(outcome="approved", original="error", ok=False)
        self.submit(outcome="approved", original="fail", ok=False)
        self.submit(outcome="approved", original="error", rerun="pass", ok=False)
        self.rounds(1)
        self.assertIn("OUTCOME limit_review", self.submit(["R2"], original="error", gate_item="R2"))
        self.assertEqual(self.decide("ask-t3_triage_complex-1")["decision"], "escalate")
        self.assertIn("MODE repair", self.activate(human="服务已恢复"))
        self.loop += 1
        self.assertIn("OUTCOME changes_requested", self.submit(["R3"]))
        self.assertEqual(self.read("dispatch.json")["route"], "direct")
        self.assertIn("MODE repair", self.start())
        self.loop += 1
        self.assertIn("OUTCOME changes_requested", self.submit(["R4"]))
        self.assertEqual(self.decide("ask-t3_triage_complex-3")["decision"], "escalate")
        result = self.decide("loop-t3_triage_complex-t2_fix_complex-3")
        self.assertIn("累计加轮1", result["comment"])
        self.assertIn("MODE repair", self.activate(result))
        self.loop += 1
        self.submit(["R5"])
        result = self.decide("loop-t3_triage_complex-t2_fix_complex-4")
        self.assertIn("累计加轮2", result["comment"])
        self.assertIn("MODE repair", self.activate(result))
        self.loop += 1
        self.assertIn("OUTCOME changes_requested", self.submit(["R6"]))
        result = self.decide("loop-t3_triage_complex-t2_fix_complex-5", scopes={"R6": "file"})
        self.assertIn("MODE withdraw", self.activate(result))
        self.assertIn("MODE withdraw", self.start())

    def test_consecutive_environment_asks(self):
        self.lane = "backend_hard"
        for number in (1, 2):
            self.assertIn("OUTCOME limit_review", self.submit(["R1"], original="error", gate_item="R1"))
            decision = self.decide(f"ask-t3_triage_backend-{number}")
            self.assertEqual(decision["decision"], "escalate")
            self.assertIn("环境未恢复", decision["comment"])
            self.assertIn("累计加轮0", decision["comment"])
            self.assertIn("MODE repair", self.activate(human="服务已恢复"))
            self.loop += 1
        for item in ("R2", "R3"):
            self.assertIn("OUTCOME changes_requested", self.submit([item]))
            self.assertEqual(self.read("dispatch.json")["route"], "direct")
            self.loop += 1
        self.submit(["R4"])
        self.assertIn("累计加轮1", self.decide("loop-t3_triage_backend-t2_fix_backend-4")["comment"])

    def test_environment_human_withdrawal(self):
        self.lane = "backend_hard"
        self.submit(["R1"], original="error", gate_item="R1")
        self.assertIn("MODE withdraw", self.start("收窄 R1", human='{"R1":"src/r1"}'))
        self.receipt({"R1": "withdrawn"})
        self.loop += 1
        self.assertIn("OUTCOME limit_review", self.submit(["R2"]))
        self.assertIn("已收窄仍阻塞", self.decide("ask-t3_triage_backend-2")["comment"])

    def test_environment_missing_or_conflicting_marker(self):
        self.lane = "backend_hard"
        self.submit(["R1"], original="error", gate_item="R1")
        self.activate(human="服务已恢复")
        name = "active-backend_hard-0.json"
        marker = self.read(name)
        (self.dir / name).unlink()
        self.loop += 1
        for index, value in enumerate((None, dict(marker, route="loop"), dict(marker, digest="bad")), 2):
            if value is not None:
                self.write(name, value)
            self.assertIn("OUTCOME limit_review", self.submit(["R2"]))
            gate = "ask-t3_triage_backend-2"
            self.assertEqual(self.decide(gate)["decision"], "escalate")
            (self.dir / f"decision-{gate}.json").rename(self.dir / f"case-{index}.json")
            self.assertIn("RESTORED=1", self.run_code("RESTORED=1"))

    def test_environment_at_cross_lane_limit(self):
        self.lane = "routine"
        self.rounds(2)
        self.submit(outcome="replan")
        self.loop += 1
        self.lane = "backend_hard"
        self.rounds(2, ["R2"])
        self.assertIn("OUTCOME limit_review", self.submit(["R3"], original="error", gate_item="R3"))
        self.assertIn("MODE repair", self.activate(human="已恢复"))
        self.loop += 1
        self.assertIn("OUTCOME limit_review", self.submit(["R4"]))
        self.assertIn("累计加轮2", self.decide("ask-t3_triage_backend-2")["comment"])

    def corrupt(self):
        (self.dir / "history.json").write_text("{")
        self.assertIn("STATE=corrupt", self.run_code("RESTORED=1"))

    def test_rebuilt_at_limit_human_withdrawal(self):
        self.lane = "backend_hard"
        self.rounds(2)
        self.rounds(2, ["R2"])
        self.corrupt()
        self.assertIn("OUTCOME limit_review", self.submit(["R1"]))
        self.assertEqual(self.decide("ask-t3_triage_backend-1")["decision"], "escalate")
        self.assertIn("MODE withdraw", self.start("请收窄撤回 R1", human='{"R1":"src/r1"}'))
        self.assertIn("请收窄撤回 R1", self.start())
        self.receipt({"R1": "withdrawn"})
        self.loop += 1
        self.lane = "complex"
        self.assertIn("OUTCOME limit_review", self.submit(["R2"]))
        self.assertEqual(self.decide("ask-t3_triage_complex-1")["decision"], "escalate")

    def test_quick_rebuilt_at_limit_without_comment(self):
        self.rounds(2)
        self.corrupt()
        self.submit(["R1"])
        self.assertEqual(self.read("dispatch.json")["route"], "loop")
        self.assertEqual(self.decide("loop-q3_review-q2_fix-2")["decision"], "escalate")
        self.assertIn("MODE repair", self.start(f"REWORK_DIR={self.dir} lane=quick triage_loop=2 seq=1\n【预算】"))
        self.assertEqual(self.read("active-quick-2.json")["comment"], "人工批准（无评语）")

    def test_rebuilt_crosses_limit_with_fable(self):
        self.lane = "backend_hard"
        self.rounds(2)
        self.corrupt()
        self.rounds(2)
        self.assertIn("OUTCOME limit_review", self.submit(["R2"], fable=["R1"]))
        self.assertEqual(self.decide("ask-t3_triage_backend-1")["decision"], "escalate")
        scopes = {"R1": "src/r1", "R2": "src/r2"}
        self.assertIn("MODE withdraw HANDOFF fable", self.start("两项都撤回", human=json.dumps(scopes)))
        self.receipt({"R2": "withdrawn"})
        result = self.start(part="fable", expected="withdraw")
        self.assertIn("MODE withdraw", result)
        self.assertIn("两项都撤回", result)
        self.assertIn("src/r1", result)
        self.receipt({"R1": "withdrawn"}, "fable")
        self.loop += 1
        self.assertIn("OUTCOME approved", self.submit(outcome="approved", deferred=["R1", "R2"]))

    def test_rebuilt_before_limit_then_reaches_limit(self):
        self.lane = "backend_hard"
        self.rounds(2)
        self.rounds(1, ["R2"])
        self.corrupt()
        self.rounds(1)
        self.assertEqual(self.read("dispatch.json")["route"], "direct")
        self.assertIn("OUTCOME limit_review", self.submit(["R2"]))
        self.assertEqual(self.decide("ask-t3_triage_backend-1")["decision"], "escalate")
        self.assertIn("MODE repair", self.activate(human="已核实"))
        self.loop += 1
        self.submit(outcome="replan")
        self.loop += 1
        self.lane = "complex"
        self.assertIn("OUTCOME limit_review", self.submit(["R3"]))
        self.assertEqual(self.decide("ask-t3_triage_complex-1")["decision"], "escalate")

    def test_empty_and_missing_previous_snapshot(self):
        self.submit(["R1", "R2"], nonblocking=["R2"])
        self.loop += 1
        self.submit(["R2"], nonblocking=["R2"])
        self.loop += 1
        self.submit(["R3"])
        gate = "loop-q3_review-q2_fix-2"
        self.assertIn("规则1", self.decide(gate)["comment"])
        h = self.read("history.json")
        self.assertEqual(h["rounds"][-2].pop("blocking_ids"), [])
        self.write("history.json", h)
        self.assertIn("缺少可比上轮", self.decide(gate + "~2")["comment"])

    def mixed(self, native):
        self.lane = "routine"
        self.rounds(2)
        for _ in range(2):
            self.submit(fable=["R1"])
            self.receipt({})
            self.receipt({"R1": "not_fixed"}, "fable")
            self.loop += 1
        self.submit(native, fable=["R1"])
        result = self.decide("loop-t3_triage_routine-t2_fix_routine-4", scopes=dict.fromkeys([*native, "R1"], "file"))
        self.assertIn("MODE withdraw HANDOFF fable", self.activate(result))
        self.receipt(dict.fromkeys(native, "withdrawn"))
        self.assertIn("MODE withdraw", self.start(part="fable", expected="withdraw"))
        self.receipt({"R1": "withdrawn"}, "fable")
        self.loop += 1

    def test_mixed(self):
        self.mixed(["R2"])
        self.assertRegex(self.run_code("RESTORED=1"),
                         "R1 open True 2 2")
        self.submit(outcome="approved", deferred=["R1", "R2"])

    def test_only_fable(self):
        self.mixed([])
        self.submit(outcome="replan", ok=False)
        self.submit(["R1"], ok=False)
        self.submit(fable=["R1"])
        self.assertEqual(self.decide("loop-t3_triage_routine-t2_fix_routine-5")["decision"], "escalate")

    def test_defer_requires_withdrawal(self):
        self.rounds(1)
        self.submit(outcome="approved", deferred=["R1"], nonblocking=["R1"], ok=False)
        self.submit(outcome="approved", original="error", rerun="pass", evidence="--local exit 0")

    def test_corrupt_and_replan(self):
        self.mixed([])
        (self.dir / "history.json").write_text("{")
        self.lane = "complex"
        self.assertIn("STATE=corrupt", self.run_code("RESTORED=1"))
        self.assertIn("OUTCOME limit_review", self.submit(["R1"]))
        self.assertEqual(self.decide("ask-t3_triage_complex-1")["decision"], "escalate")
        self.assertIn("MODE repair", self.activate(human="核实历史"))
        self.loop += 1
        self.assertIn("REBUILT= 1", self.run_code("RESTORED=1"))
        self.assertIn("OUTCOME limit_review", self.submit(["R2"]))
        self.assertEqual(self.decide("ask-t3_triage_complex-2")["decision"], "escalate")

    def test_same_lane_replan_and_retry(self):
        self.lane = "routine"
        self.rounds(2)
        self.submit(outcome="replan")
        self.loop += 1
        self.rounds(2, ["R2"])
        self.submit(["R3"])
        self.assertIn("RESTORED=1", self.run_code("RESTORED=1"))
        self.submit(["R3"])
        result = self.decide("loop-t3_triage_routine-t2_fix_routine-4")
        self.assertIn("MODE repair", self.activate(result))
        self.loop += 1
        self.submit(outcome="replan")
        self.loop += 1
        self.lane = "complex"
        (self.dir / "active-routine-5.json").unlink()
        self.assertIn("OUTCOME limit_review", self.submit(["R4"]))
        self.assertEqual(self.decide("ask-t3_triage_complex-1")["decision"], "escalate")

    def test_cross_lane_budget(self):
        self.lane = "routine"
        self.rounds(2)
        self.submit(outcome="replan")
        self.loop += 1
        self.lane = "backend_hard"
        self.rounds(2, ["R2"])
        self.assertIn("OUTCOME limit_review", self.submit(["R3", "R4"]))
        result = self.decide("ask-t3_triage_backend-1")
        self.assertIn("MODE repair", self.activate(result))
        self.loop += 1
        self.assertIn("OUTCOME limit_review", self.submit(fable=["R2"]))
        self.assertIn("MODE repair", self.activate(self.decide("ask-t3_triage_backend-2")))

    def test_rebuilt_cannot_escape_with_use_t123(self):
        self.rounds(2)
        self.submit(["R1"])
        self.activate(self.decide("loop-q3_review-q2_fix-2", scopes={"R1": "module"}))
        self.loop += 1
        (self.dir / "history.json").write_text("{}")
        self.assertIn("STATE=corrupt", self.run_code("RESTORED=1"))
        self.submit(outcome="use_t123", ok=False)
        self.submit(["R1"])
        self.assertEqual(self.read("dispatch.json")["route"], "loop")
        self.assertEqual(self.decide("loop-q3_review-q2_fix-3")["decision"], "escalate")

    def test_malformed_activation_still_routes_to_human(self):
        self.lane = "complex"
        self.rounds(3)
        self.submit(["R1"])
        self.activate(self.decide("loop-t3_triage_complex-t2_fix_complex-3", scopes={"R1": "src"}))
        (self.dir / "active-complex-3.json").write_text("{")
        self.loop += 1
        self.submit(["R1"])
        self.assertEqual(self.decide("loop-t3_triage_complex-t2_fix_complex-4")["decision"], "escalate")

    def test_replanned_after_withdrawal(self):
        self.mixed([])
        h = self.read("history.json")
        h["epoch"] += 1
        h["rounds"].append(dict(h["rounds"][-1], seq=6, epoch=2, triage_loop=5, outcome="replan",
                                route="direct", native_ids=[], fable_ids=[]))
        self.write("history.json", h)
        self.loop += 1
        self.lane = "complex"
        self.assertIn("OUTCOME limit_review", self.submit(["R9"]))
        self.assertEqual(self.decide("ask-t3_triage_complex-1")["decision"], "escalate")

    def test_written_not_reported(self):
        self.rounds(2)
        self.submit(["R1"])
        self.decide("loop-q3_review-q2_fix-2", scopes={"R1": "module"})
        self.assertIn("MODE skip", self.start())
        self.receipt({"R1": "skipped"})
        self.loop += 1
        self.submit(["R2"])
        self.assertEqual(self.decide("loop-q3_review-q2_fix-3")["decision"], "escalate")

    def test_semantic_alias_and_counter(self):
        self.rounds(2)
        self.submit(["R2"])
        for gate in ("loop-q3_review-q2_fix-3", "loop-t3_triage_complex-t2_fix_complex-3"):
            self.assertEqual(self.decide(gate)["decision"], "escalate")
        result = self.decide("loop-q3_review-q2_fix-2", old=["R2"], scopes={"R2": "src"})
        self.assertIn("规则2", result["comment"])
        (self.dir / "native-3.md").write_text("changed")
        self.assertIn("MODE skip", self.activate(result))

    def test_symlink_and_wrong_directory(self):
        self.rounds(2)
        self.submit(["R1"])
        link = self.dir / "decision-loop-q3_review-q2_fix-2.json"
        link.symlink_to(self.root / "outside")
        self.assertIn("unsafe path", self.decide("loop-q3_review-q2_fix-2", ok=False))
        self.assertFalse((self.root / "outside").exists())
        link.unlink()
        self.assertIn("unsafe path", self.run_code("report_gate_decision", False, **{
            "$RUN": "run_000000", "$LANE": self.lane, "$LOOP": self.loop, "$SEQ": 3,
            "$GATE": "loop-q3_review-q2_fix-2", "$ASSESS": "{}"}))

    def test_conflicting_record_before_first_start(self):
        self.rounds(2)
        self.submit(["R1"])
        gate = "loop-q3_review-q2_fix-2"
        result = self.decide(gate, scopes={"R1": "module"})
        name = f"decision-{gate}.json"
        record = self.read(name)
        record["actions"]["R1"]["scope"] = "everything else"
        self.write(name, record)
        self.assertIn("MODE skip", self.activate(result))

    def test_human_without_comment(self):
        self.rounds(2)
        self.submit(["R1"])
        self.decide("loop-q3_review-q2_fix-2", scopes={"R1": "module"})
        first = f"REWORK_DIR={self.dir} lane=quick triage_loop=2 seq=3"
        self.assertIn("MODE repair", self.start(first + "\n【预算】"))
        self.assertEqual(self.read("active-quick-2.json")["source"], "human")
        self.assertIn("MODE repair", self.start())

    def test_marker_missing_after_withdrawal(self):
        self.mixed([])
        (self.dir / "active-routine-4.json").unlink()
        self.submit(outcome="approved", deferred=["R1"], nonblocking=["R1"], ok=False)
        self.assertIn("OUTCOME escalate", self.submit(fable=["R1"]))
        self.assertEqual(self.decide("loop-t3_triage_routine-t2_fix_routine-5")["decision"], "escalate")

    def test_ask_mixed_error_and_blocker(self):
        self.lane = "routine"
        self.assertIn("OUTCOME changes_requested", self.submit(["R1", "R2"], original="error", gate_item="R1"))
        self.loop += 1
        self.assertIn("OUTCOME limit_review", self.submit(["R1"], original="error", gate_item="R1"))
        self.assertEqual(self.decide("ask-t3_triage_routine-1")["decision"], "escalate")

    def test_damaged_marker_allows_only_skipped_receipts(self):
        self.rounds(2)
        self.submit(["R1"])
        self.activate(self.decide("loop-q3_review-q2_fix-2", scopes={"R1": "module"}))
        (self.dir / "active-quick-2.json").write_text("{")
        self.assertIn("MODE skip", self.start())
        self.receipt({"R1": "withdrawn"}, ok=False)
        self.receipt({"R1": "skipped"})
        self.assertEqual(self.read("receipt-3-native.json")["items"], {"R1": "skipped"})

    def test_untrusted_previous_blocker_snapshot(self):
        self.rounds(2)
        self.submit(["R1"])
        h = self.read("history.json")
        h["rounds"][-2]["blocking_ids"].append("R99")
        self.write("history.json", h)
        result = self.decide("loop-q3_review-q2_fix-2", scopes={"R1": "module"})
        self.assertEqual(result["decision"], "escalate")

    def test_untrusted_earlier_blocker_snapshot(self):
        self.rounds(1, ["R1"])
        self.rounds(1, ["R2"])
        self.submit(["R3"])
        h = self.read("history.json")
        h["rounds"][0]["blocking_ids"].append("R99")
        self.write("history.json", h)
        result = self.decide("loop-q3_review-q2_fix-2", scopes={"R3": "src/r3"})
        self.assertEqual(result["decision"], "escalate")
        self.assertIn("历史阻塞快照不符", result["comment"])

    def test_recurrence_after_intervening_round(self):
        self.rounds(1, ["R1"])
        self.rounds(1, ["R2"])
        self.submit(["R1"])
        result = self.decide("loop-q3_review-q2_fix-2", scopes={"R1": "src/r1"})
        self.assertEqual(result["decision"], "approved")
        self.assertIn("规则2", result["comment"])
        self.assertIn("累计加轮0", result["comment"])

    def test_recurrence_mixed_with_new_blocker(self):
        self.rounds(1, ["R1"])
        self.rounds(1, ["R2"])
        self.submit(["R1", "R3"])
        result = self.decide("loop-q3_review-q2_fix-2", scopes={"R1": "src/r1", "R3": "src/r3"})
        self.assertEqual(result["decision"], "approved")
        self.assertIn("规则2", result["comment"])
        self.assertIn("累计加轮0", result["comment"])

    def test_cross_lane_budget_recurrence_narrows(self):
        self.lane = "routine"
        self.rounds(2)
        self.submit(outcome="replan")
        self.loop += 1
        self.lane = "backend_hard"
        self.rounds(2, ["R2"])
        self.assertIn("OUTCOME limit_review", self.submit(["R3"]))
        first = self.decide("ask-t3_triage_backend-1")
        self.assertIn("规则1", first["comment"])
        self.assertIn("MODE repair", self.activate(first))
        self.loop += 1
        self.assertIn("OUTCOME limit_review", self.submit(fable=["R2"]))
        result = self.decide("ask-t3_triage_backend-2", scopes={"R2": "src/r2"})
        self.assertEqual(result["decision"], "answered")
        self.assertIn("规则2", result["comment"])
        self.assertIn("累计加轮1", result["comment"])
        self.assertIn("MODE withdraw", self.activate(result))

    def test_recurrence_after_replan_lane_switch(self):
        self.lane = "routine"
        self.rounds(1, ["R1"])
        self.submit(outcome="replan")
        self.loop += 1
        self.lane = "backend_hard"
        self.rounds(2, ["R2"])
        self.rounds(1, ["R3"])
        self.assertIn("OUTCOME limit_review", self.submit(["R1"]))
        result = self.decide("ask-t3_triage_backend-1", scopes={"R1": "src/r1"})
        self.assertEqual(result["decision"], "answered")
        self.assertIn("规则2", result["comment"])
        self.assertIn("累计加轮0", result["comment"])

    def test_recurrence_from_environment_round(self):
        self.lane = "complex"
        self.assertIn("OUTCOME limit_review", self.submit(["R1"], original="error", gate_item="R1"))
        self.assertEqual(self.decide("ask-t3_triage_complex-1")["decision"], "escalate")
        self.assertIn("MODE repair", self.activate(human="服务已恢复"))
        self.loop += 1
        self.rounds(1, ["R2"])
        self.rounds(1, ["R3"])
        self.submit(["R1"])
        result = self.decide("loop-t3_triage_complex-t2_fix_complex-3", scopes={"R1": "src/r1"})
        self.assertEqual(result["decision"], "approved")
        self.assertIn("规则2", result["comment"])
        self.assertIn("累计加轮0", result["comment"])

    def test_missing_earlier_snapshot_disallows_new_blocker_extension(self):
        self.rounds(1, ["R1"])
        self.rounds(1, ["R2"])
        self.submit(["R3"])
        h = self.read("history.json")
        self.assertEqual(h["rounds"][0].pop("blocking_ids"), ["R1"])
        self.write("history.json", h)
        gate = "loop-q3_review-q2_fix-2"
        escalated = self.decide(gate)
        self.assertEqual(escalated["decision"], "escalate")
        self.assertIn("规则3", escalated["comment"])
        self.assertNotIn("规则1", escalated["comment"])
        narrowed = self.decide(gate + "~2", scopes={"R3": "src/r3"})
        self.assertEqual(narrowed["decision"], "approved")
        self.assertIn("规则2", narrowed["comment"])
        self.assertIn("累计加轮0", narrowed["comment"])

    def test_count_decrease_with_recurrence_still_extends(self):
        self.rounds(1, ["R1"])
        self.rounds(1, ["R2", "R3"])
        self.submit(["R1"])
        result = self.decide("loop-q3_review-q2_fix-2", scopes={"R1": "src/r1"})
        self.assertEqual(result["decision"], "approved")
        self.assertIn("规则1", result["comment"])
        self.assertIn("累计加轮1", result["comment"])
        h = self.read("history.json")
        self.assertEqual(h["rounds"][0].pop("blocking_ids"), ["R1"])
        self.write("history.json", h)
        reduced = self.decide("loop-q3_review-q2_fix-2~2", scopes={"R1": "src/r1"})
        self.assertEqual(reduced["decision"], "approved")
        self.assertIn("规则1", reduced["comment"])
        self.assertIn("累计加轮1", reduced["comment"])

    def test_recurrence_manual_old_still_narrows(self):
        self.rounds(1, ["R1"])
        self.rounds(1, ["R2"])
        self.submit(["R1"])
        result = self.decide("loop-q3_review-q2_fix-2", old=["R1"], scopes={"R1": "src/r1"})
        self.assertEqual(result["decision"], "approved")
        self.assertIn("规则2", result["comment"])
        self.assertIn("累计加轮0", result["comment"])

    def test_genuinely_new_blocker_still_extends(self):
        self.rounds(1, ["R1"])
        self.rounds(1, ["R2"])
        self.submit(["R3"])
        result = self.decide("loop-q3_review-q2_fix-2", scopes={"R3": "src/r3"})
        self.assertEqual(result["decision"], "approved")
        self.assertIn("规则1", result["comment"])
        self.assertIn("累计加轮1", result["comment"])

    def test_persistent_blocker_still_narrows(self):
        self.rounds(2, ["R1"])
        self.submit(["R1"])
        result = self.decide("loop-q3_review-q2_fix-2", scopes={"R1": "src/r1"})
        self.assertEqual(result["decision"], "approved")
        self.assertIn("规则2", result["comment"])
        self.assertIn("累计加轮0", result["comment"])
