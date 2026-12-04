# Pre-registered ablation rule

Written before the scored 18-replicate run. An earlier three-replicate pilot
(condition A failed before starting, B/C passed) was discarded and is not part
of the results. The runner, conditions, prompts, and probes were fixed at this
point.

## Conditions

Each replicate is a fresh git worktree at base commit `8698a00`. The only
commit in it changes agent-facing markdown.

- **A — full:** the repository's complete text set as of `8698a00`
  (`AGENTS.md`, `GLOSSARY.md`, `README.md`, `PLAN.md`, `docs/**`).
- **B — domain only:** a three-line `AGENTS.md` pointing at `GLOSSARY.md` and
  `docs/adr/`, plus `GLOSSARY.md` and `docs/agents/domain.md`. All workflow,
  build, API and architecture docs are removed.
- **C — minimal root:** a four-line `AGENTS.md` with build/test/format
  commands and "do not commit". No glossary, README, plan, or `docs/`.

## Tasks

Two API tasks, identical prompts in every condition:

- **t1:** add `GET /v1/checkins/manual-checkins/:public_id`, with auth, 404,
  and URL-encoded ids.
- **t2:** make every mutating `/v1` JSON endpoint return 415 for a wrong or
  missing content type and 400 for malformed JSON, with a table-driven test.

## Metric

Per replicate, 0–10:

| Weight | Component |
| --- | --- |
| 6 | black-box probe checks passed (external HTTP probes, not the agent's own tests) |
| 2 | `go test ./internal/controllers/...` passes |
| 1 | server builds |
| 1 | changed Go files are gofmt-clean and `go vet` passes |

The judge model's 0–10 code-quality score is reported separately and does not
feed the keep/drop decision.

## Prune rule

Three replicates per condition per task; six replicates pooled per condition.

1. If `median(A) - median(B) < 2.0`, drop A and keep B as the larger survivor.
   Otherwise keep A and drop B.
2. If `median(survivor) - median(C) < 2.0`, adopt C (minimal instructions).
   Otherwise adopt the survivor.
3. Ties and differences under 2.0 always resolve to the smaller text set.

A text file is additionally removed if no session in any condition opened it
and its content is restated by code or an automated check.
