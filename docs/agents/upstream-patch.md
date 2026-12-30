# Upstream patch: what to exclude

This repository keeps internal docs, reference implementations, Docker/CI
infrastructure, and test tooling next to the Parser3 source. These files must
**not** appear in the patch proposed to `artlebedev/parser3`.

Upstream source lives in `parser3/`. Everything outside `parser3/` is our layer
and stays out of the patch. Editing upstream-owned files inside `parser3/`
follows the policy in [upstream-sync.md](upstream-sync.md#editing-upstream-sources).

## Standalone upstream patches

Small, independent fixes that are not part of the Apus patch live in
`upstream-patches/`. They are prepared directly against pristine
`artlebedev/parser3` `master` and submitted upstream separately.

- Each patch is a standalone `git format-patch` file with paths relative to the
  Parser3 root (`src/...`); it contains no Apus paths, fork code, docs or
  infrastructure.
- Patch numbers are sequential in creation order and never reused: a retired
  patch keeps its number in the history, and a new patch gets the next number
  after the highest number ever assigned.
- Each patch has two synced descriptions, Markdown and Textile; see
  **Patch descriptions** below.
- `upstream-patches/README.md` has an active index and a history of retired
  patches, both as tables. The active table has the columns "Патч | О чём патч |
  Описание | Redmine": one row per patch linking the `.patch` file and both
  descriptions, where "О чём патч" is the patch's human-readable title. The
  history table has the columns "Патч | О чём | Создан | Судьба в upstream |
  Удалён": one row per retired patch with a short summary, the creation date
  and issue/PR link, the upstream outcome (commit link, date, and how the
  accepted fix differs from our patch), and the removal date and issue/PR
  link; it has no patch links.
- Add, retire or remove a patch, both descriptions and the README active
  index/history in the same feature PR; keep `.md` and `.textile` in sync;
  verify with `git am` that the patch applies to a clean upstream `master`,
  then build and run upstream tests.
- `upstream-patches/` never belongs to the Apus upstream patch: only `parser3/`
  paths go into it.

### Patch descriptions

Each standalone patch has two descriptions with the same facts and wording:

- `upstream-patches/<NNNN-slug>.md` — Markdown for the repository and code
  review.
- `upstream-patches/<NNNN-slug>.textile` — Textile markup for pasting into the
  upstream Redmine issue. Use Redmine Textile syntax: headings `h1.`/`h2.`,
  lists `*`, inline code `@...@` and code blocks
  `<pre><code>...</code></pre>`; do not leave Markdown syntax there.
- The `h1` heading is a human-readable title, not the patch filename; the
  filename (`NNNN-slug.*`) stays the technical identifier and is not renamed.
  The same title is used in the "О чём патч" column of the README active table.
- When a patch borrows semantics from another language or runtime, the
  description has a "Sources" section («Ориентиры» in the Russian
  descriptions) with links to primary sources: the PEP or language
  specification, official language/library documentation, and implementation
  references pinned to a version or tag (for example, CPython `v3.13.0`,
  `Objects/unicodeobject.c`). State explicitly when no PEP exists for a
  behavior. Link only to external primary sources, not to Apus, ADRs, fork
  files or internal docs.

Both descriptions cover the problem, changes, what stays unchanged, tests,
verification commands and results, and the application command. Update them
together with the patch and README index/history, and keep `.md` and
`.textile` in sync. Write only about Parser3 upstream: do not mention Apus,
fork code or Apus-specific formats.

## Build-time adaptation vs upstream patch

Platform and build adaptations that only make the upstream tree build on
another toolchain or OS live in build-time scripts under `tools/<platform>/`
and are applied to the disposable build copy (ADR 0019). Do not put them into
tracked `parser3/` or the upstream patch; if an adaptation is useful upstream,
prepare a standalone entry in `upstream-patches/`. Behavioural changes to
Parser3 still belong in `parser3/` and the Apus upstream patch.

## Excluded from the upstream patch

Everything outside `parser3/`, including:

| Path | Why |
|---|---|
| `AGENTS.md` | Agent instructions |
| `GLOSSARY.md` | Internal domain glossary |
| `VERSION` | Fork version |
| `CHANGELOG.md` | Fork changelog |
| `LICENSE.md` | GPLv2 text for our layer |
| `README.md` | Fork-facing README |
| `docs/agents/upstream-patch.md` | This document |
| `docs/` | Internal plans, ADRs and user docs (for now) |
| `docker/` | Local build/test harness and reference Docker image |
| `unit/` | C++ unit tests |
| `tools/` | Fixture generation and integration scripts |
| `ref/` | Python/Go reference implementations |
| `upstream-patches/` | Standalone patches proposed to upstream separately |
| `.github/` | GitHub Actions CI and PR template |
| `CLAUDE.md` | Agent instructions, if created |

## Included in the upstream patch

Only files under `parser3/`, for example:

- `parser3/src/lib/pa_apus_crypto/`
- `parser3/src/classes/apus_crypto.C`, `parser3/src/types/pa_vapus_crypto.h`, `parser3/src/types/Makefile.am`
- `parser3/src/classes/classes.C`, `parser3/src/classes/Makefile.am`, `parser3/src/classes/classes.vcproj`
- `parser3/src/include/pa_random.h`, `parser3/src/main/pa_random.C`
- `parser3/src/lib/Makefile.am`
- `parser3/src/targets/cgi/Makefile.am`, `parser3/src/targets/apache/Makefile.am`, `parser3/src/targets/isapi/Makefile.am`
- `parser3/tests/` — golden vectors and examples

`parser3/ChangeLog`, `parser3/operators.txt` and `parser3/operators.ru.txt`
stay upstream-only and are not edited by the fork: fork history lives in the
root `CHANGELOG.md`, and fork reference documentation lives outside `parser3/`
(`docs/apus_operators.*`, `docs/operators_additions.*`, and generated
`docs/operators.*` built from upstream `parser3/operators.*` plus additions).

`docs/crypto.md` stays in the repository root for now and is **not** included.
Move it to `parser3/docs/crypto.md` when it is ready to propose upstream.
`docs/legacy.md` documents the fork-only `apus/legacy` bridge and is never
included in the upstream patch.

### Fork-only files inside `parser3/`

`apus/legacy` (T44) is a temporary migration bridge and is **not** included, even
though it lives under `parser3/`:

- `parser3/src/classes/apus_legacy.C`, `parser3/src/types/pa_vapus_legacy.h`
- the `ADD_CLASS_VAR(apus_legacy)` line in `parser3/src/classes/classes.C`
- the `put_class(new VApusLegacy)` line and `#include "pa_vapus_legacy.h"` in
  `parser3/src/main/pa_request.C`
- `apus_legacy` entries in `parser3/src/classes/Makefile.am`/`Makefile.in`,
  `parser3/src/types/Makefile.am`/`Makefile.in`
- golden `parser3/tests/apus-*-legacy-*` and its result
- the `apus/legacy` lines in `parser3/tests/results/323.processed` and
  `421.processed`: in `upstream-proposal` these two files must be reverted to
  their `parser3-base` content, otherwise upstream CI runs the class
  enumeration tests against a binary without the class

## Check before export

`upstream-proposal` must start from the `parser3-base` tag and contain only
crypto commits. This check must fail if the range has any path outside
`parser3/`, edits upstream-only `parser3/ChangeLog` or `parser3/operators.*`,
or if `parser3/docs/crypto.md` appears before it is ready to propose:

```sh
changes=$(git diff --name-only parser3-base..upstream-proposal)
bad=$(printf '%s\n' "$changes" | grep -Ev '^parser3/|^$' || true)
upstream_only=$(printf '%s\n' "$changes" | grep -E '^parser3/(ChangeLog|operators\.txt|operators\.ru\.txt)$' || true)
fork_only=$(printf '%s\n' "$changes" | grep -E 'apus_legacy|apus-[0-9]+-legacy-' || true)
fork_lines=$(git diff parser3-base..upstream-proposal -- \
	parser3/src/classes/classes.C parser3/src/main/pa_request.C \
	parser3/src/classes/Makefile.am parser3/src/classes/Makefile.in \
	parser3/src/types/Makefile.am parser3/src/types/Makefile.in \
	parser3/tests/results/323.processed parser3/tests/results/421.processed \
	| grep -E '^\+.*(apus_legacy|VApusLegacy|apus/legacy)' || true)
blocked_doc=0
if [ "${ALLOW_CRYPTO_DOC:-0}" != 1 ] \
	&& printf '%s\n' "$changes" | grep -qx 'parser3/docs/crypto.md'; then
	blocked_doc=1
fi
if [ -n "$bad" ] || [ "$blocked_doc" = 1 ] || [ -n "$upstream_only" ] \
	|| [ -n "$fork_only" ] || [ -n "$fork_lines" ]; then
	echo "ERROR: patch contains paths outside parser3/, edited upstream-only parser3/ChangeLog or parser3/operators.*, premature parser3/docs/crypto.md, or the fork-only apus/legacy bridge" >&2
	exit 1
fi
```

Set `ALLOW_CRYPTO_DOC=1` only when `docs/crypto.md` is ready to propose upstream
and already lives in `parser3/docs/`.

## Export

```sh
git format-patch --relative=parser3 parser3-base..upstream-proposal -o /tmp/parser3-apus-patch
```

Apply the series to a clean `artlebedev/parser3` clone, then build and run
`cd tests && make tests`.
