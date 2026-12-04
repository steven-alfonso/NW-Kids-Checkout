# Ablation results

Run: `2026-12-04 14:32` local. Base commit `8698a00`. Rule:
[PREREGISTRATION.md](PREREGISTRATION.md). Raw data:
`results/20261204-143217/results.json` (ignored by git; 18 patches alongside).

## Scorecard

Composite is 0–10: probe 6, controller tests 2, build 1, gofmt+vet 1. Judge is a
separate model (`google/gemini-3.5-flash-lite`) over the blinded patch, 0–10.

| Task | Condition | Composite (3 reps) | Median | Probe | Judge median |
| --- | --- | --- | --- | --- | --- |
| t1: manual check-in by public id | A full | 10, 10, 10 | **10** | 7/7 all | 10 |
| t1 | B domain only | 10, 10, 10 | **10** | 7/7 all | 10 |
| t1 | C minimal | 10, 10, 10 | **10** | 7/7 all | 10 |
| t2: JSON content-type validation | A full | 10, 10, 10 | **10** | 51/51 all | 10 |
| t2 | B domain only | 10, 10, 10 | **10** | 51/51 all | 10 |
| t2 | C minimal | 10, 10, 10 | **10** | 51/51 all | 10 |

Pooled medians: **A 10.0, B 10.0, C 10.0**. Judge medians: **A 10.0, B 10.0,
C 10.0**.

One t1/A replicate first scored 4.0 because the harness lost a port race
(`bind: address already in use`), not because of the patch. The harness now
retries that error and the replicate reran at 10.0; the merged result is the 10.

## Decision under the pre-registered rule

- `median(A) - median(B) = 0 < 2.0` → drop A, B is the larger survivor.
- `median(B) - median(C) = 0 < 2.0` → adopt C.

The full text set is not worth its context. Root instructions were rewritten to
C plus only what no check can catch (fork target, do-not-commit, minimal-diff
judgment, and pointers to the new executable API contract).

## Leak audit

A document counts as opened only when a session tool read it. `AGENTS.md` is
injected into the system prompt and is listed separately.

| Condition | Markdown opened | Sessions that opened it |
| --- | --- | --- |
| A full | none | 0/6 |
| B domain only | `GLOSSARY.md` ×3, `docs/agents/domain.md` ×1, `AGENTS.md` ×1 | 4/6 |
| C minimal | none | 0/6 |

Never opened in any condition: `README.md`, `PLAN.md`,
`docs/agents/issue-tracker.md`, `docs/agents/triage-labels.md`,
`docs/expose-the-app-to-the-internet.md`, both `docs/superpowers/` files,
`internal/web/dev-assets/README.md`, `test-support/conformance/README.md`.

The six A sessions opened **zero** markdown files. The domain text was actually
read in B (three glossary reads, one domain-doc read) and still produced no
score or judge improvement. Extra text neither helped nor consistently hurt; it
was simply unused.

Task prompts were identical in every condition, so a ceiling effect is real:
both tasks were solvable from code alone by all three conditions. The eval can
therefore prove the text was unnecessary for these tasks; it cannot prove it
would never help a harder, more ambiguous one.

## Inventory and disposition

| File | Bytes | Classification | Action |
| --- | ---: | --- | --- |
| `AGENTS.md` | 13,465 | Mostly restates code/tests; a few judgment calls | Rewritten to 1,261 B |
| `PLAN.md` | 8,784 | Restates shipped `fetched_at` work | Deleted |
| `docs/agents/issue-tracker.md` | 7,180 | Restates `gh` CLI; fork target is the only irreducible fact | Deleted; fact kept in `AGENTS.md` |
| `docs/agents/domain.md` | 2,042 | Process/paths restating repo layout and skills | Deleted; not opened for benefit |
| `docs/agents/triage-labels.md` | 1,057 | Irreducible label mapping for the triage skill | Kept |
| `docs/superpowers/plans/…conformance-suite.md` | 8,644 | Completed implementation plan, restated by tests | Deleted |
| `docs/superpowers/specs/…conformance-suite-design.md` | 12,155 | Design prose restated by the executable conformance suite | Deleted |
| `README.md` | 10,742 | Human onboarding; API list was stale | Kept; API section now generated |
| `GLOSSARY.md` | 3,042 | Domain semantics, not mechanically derivable | Kept; no root pointer after B lost |
| `docs/expose-the-app-to-the-internet.md` | 18,930 | Operational judgment (Cloudflare, DNS, revival checklist) | Kept |
| `internal/web/dev-assets/README.md` | 4,021 | Dev-tool usage; not in the agent prompt | Kept |
| `test-support/conformance/README.md` | 6,086 | Explains the executable DOM contract | Kept |
| `docs/api.md` | 1,764 | Generated from the route contract | New |
| `docs/adr/0001-api-route-contract.md` | 2,225 | Why routes are data and how the test works | New |

Net agent-facing prose: about 51 KB deleted, 4 KB of generated/decision text
added.

## API claims converted to code

| Prose claim | Enforced by |
| --- | --- |
| "validate content type with `mime.ParseMediaType`" | `middleware.RequireJSON` + `TestRequireJSON` + `TestMutatingRoutesRequireJSON` + `TestContentTypeValidationIsCentralized` + probe 51 checks |
| "controllers register routes in `RegisterRoutes`" | `TestAPIContractMatchesRegisteredRoutes` parses registrations |
| undocumented route/auth classes | `apicontract.Routes` + behavioural access test |
| endpoint list in README | generated `docs/api.md`, guarded by `TestAPIDocsAreCurrent` |
| "use sentinel errors / 404 for missing" | existing controller tests; probe checks 404 JSON |
| "return `fiber.NewError` for client-visible failures" | existing `TestErrorHandler` and controller tests |
| "DB path defined once" | existing `TestDefaultDBFileMatchesMakefile` / `TestEnvExampleDoesNotPinDBFile` |
| "migrations not applied by the app" | existing migration and snapshot-drift tests |
| "guest check-in disabled" | `TestGuestRoutesAreNotRegistered`; contract excludes unwired package |
