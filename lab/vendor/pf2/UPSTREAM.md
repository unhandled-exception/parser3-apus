# Vendored pf2 unittest framework

- Repository: https://github.com/unhandled-exception/pf2
- Branch: `master`
- Commit: `5176964ac16a8cdf013926ff50b72fcd184d5253`
- Fetched: 2026-12-16
- Files:
  - `unittest.p` — verbatim copy of `lib/tests/unittest.p`
  - `LICENSE.md` — verbatim copy of the repository licence
  - `tests/unittest_test.p` — adapted copy of `ut/tests/ut_test_case_test.p`
    without the `@USE` header (the shared runner loads the framework before
    test files)

`unittest.p` does not depend on any pf2 class and may be used for testing
arbitrary Parser3 code. Any local modification must be recorded as a unified
diff in `unittest.p.diff` next to this file.
