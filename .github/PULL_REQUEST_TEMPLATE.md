## Что сделано

<!-- Кратко: что и зачем. -->

## Замеры `benchmark:lsp`

<!-- Для изменений горячих путей расширения: таблица «Метрика | До (apus-dev) | После» по vscode.ext/DEVELOPMENT.md; иначе раздел удалить. -->

## Как проверено

- [ ] Локально: `./docker/build.sh` (linux/arm64)
- [ ] CI linux/amd64 зелёный
<!-- Для сабтикетов эпика #786 PR открывается в feature/786-vscode-epic; CI и platforms запускает финальный PR эпика в apus-dev (ADR 0027). -->
- [ ] `code-simplifier` выполнен по diff PR до `code-review`; изменения закоммичены в этот же PR
- [ ] `code-review` выполнен (Standards + Spec, включая проверку текстов `ru-text`/`ru-check`: изменённые тексты, сообщения коммитов и текст PR); замечания исправлены; LGTM
- [ ] Acceptance criteria из issue выполнены
- [ ] Если PR синхронизации upstream: обзор выполнен по `docs/agents/upstream-sync.md`, выводы зафиксированы в PR
- [ ] Если затронуты горячие пути расширения (LSP, диагностики, `codeAction`, hover, навигация, `documentLink`, индексация, метаданные): приложена таблица замеров `benchmark:lsp` до/после и тесты-счётчики из `docs/agents/performance.md`
- [ ] Заголовки коммитов заканчиваются на `(#<number>)`
- [ ] Документация соответствует docs/agents/docs-style.md
- [ ] Размер бинарника измерен (если применимо)

Closes #
