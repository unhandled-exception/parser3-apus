# Upstream patch: what to exclude

This repository keeps internal agent docs, plans, and CI infrastructure next to the
Parser3 source. They must **not** appear in the patch proposed to
`artlebedev/parser3`.

Keep the table, the grep regex, and the pathspec below in sync. They describe the
same exclusion set.

## Excluded from the upstream patch

| Path | Why |
|---|---|
| `AGENTS.md` | Agent instructions |
| `docs/agents/` | Agent skill configuration |
| `docs/plan/` | Internal plan and requirements |
| `docs/adr/` | Internal ADRs, if created |
| `UPSTREAM_PATCH.md` | This document |
| `docker/` | Local linux/arm64 build and test harness |
| `.github/` | GitHub Actions CI |
| `CLAUDE.md` | Agent instructions, if created |
| `GLOSSARY.md` | Internal glossary, if created |

## Included in the upstream patch

- `src/lib/cifra/` — vendored cifra (CC0) plus `PATCHES.md`
- `src/classes/crypto.C`, `src/classes/crypto.h`
- `src/classes/classes.C`, `src/classes/Makefile.am`, `src/classes/classes.vcproj`
- `src/include/pa_random.h`, `src/main/pa_random.C`
- `src/lib/Makefile.am`
- `src/targets/cgi/Makefile.am`, `src/targets/apache/Makefile.am`, `src/targets/isapi/Makefile.am`
- `tests/` — golden vectors and examples
- `operators.txt`, `operators.ru.txt`
- `docs/crypto.md` — user-facing documentation
- `ChangeLog`

## How to generate the patch

1. Start `upstream-proposal` from `master` and cherry-pick only crypto commits.
2. Verify that no excluded path is present:

```sh
git diff --name-only master..upstream-proposal \
  | grep -E '^(AGENTS\.md|docs/agents/|docs/plan/|docs/adr/|UPSTREAM_PATCH\.md|docker/|\.github/|CLAUDE\.md|GLOSSARY\.md)' \
  && { echo "ERROR: meta files in upstream patch"; exit 1; } || true
```

3. Export the series:

```sh
git format-patch master..upstream-proposal -o /tmp/parser3-crypto-patch
```

4. Verify on a clean upstream clone:

```sh
git clone https://github.com/artlebedev/parser3.git /tmp/parser3-upstream
cd /tmp/parser3-upstream
git am /tmp/parser3-crypto-patch/*.patch
```

5. Build and run `cd tests && make tests` on the applied patch.

If `format-patch` ever needs a pathspec fallback, use the same set:

```sh
git format-patch master..upstream-proposal -o /tmp/parser3-crypto-patch -- . \
  ':(exclude)AGENTS.md' ':(exclude)docs/agents' ':(exclude)docs/plan' \
  ':(exclude)docs/adr' ':(exclude)UPSTREAM_PATCH.md' ':(exclude)docker' \
  ':(exclude).github' ':(exclude)CLAUDE.md' ':(exclude)GLOSSARY.md'
```
