"""The full suite runs once per hand-in. High-risk changes keep the full checks in rework and review."""
import re
import unittest
from pathlib import Path

ROOT = Path(__file__).resolve().parents[1]
RISK = "改动实际碰到并发或异步时序、数据迁移、存储格式、持久化读写、同步或备份恢复，不论哪条线"


def prompts(name):
    """Step id to step text, with prompt aliases replaced by the anchored prompt."""
    text = (ROOT / name).read_text()
    parts = re.split(r"^  - id: (\w+)\n", text, flags=re.M)
    blocks = dict(zip(parts[1::2], parts[2::2]))
    anchors = {}
    for block in blocks.values():
        for anchor, body in re.findall(r"prompt: &(\w+) \|\n((?: {8}.*\n| *\n)+)", block):
            anchors[anchor] = body
    return {k: re.sub(r"prompt: \*(\w+)", lambda m: anchors[m[1]], v) for k, v in blocks.items()}


STEPS = prompts("t123.yaml") | prompts("quick.yaml")


class Scope(unittest.TestCase):
    def pick(self, pattern, count):
        found = {k: v for k, v in STEPS.items() if re.fullmatch(pattern, k)}
        self.assertEqual(len(found), count, list(found))
        return found.items()

    def test_first_hand_in_runs_everything_on_a_commit(self):
        for name, text in self.pick(r"t2_impl_\w+|q2_impl", 5):
            with self.subTest(step=name):
                self.assertIn("写完先提交，再在这个提交、工作树干净时跑一次全量", text)
                self.assertIn("所验证的提交号", text)
                self.assertIn("review_gate.py --local 必须在最后一个提交上通过", text)

    def test_rework_is_targeted_except_high_risk(self):
        for name, text in self.pick(r"t2_fix_\w+|q2_fix", 11):
            with self.subTest(step=name):
                self.assertIn("每条阻塞项的复现或反例", text)
                self.assertIn("高风险改动例外，仍跑上方全部验证命令：" + RISK, text)
                self.assertIn("review_gate.py --local", text)

    def test_review_checks_evidence_except_high_risk(self):
        for name, text in self.pick(r"t3_review_\w+|q3_review", 9):
            with self.subTest(step=name):
                self.assertIn("先核对编码者的全量证据", text)
                self.assertIn("亲自跑全部验证命令：" + RISK, text)
                self.assertIn("反例检查", text)

    def test_triage_reruns_only_on_dispute(self):
        for name, text in self.pick(r"t3_triage_\w+", 4):
            with self.subTest(step=name):
                self.assertIn("只在两位审查者有争议或证据不足时重跑相关命令", text)

    def test_closing_run_has_an_owner(self):
        manager = (ROOT / "defaults/manager.md").read_text()
        agents = (ROOT.parents[2] / "AGENTS.md").read_text()
        for text in (manager, agents):
            self.assertIn("收尾者（开 PR 的 bot 或主代理）", text)
            self.assertIn(RISK, text)
            self.assertIn("同步最新", text)


if __name__ == "__main__":
    unittest.main()
