#!/usr/bin/env python3
"""Screenshot critique of the frontend lane: decide whether it runs this review round, record what it said, and
check that the checkout did not change meanwhile.

Only the first two review rounds of a run may have one. Every round counts: skipped ones, those on another lane
and those before a replan. The critique is advice, so an error here skips it with the reason instead of failing.
A changed checkout is different: it stops the run.
"""
import hashlib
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


def save(path, data):
    path.parent.mkdir(parents=True, exist_ok=True)
    temp = path.with_suffix(".tmp")
    temp.write_text(json.dumps(data, ensure_ascii=False), encoding="utf-8")
    os.replace(temp, path)


def log(rounds):
    return "\n".join(f"第 {r['round']} 轮审查：{r['note']}\n{r['notes'] or ''}".strip() for r in rounds) or "无"


def load_counts(path):
    """Review rounds and critic-only reworks of the run. The commit script in t123.yaml reads and writes them too.

    They live outside the rework history, which starts again after damage. Unreadable counts, or none although the
    run already has a history, mean that both limits are used up.
    """
    used_up = {"reviews": None, "open": False, "critic_only": "unknown", "triage": None}
    try:
        counts = json.loads(path.read_text(encoding="utf-8"))
        valid = (counts.keys() == used_up.keys() and type(counts["open"]) is bool
                 and (counts["reviews"] is None or type(counts["reviews"]) is int and counts["reviews"] >= 0))
        return counts if valid else used_up
    except FileNotFoundError:
        rework = private("paseo-rework")
        traces = [path.with_name("rounds.json"), *(rework / f"{name}.json" for name in ("history", "history.prev", "dispatch"))]
        if any(trace.exists() for trace in traces) or any(rework.glob("history.corrupt-*.json")):
            return used_up
        return {"reviews": 0, "open": False, "critic_only": None, "triage": None}
    except (OSError, ValueError, AttributeError):
        return used_up


def count_round():
    """The number of this review round, or None when unknown. The round stays open until triage commits."""
    path = private("paseo-ui-critic") / "counts.json"
    counts = load_counts(path)
    if not counts["open"]:  # Still open: the same round again, for example after a restart.
        counts["open"] = True
        if counts["reviews"] is not None:
            counts["reviews"] += 1
    save(path, counts)
    return counts["reviews"]


def checkout():
    """Fingerprint of HEAD, the index, the files and the untracked files."""
    def out(*args):
        return subprocess.run(["git", *args], cwd=root, check=True, stdout=subprocess.PIPE,
                              env={**os.environ, "GIT_OPTIONAL_LOCKS": "0"}).stdout

    parts = [out("rev-parse", "HEAD"), out("status", "--porcelain", "-z", "--untracked-files=all"),
             out("diff", "--binary", "--no-ext-diff", "HEAD"), out("diff", "--binary", "--no-ext-diff", "--cached")]
    for name in out("ls-files", "--others", "--exclude-standard", "-z").split(b"\0"):
        path = root / os.fsdecode(name)
        if name and path.is_symlink():
            parts.append(os.fsencode(os.readlink(path)))
        elif name and path.is_file():
            parts.append(path.read_bytes())
    return hashlib.sha256(b"".join(hashlib.sha256(part).digest() for part in parts)).hexdigest()


def scope(outputs):
    try:
        number = count_round()
    finally:
        outputs["state"] = checkout()
    ledger = private("paseo-ui-critic") / "rounds.json"
    rounds = load(ledger, [])
    if rounds and rounds[-1]["round"] == number:
        rounds.pop()
    seen = [r["head"] for r in rounds if r["notes"] and not r["notes"].startswith(UNAVAILABLE)]
    since = seen[-1] if seen else git("merge-base", "HEAD", "origin/main")
    changed = git("diff", "--name-only", "--no-renames", "-z", since) + "\0"
    changed += git("ls-files", "--others", "--exclude-standard", "-z")
    files = sorted({name for name in changed.split("\0") if name and is_ui(name)})
    if number is None:
        critic, note = "skip", "已跳过：轮次记录缺失或损坏，按两轮已用完处理。"
    elif number > LAST_ROUND:
        critic, note = "skip", f"已跳过：这是全 run 第 {number} 轮审查，第 {LAST_ROUND + 1} 轮起不再挑刺。"
    elif not files:
        critic, note = "skip", f"已跳过：没有界面改动（对照 {since[:10]}）。"
    else:
        critic, note = "run", f"第 {number} 轮审查的截图挑刺，对照 {since[:10]}，涉及 {len(files)} 个界面文件。"
    earlier = log(rounds)
    save(ledger, [*rounds, {"round": number, "head": git("rev-parse", "HEAD"), "note": note, "notes": None}])
    shown = files[:200] + ([f"……另有 {len(files) - 200} 个"] if len(files) > 200 else [])
    outputs.update(critic=critic, note=note, files="\n".join(shown) or "无", earlier=earlier)
    return note


def record(outputs):
    notes = os.environ.get("PLAYBOOK_INPUT_NOTES", "").strip() or UNAVAILABLE + "代理没有交回意见，原因见该步骤的运行记录。"
    outputs["notes"] = notes
    ledger = private("paseo-ui-critic") / "rounds.json"
    rounds = load(ledger, [])
    rounds[-1]["notes"] = notes
    save(ledger, rounds)
    return "已记录"


def guard():
    """Whether the checkout is as scope left it. Errors here are not caught: an unread checkout is not a clean one."""
    before = os.environ.get("PLAYBOOK_INPUT_STATE", "").strip()
    status = git("status", "--short", "--untracked-files=all")
    if before:
        same = checkout() == before
    else:  # scope failed, so no critique ran and only a clean tree can be confirmed.
        same = os.environ.get("PLAYBOOK_INPUT_CRITIC", "").strip() != "run" and not status
    if same:
        return "success", "挑刺期间工作树和 HEAD 没有变化"
    return "violation", f"挑刺期间工作树、暂存区或 HEAD 变了，流水线停下。HEAD={git('rev-parse', 'HEAD')}\n{status[:2000] or '工作树干净'}"


def main():
    step = os.environ["PLAYBOOK_STEP_ID"].split(".")[-1]
    outcome, outputs = "success", {}
    if step == "guard":
        outcome, summary = guard()
    else:
        try:
            summary = record(outputs) if step == "record" else scope(outputs)
        except Exception as error:  # Reported to triage as the reason. The two reviews do not depend on it.
            traceback.print_exc()
            reason = f"{type(error).__name__}: {error}"
            if step == "record":
                summary = "挑刺记录失败"
                outputs["notes"] = f"{outputs['notes']}\n（记录失败：{reason}）"
            else:
                summary = f"已跳过：{UNAVAILABLE}{reason}"
                outputs = {"state": "", **outputs, "critic": "skip", "note": summary, "files": "无", "earlier": "未知"}
    print(json.dumps({"outcome": outcome, "summary": summary, "outputs": outputs}, ensure_ascii=False))


if __name__ == "__main__":
    sys.exit(main())
