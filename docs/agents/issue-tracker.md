# Issue tracker: GitHub

Issues and specs for this repo live as GitHub issues in **`steven-alfonso/NW-Kids-Checkout`**, the `steven-alfonso` fork. This repo is a fork of `JobadSayas/NW-Kids-Checkout`: never file issues, PRs, or comments against the parent.

Use the `gh` CLI for all operations, and pin the target on every call with `--repo steven-alfonso/NW-Kids-Checkout`. `gh` resolves a fork to its upstream parent in some situations, so the explicit pin is the rule, not the fallback.

## Conventions

- **Create an issue**: `gh issue create --repo steven-alfonso/NW-Kids-Checkout --title "..." --body "..."`. Use a heredoc for multi-line bodies.
- **Read an issue**: `gh issue view <number> --repo steven-alfonso/NW-Kids-Checkout --json number,title,body,labels,comments`.
- **List issues**: `gh issue list --repo steven-alfonso/NW-Kids-Checkout --state open --json number,title,body,labels,comments --jq '[.[] | {number, title, body, labels: [.labels[].name], comments: [.comments[].body]}]'` with appropriate `--label` and `--state` filters.
- **Make an issue a sub-issue of a parent**: `gh issue create --repo steven-alfonso/NW-Kids-Checkout --parent <parent> ...`, or `gh issue edit <parent> --repo steven-alfonso/NW-Kids-Checkout --add-sub-issue <child>` afterwards (`gh` 2.94+). Older `gh`: `gh api --method POST repos/steven-alfonso/NW-Kids-Checkout/issues/<parent>/sub_issues -F sub_issue_id=<child-db-id>` (database id, as in **Blocking** below). Without sub-issues, put `Part of #<parent>` at the top of the child body.
- **Blocking**: GitHub's **native issue dependencies**, the canonical, UI-visible representation. Add an edge with `gh issue create --repo steven-alfonso/NW-Kids-Checkout --blocked-by <n>,<n> ...` or `gh issue edit <child> --repo steven-alfonso/NW-Kids-Checkout --add-blocked-by <blocker>` (`gh` 2.94+). Older `gh`: `gh api --method POST repos/steven-alfonso/NW-Kids-Checkout/issues/<child>/dependencies/blocked_by -F issue_id=<blocker-db-id>`, where `<blocker-db-id>` is the blocker's numeric **database id** (`gh api repos/steven-alfonso/NW-Kids-Checkout/issues/<n> --jq .id`, _not_ the `#number` or `node_id`). Where dependencies aren't available, fall back to a `Blocked by: #<n>, #<n>` line at the top of the child body. A ticket is unblocked when every blocker is closed.
- **Count open blockers**: `gh api repos/steven-alfonso/NW-Kids-Checkout/issues/<n> --jq .issue_dependencies_summary.blocked_by` (open blockers only; 0 means startable). `gh issue view <n> --repo steven-alfonso/NW-Kids-Checkout --json blockedBy` also lists closed blockers, so filter it: `--jq '[.blockedBy.nodes[] | select(.state == "OPEN")] | length'`.
- **Comment on an issue**: `gh issue comment <number> --repo steven-alfonso/NW-Kids-Checkout --body "..."`
- **Apply / remove labels**: `gh issue edit <number> --repo steven-alfonso/NW-Kids-Checkout --add-label "..."` / `--remove-label "..."`
- **Close**: post the explanation with `gh issue comment <number> --repo steven-alfonso/NW-Kids-Checkout --body "..."`, then `gh issue close <number> --repo steven-alfonso/NW-Kids-Checkout`. On an already-closed issue, `gh issue close --comment` drops the comment and still exits 0.

## Target repo

This is a fork of `JobadSayas/NW-Kids-Checkout`. Everything — issues, specs, PRs, comments, labels — belongs to `steven-alfonso/NW-Kids-Checkout`.

`gh repo set-default` is pinned to the fork in this clone. Before the first write of a session, confirm it:

```sh
gh repo set-default --view
# → steven-alfonso/NW-Kids-Checkout
```

If a fresh clone resolves to `JobadSayas/NW-Kids-Checkout`, fix it rather than filing into the parent:

```sh
gh repo set-default steven-alfonso/NW-Kids-Checkout
```

Never file into `mattpocock/skills` (the repo these skills come from) unless the user owns it. If the target ever looks wrong, stop and ask.

## Pull requests as a triage surface

**PRs as a request surface: no.** _(Set to `yes` if this repo treats external PRs as feature requests; `/triage` reads this flag.)_

PRs are opened, read, and merged on the fork — the parent `JobadSayas/NW-Kids-Checkout` is not a PR target for this workspace. When set to `yes`, PRs run through the same labels and states as issues, using the `gh pr` equivalents with the same `--repo steven-alfonso/NW-Kids-Checkout` pin:

- **Read a PR**: `gh pr view <number> --repo steven-alfonso/NW-Kids-Checkout`, then `gh pr view <number> --repo steven-alfonso/NW-Kids-Checkout --comments` (off a TTY, `--comments` prints only the comments, not the body), and `gh pr diff <number> --repo steven-alfonso/NW-Kids-Checkout` for the diff.
- **List external PRs for triage**: `gh api --paginate 'repos/steven-alfonso/NW-Kids-Checkout/pulls?state=open' --jq '.[] | select(.author_association | IN("OWNER","MEMBER","COLLABORATOR") | not) | {number, title, author: .user.login, author_association, labels: [.labels[].name]}'`.
- **Comment / label / close**: `gh pr comment --repo steven-alfonso/NW-Kids-Checkout`, `gh pr edit --repo steven-alfonso/NW-Kids-Checkout --add-label`/`--remove-label`, `gh pr close --repo steven-alfonso/NW-Kids-Checkout`.

GitHub shares one number space across issues and PRs, so a bare `#42` may be either: resolve with `gh pr view 42 --repo steven-alfonso/NW-Kids-Checkout` and fall back to `gh issue view 42 --repo steven-alfonso/NW-Kids-Checkout`.

## When a skill says "publish to the issue tracker"

Create a GitHub issue in `steven-alfonso/NW-Kids-Checkout`.

## When a skill says "fetch the relevant ticket"

Read it as in **Read an issue** above.

## Wayfinding operations

Used by `/wayfinder`. The **map** is a single issue with **child** issues as tickets, all in `steven-alfonso/NW-Kids-Checkout`.

- **Map**: a single issue labelled `wayfinder:map`, holding the Notes / Decisions-so-far / Fog body. `gh issue create --repo steven-alfonso/NW-Kids-Checkout --label wayfinder:map`.
- **Child ticket**: an issue linked to the map as a GitHub sub-issue (see **Make an issue a sub-issue of a parent**). Where sub-issues aren't enabled, add the child to a task list in the map body and put `Part of #<map>` at the top of the child body. Labels: `wayfinder:<type>` (`research`/`prototype`/`grilling`/`task`). Once claimed, the ticket is assigned to the driving dev.
- **Blocking**: see **Blocking** under Conventions.
- **Frontier query**: list the map's open sub-issues with no assignee and no open blocker, in map order; the first wins. `gh api --paginate repos/steven-alfonso/NW-Kids-Checkout/issues/<map>/sub_issues --jq '.[] | select(.state == "open" and (.assignees | length) == 0 and .issue_dependencies_summary.blocked_by == 0) | "#\(.number) \(.title)"'`. Without sub-issues, read the children from the map's task list instead, and drop any with an assignee or an open issue in its `Blocked by` line.
- **Claim**: `gh issue edit <n> --repo steven-alfonso/NW-Kids-Checkout --add-assignee @me`, the session's first write.
- **Resolve**: `gh issue comment <n> --repo steven-alfonso/NW-Kids-Checkout --body "<answer>"`, then `gh issue close <n> --repo steven-alfonso/NW-Kids-Checkout`, then append a context pointer (gist + link) to the map's Decisions-so-far.
