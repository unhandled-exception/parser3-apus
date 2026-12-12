# Patches to the vendored Argon2

Source: `phc-winner-argon2` tag `20190702`.

## Flattened layout

The `src/blake2/` subdirectory was flattened into this directory, so the
`#include "blake2/<name>.h"` lines in `core.c` and `ref.c` became
`#include "<name>.h"`. The build does not use automake `subdir-objects`, and a
single flat directory matches how `cifra` is vendored next door.

Everything else is upstream as published.
