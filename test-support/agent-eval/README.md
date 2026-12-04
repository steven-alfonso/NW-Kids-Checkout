# Agent context ablation

Measures whether repository prose earns its context window. The method and
keep/drop rule are fixed in [PREREGISTRATION.md](PREREGISTRATION.md); this file
is the how-to.

## What it does

`run.py` creates one fresh git worktree per replicate, pinned to the same base
commit. The only commit in that worktree changes agent-facing markdown:

- `a`: the repository's full text set
- `b`: domain only (glossary + ADR pointer)
- `c`: minimal root commands only

A fresh `opencode run` session then gets one of two API task prompts. After the
session, the runner captures a code-only patch, builds and starts the API server
on a throwaway SQLite database, runs the black-box probe, and runs the
repository's controller tests, `gofmt`, and `go vet`.

The probe lives in `probe/main.go` and talks HTTP only. It is deliberately not
on the normal test path: it encodes the eval tasks, not the shipped product.

## Run

```sh
python3 test-support/agent-eval/run.py --task both --reps 3 --parallel 4
```

Results land in `test-support/agent-eval/results/<timestamp>/`:

- `results.json`: per-replicate score, probe checks, opened files
- `<tag>.patch`: blinded patch (agent-facing markdown excluded)
- `<tag>.jsonl`: raw session transcript, used for the leak audit

Build the probe alone with:

```sh
go build -o /tmp/probe ./test-support/agent-eval/probe
```

## Leak audit

`results.json` records every `read` path from the session JSONL. A document is
"opened" only when a tool read it; `AGENTS.md` is injected into the system
prompt and is not counted as opened. This distinguishes text that was present
from text that was used.

## Judge

Patches are blinded (no branch, SHA, condition, or notes) and graded by a
separate model with the same rubric in every call. The judge score is reported
next to, never mixed into, the 0–10 probe/build/test score.
