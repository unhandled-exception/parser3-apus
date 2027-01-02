# parser3-apus

## Agent skills

### Documentation language

User-facing repository documentation (`README.md`, `CHANGELOG.md`, package
READMEs/CHANGELOGs, user docs and ADRs) and code comments/JSDoc are written in
Russian. The VS Code extension README
(`vscode.ext/README.md`) is a bilingual hybrid: a complete
Russian block followed by a separator `---` and a complete English
translation. Russian is the source of truth.
Product/technology names, identifiers, CLI/command/setting names,
paths, package metadata/UI strings, error/log messages, generated catalog data
and agent meta docs (`AGENTS.md`, `docs/agents/domain.md`,
`docs/agents/issue-tracker.md`, `docs/agents/triage-labels.md`,
`docs/agents/upstream-patch.md`, `docs/agents/upstream-sync.md`) remain in
English; `LICENSE.md` stays English.
The editorial policy `docs/agents/docs-style.md` is written in Russian. Agent
skills under `skills/` are written in Russian (`name` identifiers stay Latin).

Documentation prose is written and edited with the `ru-text` skill (Russian
proofreading and typography) and follows `docs/agents/docs-style.md`. Text
review (`ru-text`/`ru-check`) is part of the Standards axis of `code-review`
for every change: changed Russian prose, commit messages and PR title/body pass
the full check described in `docs/agents/docs-style.md`.

### Parser3 skills

When writing, reviewing or debugging Parser3 code, use the project skills:
`skills/parser3-apus/SKILL.md` for Parser3 language rules and
`skills/parser3-pf2/SKILL.md` for PF2-specific conventions (including when the
code touches PF2 models, controllers, templates or SQL). OpenCode discovers
them automatically as project skills through `.opencode/skills/` symlinks; see
`skills/README.md`. If the user asks for vanilla (upstream) Parser3, apply the
opt-out mechanism described in the skills and ignore the `Apus-расширения`
section.

When changing `apus/*` or Parser3 behavior/semantics documented by a skill,
update the affected `SKILL.md`, set its `metadata.updated` date and add an entry
under `[Unreleased]` in `skills/CHANGELOG.md` in the same PR (create the section
if it does not exist). Do not bump
`metadata.version` in ordinary PRs: both skills share the version from
`skills/package.json`, and only an explicit owner release changes it
(`node tools/skills-version.mjs --write` syncs `SKILL.md` and
`.claude-plugin/*.json`). Details are in `skills/README.md`.

### Repository layout

`parser3/` is the upstream Parser3 tree and the only path that goes into the upstream patch. The repository root holds our build harness, docs, C++ unit tests and fixtures, and reference implementations.

Do not add fork entries to upstream-owned `parser3/ChangeLog` or fork sections to `parser3/operators.txt` and `parser3/operators.ru.txt`: these files stay upstream-only. The fork changelog lives in the root `CHANGELOG.md`; fork reference documentation lives in `docs/`: `docs/apus_operators.txt`/`.ru.txt` for fork classes and methods, `docs/operators_additions.txt`/`.ru.txt` for clarifications, closed option sets and fork additions for built-in classes.

Standalone upstream patches live in `upstream-patches/`; each active patch has two synced descriptions: `upstream-patches/<NNNN-slug>.md` and `upstream-patches/<NNNN-slug>.textile` for Redmine, both linked from the active index in `upstream-patches/README.md`. The same README keeps a history of retired patches with creation and upstream outcome dates and commit links. They target pristine upstream `master`, are not part of the Apus patch, and each change adds, retires or removes the patch file, both descriptions and the README index/history together. See `docs/agents/upstream-patch.md`.

Fork classes follow the upstream layout: `parser3/src/classes/<name>.C` holds the `M` class, its handlers and `DECLARE_CLASS_VAR`; `parser3/src/types/pa_v<name>.h` declares the `V` class and `extern Methoded* <name>_class`. `classes/` carries no fork M/V class headers (upstream owns `xnode.h` there); shared class-free headers such as `apus_crypto_policy.h` stay.

Platform and build adaptations that only make the upstream tree build on
another toolchain or OS (for example MinGW switches, `configure` defaults)
belong in build-time scripts under `tools/<platform>/` applied to the
disposable build copy, not in tracked `parser3/`. Scripts must assert the
expected matches and fail loudly when upstream changes them. Behavioural
changes to Parser3 stay in `parser3/` and go into the upstream patch; see
`docs/adr/0019-build-adaptation-scripts.md` and
`tools/windows/adapt-mingw.sh`.

### VS Code extension

The VS Code extension (`vscode.ext/`) must account for both Apus and PF2: PF2 is the primary working Parser3 library, so editor features are designed against its real patterns and semantics, not only against `apus/*`. This includes PF2 SQL/ORM contexts (square-bracket `where/join/orderBy/groupBy/...` options, `aggregate`/`select` bodies, `^apply-taint[sql][...]`, SQL in model methods and strings) and PF2 runtime semantics such as `pfChainMixin`/`pfModelChainMixin` lazy module chains. Follow-ups: #231 (SQL in PF2 method bodies and strings), #232 (`pfChainMixin`/`pfModelChainMixin` semantics in LSP).

Fixtures under `vscode.ext/fixtures/` and ticket examples must be synthetic and self-contained by names and paths: do not copy classes, files, fragments or identifiers from real Aquila/PF2 projects or libraries. Reproduce only the minimal public contract the extension recognizes (for example `pfModelChainMixin`, `pfModelModule`, `pfModelTable`, `assignCommand`, `assignModule`); implementation bodies, domain names and directory layout must be invented for the fixture. Write Parser3 fixture code according to the formatting and class-header rules in `skills/parser3-apus` and `skills/parser3-pf2`.

Changes to extension or LSP hot paths (diagnostics, `codeAction`, hover, navigation, workspace indexing, project metadata) follow `docs/agents/performance.md`: record `npm run benchmark:lsp` before/after measurements and add deterministic counter/spy tests instead of timing thresholds in CI.

### Upstream sync

Use `tools/sync-upstream.sh` in a `feature/<iid>-<slug>` branch created from `apus-dev`: it fetches upstream and stages a merge into the current branch with `merge.directoryRenames=true`. The script refuses to run on `apus-dev`, `master` and non-feature branches; it never commits or pushes. Resolve rename/delete conflicts, then commit, push and open a PR into `apus-dev`. Every sync also reviews the incoming upstream changes and the fork's divergence from the upstream tip per `docs/agents/upstream-sync.md`, and records the review in the sync PR. See `docs/development.md`.

### Questions

Number questions to the user consecutively across the whole conversation:
`Q1`, `Q2`, … — never restart numbering in a new round.

### Issue tracker

Issues live on GitHub at `unhandled-exception/parser3-apus`, managed via `gh`. Every issue carries an `area:*` label (`area:vscode`, `area:skills`, `area:lab`, `area:apus`, `area:infra`). See `docs/agents/issue-tracker.md`.

#### Grilling and implementation requests

- A grilling or design discussion ends with creating one or more GitHub issues that record the agreed decisions, not with starting edits.
- During grilling and immediately after it, do not edit code, tests or documentation unless the owner explicitly asks.
- Work on a ticket starts only on the owner's explicit request to implement that ticket (or a list of tickets). The `ready-for-agent` label and the ticket itself do not count as a request.

### Triage labels

Default canonical vocabulary: `needs-triage`, `needs-info`, `ready-for-agent`, `ready-for-human`, `wontfix`. Separately, `on-hold` (not a triage role) marks a paused ticket that must not be worked on while the label is present. See `docs/agents/triage-labels.md`.

### Domain docs

Single-context: `GLOSSARY.md` and `docs/adr/` at the repo root. See `docs/agents/domain.md`.

### Releases

Policy — `docs/adr/0022-apus-release-artifacts.md` (ADR 0012 superseded),
procedure — `docs/agents/release.md`. Merge, tag and GitHub Release happen
only on an explicit owner command. The macOS arm64 release is temporarily
paused: before every release, ask the owner whether to attempt a macOS release
— without an explicit yes macOS is excluded from the release; a yes means
returning macOS to the release in a separate PR, and a macOS build failure is
never a release blocker for Linux and Windows.

### Production hosts

Never connect to a production host: no `ssh`, `scp`, `rsync`, remote `gh`,
builds, probes or file reads — even when credentials and an SSH config are
available. Repository work stops at the local checkout. Anything that has to
run on production is run by the owner; print the exact commands and the
expected output instead of executing them.

### Pull requests

All repository file changes — code, tests, docs, CI, infrastructure and release bump PRs — reach `apus-dev` only through a PR from a `feature/<iid>-<slug>` branch created from up-to-date `apus-dev`. Direct pushes to `apus-dev` and `master` are forbidden, with no exceptions for small changes or for the owner; `master` never receives fork commits. Upstream sync also goes through a PR, no exception.

`apus-dev` and `master` are protected on GitHub: changes only via PR, force-push and deletion forbidden, and the always-running `ci` aggregator in `.github/workflows/ci.yml` is the single required status check (it covers Linux and fast path-filtered checks and fails on failed/cancelled jobs while treating skipped jobs as success). The platform stage in `.github/workflows/platforms.yml` (Windows jobs; a `unit-macos` cancellation caused by GitHub macOS runner shortage is reported but not a blocker, while real test failures still block) is dispatched once on the final HEAD before merge and its `platforms` aggregator is a process gate, not a required check. GitHub does not require approvals (the owner is the only reviewer); approval, `code-simplifier` and `code-review` remain process requirements. Before every `code-review` run — before the first push and after every round of fixes — run the `code-simplifier` skill on the diff against `apus-dev` (`git diff "$(git merge-base apus-dev HEAD)"...HEAD`), commit its simplifications to the current branch with the ticket reference (do not open a separate PR for them), and only then run the `code-review` skill against `apus-dev` (Standards + Spec, including text review of changed prose, commit messages and PR title/body). The review cycle runs locally on the feature branch without pushing between rounds and must reach LGTM; the branch is pushed once when the candidate is ready, and owner feedback on an open PR starts a new local round that is pushed once at the end. The repository owner (the `unhandled-exception` account) must approve the PR before merge and may waive only their own approval, in writing on the PR. Both requirements have no exceptions, including code-only PRs.

CI runs on pull requests only: labels do not trigger workflows and pushes to `apus-dev` do not start CI (PR CI checks the merge commit). Every push starts the Linux and fast path-filtered checks aggregated by `ci`; work through review rounds locally, push once on the final candidate, and run the platform stage once on that final HEAD before merge. Use local infrastructure first: targeted checks on each review round, and the full local equivalent before the final push when it is available (Windows has no local equivalent and always relies on the platform stage); missing Docker does not block a push, and the final CI stays required. Do not change PR labels without reason and do not trigger `workflow_dispatch` or reruns without cause; the only expected dispatch is the platform stage on the final candidate. Detailed commands, the change-area check matrix and phase order live in the local `apus-implement` skill (`.opencode/skills/apus-implement/SKILL.md`); use it for ticket implementation instead of the global `implement` skill.

When opening a PR, assign it to the author of the changes (`gh pr create --assignee @me`). Determine the repository owner with `gh repo view --json owner --jq .owner.login` and the current author with `gh api user --jq .login`. If the logins differ, request the owner's review (`--reviewer "$owner"`); if they match, skip the review request and state that explicitly in the agent's reply, not in a PR comment: GitHub cannot request review from the PR author or approve one's own PR. Request review only when creating the PR, not again after later pushes.

When mentioning a PR or issue in a reply to the owner, always include its full clickable URL — `https://github.com/unhandled-exception/parser3-apus/pull/<n>` or `https://github.com/unhandled-exception/parser3-apus/issues/<n>` — not just `#<n>` (the number may accompany the URL). To open one locally, `gh pr view <n> --web` or `gh issue view <n> --web`.

### Эпик #786

Сабтикеты эпика #786 (включая #806) идут отдельными PR в ветку
`feature/786-vscode-epic` из веток `feature/<iid>-<slug>`, созданных от неё.
База `code-review` и замеров — `feature/786-vscode-epic`; PR в эпик не
запускает `ci.yml` и `platforms.yml`, а финальный PR
`feature/786-vscode-epic` в `apus-dev` запускает полный CI и платформенный
stage по явной команде владельца. Это осознанное исключение из общего правила
PR в `apus-dev`; контракт и baseline описаны в ADR 0027 и
`docs/agents/performance.md`.

### Branch cleanup

Delete a branch (local and remote) as soon as its result is merged into `apus-dev` or `master`. Remote branches are removed by GitHub (`delete_branch_on_merge`); locally run `tools/cleanup-branches.sh` — dry-run by default, `--apply` deletes merged local `feature/*` and `research/*` branches (by ancestry or patch-id for squash-merges). The script never touches `apus-dev`, `master`, the current branch or branches checked out in other worktrees, and never changes the remote. Delete `research/*` branches after their report is merged via a docs PR or the ticket is closed as unneeded. Never delete a branch with work in progress. See `docs/development.md`.

### Error texts

- Public fork classes are named `apus/<class>` (`apus/crypto`, `apus/jwt`, …).
- Parser3 classes under `lab/` (e.g. `apusArgparse`) are outside the `apus/` namespace and the error-comment prefix policy: plain Python-compatible texts without the `apus/<class>: ` prefix (ADR 0007, ADR 0008). Their own exception types follow the apus type policy `apus.<class>.<area>.<kind>` from ADR 0008; the vendored `lab/vendor/pf2` keeps `pf.test.*` types.
- Every error comment authored by the class — its own and core errors translated by the adapter — starts with `apus/<class>: `. Parser3-wide errors keep their own type and text (next bullet) and are not prefixed.
- Own exceptions use `apus.<class>.<area>.<kind>` types in lowercase dot segments (`apus.crypto.p3c.authentication`); a class never throws `parser.runtime` for its own errors, and framework arity errors and `parser.interrupted` are not renamed. Every ticket for a new `apus/*` class includes a «Типы исключений» section with the class vocabulary and a link to ADR 0008.
- Exception type of foreign errors is preserved; source is preserved unless the framework puts user data there. Parser3-wide errors (`unknown charset`, `base64.format`) keep their base text: `base64.format` keeps its type and gets appended context, `unknown charset` keeps its text but uses `apus.crypto.charset.unknown` and drops the charset name from `source`. Numeric options and arguments never echo their value: non-numeric input gets the class's static `apus/<class>: ...` message instead of `number.format`.
- Arity errors come from the framework (`native method of '<class>' ...`, `Source: <method>`); do not duplicate `params.count() < min` checks in handlers.
- Full policy: `docs/adr/0008-apus-error-texts.md`.

### apus/* public names

- Public names that `apus/*` classes define — methods, option hash keys, object fields and returned hash keys — use lowerCamelCase: the first part is lowercase even for abbreviations (`aesEncrypt`, `tokenInfo`), inner abbreviations are uppercase (`pgAESEncrypt`, `accountID`); format/algorithm string values, inherited upstream names and drop-in replacements such as `apus/zfile` keep their spelling (`docs/adr/0020-apus-method-camelcase.md`).
- When a public `apus/*` API changes, update the `Parser3: ^apus/<class>:<method>` comments in `ref/python` and `ref/go` and the mapping table in `ref/README.md` in the same PR.

### Build hardening

`_GLIBCXX_ASSERTIONS` is not enabled in `apus build` and the fork does not
pursue it (ADR 0018). Do not patch `parser3/src/include/pa_memory.h` or
`new_disabled()`/`delete_disabled()`, do not define
`PA_CHECK_REGULAR_ALLOC_UNAVAILABLE` in fork translation units, and do not add
a standalone upstream patch for this. Do not move crypto adapters, policy, or
the crypto core to Parser3 `String` or `gc_allocator<char>` either: adapters
keep `std::string` with the standard allocator (ADR 0013). Revisit only if
upstream changes the `pa_memory.h` policy or the project decides to enable the
flag, in a separate ticket that revises ADR 0018 and ADR 0013.

### Secret hygiene

- Temporary copies of secret material — secret/raw key, derived keys (PRK, enc/mac keys), plaintext and padded plaintext, passwords, the base64 form of a generated key — are wiped on every exit with `ScopedWipe`/`ScopedWipeBytes` from `pa_apus_crypto.h`.
- Never release a secret buffer by assignment: `wipe()` it first, then `swap()`.
- Caller-owned inputs and returned results are not wiped; IV/nonce, tags, ciphertext and P3C headers are public.
- The rule covers every C++ fork class, including `apus/crypto` (AES, GOST Kuznyechik-MGM, Argon2id) and future ciphers/modes. Full policy and residual risks: `docs/adr/0013-secret-hygiene.md`.

### Commits

Every fork-authored commit subject must end with a ticket reference in parentheses, e.g. `infra: ... (#123)`. A bare `#123` elsewhere in the message does not satisfy this rule. This applies to all fork-authored commits in a feature branch; commits imported verbatim from upstream keep their original subjects.
