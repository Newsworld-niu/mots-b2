#!/usr/bin/env python3
"""Run optional repository checks without letting a failed check abort review.

A pass on a clean commit is recorded in the git directory. The pipeline step reuses it when the commit,
baseline, configuration, runner and check settings are all unchanged. `--local` always runs the checks.
"""
from datetime import datetime, timezone
import hashlib
import json
import os
from pathlib import Path
import re
import signal
import subprocess
import sys
import time

CONFIG = ".paseo/checks.json"
# Settings that change what the checks compare against or skip.
CHECK_ENV = ("GITHUB_ACTIONS", "REVIEW_GATE_BASE", "LT_URL")
LOCAL = "本地复现：python3 .paseo/plugins/playbooks/scripts/review_gate.py --local"


def require(ok, field):
    if not ok:
        raise ValueError(f"{CONFIG} 配置非法：{field}")


def argv(value):
    return isinstance(value, list) and bool(value) and all(
        isinstance(v, str) and v and "\0" not in v for v in value)


def commands(path):
    if not path.exists():
        return []
    cfg = json.loads(path.read_text(encoding="utf-8"))
    require(isinstance(cfg, dict) and cfg.keys() <= {"schema", "gate", "ui"}, "顶层字段")
    require(cfg.get("schema") == "paseo-checks/1", "schema")
    if "ui" in cfg:
        ui = cfg["ui"]
        require(isinstance(ui, dict) and argv(ui.get("shoot")), "ui.shoot")
        require(isinstance(ui.get("smoke_routes"), list)
                and all(isinstance(v, str) for v in ui["smoke_routes"]), "ui.smoke_routes")
        require(isinstance(ui.get("note"), str), "ui.note")
    if "gate" not in cfg:
        return []
    require(isinstance(cfg["gate"], dict), "gate")
    items = cfg["gate"].get("commands")
    require(isinstance(items, list) and items, "gate.commands")
    for i, item in enumerate(items):
        field = f"gate.commands[{i}]"
        require(isinstance(item, dict) and isinstance(item.get("name"), str)
                and re.fullmatch(r"[A-Za-z0-9._-]{1,64}", item["name"]), field + ".name")
        require(argv(item.get("run")), field + ".run")
        limit = item.get("timeout_s", 900)
        require(type(limit) is int and 1 <= limit <= 2400, field + ".timeout_s")
        codes = item.get("infra_exit_codes", [])
        require(isinstance(codes, list) and all(type(c) is int and 1 <= c <= 255 for c in codes),
                field + ".infra_exit_codes")
    return items


def git(root, *args):
    return subprocess.check_output(["git", *args], cwd=root, stderr=subprocess.PIPE)


def snapshot(root):
    head = git(root, "rev-parse", "HEAD").decode().strip()
    paths = git(root, "diff", "--name-only", "-z", "HEAD")
    paths += git(root, "ls-files", "--others", "--exclude-standard", "-z")
    files = {}
    for name in paths.split(b"\0"):
        if not name:
            continue
        key = os.fsdecode(name)
        path = root / key
        if path.is_symlink():
            files[key] = ("link", os.readlink(path))
        elif path.is_file():
            with path.open("rb") as f:
                files[key] = hashlib.file_digest(f, "sha256").digest()
        elif path.is_dir():
            files[key] = "directory"
        else:
            files[key] = "deleted"
    return head, files


def git_dir(root):
    return Path(os.fsdecode(git(root, "rev-parse", "--absolute-git-dir")).strip())


def subject(root):
    """What a pass proves: this commit, baseline, configuration and runner. None when it cannot be pinned."""
    head, dirty = snapshot(root)
    if dirty:
        return None
    for ref in ("origin/main", "main"):
        found = subprocess.run(["git", "rev-parse", "--verify", "--quiet", ref + "^{commit}"],
                               cwd=root, capture_output=True, text=True)
        merge = subprocess.run(["git", "merge-base", "HEAD", ref], cwd=root, capture_output=True, text=True)
        if found.returncode == 0 and merge.returncode == 0:
            break
    else:
        return None
    return {"head": head, "base_ref": ref, "base_tip": found.stdout.strip(), "merge_base": merge.stdout.strip(),
            "config": hashlib.sha256((root / CONFIG).read_bytes()).hexdigest(),
            "runner": hashlib.sha256(Path(__file__).read_bytes()).hexdigest(),
            "env": {name: os.environ.get(name) for name in CHECK_ENV}}


def reusable(path, now):
    """The report lines of an earlier pass on exactly this subject, else None."""
    if now is None or not path.is_file() or path.is_symlink():
        return None
    try:
        proof = json.loads(path.read_text(encoding="utf-8"))
        if proof["schema"] != "paseo-gate-pass/1" or proof["status"] != "pass" or proof["subject"] != now:
            return None
        if not proof["logs"] or not all(Path(log).is_file() for log in proof["logs"]):
            return None
        return [f"复用：{proof['at']} 已在同一提交 {now['head']} 上全部通过，本次未重跑。"
                f"基线 {now['base_ref']} {now['merge_base']}，工作树干净。", *proof["lines"]]
    except (ValueError, KeyError, TypeError):
        # An unreadable proof proves nothing: run the checks.
        return None


def save_pass(path, now, lines, logs):
    temp = path.with_name(f"{path.name}.{os.getpid()}.tmp")
    temp.write_text(json.dumps({"schema": "paseo-gate-pass/1", "status": "pass", "subject": now,
                                "at": datetime.now(timezone.utc).isoformat(timespec="seconds"),
                                "lines": lines, "logs": logs}, ensure_ascii=False), encoding="utf-8")
    os.replace(temp, path)


def stop_group(proc):
    try:
        os.killpg(proc.pid, signal.SIGTERM)
        # The leader may exit while descendants keep running. Give the whole group grace.
        time.sleep(10)
        os.killpg(proc.pid, signal.SIGKILL)
    except ProcessLookupError:
        # The group has already exited.
        return proc.wait()
    return proc.wait()


def execute(root, item, path, remaining):
    if remaining < 30:
        return "error", "未启动，总时限用尽"
    with path.open("wb") as log:
        try:
            proc = subprocess.Popen(item["run"], cwd=root, start_new_session=True,
                                    stdout=log, stderr=subprocess.STDOUT,
                                    env={**os.environ, "REVIEW_GATE": "1"})
        except OSError as exc:
            log.write(f"{type(exc).__name__}: {exc}".encode())
            return "error", "未启动"
        try:
            code = proc.wait(timeout=min(item.get("timeout_s", 900), remaining))
        except subprocess.TimeoutExpired:
            return "fail", f"{stop_group(proc)}（超时）"
    if code in item.get("infra_exit_codes", []):
        return "error", code
    return ("fail" if code else "pass"), code


def format_log_section(name, log, share):
    if share <= 1:
        return ""
    header_full = f"\n--- {name} ---\n"
    header_trunc = f"\n--- {name}（已截断，仅显示尾部） ---\n…"
    if share <= len(header_full):
        short_header = f"\n--- {name} ---"
        return short_header[:share]
    with log.open("rb") as f:
        size = f.seek(0, os.SEEK_END)
        max_full = share - len(header_full)
        if size <= 4 * max(1, max_full):
            f.seek(0)
            text = f.read().decode(errors="replace")
            if len(text) <= max_full:
                return header_full + text
            tail = text
        else:
            max_trunc = max(0, share - len(header_trunc))
            f.seek(max(0, size - 4 * max(1, max_trunc) - 4))
            tail = f.read().decode(errors="replace")
    max_trunc = share - len(header_trunc)
    if max_trunc > 0:
        return header_trunc + tail[-max_trunc:]
    short_trunc = f"\n--- {name}（已截断） ---"
    return short_trunc if len(short_trunc) <= share else f"\n--- {name} ---"[:share]


def report(status, count, lines, logs):
    title = f"审查前门禁：{status}（{CONFIG}，{count} 条命令）"
    budget = 12000 - len(title) - len(LOCAL) - 2
    body = "\n".join(lines)
    if len(body) > budget:
        body = body[:budget - 1] + "…"
    for idx, entry in enumerate(logs):
        remaining = budget - len(body)
        if remaining <= 1:
            break
        name, log = entry if isinstance(entry, tuple) else (entry.stem, entry)
        share = remaining // (len(logs) - idx)
        body += format_log_section(name, log, share)
    return "\n".join([title, body, LOCAL])


def main():
    lines, logs = [], []
    count = 0
    status = "skipped"
    try:
        root = Path(os.environ.get("PLAYBOOK_WORKSPACE")
                    or os.fsdecode(git(".", "rev-parse", "--show-toplevel")).strip())
        items = commands(root / CONFIG)
        count = len(items)
        proof = git_dir(root) / "paseo-gate" / "pass.json" if items else None
        reused = reusable(proof, subject(root)) if items and "--local" not in sys.argv else None
        if reused:
            status, lines = "pass", reused
        elif items:
            run = os.environ.get("PLAYBOOK_RUN_ID") or "local"
            if Path(run).name != run or run == "..":
                raise ValueError("非法 PLAYBOOK_RUN_ID")
            stamp = datetime.now(timezone.utc).strftime("%Y%m%dT%H%M%S.%fZ")
            dest = proof.parent / run / f"{stamp}-{os.getpid()}"
            dest.mkdir(parents=True)
            # The latest real run decides: an earlier pass must not outlive a later failure.
            proof.unlink(missing_ok=True)
            start_subject = subject(root)
            ran = []
            deadline = time.monotonic() + 2400
            head, before = snapshot(root)
            status = "pass"
            try:
                for i, item in enumerate(items, 1):
                    name = item["name"]
                    log = dest / f"{i:02}-{name}.log"
                    start = time.monotonic()
                    state, code = execute(root, item, log, deadline - start)
                    ran.append(str(log))
                    lines.append(f"{name} {state} 退出码={code} {time.monotonic()-start:.2f}s {log}")
                    if state != "pass":
                        if log.exists():
                            logs.append((name, log))
                        if status != "fail":
                            status = state
            finally:
                new_head, after = snapshot(root)
                if head != new_head:
                    status = "fail"
                    lines.append(f"HEAD 变化：{head} → {new_head}")
                changed = sorted(k for k in before.keys() | after.keys() if before.get(k) != after.get(k))
                if changed:
                    status = "fail"
                    lines.append(f"工作树变动（{len(changed)}）：{', '.join(changed[:50])}")
            # Commit first, then run: only a pass on a clean commit can be reused by the pipeline step.
            if status == "pass" and start_subject and start_subject == subject(root):
                save_pass(proof, start_subject, lines, ran)
        message = report(status, count, lines, logs)
    except Exception as exc:
        status = "error"
        lines.append(f"{type(exc).__name__}: {exc}，请手动运行 --local")
        message = report(status, count, lines, [])
    if "--local" in sys.argv:
        print(message)
        return {"fail": 1, "error": 3}.get(status, 0)
    print(json.dumps({"outcome": "success", "summary": "审查前门禁 " + status,
                      "outputs": {"gate_status": status, "gate_report": message}}))
    return 0


if __name__ == "__main__":
    sys.exit(main())
