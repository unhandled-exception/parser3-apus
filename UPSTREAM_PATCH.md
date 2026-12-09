# Upstream patch: what to exclude

This repository keeps internal agent docs, plans, and CI infrastructure next to the
Parser3 source. They must **not** appear in the patch proposed to
`artlebedev/parser3`.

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

`docker/` stays in the local build copy because `check-tests.sh`, `check-size.sh` and
`known-failures-<arch>.txt` run inside the container; it is still excluded from the patch.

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

## Check before export

`upstream-proposal` must start from `master` and contain only crypto commits. This
check must fail if any excluded path is present:

```sh
if git diff --name-only master..upstream-proposal \
  | grep -E '^(AGENTS\.md|docs/agents/|docs/plan/|docs/adr/|UPSTREAM_PATCH\.md|docker/|\.github/|CLAUDE\.md|GLOSSARY\.md)'; then
	echo "ERROR: meta files in upstream patch" >&2
	exit 1
fi
```

## Export

```sh
git format-patch master..upstream-proposal -o /tmp/parser3-crypto-patch
```

Apply the series to a clean `artlebedev/parser3` clone, then build and run
`cd tests && make tests`.
