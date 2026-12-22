#!/usr/bin/env python3
"""Screenshot critique of the frontend lane: decide whether it runs this review round, and record what it said.

Only the first two review rounds of a run may have one. Every round counts: skipped ones, those on another lane
and those before a replan. The critique is advice, so an error here skips it with the reason instead of failing.
"""
import json
import os
from pathlib import Path
import re
import subprocess
import sys
import traceback

LAST_ROUND = 2
UNAVAILABLE = "挑刺不可用："
TEST = re.compile(r"(^|/)(tests?|__tests__|e2e)/|\.(test|spec)\.\w+$")
# Anything the app ships, plus markup and styles elsewhere. Unsure cases, such as src/lib/*.ts, count as interface.
APP = re.compile(r"^(src|app|public|static|assets)/|\.(css|scss|sass|less|tsx|jsx|vue|svelte|html)$")
NOT_APP = re.compile(r"^(\.paseo|\.github|docs)/|\.md$")

root = Path(os.environ["PLAYBOOK_WORKSPACE"])
run = os.environ["PLAYBOOK_RUN_ID"]


def is_ui(path):
    return bool(APP.search(path)) and not TEST.search(path) and not NOT_APP.search(path)


def git(*args):
    return subprocess.run(["git", *args], cwd=root, check=True, stdout=subprocess.PIPE).stdout.decode().strip()


def private(kind):
    if not re.fullmatch(r"[A-Za-z0-9_-]+", run):
        raise ValueError("非法 PLAYBOOK_RUN_ID")
    return Path(git("rev-parse", "--absolute-git-dir")) / kind / run


def load(path, empty):
    return json.loads(path.read_text(encoding="utf-8")) if path.exists() else empty


def save(path, rounds):
    path.parent.mkdir(parents=True, exist_ok=True)
    temp = path.with_suffix(".tmp")
    temp.write_text(json.dumps(rounds, ensure_ascii=False), encoding="utf-8")
    os.replace(temp, path)


def log(rounds):
    return "\n".join(f"第 {r['round']} 轮审查：{r['note']}\n{r['notes'] or ''}".strip() for r in rounds) or "无"


def scope():
    rework = private("paseo-rework")
    triaged = len(load(rework / "history.json", {"rounds": []})["rounds"])
    # A rebuilt history starts counting again. The number of rebuilds keeps its rounds apart from the old ones.
    key = [len(list(rework.glob("history.corrupt-*.json"))), triaged]
    ledger = private("paseo-ui-critic") / "rounds.json"
    rounds = load(ledger, [])
    if rounds and rounds[-1]["key"] == key:
        rounds.pop()  # The same review round again, for example after a restart.
    number = max(triaged, rounds[-1]["round"] if rounds else 0) + 1
    seen = [r["head"] for r in rounds if r["notes"] and not r["notes"].startswith(UNAVAILABLE)]
    since = seen[-1] if seen else git("merge-base", "HEAD", "origin/main")
    changed = git("diff", "--name-only", "--no-renames", "-z", since) + "\0"
    changed += git("ls-files", "--others", "--exclude-standard", "-z")
    files = sorted({name for name in changed.split("\0") if name and is_ui(name)})
    if number > LAST_ROUND:
        critic, note = "skip", f"已跳过：这是全 run 第 {number} 轮审查，第 {LAST_ROUND + 1} 轮起不再挑刺。"
    elif not files:
        critic, note = "skip", f"已跳过：没有界面改动（对照 {since[:10]}）。"
    else:
        critic, note = "run", f"第 {number} 轮审查的截图挑刺，对照 {since[:10]}，涉及 {len(files)} 个界面文件。"
    earlier = log(rounds)
    save(ledger, [*rounds, {"key": key, "round": number, "head": git("rev-parse", "HEAD"), "note": note, "notes": None}])
    shown = files[:200] + ([f"……另有 {len(files) - 200} 个"] if len(files) > 200 else [])
    return note, {"critic": critic, "note": note, "files": "\n".join(shown) or "无", "earlier": earlier}


def record():
    notes = os.environ.get("PLAYBOOK_INPUT_NOTES", "").strip() or UNAVAILABLE + "代理没有交回意见，原因见该步骤的运行记录。"
    ledger = private("paseo-ui-critic") / "rounds.json"
    rounds = load(ledger, [])
    rounds[-1]["notes"] = notes
    save(ledger, rounds)
    return "已记录", {"notes": notes}


def main():
    recording = os.environ["PLAYBOOK_STEP_ID"].split(".")[-1] == "record"
    try:
        summary, outputs = record() if recording else scope()
    except Exception as error:  # Reported to triage as the reason. The two reviews do not depend on it.
        traceback.print_exc()
        reason = f"{type(error).__name__}: {error}"
        if recording:
            summary = "挑刺记录失败"
            outputs = {"notes": f"{os.environ.get('PLAYBOOK_INPUT_NOTES') or UNAVAILABLE}\n（记录失败：{reason}）"}
        else:
            summary = f"已跳过：{UNAVAILABLE}{reason}"
            outputs = {"critic": "skip", "note": summary, "files": "无", "earlier": "未知"}
    print(json.dumps({"outcome": "success", "summary": summary, "outputs": outputs}, ensure_ascii=False))


if __name__ == "__main__":
    sys.exit(main())
