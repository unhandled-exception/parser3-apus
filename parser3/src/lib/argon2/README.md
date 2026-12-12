# Argon2 reference implementation — vendored

`phc-winner-argon2` tag `20190702` (the latest release; no newer tag exists).
Upstream: https://github.com/P-H-C/phc-winner-argon2

License: CC0 1.0 / Apache 2.0, at your option — see `LICENSE`.

Only the portable reference path is vendored: `ref.c` (not `opt.c`), and the
build defines `ARGON2_NO_THREADS`, so `p` is honoured but computed sequentially.
That keeps the build free of pthreads on every target, including MSVC.

Local changes are listed in `PATCHES.md`.
