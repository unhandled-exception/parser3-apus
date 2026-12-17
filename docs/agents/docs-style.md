# Documentation Style

Editorial policy for repository documentation. It applies to Russian and English
prose in user-facing documents: root and package `README.md`, `CHANGELOG.md`,
`docs/crypto.md`, `docs/crypto-bench.md`, `skills/README.md`,
`UPSTREAM_PATCH.md`, `docker/README.md`, `lab/**/README.md` and
`vscode.ext/**/README.md`.

## Scope

- Apply the policy to new and edited text and to the key user-facing documents
  listed above.
- Historical documents outside that list require a separate task; this policy
  does not rewrite them.
- Exceptions: `LICENSE.md`, `THIRD_PARTY_NOTICES.md`, `GLOSSARY.md`, agent meta
  documents (`AGENTS.md`, `docs/agents/*`, except this file), Parser3 skills
  under `skills/parser3-*`, generated data, historical `docs/research/*`,
  `docs/plan/*` and accepted ADRs. CHANGELOG history is not rewritten; new
  entries follow this policy.
- Never rewrite code blocks, commands, link targets, file names, identifiers or
  quoted third-party text.

## Method and skill

Russian prose is written and edited with the
[`ru-text`](https://github.com/talkstream/ru-text) skill (MIT, v2.10). It checks
typography, stop words, bureaucratese, passive voice and AI-text patterns.

Install or restore the skill globally into the shared `~/.agents/skills/`
directory:

```sh
git clone https://github.com/talkstream/ru-text /tmp/ru-text
git -C /tmp/ru-text checkout 5b9fb435921d30e21adb5adb7103dcf64584b59c
cp -R /tmp/ru-text/skills/ru-text ~/.agents/skills/
cp -R /tmp/ru-text/skills/ru-check ~/.agents/skills/
cp -R /tmp/ru-text/skills/ru-score ~/.agents/skills/
```

If `/tmp/ru-text` already exists, reuse the clone and run
`git -C /tmp/ru-text fetch origin` before checking out the commit. The repository
does not vendor the skill.

Verified commit: `5b9fb435921d30e21adb5adb7103dcf64584b59c` (2026-12-09, v2.10).
To update, fetch the clone, check out a newer commit, copy the skill directories
and verify that OpenCode sees `ru-text`, `ru-check` and `ru-score`:

```sh
git -C /tmp/ru-text fetch origin
git -C /tmp/ru-text checkout <commit>
cp -R /tmp/ru-text/skills/ru-text ~/.agents/skills/
cp -R /tmp/ru-text/skills/ru-check ~/.agents/skills/
cp -R /tmp/ru-text/skills/ru-score ~/.agents/skills/
```

## Bilingual documents

The Russian text is the source of truth; the English block is its translation.
Edit the Russian text first and then bring the English translation in sync.
Do not edit the English block as independent prose. This rule covers
`vscode.ext/packages/extension/README.md` and any future bilingual document.

Standalone English text follows the universal principles below and English
typography; it has no Russian-original translation.

## Universal principles

- Write for a concrete reader and a useful action: what the reader must
  understand, decide or do.
- Clarity comes first; brevity serves clarity. A short unclear text loses to a
  long clear one.
- Put the main point first: in the document, each section and each paragraph.
- Separate facts from evaluations. Replace an evaluation with a fact (a number,
  condition or check) or delete it. Never invent a fact: ask the owner or leave
  the text as is.
- Prefer concrete names, numbers and examples over abstractions. Replace vague
  pointers («эти классы», «данный документ», "this file") with the actual name.
- Prefer verbs and the active voice: «осуществляет доставку» → «доставляет»,
  "is validated by" → "the tool validates".
- One thought per sentence. Split chains of clauses and long noun phrases.
- Use `GLOSSARY.md` terms: **Apus**, **apus/**, **P3C envelope**, **P3C token**,
  **secret**, **wipe** and others exactly as defined there. Do not add synonyms
  the glossary avoids.
- Preserve the author's voice, working jokes and deliberate wording. Do not
  rewrite a good text just to change something.
- A stop word is a signal, not a ban: keep a word if it carries meaning in this
  sentence.

## Russian typography

- Quotes: «ёлочки», nested: „лапки“. Straight quotes only in code and commands.
- Use an em dash `—` with a non-breaking space before it; use `–` in ranges
  (`10–15 дней`, `2020–2025`); a hyphen stays inside words.
- Insert a non-breaking space after single-letter words `в`, `к`, `с`, `о`, `у`,
  `и`, `а`, `я`.
- Write `ё` consistently, use the ellipsis character `…`, put `№` instead of
  `No.` or `#`.
- Tie a number to its unit with a non-breaking space (`5 кг`, `3 ч`); write
  percent glued to the number (`100%`) in general prose.
- No double spaces and no space before punctuation.

Full catalogs live in `~/.agents/skills/ru-text/references/typography.md` and
`~/.agents/skills/ru-text/references/info-style.md`.

## English typography

- Use one consistent quote style in prose; straight quotes are fine in markdown
  and code. Keep code examples as written.
- Use an em dash `—` without surrounding spaces or spaced em dashes as the
  document already does; be consistent within the document.
- Write sentence case for headings unless the document already uses another
  convention.
- No double spaces.

## Before finishing

- [ ] Main point is in the first paragraph of the document and each section.
- [ ] No vague pointers: every «этот», «данный», «эти» has a named referent.
- [ ] No bureaucratese: «данный», «является», «осуществляется», «в целях».
- [ ] Evaluations are backed by facts or removed; no invented facts.
- [ ] Passive voice has a reason; otherwise the actor is named.
- [ ] Terms match `GLOSSARY.md`.
- [ ] Russian typography follows the rules above; English block is synced with
      the Russian original.
- [ ] Commands, links, file names, API names and code blocks are unchanged.
- [ ] Facts, numbers and conditions are unchanged.
- [ ] Author's voice and useful examples survive the edit.
- [ ] No mass rewrite of historical documents or exceptions.

## Pull requests

Every PR checks that documentation follows this policy. The PR template carries
the checkbox `Документация соответствует docs/agents/docs-style.md`.
