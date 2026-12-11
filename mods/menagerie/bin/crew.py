#!/usr/bin/env python3
"""Claude Code subagents still running, per Herdr terminal, for Menagerie's crew.

Prints one JSON object: {"<terminal>": [{"id", "desc", "type", "model", "at"}, ...]}.
- ~/.claude/sessions/<pid>.json names each running Claude Code's session; HC_TERMINAL_ID
  in that process's environment names its Herdr terminal (macOS/Linux `ps eww`).
- ~/.claude/projects/*/<session>/subagents/agent-<id>.jsonl (+ .meta.json) are its subagents.
A subagent counts while its last message isn't a finished reply (end_turn) and it wrote in
the last STALE seconds. Standard library only.
"""
import glob, json, os, re, subprocess, sys, time

HOME = os.path.expanduser("~")
STALE = 600
TAIL = 256 * 1024


def terminal_of(pid):
    try:
        out = subprocess.run(["ps", "eww", "-o", "command=", "-p", str(pid)],
                             capture_output=True, text=True, timeout=5).stdout
    except Exception:
        return None
    m = re.search(r"(?:^|\s)HC_TERMINAL_ID=(\S+)", out)
    return m.group(1) if m else None


def finished(path):
    """Whether the subagent's last message is a final reply."""
    try:
        with open(path, "rb") as f:
            f.seek(max(0, os.path.getsize(path) - TAIL))
            lines = f.read().decode("utf-8", "replace").splitlines()
    except OSError:
        return True
    for line in reversed(lines):
        try:
            j = json.loads(line)
        except ValueError:
            continue
        m = j.get("message")
        if j.get("type") in ("user", "assistant") and isinstance(m, dict):
            return j["type"] == "assistant" and m.get("stop_reason") == "end_turn"
    return False


def crew(session, now):
    out = []
    for path in glob.glob(os.path.join(HOME, ".claude", "projects", "*", session, "subagents", "agent-*.jsonl")):
        at = os.path.getmtime(path)
        if now - at > STALE or finished(path):
            continue
        try:
            with open(path[: -len(".jsonl")] + ".meta.json") as f:
                meta = json.load(f)
        except (OSError, ValueError):
            meta = {}
        out.append({"id": os.path.basename(path)[len("agent-"): -len(".jsonl")],
                    "desc": meta.get("description") or "", "type": meta.get("agentType") or "",
                    "model": meta.get("pickedEffortModel") or meta.get("model") or "", "at": int(at)})
    return sorted(out, key=lambda x: -x["at"])


def main():
    now = time.time()
    result = {}
    for path in glob.glob(os.path.join(HOME, ".claude", "sessions", "*.json")):
        try:
            with open(path) as f:
                s = json.load(f)
            pid = int(s["pid"])
            os.kill(pid, 0)
        except (OSError, ValueError, KeyError, TypeError):
            continue
        term = terminal_of(pid)
        if not term or not s.get("sessionId"):
            continue
        subs = crew(s["sessionId"], now)
        if subs:
            result[term] = subs
    json.dump(result, sys.stdout)


if __name__ == "__main__":
    main()
