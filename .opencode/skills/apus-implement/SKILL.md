---
name: apus-implement
description: >
  Полный процесс реализации тикета parser3-apus: ветка, TDD, локальные
  проверки, PR, code-simplifier, ru-check, code-review, CI и merge по команде
  владельца. Использовать вместо глобального implement для тикетов
  репозитория.
---

<!-- Adapted from mattpocock/skills skills/engineering/implement/SKILL.md and skills/engineering/tdd/SKILL.md at commit fe3b143d813e0d9f0b22531e4e4c5f239745d643 (MIT, see README.md and LICENSE). Repository process, commands and wording are parser3-apus-specific. -->

# Реализация тикета parser3-apus

Скилл самодостаточный: переносит базовые шаги глобального `implement`
и добавляет процесс репозитория. Для тикетов parser3-apus выбирай этот скилл
вместо глобального `implement`.

Источники правил:

- `AGENTS.md` — Pull requests, коммиты, документация и релизы;
- `docs/agents/docs-style.md` — редакционная политика и проверка текстов;
- `.github/PULL_REQUEST_TEMPLATE.md` — шаблон PR.

Правила Parser3/PF2 из `skills/parser3-apus` и `skills/parser3-pf2` здесь не
пересказываются: для кода на Parser3 и PF2 используй эти проектные скиллы.
Release и upstream sync в этот скилл не входят.

## 1. Тикет

Прочитай тикет и назови его заголовок:

```sh
gh issue view <iid> --repo unhandled-exception/parser3-apus --comments
```

Проверь, что метка `area:*` есть, а метки `on-hold` нет. Если нет метки `area:*`
или есть метка `on-hold`, остановись и сообщи об этом.

## 2. Ветка

Создай ветку `feature/<iid>-<slug>` от актуальной `apus-dev`:

```sh
git fetch origin apus-dev
git switch apus-dev
git merge --ff-only origin/apus-dev
git switch -c feature/<iid>-<slug> apus-dev
git branch --show-current
```

Никогда не работай в `apus-dev` или `master`. Все изменения попадают
в `apus-dev` только через PR из feature-ветки.

## 3. Реализация и TDD

Работай по TDD: красный → зелёный → рефакторинг. Глобальный скилл `tdd` не
вызывай: его основные правила встроены сюда.

- Тест проверяет поведение через публичный интерфейс, а не внутреннюю
  реализацию. Тесты не должны ломаться от рефакторинга без изменения поведения.
- Пиши тесты только на заранее согласованных швах. Для каждого шва назови
  публичный интерфейс и то, что тест ловит и что пропускает.
- Избегай антипаттернов: тестов, завязанных на реализацию, тавтологичных
  тестов, которые пересчитывают ожидание так же, как код, и горизонтального
  нарезания (сначала все тесты, потом вся реализация).
- Один цикл — один шов, один тест, минимальная реализация: сначала падающий
  тест, затем код, достаточный для его прохождения.
- Рефакторинг не входит в цикл красный → зелёный; делай его на этапе review.
- Регулярно проверяй типы и отдельные тесты по ходу работы.
- Если задача затрагивает горячие пути расширения (`vscode.ext/` — диагностики,
  `codeAction`, hover, навигацию, индексацию, метаданные проекта), следуй
  `docs/agents/performance.md`: до изменений сними baseline через
  `npm run benchmark:lsp`, после — приложи замеры до/после и детерминированные
  тесты-счётчики.
- По возможности используй локальную инфраструктуру и прогоняй проверки до
  push; в конце запусти рекомендованный локальный набор для затронутых
  областей.
- Каждый коммит по ходу работы заканчивай ссылкой на тикет в теме:
  `infra: ... (<iid>)`.

## 4. Локальные проверки

Локальные проверки идут первыми. На каждом цикле ревью прогоняй точечные
проверки затронутой области; перед финальным push — полный локальный набор
проверок для затронутых областей. Отсутствие Docker не блокирует push: тогда
ограничься нативными проверками, а полный прогон сделает CI.

| Область | На каждом цикле | Перед финальным push |
| --- | --- | --- |
| `core` | `./apus test unit` (нативно на macOS), точечные golden-тесты (`./apus test golden`) и сборка изменённого кода (`make -C unit test`) | `PLATFORM=linux/arm64 LINT_APUS=1 ./docker/build.sh` (Docker Desktop, если запущен) |
| `vscode.ext` | `cd vscode.ext && npm run check` | `cd vscode.ext && npm run test:all` |
| скиллы (`.opencode/*`, `skills/*`, `.claude-plugin/*`, `tools/skills-version.mjs`) | `sh unit/sh/t-skills-version.sh && sh unit/sh/t-project-skills.sh` | — |
| документация и русская проза | `ru-check` по изменённым текстам и сообщениям коммитов | `ru-check` по тексту PR; `unit/sh/t-release.sh` при изменении релизных строк README, ручная проверка ссылок и якорей, `cd vscode.ext && npm ci && npm run build -w @parser3-apus/catalog && npm run catalog:drift` при изменении `docs/apus_operators*.txt`, `docs/operators_additions*.txt` или `parser3/operators*.txt` |

Полные CI-проверки и тяжёлые сборки/тесты (`./apus test all`, Docker, Windows, `ref`, sanitize, lint) для правок только документации не нужны. Проверка документов выполняется локально по списку выше; `ru-check` остаётся обязательным в `code-review`.

Workflow `.github/workflows/ci.yml` вычисляет области изменений по
`git diff --name-only` и запускает Linux и быстрые проверки. Платформенная
стадия `.github/workflows/platforms.yml` запускается отдельно один раз на
финальном HEAD (раздел 8).

## 5. Перед открытием PR

Когда реализация завершена:

1. Прогони локальные проверки из матрицы выше: перед финальным push — полный
   локальный набор проверок для затронутых областей.
2. Запусти `code-simplifier` по diff против `apus-dev`:
   `git diff "$(git merge-base apus-dev HEAD)"...HEAD`. Упрощения закоммить
   в текущую ветку, указав тикет в теме коммита, не открывай отдельный PR.
3. Запусти `ru-check` по изменённой русской прозе, всем сообщениям коммитов
   в диапазоне и заголовку с описанием PR (см. `docs/agents/docs-style.md`).
   Исправь замечания и повтори проверку.
4. Запусти `code-review` против `apus-dev` локально: Standards + Spec, включая
   проверку текстов и черновика заголовка с описанием PR. Исправляй замечания
   локальными коммитами с `(#<iid>)` и повторяй шаги 2–3 до LGTM, не пушь
   ветку между раундами.

Если корпус `ru-text` для `ru-check` не найден, остановись и сообщи об этом,
приведя команду установки из `docs/agents/docs-style.md`:

```sh
git clone https://github.com/talkstream/ru-text /tmp/ru-text
git -C /tmp/ru-text checkout 5b9fb435921d30e21adb5adb7103dcf64584b59c
cp -R /tmp/ru-text/skills/ru-text ~/.agents/skills/
cp -R /tmp/ru-text/skills/ru-check ~/.agents/skills/
cp -R /tmp/ru-text/skills/ru-score ~/.agents/skills/
```

Механическая проверка типографики не заменяет полный `ru-check`.

## 6. PR

Когда кандидат прошёл локальные проверки и `code-review` получил LGTM,
запушь ветку одним пакетом. Не пушь WIP, коммиты по одному и промежуточные
раунды ревью:

```sh
git push -u origin feature/<iid>-<slug>
```

Открой PR в `apus-dev` по шаблону PR. Чекбоксы изначально не отмечены.
Назначь исполнителем PR автора правок и запроси ревью у владельца
репозитория, если логин владельца отличается от логина автора PR:

```sh
owner=$(gh repo view --json owner --jq .owner.login)
author=$(gh api user --jq .login)
reviewer_args=()
if [ "$author" != "$owner" ]; then
  reviewer_args=(--reviewer "$owner")
fi
gh pr create --base apus-dev --head "feature/<iid>-<slug>" \
  --title "<title> (<iid>)" --body-file /tmp/pr-body.md \
  --assignee @me "${reviewer_args[@]}"
```

Если `author` совпадает с `owner`, ревью не запрашивай. Явно сообщи об этом
в ответе агента, без служебного комментария в PR: GitHub не позволяет
запрашивать ревью у автора PR и одобрять собственный PR. Ревью запрашивай
только при создании PR; после push повторно не запрашивай.

PR открывается после того, как локальный `code-review` дошёл до LGTM на том
же HEAD. Если после создания PR HEAD не менялся, повторный `code-review` не
нужен; замечания владельца начинают новый раунд (раздел 7).

## 7. Раунд замечаний

Замечания `code-review` или владельца исправляй локально, не делая push после
каждого изменения. Раунд:

1. Внеси исправления и закоммить каждое, указав тикет в теме коммита.
2. `code-simplifier` по diff против `apus-dev`.
3. `ru-check` по изменённым текстам и сообщениям коммитов.
4. Точечные локальные проверки затронутых областей (раздел 4).
5. `code-review` против `apus-dev` до LGTM.

Когда раунд закончен и `code-review` получил LGTM, сделай один пакетный push
ветки. CI (раздел 8) запускается на финальном HEAD. Не жди CI между раундами
и не полагайся на `concurrency` как на основную экономию.

Замечания владельца по уже открытому PR начинают новый локальный раунд:
исправь и повтори шаги 2–5, затем сделай один push в конце раунда. Если перед push
менялся код `core`, по возможности прогони полный локальный набор проверок из
раздела 4.

## 8. GitHub CI

На каждый push в PR workflow `.github/workflows/ci.yml` запускает
Linux и быстрые проверки по областям. Пушь ветку один раз на финальном
кандидате, чтобы прогон CI был один. После push дождись зелёного агрегатора `ci`.

Платформенная стадия (`.github/workflows/platforms.yml`: `unit-macos`,
`windows-msvc`, `windows-msys2`, `windows-full`) не запускается на push. Её
запускают один раз на финальном HEAD перед merge:

```sh
gh workflow run platforms.yml --ref "feature/<iid>-<slug>"
gh run list --workflow platforms --branch "feature/<iid>-<slug>" --limit 1
```

Дождись зелёного агрегатора `platforms`; на промежуточных коммитах
платформенную стадию не запускай. Если после её прогона появились исправления,
следующий запуск — только на новом финальном HEAD (после локального раунда,
push и зелёного `ci`).

Для PR, которые меняют только документацию, полный CI не нужен: тяжёлые job’ы не запускай, а проверку документов выполняй локально (см. раздел 4) и `ru-check` в `code-review`. Если path-фильтр CI сам запустил быстрые `skills` или `catalog` job’ы из-за изменений путей этих областей (например, `skills/*`, `.opencode/*`, `docs/apus_operators*.txt`, `docs/operators_additions*.txt`, `parser3/operators*.txt`) либо тяжёлые job’ы из-за изменений путей области `core` (например, `parser3/`, `lib_src/`, `docker/`, `tools/apus/`, `unit/` кроме `unit/sh/`, `ref/`, `apus`, `VERSION`), это следствие path-фильтра; workflow ради документации не меняй.

CI запускается только на PR (`opened`, `synchronize`, `reopened`): метки PR
не перезапускают workflow, push в `apus-dev` не запускает CI. Не меняй метки
PR без необходимости, не запускай `workflow_dispatch` и rerun без причины;
единственный ожидаемый `workflow_dispatch` — платформенная стадия на финальном
кандидате.

## 9. Чекбоксы PR

Отмечай чекбоксы PR только когда шаг выполнен. Обнови тело PR по текущему
состоянию:

```sh
gh pr view <n> --json body --jq .body > /tmp/pr-body.md
# отредактируй /tmp/pr-body.md
gh pr edit <n> --body-file /tmp/pr-body.md
```

## 10. Merge и очистка

Дождись зелёного CI, зелёной платформенной стадии и одобрения владельца.
Владелец — аккаунт `unhandled-exception`; он может снять требование
собственного одобрения, если явно напишет об этом в PR.

Merge выполняй только по явной команде владельца:

```sh
gh pr merge <n> --merge
git switch apus-dev && git pull --ff-only
tools/cleanup-branches.sh --apply
git fetch --prune origin
```

После merge удали ветку по правилам репозитория: remote-ветку удаляет GitHub
(`delete_branch_on_merge`), локальные влитые ветки удаляет
`tools/cleanup-branches.sh --apply`.
