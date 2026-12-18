# AGENTS.md

Only decisions automation cannot make, plus pointers to the executable source of
truth. Everything else lives in tests, types, the Makefile, or CI.

## Verify

- `make` lists targets. `make test` is the full local gate; it needs a `.env` file.
- `make lint` runs golangci-lint with the checked-in config.
- CI also enforces `gofmt -l .`, `go vet ./...` (both tag sets), golangci-lint, and `-trimpath` passes.

## API

- The route and access table is `internal/controllers/apicontract/contract.go`.
  `TestAPIContractMatchesRegisteredRoutes` fails when a route is added, removed,
  or reclassified. Update the entry, then regenerate the human table:
  `go test ./internal/controllers -run TestAPIDocsAreCurrent -update-api-docs`.
- Every mutating JSON route mounts `middleware.RequireJSON()` after auth; a test
  fails without it. Do not add a second content-type check in a handler.

## Work

- Do not commit. Leave changes in the working tree.
- Prefer minimal, behavior-preserving diffs; no refactors unless asked.
- Run the tests that cover the change. Report a failure; do not weaken the test.

## Tracker

Issues and PRs belong to `steven-alfonso/NW-Kids-Checkout` (this fork), never
`JobadSayas/NW-Kids-Checkout`. Pin `--repo steven-alfonso/NW-Kids-Checkout` on
every `gh` call; `gh` can resolve a fork to its parent.
