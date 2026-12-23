## Что сделано

<!-- Кратко: что и зачем. -->

## Как проверено

- [ ] Локально: `./docker/build.sh` (linux/arm64)
- [ ] CI linux/amd64 зелёный
- [ ] `code-simplifier` выполнен по diff PR до `code-review`; изменения закоммичены в этот же PR
- [ ] `code-review` выполнен (Standards + Spec, включая проверку текстов `ru-text`/`ru-check`: изменённые тексты, сообщения коммитов и текст PR); замечания исправлены; LGTM
- [ ] Acceptance criteria из issue выполнены
- [ ] Если PR синхронизации upstream: upstream diff просмотрен по `docs/agents/upstream-sync.md`, выводы о переносе в форк зафиксированы в PR
- [ ] Если затронуты горячие пути расширения (LSP, диагностики, `codeAction`, hover, навигация, индексация, метаданные): приложены замеры `benchmark:lsp` до/после и тесты-счётчики из `docs/agents/performance.md`
- [ ] Заголовки коммитов заканчиваются на `(#<number>)`
- [ ] Документация соответствует docs/agents/docs-style.md
- [ ] Размер бинарника измерен (если применимо)

Closes #
