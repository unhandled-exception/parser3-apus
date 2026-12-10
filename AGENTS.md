# parser3-apus

## Agent skills

### Repository layout

`parser3/` is the upstream Parser3 tree and the only path that goes into the upstream patch. The repository root holds our build harness, docs, C++ unit tests and fixtures, and reference implementations.

### Upstream sync

Use `tools/sync-upstream.sh`: it fetches upstream and stages a merge into `devel` with `merge.directoryRenames=true`. The script never commits or pushes; resolve rename/delete conflicts manually. See `README.md`.

### Issue tracker

Issues live on GitHub at `unhandled-exception/parser3-apus`, managed via `gh`. See `docs/agents/issue-tracker.md`.

### Triage labels

Default canonical vocabulary: `needs-triage`, `needs-info`, `ready-for-agent`, `ready-for-human`, `wontfix`. See `docs/agents/triage-labels.md`.

### Domain docs

Single-context: `GLOSSARY.md` and `docs/adr/` at the repo root. See `docs/agents/domain.md`.

### Pull requests

Every PR must run the `code-review` skill against `devel` (Standards + Spec) and reach LGTM, and the repository owner (the `unhandled-exception` account) must approve it before merge. The owner may waive only their own approval, in writing on the PR. Re-run code-review after every round of fixes. The code-review requirement has no exceptions.

### Commits

Every commit subject must end with a ticket reference in parentheses, e.g. `infra: ... (#123)`. A bare `#123` elsewhere in the message does not satisfy this rule. This applies to all commits in a feature branch.
