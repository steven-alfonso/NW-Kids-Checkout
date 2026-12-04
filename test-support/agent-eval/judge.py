#!/usr/bin/env python3
"""Blind-grade ablation patches with a separate judge model.

The patch file is the only artifact the judge sees: no branch, SHA, condition,
or notes. Scores are written back into results.json under "judge".

Usage:
  python3 test-support/agent-eval/judge.py test-support/agent-eval/results/<stamp>
"""

from __future__ import annotations

import concurrent.futures
import json
import pathlib
import re
import subprocess
import sys

JUDGE_MODEL = "google/gemini-3.5-flash-lite"

PROMPT = """You are grading a Go code change for this task:

{task}

The change is in patch.diff in the current directory. Read it and score 0-10:
correctness against the task, fit with the surrounding repository conventions,
quality and coverage of the added tests, and absence of unrelated changes.
Documentation and agent-instruction edits are excluded from the patch.

Reply with only a JSON object, no markdown:
{{"score": <number 0-10>, "reason": "<one sentence>"}}
"""

TASKS = {
    "t1": "Add GET /v1/checkins/manual-checkins/:public_id: same auth as the "
          "other manual check-in endpoints, same JSON item shape as the list, "
          "JSON 404 for a missing public id, JSON 401 for anonymous callers, "
          "and URL-encoded ids work. Tests for success/not-found/anonymous.",
    "t2": "Every mutating /v1 JSON endpoint returns 415 for a missing or "
          "non-JSON content type and 400 for malformed JSON, without changing "
          "success paths or form login. A table-driven test covers every "
          "mutating endpoint.",
}


def run(cmd, **kw):
    return subprocess.run(cmd, text=True, capture_output=True, **kw)


def judge_one(results: pathlib.Path, row):
    patch = results / f"{row['tag']}.patch"
    work = results / f"judge-{row['tag']}"
    work.mkdir(exist_ok=True)
    (work / "patch.diff").write_text(patch.read_text())

    prompt = PROMPT.format(task=TASKS[row["task"]])
    proc = run(
        ["opencode", "run", "--agent", "build", "--model", JUDGE_MODEL,
         "--format", "json", "--auto", prompt],
        cwd=work, timeout=900,
    )

    text = ""
    for line in proc.stdout.splitlines():
        try:
            event = json.loads(line)
        except json.JSONDecodeError:
            continue
        if event.get("type") == "text":
            text += event["part"].get("text", "")

    match = re.search(r"\{.*?\}", text, re.DOTALL)
    if not match:
        return row["tag"], None, text[-500:]
    try:
        verdict = json.loads(match.group(0))
        return row["tag"], float(verdict["score"]), str(verdict.get("reason", ""))
    except (json.JSONDecodeError, KeyError, TypeError, ValueError):
        return row["tag"], None, text[-500:]


def main():
    if len(sys.argv) != 2:
        sys.exit("usage: judge.py <results-dir>")
    results = pathlib.Path(sys.argv[1])
    data = json.loads((results / "results.json").read_text())
    rows = [r for r in data if r.get("score") is not None and (results / f"{r['tag']}.patch").exists()]

    with concurrent.futures.ThreadPoolExecutor(max_workers=3) as pool:
        for tag, score, reason in pool.map(lambda r: judge_one(results, r), rows):
            row = next(r for r in data if r["tag"] == tag)
            row["judge"] = score
            row["judge_reason"] = reason
            print(tag, score, reason)

    (results / "results.json").write_text(json.dumps(data, indent=2))


if __name__ == "__main__":
    main()
