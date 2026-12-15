# Upstream patch: what to exclude

This repository keeps internal docs, reference implementations, Docker/CI
infrastructure, and test tooling next to the Parser3 source. They must **not**
appear in the patch proposed to `artlebedev/parser3`.

After T15, the upstream source lives in `parser3/`. Everything outside
`parser3/` is our layer and is excluded from the patch.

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
| `UPSTREAM_PATCH.md` | This document |
| `docs/` | Internal plans, ADRs, user docs (for now) |
| `docker/` | Local build/test harness and reference Docker image |
| `unit/` | C++ unit tests |
| `tools/` | Fixture generation/integration scripts |
| `ref/` | Python/Go reference implementations |
| `.github/` | GitHub Actions CI and PR template |
| `CLAUDE.md` | Agent instructions, if created |

## Included in the upstream patch

Only files under `parser3/`, for example:

- `parser3/src/lib/cifra/` — vendored cifra (CC0) plus `PATCHES.md`
- `parser3/src/lib/pa_apus_crypto/`
- `parser3/src/classes/apus_crypto.C`, `parser3/src/types/pa_vapus_crypto.h`, `parser3/src/types/Makefile.am`
- `parser3/src/classes/classes.C`, `parser3/src/classes/Makefile.am`, `parser3/src/classes/classes.vcproj`
- `parser3/src/include/pa_random.h`, `parser3/src/main/pa_random.C`
- `parser3/src/lib/Makefile.am`
- `parser3/src/targets/cgi/Makefile.am`, `parser3/src/targets/apache/Makefile.am`, `parser3/src/targets/isapi/Makefile.am`
- `parser3/tests/` — golden vectors and examples
- `parser3/operators.txt`, `parser3/operators.ru.txt`
- `parser3/ChangeLog`

`docs/crypto.md` stays in the repository root for now and is **not** included.
Move it to `parser3/docs/crypto.md` when it is ready to propose upstream.

Argon2 (`parser3/src/lib/argon2/`, T19) is v1.1 and is not part of the v1 patch.

### Fork-only files inside `parser3/`

`apus/legacy` (T44) is a temporary migration bridge and is **not** included,
even though it lives under `parser3/`:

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
crypto commits. This check must fail if any path outside `parser3/` is present,
or if `parser3/docs/crypto.md` was moved in before it is ready:

```sh
changes=$(git diff --name-only parser3-base..upstream-proposal)
bad=$(printf '%s\n' "$changes" | grep -Ev '^parser3/|^$' || true)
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
if [ -n "$bad" ] || [ "$blocked_doc" = 1 ] || [ -n "$fork_only" ] \
	|| [ -n "$fork_lines" ]; then
	echo "ERROR: patch contains paths outside parser3/, premature parser3/docs/crypto.md, or the fork-only apus/legacy bridge" >&2
	exit 1
fi
```

Set `ALLOW_CRYPTO_DOC=1` only when `docs/crypto.md` is ready to be proposed
upstream and has been moved into `parser3/docs/`.

## Export

```sh
git format-patch --relative=parser3 parser3-base..upstream-proposal -o /tmp/parser3-apus-patch
```

Apply the series to a clean `artlebedev/parser3` clone, then build and run
`cd tests && make tests`.
