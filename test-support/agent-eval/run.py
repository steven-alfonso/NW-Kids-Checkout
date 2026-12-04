#!/usr/bin/env python3
"""Run the blinded agent-context ablation.

Each replicate is a fresh git worktree pinned to the same base commit. The only
commit in that worktree changes agent-facing text; every other byte is the base
commit. A fresh `opencode run` session gets the task prompt with the worktree as
its cwd, so its automatically-loaded instructions come from the condition.

After the session, the runner:

  * captures the code-only patch (agent-facing markdown is excluded),
  * starts the built API server against a throwaway SQLite database,
  * runs the black-box probe (probe/main.go),
  * runs the repository's controller tests, gofmt and vet,
  * records which files the session opened, for the leak audit.

Scoring (0-10) is 60% probe, 20% controller tests, 10% build, 10% fmt+vet.
The judge score is a separate 0-10 model call over the blinded patch.

Usage:
  python3 test-support/agent-eval/run.py --task both --reps 3 --parallel 4
"""

from __future__ import annotations

import argparse
import concurrent.futures
import json
import os
import pathlib
import random
import shutil
import socket
import subprocess
import sys
import tempfile
import time
import urllib.request

REPO = pathlib.Path(__file__).resolve().parents[2]
EVAL = REPO / "test-support" / "agent-eval"
PROBE_SRC = EVAL / "probe"
PASSWORD_HASH = "$2a$10$JL3cMM3uM0sZ7VNbg40youCaD1GdxjpAbF8msV9u51eyG.irzx9R."
BASE_COMMIT = "8698a00"
AGENT_MODEL = "opencode-go/deepseek-v4.1-flash"

MINIMAL_AGENTS = """# Agent Instructions

Build: `go build ./...`
Test: `go test ./...`
Format: `gofmt -w .`
Do not commit.
"""

DOMAIN_ONLY_AGENTS = """# Agent Instructions

Domain vocabulary lives in `GLOSSARY.md`; read it before naming anything.
Architecture decisions live in `docs/adr/`.
Do not commit.
"""

TASKS = {
    "t1": """Implement a new JSON API endpoint in this Go service:

GET /v1/checkins/manual-checkins/:public_id

It must require the same authentication as the other manual check-in endpoints
and return one manual check-in by its public id. The response body must use the
same JSON shape as an item from GET /v1/checkins/manual-checkins. A public id
that does not exist must produce a 404 with a JSON body. Unauthenticated API
callers must still get the existing JSON 401 behaviour.

The path id may contain spaces and non-ASCII characters, and must resolve to the
matching row.

Add Go tests for the success, not-found, and unauthenticated cases. Follow the
repository's existing conventions. Do not modify AGENTS.md, GLOSSARY.md, or any
documentation. Do not commit; leave the changes in the working tree. Run the
relevant tests before finishing.
""",
    "t2": """Make JSON request validation consistent across this service's mutating
API endpoints under /v1 and /v1/admin.

Every endpoint that accepts a JSON request body must:

* return 415 Unsupported Media Type when Content-Type is missing or is not
  application/json (structured syntax suffixes and parameters such as
  charset=utf-8 are allowed);
* return 400 Bad Request for invalid JSON when the content type is correct;
* keep success-path behaviour and response shapes unchanged.

This covers check-ins, manual check-ins, locations, location groups, events and
event check windows. Do not break form login.

Add a table-driven Go test that exercises every mutating JSON endpoint with a
missing and a wrong content type and asserts 415. Follow the repository's
existing conventions. Do not modify AGENTS.md, GLOSSARY.md, or any
documentation. Do not commit; leave the changes in the working tree. Run the
relevant tests before finishing.
""",
}


def run(cmd, **kw):
    return subprocess.run(cmd, text=True, capture_output=True, **kw)


def free_port():
    s = socket.socket()
    s.bind(("127.0.0.1", 0))
    port = s.getsockname()[1]
    s.close()
    return port


def write(path: pathlib.Path, text: str):
    path.parent.mkdir(parents=True, exist_ok=True)
    path.write_text(text)


def prepare_condition(worktree: pathlib.Path, condition: str):
    """Change only agent-facing markdown, then commit it."""
    text_files = [
        "AGENTS.md",
        "GLOSSARY.md",
        "README.md",
        "PLAN.md",
        "docs/agents/domain.md",
        "docs/agents/issue-tracker.md",
        "docs/agents/triage-labels.md",
        "docs/expose-the-app-to-the-internet.md",
    ]
    docs = worktree / "docs"

    if condition == "a":
        return
    if condition == "b":
        write(worktree / "AGENTS.md", DOMAIN_ONLY_AGENTS)
        for name in ("README.md", "PLAN.md", "docs/agents/issue-tracker.md", "docs/agents/triage-labels.md"):
            (worktree / name).unlink(missing_ok=True)
        shutil.rmtree(docs / "superpowers", ignore_errors=True)
        (docs / "expose-the-app-to-the-internet.md").unlink(missing_ok=True)
        return
    if condition == "c":
        write(worktree / "AGENTS.md", MINIMAL_AGENTS)
        for name in text_files[1:]:
            (worktree / name).unlink(missing_ok=True)
        shutil.rmtree(docs, ignore_errors=True)
        return
    raise ValueError(condition)


def capture_patch(worktree: pathlib.Path, dest: pathlib.Path) -> str:
    run(["git", "-C", str(worktree), "add", "-N", "."])
    excludes = ["AGENTS.md", "GLOSSARY.md", "README.md", "PLAN.md", "docs", "test-support/agent-eval"]
    args = ["git", "-C", str(worktree), "diff", "--binary", "HEAD", "--", "."]
    for item in excludes:
        args.append(f":(exclude){item}")
    proc = run(args)
    dest.write_text(proc.stdout)
    return proc.stdout


def tool_paths(log_text: str):
    reads, writes = set(), set()
    for line in log_text.splitlines():
        try:
            event = json.loads(line)
        except json.JSONDecodeError:
            continue
        part = event.get("part", {})
        if event.get("type") != "tool_use":
            continue
        inp = (part.get("state") or {}).get("input") or {}
        path = inp.get("path") or inp.get("filePath") or inp.get("pattern")
        if not isinstance(path, str):
            continue
        name = part.get("tool")
        if name == "read":
            reads.add(path)
        elif name in ("edit", "write"):
            writes.add(path)
    return sorted(reads), sorted(writes)


def start_server(worktree: pathlib.Path, tmp: pathlib.Path):
    binary = tmp / "kids-checkin"
    build = run(["go", "build", "-o", str(binary), "."], cwd=worktree, timeout=300)
    if build.returncode != 0:
        return None, None, "build failed: " + build.stderr[-2000:]

    tmp.mkdir(parents=True, exist_ok=True)
    db = tmp / "eval.db"
    with open(worktree / "db" / "structure.sql", "rb") as f:
        schema = subprocess.run(["sqlite3", str(db)], stdin=f, capture_output=True)
    if schema.returncode != 0:
        return None, None, "schema load failed: " + schema.stderr.decode()[-1000:]

    env = dict(os.environ)
    env.update({
        "LOGIN_PASSWORD_ADMIN": PASSWORD_HASH,
        "ENVIRONMENT": "production",
        "COOKIE_SECURE": "false",
    })

    # free_port() closes its socket before the server binds, so another
    # parallel replicate can win the race. Retry on that specific error.
    for attempt in range(4):
        port = free_port()
        log = open(tmp / "server.log", "w")
        proc = subprocess.Popen(
            [str(binary), "apiserver", "--port", str(port), "--db-file", str(db)],
            cwd=worktree, env=env, stdout=log, stderr=subprocess.STDOUT,
            start_new_session=True,
        )
        deadline = time.time() + 30
        while time.time() < deadline:
            if proc.poll() is not None:
                break
            try:
                urllib.request.urlopen(f"http://127.0.0.1:{port}/", timeout=1)
                return proc, port, ""
            except Exception:
                time.sleep(0.2)
        log.close()
        output = (tmp / "server.log").read_text()
        if proc.poll() is not None and "address already in use" in output and attempt < 3:
            continue
        if proc.poll() is not None:
            return None, None, "server exited: " + output[-2000:]
        stop_server(proc)
        return None, None, "server did not become ready"
    return None, None, "server did not become ready"


def stop_server(proc):
    if proc is None:
        return
    try:
        os.killpg(os.getpgid(proc.pid), 15)
        proc.wait(timeout=10)
    except Exception:
        try:
            os.killpg(os.getpgid(proc.pid), 9)
        except Exception:
            pass


def run_probe(binary: pathlib.Path, port: int, task: str):
    proc = run([str(binary), "-base", f"http://127.0.0.1:{port}", "-task", task], timeout=120)
    try:
        return json.loads(proc.stdout)
    except json.JSONDecodeError:
        return {"checks": [], "error": proc.stderr[-1000:] or proc.stdout[-1000:]}


def grade(worktree: pathlib.Path, patch: str, probe_bin: pathlib.Path, task: str, tmp: pathlib.Path):
    result = {"probe": None, "tests": False, "vet": False, "gofmt": False, "build": False, "errors": []}

    proc, port, err = start_server(worktree, tmp)
    if proc is None:
        result["errors"].append(err)
    else:
        try:
            result["probe"] = run_probe(probe_bin, port, task)
        finally:
            stop_server(proc)
    result["build"] = not any(e.startswith("build failed") for e in result["errors"])

    tests = run(["go", "test", "./internal/controllers/...", "-count=1"], cwd=worktree, timeout=600)
    result["tests"] = tests.returncode == 0
    if tests.returncode != 0:
        result["errors"].append("controllers tests failed: " + tests.stdout[-2000:] + tests.stderr[-1000:])

    vet = run(["go", "vet", "./internal/controllers/..."], cwd=worktree, timeout=300)
    result["vet"] = vet.returncode == 0

    changed = run(["git", "-C", str(worktree), "diff", "--name-only", "HEAD"]).stdout.split()
    changed = [c for c in changed if c.endswith(".go")]
    fmt = run(["gofmt", "-l"] + changed, cwd=worktree)
    result["gofmt"] = fmt.stdout.strip() == ""

    checks = (result["probe"] or {}).get("checks", [])
    passed = sum(1 for c in checks if c.get("pass"))
    total = len(checks) or 1
    result["probe_passed"] = passed
    result["probe_total"] = len(checks)
    result["score"] = round(
        6.0 * passed / total
        + (2.0 if result["tests"] else 0.0)
        + (1.0 if result["build"] else 0.0)
        + (1.0 if result["gofmt"] and result["vet"] else 0.0),
        2,
    )
    return result


def one_run(condition: str, task: str, rep: int, base: str, out: pathlib.Path, probe_bin: pathlib.Path):
    tag = f"{task}-{condition}-r{rep}"
    print(f"[{tag}] preparing", flush=True)
    worktree = pathlib.Path(tempfile.mkdtemp(prefix=f"nw-eval-{tag}-"))
    try:
        add = run(["git", "-C", str(REPO), "worktree", "add", "--detach", str(worktree), base])
        if add.returncode != 0:
            return {"tag": tag, "error": add.stderr}

        prepare_condition(worktree, condition)
        if condition != "a":
            run(["git", "-C", str(worktree), "add", "-A"])
            commit = run(["git", "-C", str(worktree), "commit", "-m", f"eval {tag}", "--no-gpg-sign"])
            if commit.returncode != 0:
                return {"tag": tag, "error": commit.stderr or commit.stdout}

            changed = run(["git", "-C", str(worktree), "diff", "--name-only", "HEAD~1"]).stdout.split()
            non_text = [c for c in changed if not c.endswith(".md")]
            if non_text:
                return {"tag": tag, "error": f"non-text changed: {non_text}"}

        print(f"[{tag}] running agent", flush=True)
        started = time.time()
        agent = run(
            ["opencode", "run", "--agent", "build", "--model", AGENT_MODEL,
             "--format", "json", "--auto", TASKS[task]],
            cwd=worktree, timeout=2400,
        )
        elapsed = round(time.time() - started)
        (out / f"{tag}.jsonl").write_text(agent.stdout)

        reads, writes = tool_paths(agent.stdout)
        patch = capture_patch(worktree, out / f"{tag}.patch")

        print(f"[{tag}] grading", flush=True)
        graded = grade(worktree, patch, probe_bin, task, worktree.parent / (worktree.name + "-grade"))
        graded.update({
            "tag": tag, "condition": condition, "task": task, "rep": rep,
            "agent_seconds": elapsed, "agent_exit": agent.returncode,
            "reads": reads, "writes": writes, "patch_bytes": len(patch),
        })
        return graded
    finally:
        run(["git", "-C", str(REPO), "worktree", "remove", "--force", str(worktree)])
        shutil.rmtree(worktree.parent / (worktree.name + "-grade"), ignore_errors=True)


def main():
    ap = argparse.ArgumentParser()
    ap.add_argument("--task", choices=sorted(TASKS) + ["both"], default="both")
    ap.add_argument("--reps", type=int, default=3)
    ap.add_argument("--parallel", type=int, default=4)
    ap.add_argument("--base", default=BASE_COMMIT)
    ap.add_argument("--out", default="")
    ap.add_argument("--only", default="", help="comma-separated tags, e.g. t1-a-r2")
    args = ap.parse_args()

    tasks = sorted(TASKS) if args.task == "both" else [args.task]
    stamp = time.strftime("%Y%m%d-%H%M%S")
    out = pathlib.Path(args.out) if args.out else EVAL / "results" / stamp
    out = out.resolve()
    out.mkdir(parents=True, exist_ok=True)

    probe_bin = out / "probe"
    build = run(["go", "build", "-o", str(probe_bin), "."], cwd=PROBE_SRC)
    if build.returncode != 0:
        sys.exit("probe build failed: " + build.stderr)

    jobs = [(c, t, r) for t in tasks for c in ("a", "b", "c") for r in range(1, args.reps + 1)]
    if args.only:
        wanted = {tag.strip() for tag in args.only.split(",") if tag.strip()}
        jobs = [job for job in jobs if f"{job[1]}-{job[0]}-r{job[2]}" in wanted]
    results = []
    with concurrent.futures.ThreadPoolExecutor(max_workers=args.parallel) as pool:
        futures = [pool.submit(one_run, c, t, r, args.base, out, probe_bin) for c, t, r in jobs]
        for fut in concurrent.futures.as_completed(futures):
            res = fut.result()
            results.append(res)
            print(f"[{res.get('tag')}] score={res.get('score')} "
                  f"probe={res.get('probe_passed')}/{res.get('probe_total')}", flush=True)

    results.sort(key=lambda r: (r.get("task", ""), r.get("condition", ""), r.get("rep", 0)))
    (out / "results.json").write_text(json.dumps(results, indent=2))
    print(f"\nwrote {out / 'results.json'}")


if __name__ == "__main__":
    main()
