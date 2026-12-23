# Upstream sync review

Every upstream sync requires a review of the incoming changes and of the fork's
divergence from upstream, not only conflict resolution. The review feeds fork
improvements, prevents stale local patches and keeps planned classes aligned
with the current core.

`tools/sync-upstream.sh` prints the `base` and `tip` commits to use below.
Upstream commits are rooted at the Parser3 source tree, while the fork stores
that tree under `parser3/`.

## Review checklist

Run the checklist after `tools/sync-upstream.sh` stages the merge and before
committing the merge commit.

1. Review the incoming upstream range:

   ```sh
   git log --reverse <base>..<tip>
   git diff <base> <tip> -- src
   ```

   Look for new or changed core C++ methods, macros, APIs, helper patterns and
   style conventions. Check open class tickets, in particular #441
   (`apus/zfile`), #433 (`apus/markdown`), #363 and #458 follow-ups, and other
   planned classes against the upstream changes. Check behavior and security
   fixes that touch fork code.

2. Compare the merged fork tree with the upstream tip:

   ```sh
   git diff <tip> "$(git write-tree):parser3" --name-status
   git diff <tip> "$(git write-tree):parser3" --diff-filter=M
   ```

   `git write-tree` reads the staged merge tree, so the commands also work
   before committing the merge. After the merge commit, `HEAD:parser3` points
   to the same tree. The second command shows the hunks of upstream-owned
   files modified by the fork. Look for stale local hunks, duplicated helpers,
   conflicts with upstream changes and places where upstream now provides an
   equivalent API or behavior.

3. Review the policy for editing upstream sources below and check every local
   hunk in upstream-owned files against it.

4. Record the conclusions in the sync PR body (for example under
   `## Upstream review`): what was taken into account during the sync (for
   example, dropped fork hunks), what became a follow-up ticket, what was
   rejected with the reason, and the reviewed fork hunks that stayed or were
   removed. If nothing applies, write that explicitly.

Do not mix fork improvements found by the review into the sync PR. Implement
them in separate tickets and PRs from fresh `apus-dev` after the sync PR
merges.

## Editing upstream sources

Fork-owned files inside `parser3/` (`apus_*`, `pa_apus_*`, `pa_vapus_*`,
shared fork headers such as `apus_string_bytes.h` or `apus_crypto_policy.h`,
fork-only libraries and golden `apus-*` tests) are our code: change them
freely in the fork C++ style.

Upstream-owned files (`classes.C`, `pa_request.C`, `pa_random.*`,
`Makefile.am`/`Makefile.in`, `configure.ac`, `pa_vfile.*` and similar) may be
edited only when necessary:

- registration of fork classes and includes;
- build, link, version and integration hooks required by a fork feature;
- test expectations and harness changes caused by added fork classes.

Keep every upstream-owned change minimal and localized, in the upstream style,
with no opportunistic refactoring, renaming or cosmetic edits. Preserve
copyright and authors. If a fork file, inheritance or a public core API can
implement the feature without touching an upstream-owned file, use that
instead.

When a fork feature needs a general hook in an upstream-owned file (for
example, future lazy loading or streaming hooks in `VFile` for `apus/zfile`),
design it as a small generic upstreamable mechanism rather than a
fork-specific branch. Describe the hook in the PR; prepare a standalone
upstream patch or ADR when needed.

On every sync, re-review every local hunk in upstream-owned files:

- if upstream changed the same place, take the upstream version and reapply
  the fork hunk only if it is still required;
- if upstream now provides an equivalent API or behavior, remove the fork
  duplicate or local fix;
- never resolve a conflict by rewriting upstream code in the fork style.
