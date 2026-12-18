# Скиллы для агентов

В репозитории два переносимых скилла для агентов, работающих с Parser3:

- [`skills/parser3-apus/SKILL.md`](./parser3-apus/SKILL.md) — язык Parser3:
  экранирование, выражения, динамические имена, `$caller`, `locals`, `@auto`,
  `^process`, кодовые блоки, исключения, taint, reflection, `^use` и
  шпаргалка встроенных классов. В конце — отключаемый раздел
  `Apus-расширения` про классы `apus/*` и особенности форка.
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

Оба скилла для OpenCode одной командой:

```bash
npx skills add unhandled-exception/parser3-apus \
  --skill parser3-apus --skill parser3-pf2 \
  -g -a opencode
```

Для другого агента замените `opencode` в `-a` на его идентификатор, например
`claude-code` или `codex`.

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
`apus/*`, префикс ошибок `apus/<class>: `, secret hygiene, `lab/*`). Для
ванильного (upstream) Parser3 пользователь говорит «**только ванильный
Parser3**» (или «без Apus», `upstream only`). Агент игнорирует раздел
`Apus-расширения` в рамках сессии и не предлагает `apus/*`. При явном вопросе про `apus/*` раздел
снова активен.

## Источники истины

Скиллы не ссылаются на локальные checkout'ы и исходники репозитория. Источник
истины — глобальные материалы:

- документация Parser3: https://www.parser.ru/docs/ и
  https://www.parser.ru/docs/lang/ ;
- адаптированная markdown-документация:
  https://github.com/Spearance/Parser-3-Documentation ;
- исходники upstream Parser3: https://github.com/artlebedev/parser3 ;
- PF2: https://github.com/unhandled-exception/pf2 ;
- Apus: https://github.com/unhandled-exception/parser3-apus .

Если сигнатура метода или класса незнакома, агент сверяется
с перечисленными источниками и не выдумывает вызовы.

## Версионирование

У каждого скилла есть `metadata.version` во frontmatter и `CHANGELOG.md` рядом
с `SKILL.md`:

- **patch** — уточнения формулировок, примеры, исправление опечаток;
- **minor** — новые правила, идиомы или разделы, не ломающие старые
  рекомендации;
- **major** — несовместимая смена рекомендаций или удаление раздела.

Когда меняется `apus/*` или поведение/семантика Parser3, описанные в скиллах,
обнови соответствующий `SKILL.md`, подними `metadata.version` и добавь запись
в `CHANGELOG.md` в том же PR. Внешняя версия скиллов следует из git-истории
репозитория.
