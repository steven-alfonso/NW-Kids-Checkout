# 0001. The API route table is data, not prose

- **Status:** Accepted
- **Date:** 2026-12-04

## Context

The README listed two endpoints while the server registered twenty-nine.
Mutating handlers each carried their own copy of the content-type check, and
three of them were missing it, so `text/plain` bodies were parsed as JSON.
Access classes were implicit in whichever `AuthRequired` call a handler
happened to mount, and nothing failed when a route was added without a decision
about who may call it.

## Decision

`internal/controllers/apicontract/contract.go` is the single typed list of JSON
API routes and their access class (public, authenticated, admin).

- `TestAPIContractMatchesRegisteredRoutes` parses route registrations from the
  controller sources and fails on an added, removed, or reclassified route. It
  parses source because Fiber also exposes group middleware as routes, so the
  runtime route table contains phantom method/path pairs.
- `TestAPIContractAccessMatchesBehaviour` proves each access class with HTTP
  requests: anonymous callers get 401 on protected routes, non-admins get 403
  on admin routes, and a mutation stops at the content-type guard so no handler
  reaches Planning Center.
- `middleware.RequireJSON()` is the only content-type check. Every mutating
  route mounts it after auth, and `TestMutatingRoutesRequireJSON` fails when one
  does not.
- `docs/api.md` is generated from the contract and guarded by
  `TestAPIDocsAreCurrent`.

Guest check-in is the one deliberate exception: its routes still exist in
`guestcheckinv1` but are not mounted, so `unwiredControllers` keeps them out of
the contract until the revival checklist is done.

## Consequences

Adding or changing an API route is a three-line change: the contract entry, the
controller, and a regenerated `docs/api.md`. The test tells you which. A route
registered with a non-literal path fails instead of escaping the contract.

The trade-off is a source-level parser that understands the patterns this
repository uses: `app.Group`, group `.Use`, and named `AuthRequired` variables.
A new abstraction for mounting routes needs the parser updated, which is the
intended moment to make the access decision explicit.
