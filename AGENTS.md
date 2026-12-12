# parser3-apus

## Agent skills

### Repository layout

`parser3/` is the upstream Parser3 tree and the only path that goes into the upstream patch. The repository root holds our build harness, docs, C++ unit tests and fixtures, and reference implementations.

Fork classes follow the upstream layout: `parser3/src/classes/<name>.C` holds the `M` class, its handlers and `DECLARE_CLASS_VAR`; `parser3/src/types/pa_v<name>.h` declares the `V` class and `extern Methoded* <name>_class`. `classes/` carries no fork M/V class headers (upstream owns `xnode.h` there); shared class-free headers such as `apus_crypto_policy.h` stay.

### Upstream sync

Use `tools/sync-upstream.sh`: it fetches upstream and stages a merge into `devel` with `merge.directoryRenames=true`. The script never commits or pushes; resolve rename/delete conflicts manually. See `README.md`.

### Issue tracker

Issues live on GitHub at `unhandled-exception/parser3-apus`, managed via `gh`. See `docs/agents/issue-tracker.md`.

### Triage labels

Default canonical vocabulary: `needs-triage`, `needs-info`, `ready-for-agent`, `ready-for-human`, `wontfix`. See `docs/agents/triage-labels.md`.

### Domain docs

Single-context: `GLOSSARY.md` and `docs/adr/` at the repo root. See `docs/agents/domain.md`.

### Releases

Policy — `docs/adr/0012-apus-releases.md`, procedure — `docs/agents/release.md`.
Merge, tag and GitHub Release happen only on an explicit owner command.

### Production hosts

Never connect to a production host: no `ssh`, `scp`, `rsync`, remote `gh`,
builds, probes or file reads — even when credentials and an SSH config are
available. Repository work stops at the local checkout. Anything that has to
run on production is run by the owner; print the exact commands and the
expected output instead of executing them.

### Pull requests

Every PR must run the `code-review` skill against `devel` (Standards + Spec) and reach LGTM, and the repository owner (the `unhandled-exception` account) must approve it before merge. The owner may waive only their own approval, in writing on the PR. Re-run code-review after every round of fixes. The code-review requirement has no exceptions.

### Error texts

- Public fork classes are named `apus/<class>` (`apus/crypto`, `apus/jwt`, …).
- Every error comment authored by the class — its own and core errors translated by the adapter — starts with `apus/<class>: `. Parser3-wide errors keep their own type and text (next bullet) and are not prefixed.
- Exception type is preserved; source is preserved unless the framework puts user data there. Parser3-wide errors (`unknown charset`, `base64.format`) keep their type and base text: `base64.format` gets appended context, `unknown charset` drops the charset name from `source`. Numeric options and arguments never echo their value: non-numeric input gets the class's static `apus/<class>: ...` message instead of `number.format`.
- Arity errors come from the framework (`native method of '<class>' ...`, `Source: <method>`); do not duplicate `params.count() < min` checks in handlers.
- Full policy: `docs/adr/0008-apus-error-texts.md`.

### Secret hygiene

- Temporary copies of secret material — secret/raw key, derived keys (PRK, enc/mac keys), plaintext and padded plaintext, passwords, the base64 form of a generated key — are wiped on every exit with `ScopedWipe`/`ScopedWipeBytes` from `pa_apus_crypto.h`.
- Never release a secret buffer by assignment: `wipe()` it first, then `swap()`.
- Caller-owned inputs and returned results are not wiped; IV/nonce, tags, ciphertext and P3C headers are public.
- The rule covers every C++ fork class, including `apus/gost` and future ciphers/modes. Full policy and residual risks: `docs/adr/0013-secret-hygiene.md`.

### Commits

Every commit subject must end with a ticket reference in parentheses, e.g. `infra: ... (#123)`. A bare `#123` elsewhere in the message does not satisfy this rule. This applies to all commits in a feature branch.
