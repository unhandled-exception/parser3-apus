# Patches to the vendored Argon2

Source: `phc-winner-argon2` tag `20190702`.

## Flattened layout

The `src/blake2/` subdirectory was flattened into this directory, so the
`#include "blake2/<name>.h"` lines in `core.c` and `ref.c` became
`#include "<name>.h"`. The build does not use automake `subdir-objects`, and a
single flat directory matches how `cifra` is vendored next door.

## Omitted upstream files

Only the library is vendored: `opt.c` and its SIMD headers
(`blamka-round-opt.h`) are omitted because the build uses the portable
`ref.c` path; the CLI/bench/KAT tools, specs, man pages, the VS project
files, `CHANGELOG.md`, `libargon2.pc.in` and `latex/` are not part of the
fork either. Apart from that, and this fork-authored `README.md`, every
vendored file is byte-identical to upstream `20190702`.
