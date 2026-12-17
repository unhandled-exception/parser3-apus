# Agent skills

В репозитории лежат два переносимых скилла для агентов, работающих с Parser3:

- [`skills/parser3-apus/SKILL.md`](./parser3-apus/SKILL.md) — язык Parser3:
  экранирование, выражения, динамические имена, `$caller`, `locals`, `@auto`,
  `^process`, кодовые блоки, исключения, taint, reflection, `^use` и
  шпаргалка встроенных классов. В конце — отключаемый раздел
  `Apus-расширения` про классы `apus/*` и особенности форка.
- [`skills/parser3-pf2/SKILL.md`](./parser3-pf2/SKILL.md) — специфика PF2:
  соглашения классов, `cleanMethodArgument` как устаревший антипаттерн,
  `pfClass`-хелперы, миксины и ленивые модули, ORM
  (`pfSQLTable`/`pfModelTable`), SQL через `pfSQLConnection`, контроллеры,
  роутер, middleware, шаблоны `.pt` и документация `##`.

Базовые правила языка живут в `parser3-apus`; `parser3-pf2` ссылается на них и
не повторяет.

## Установка через `npx skills`

Установить оба скилла глобально для OpenCode:

```bash
npx skills add unhandled-exception/parser3-apus \
  --skill parser3-apus --skill parser3-pf2 \
  -g -a opencode
```

Посмотреть, какие скиллы найдены в репозитории или локальной папке:

```bash
npx skills add unhandled-exception/parser3-apus --list
npx skills add ./skills --list
```

Установить один скилл:

```bash
npx skills add unhandled-exception/parser3-apus --skill parser3-apus -g -a opencode
npx skills add unhandled-exception/parser3-apus --skill parser3-pf2 -g -a opencode
```

Скиллы также могут поставляться внутри VS Code-расширения (`chatSkills`), но
это отдельный канал распространения; исходники скиллов остаются здесь.

## Режим «только ванильный Parser3»

`parser3-apus` по умолчанию включает раздел `Apus-расширения` (классы
`apus/*`, префикс ошибок `apus/<class>: `, secret hygiene, `lab/*`). Если
нужен только upstream (ванильный) Parser3, пользователь говорит
«**только ванильный Parser3**» (или «без Apus», `upstream only`) — агент
игнорирует этот раздел в рамках сессии и не предлагает `apus/*`. При явном
вопросе про `apus/*` раздел снова активен.

## Источники истины

Скиллы не ссылаются на локальные checkout'ы и исходники репозитория; источник
истины — глобальные материалы:

- документация Parser3: https://www.parser.ru/docs/ и
  https://www.parser.ru/docs/lang/ ;
- адаптированная markdown-документация:
  https://github.com/Spearance/Parser-3-Documentation ;
- исходники upstream Parser3: https://github.com/artlebedev/parser3 ;
- PF2: https://github.com/unhandled-exception/pf2 ;
- Apus: https://github.com/unhandled-exception/parser3-apus .

Если сигнатура метода или класса незнакома, агент сверяется с этими
источниками и не выдумывает вызовы.

## Версионирование

У каждого скилла есть `metadata.version` во frontmatter и `CHANGELOG.md` рядом
с `SKILL.md`:

- **patch** — уточнения формулировок, примеры, исправление опечаток;
- **minor** — новые правила, идиомы или разделы, не ломающие старые
  рекомендации;
- **major** — несовместимая смена рекомендаций или удаление раздела.

При изменениях в `apus/*` или в поведении/семантике Parser3, описанных в
скиллах, обновляй соответствующий `SKILL.md`, поднимай `metadata.version` и
добавляй запись в `CHANGELOG.md` в том же PR. Внешняя версия скиллов следует
из git-истории репозитория.
