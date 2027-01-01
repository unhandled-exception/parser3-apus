# Скиллы для агентов

В репозитории два переносимых скилла для агентов, работающих с Parser3:

- [`skills/parser3-apus/SKILL.md`](./parser3-apus/SKILL.md) — язык Parser3:
  экранирование, форматирование и вертикальный ритм, синтаксический сахар
  вызовов, выражения и циклы, динамические имена, `$caller`, `locals`,
  `@auto`, `^process`, кодовые блоки, исключения, taint, декодирование строк,
  reflection, `^use` и шпаргалка встроенных классов. В конце — отключаемый
  раздел `Apus-расширения` про классы `apus/*` и особенности форка.
- [`skills/parser3-pf2/SKILL.md`](./parser3-pf2/SKILL.md) — специфика PF2:
  соглашения классов, `cleanMethodArgument` как устаревший антипаттерн,
  `pfClass`-хелперы, миксины и ленивые модули, ORM
  (`pfSQLTable`/`pfModelTable`), SQL через `pfSQLConnection`, контроллеры,
  роутер, middleware, шаблоны `.pt` и документация `##`.

Базовые правила языка живут в `parser3-apus`; `parser3-pf2` ссылается на них и
не повторяет.

## Подключение скиллов в проект parser3-apus

В проекте parser3-apus OpenCode находит оба скилла автоматически как
проектные: каталог `.opencode/skills/` содержит символические ссылки на
`skills/parser3-apus` и `skills/parser3-pf2`. Копировать скиллы в проект не
нужно: единственный источник истины — `skills/`, обновления приходят вместе
с git. Ссылки хранятся в git как символические; на Windows включите
`core.symlinks=true` до checkout, иначе git создаст вместо них текстовые
файлы.

Идентификаторы скиллов — `parser3-apus` и `parser3-pf2`. Явно вызвать скилл:
`@parser3-apus` и `@parser3-pf2`. OpenCode ищет `.opencode/skills/` в текущей
папке и её предках, поэтому подключение работает и при запуске из подпапок
вроде `vscode.ext/`.

## Использование скиллов в других проектах

В других проектах скиллы ставятся глобально через `npx skills add`.
Глобальная установка подходит для Claude Code и Codex в любом проекте.
Локальные `.claude/skills/` и `.agents/skills/` в репозитории
parser3-apus мы не заводим.

Оба скилла для OpenCode ставятся одной командой:

```bash
npx skills add unhandled-exception/parser3-apus \
  --skill '*' \
  -g -a opencode
```

Для другого агента замените `opencode` в `-a` на его идентификатор, например
`claude-code` или `codex`.

Для Claude Code и Codex репозиторий также содержит плагин-манифесты
`.claude-plugin/plugin.json` и `.claude-plugin/marketplace.json`: плагин
`parser3-apus-skills` перечисляет оба скилла и ставит их вместе.

Посмотреть, какие скиллы найдены в репозитории или локальной папке:

```bash
npx skills add unhandled-exception/parser3-apus --list
npx skills add ./skills --list
```

Один скилл ставится так:

```bash
npx skills add unhandled-exception/parser3-apus --skill parser3-apus -g -a opencode
npx skills add unhandled-exception/parser3-apus --skill parser3-pf2 -g -a opencode
```

## Режим «только ванильный Parser3»

`parser3-apus` по умолчанию включает раздел `Apus-расширения` (классы
`apus/*`, префикс ошибок `apus/<class>: `). Для ванильного (upstream) Parser3
пользователь говорит «**только ванильный Parser3**» (или «без Apus»,
`upstream only`). Агент игнорирует раздел `Apus-расширения` в рамках сессии,
не предлагает `apus/*` и не использует префикс ошибок `apus/<class>: `. При
явном вопросе про `apus/*` раздел снова активен.

## Герметичность скиллов

Переносимые файлы `SKILL.md` самодостаточны как справочник для написания
кода: они не зависят от файлов репозитория и внешних материалов. Режим
«только ванильный Parser3» описан в `parser3-apus`. Внешних ссылок (URL),
ссылок на файлы репозитория и описаний процессов разработки (PR, коммитов,
релизов) в них нет. Ссылки между скиллами допустимы только по имени скилла
(`parser3-apus`, `parser3-pf2`), без путей и URL. Если сигнатура метода или
класса незнакома, агент читает `##`-комментарии и исходник класса и не
выдумывает вызовы.

## Источники истины

Материалы ниже — справочник разработчика репозитория; на работу скиллов
они не влияют.

- документация Parser3: https://www.parser.ru/docs/ и
  https://www.parser.ru/docs/lang/ ;
- адаптированная markdown-документация:
  https://github.com/Spearance/Parser-3-Documentation ;
- исходники upstream Parser3: https://github.com/artlebedev/parser3 ;
- PF2: https://github.com/unhandled-exception/pf2 ;
- Apus: https://github.com/unhandled-exception/parser3-apus .

## Версионирование

У обоих скиллов общая версия: `0.9.0-dev` на `apus-dev`. Источник версии —
`skills/package.json`. Скрипт `node tools/skills-version.mjs --write`
синхронизирует `metadata.version` в обоих `SKILL.md` и версию
в `.claude-plugin/plugin.json` и `.claude-plugin/marketplace.json`,
а `node tools/skills-version.mjs --check` проверяет расхождения. У каждого
скилла своё поле `metadata.updated: "YYYY-MM-DD"`.

Обычный PR не меняет `metadata.version`: при правке `SKILL.md` обновите
`metadata.updated` этого скилла и добавьте пункт в раздел `[Unreleased]`
файла `skills/CHANGELOG.md`. История до объединения лежит там же в разделе
«До объединения».

При выборе версии релиза действуют правила SemVer: **patch** — уточнения
формулировок, примеры, исправление опечаток; **minor** — новые правила,
идиомы или разделы, не ломающие старые рекомендации; **major** — несовместимая
смена рекомендаций или удаление раздела.

Релиз обоих скиллов выполняется только по явной команде владельца.
`[Unreleased]` превращается в `[X.Y.Z] - <дата>`, новый пустой `[Unreleased]`
не добавляется. `skills/package.json` получает чистую версию `X.Y.Z`, после
чего `node tools/skills-version.mjs --write` обновляет `SKILL.md` и манифесты
плагина. Отдельный bump переводит линию на следующую `-dev`-версию. Следующий
раздел `[Unreleased]` появляется в первом после релиза PR, который меняет
скилл. Git-теги скиллов не ставятся.

## Лицензия

Скиллы распространяются под MIT, см. `skills/LICENSE.md`.
