#!/usr/bin/env python3
"""Decide whether the frontend lane gets a screenshot critique this pass, and say why when it does not.

At most two critiques per run. A pass is identified by the number of triage decisions already recorded, so
repeating this step in the same pass does not use up a critique. Errors are not hidden: the step fails.
"""
import json
import os
from pathlib import Path
import re
import subprocess
import sys

MAX_ROUNDS = 2
TEST = re.compile(r"(^|/)(tests?|__tests__|e2e)/|\.(test|spec)\.\w+$")
# Anything the app ships, plus markup, styles and images elsewhere. Unsure cases count as interface.
APP = re.compile(r"^(src|app|public|static|assets)/|\.(css|scss|sass|less|tsx|jsx|vue|svelte|html)$")
NOT_APP = re.compile(r"^(\.paseo|\.github|docs|scripts|server|worker)/|\.md$")


def is_ui(path):
    return bool(APP.search(path)) and not TEST.search(path) and not NOT_APP.search(path)


def main():
    root = Path(os.environ["PLAYBOOK_WORKSPACE"])
    run = os.environ["PLAYBOOK_RUN_ID"]
    if Path(run).name != run or run in (".", ".."):
        raise ValueError("非法 PLAYBOOK_RUN_ID")

    def git(*args):
        return subprocess.run(["git", *args], cwd=root, check=True, stdout=subprocess.PIPE).stdout.decode().strip()

    private = Path(git("rev-parse", "--absolute-git-dir"))
    history = private / "paseo-rework" / run / "history.json"
    current = len(json.loads(history.read_text())["rounds"]) if history.exists() else 0
    ledger = private / "paseo-ui-critic" / run / "rounds.json"
    rounds = json.loads(ledger.read_text()) if ledger.exists() else []
    if rounds and rounds[-1]["pass"] == current:
        since = rounds.pop()["since"]
    else:
        since = rounds[-1]["head"] if rounds else git("merge-base", "HEAD", "origin/main")
    changed = git("diff", "--name-only", "-z", since) + "\0" + git("ls-files", "--others", "--exclude-standard", "-z")
    files = sorted({name for name in changed.split("\0") if name and is_ui(name)})

    if len(rounds) >= MAX_ROUNDS:
        critic, note = "skip", f"已跳过：本次流水线已挑刺 {MAX_ROUNDS} 轮，达到上限。"
    elif not files:
        critic, note = "skip", f"已跳过：{'上一轮挑刺之后' if rounds else '本次改动'}没有界面改动（对照 {since[:10]}）。"
    else:
        critic, note = "run", f"第 {len(rounds) + 1} 轮挑刺（最多 {MAX_ROUNDS} 轮），对照 {since[:10]}，涉及 {len(files)} 个界面文件。"
        rounds.append({"pass": current, "head": git("rev-parse", "HEAD"), "since": since})
        ledger.parent.mkdir(parents=True, exist_ok=True)
        temp = ledger.with_suffix(".tmp")
        temp.write_text(json.dumps(rounds))
        os.replace(temp, ledger)
    shown = files[:200] + ([f"……另有 {len(files) - 200} 个"] if len(files) > 200 else [])
    print(json.dumps({"outcome": "success", "summary": note,
                      "outputs": {"critic": critic, "note": note, "files": "\n".join(shown) or "无"}}, ensure_ascii=False))


if __name__ == "__main__":
    sys.exit(main())
