# Выпуск релиза Apus

Релизы Apus — source-only: annotated-тег, секция в `CHANGELOG.md` и страница
GitHub Release без assets. Правила и обоснование — ADR 0012. Merge, тег и
публикация Release выполняются **только по явной команде владельца**.

CHANGELOG и release notes ведутся на русском (как и пользовательская
документация проекта; см. раздел «Documentation language» в `AGENTS.md`).
Двуязычный README расширения `vscode.ext` (русский блок, затем английский
перевод) — единственное исключение для Marketplace-фасада.

## 1. Релизный PR

Ветка `feature/<iid>-release-<X.Y.Z>` от `apus-dev`, в ней только релизная
механика — никакой функциональности:

- `VERSION` = `X.Y.Z` (без `-dev`);
- `CHANGELOG.md`: `[Не выпущено]` → `[X.Y.Z] - <дата>`, сверху новый пустой
  `[Не выпущено]`; ссылки на сравнение — от предыдущего тега
  (`[X.Y.Z] = v<предыдущая>...vX.Y.Z`; для первого релиза —
  `parser3-base...vX.Y.Z`), `[Не выпущено] = vX.Y.Z...apus-dev`;
- `README.md`: в блоках «Быстрый старт» и «Обновление релиза» заменить тег
  `vX.Y.Z` в строках `git clone --branch vX.Y.Z` и `git checkout vX.Y.Z`;
- `vscode.ext/packages/catalog/src/builtin-meta.json`: обновить `apusVersion` генератором каталога (`cd vscode.ext && npm ci && npm run build -w @parser3-apus/catalog && npm run catalog:generate`);
- `docs/plan/parser3-apus.md`: строка тикета, порядок, блок «Релизы».

Проверки до merge: `./apus version` = `<base>-apus-X.Y.Z`, `./apus test`
зелёный (`unit/sh/t-release.sh` сверяет `VERSION`, CHANGELOG и README),
code-review (Standards + Spec) — LGTM, CI PR зелёный.

## 2. Тег

После merge релизного PR (в старом клоне,
переименованном из `devel`, сначала выполните рецепт из `docs/development.md`,
раздел «Ветки и PR»):

```sh
git switch apus-dev && git pull --ff-only
git tag -a vX.Y.Z -m "Apus X.Y.Z" <merge-commit>
git push origin vX.Y.Z
```

Merge и тег делаются в один день: в CHANGELOG дата — день тега. Если тег в
день merge невозможен, дата правится в релизном PR **до** merge; после merge
дата не меняется, тег не переставляется. Тег `v*` запускает workflow
`windows-full` (полная сборка Parser3 в MSYS2/UCRT64 и `run_tests.cmd`);
дождитесь зелёного прогона перед созданием GitHub Release.

## 3. GitHub Release

```sh
tag=vX.Y.Z
version=${tag#v}
awk -v section="## [$version]" '
	index($0, section " - ") == 1 {f=1; next}
	/^## \[/ || /^\[[^]]*\]: / {if(f)exit}
	f' CHANGELOG.md > /tmp/notes.md
cat >> /tmp/notes.md <<EOF

## Установка

Только исходники: \`git clone --branch $tag\`, \`./apus build\`, \`./apus version\`.
EOF
gh release create "$tag" --title "Apus ${tag#v}" --notes-file /tmp/notes.md --verify-tag
```

Assets не прикладывать, флаг pre-release не ставить.

## 4. Bump после релиза

Отдельный PR на `apus-dev`: `VERSION` = следующая `-dev`-версия по SemVer
(`0.1.0` → `0.2.0-dev`). Если `apus-dev` уже был на более высокой `-dev`-линии
(например, `0.2.0-dev`) и выпускается патч (`0.1.1`), `apus-dev` возвращается на
эту линию, а не понижается до `0.1.1-dev`. Без этого `apus version`
на `apus-dev` совпадает с выпущенным тегом. После merge bump-PR — пометить строку
релиза в `docs/plan` как `done` и закрыть issue релиза. В этом же PR обновить
примеры, показывающие текущую версию `apus-dev` (`docs/development.md`, `docs/apus-script.md`,
`docker/README.md`), а также `vscode.ext/packages/catalog/src/builtin-meta.json` генератором каталога
(`cd vscode.ext && npm ci && npm run build -w @parser3-apus/catalog && npm run catalog:generate`); релизные примеры с тегом (`--branch vX.Y.Z`,
`git checkout vX.Y.Z`) не трогать.

## 5. Проверка тега

В чистом каталоге:

```sh
git clone --branch vX.Y.Z https://github.com/unhandled-exception/parser3-apus.git
cd parser3-apus && ./apus build && ./apus version
```

Ожидается `<base>-apus-X.Y.Z`; CHANGELOG в checkout содержит секцию `X.Y.Z`.

## CVE-политика OpenSSL и `gost-engine`

Apus сам отслеживает security-релизы OpenSSL 3.5 LTS и `gost-engine`:
системного OpenSSL в сборке нет, поэтому обновление вендорного архива —
наша ответственность (ADR 0021).

1. При выходе security-релиза OpenSSL 3.5 LTS или `gost-engine` скачать
   новый upstream-архив, сверить сумму с опубликованной поставщиком и
   заменить им старый архив в `lib_src/` (старый файл удалить, чтобы
   `apus build` видел ровно один архив).
2. Обновить `lib_src/SHA256SUMS`, таблицы в `lib_src/README.md` и
   `lib_src/THIRD_PARTY_NOTICES.md`, а также упоминания версии в ADR 0021 и
   `docs/crypto.md`. Для `gost-engine` при необходимости обновить коммит
   `libprov` в `tools/apus/vendored.sh` и его архив.
3. Прогнать `./apus build --verify` и тесты (`./apus test all`, Docker-стенд);
   при изменении состава флагов или CMake-требований — повторить спайк и
   обновить ADR 0021 и `tools/apus/openssl-flags.txt`.
4. Выпустить патч-релиз Apus по обычной процедуре (ADR 0012) и описать
   обновление в `CHANGELOG.md` со ссылкой на CVE/релиз поставщика.

Апдейты, не затрагивающие безопасность, выпускаются обычным PR в `apus-dev`
и попадают в ближайший релиз.

## Расширение и сервер (`parser3-apus-code`, `parser3-apus-lsp`)

Версионирование расширения, сервера и приватных workspace-пакетов описано
в ADR 0017. Линия независима от тегов Apus (`vX.Y.Z`) и использует теги
`code-vX.Y.Z`. Расширение и встроенный языковой сервер версионируются
синхронно; GitHub Release содержит только `.vsix`, отдельный tarball сервера
не публикуется.

### 1. Релизный PR расширения

Ветка `feature/<iid>-release-code-<X.Y.Z>` от `apus-dev` меняет только
релизную механику:

- пять `package.json` (`vscode.ext/package.json`, `packages/extension`,
  `packages/server`, `packages/parser`, `packages/catalog`) и
  `vscode.ext/package-lock.json`: dev-база `X.Y.Z-dev` → `X.Y.Z`;
- `vscode.ext/CHANGELOG.md`: `[Unreleased]` → `[X.Y.Z] - <дата>`, сверху
  новый пустой `[Unreleased]`;
- при необходимости версии `@parser3-apus/*` в зависимостях `packages/server`.

Проверки до merge: `cd vscode.ext && npm run check` зелёный, `code-review`
LGTM, CI PR зелёный.

### 2. Тег и GitHub Release

После merge релизного PR тег ставится на
merge-коммит; `code-release.yml` проверяет, что `X.Y.Z` из тега совпадает с
версиями extension и server, собирает `.vsix` и создаёт GitHub Release:

```sh
git switch apus-dev && git pull --ff-only
git tag -a code-vX.Y.Z -m "Parser3 APUS Code X.Y.Z" <merge-commit>
git push origin code-vX.Y.Z
```

На чистой релизной версии локальная упаковка не добавляет dev-суффикс и
создаёт `parser3-apus-code-X.Y.Z.vsix`.

### 3. Bump после релиза расширения

Отдельный PR на `apus-dev` переводит пять `package.json`, `package-lock.json`
и зависимости `@parser3-apus/*` на следующую dev-базу (`0.2.0` →
`0.3.0-dev`). В этом же PR обновить dev-базу в `vscode.ext/DEVELOPMENT.md`.
Если `apus-dev` уже был на более высокой dev-линии и выпускается патч, линия
не понижается (как в разделе 4 для ядра Apus).

## Скиллы (`parser3-apus`, `parser3-pf2`)

Версионирование и упаковка скиллов описаны в ADR 0017. У обоих скиллов общая
версия из `skills/package.json`, общий `skills/CHANGELOG.md` и плагин-манифесты
`.claude-plugin/plugin.json` и `.claude-plugin/marketplace.json`. Обычный PR не
меняет `metadata.version`: обновляется `metadata.updated` изменённого скилла и
пункт в `[Unreleased]`.

### 1. Релизный PR скиллов

Выполняется только по явной команде владельца. Ветка `feature/<iid>-release-skills-<X.Y.Z>`
от `apus-dev`:

- `skills/CHANGELOG.md`: `[Unreleased]` → `[X.Y.Z] - <дата>`, сверху новый
  пустой `[Unreleased]`;
- `skills/package.json`: версия dev-линии → `X.Y.Z`;
- `node tools/skills-version.mjs --write` обновляет `metadata.version` в обоих
  `SKILL.md` и версии в `.claude-plugin/plugin.json` и
  `.claude-plugin/marketplace.json`.

Проверки до merge: `node tools/skills-version.mjs --check`, `./apus test sh`,
`code-review` LGTM, CI PR зелёный.

### 2. Bump после релиза скиллов

Отдельный PR на `apus-dev`: `skills/package.json` получает следующую
`-dev`-версию (`0.7.0` → `0.8.0-dev`), затем
`node tools/skills-version.mjs --write` синхронизирует `SKILL.md` и манифесты
плагина; в `skills/README.md` обновляется строка с текущей dev-версией.
Git-теги скиллов не ставятся; релиз фиксируется версией в `SKILL.md`
и датой в `skills/CHANGELOG.md`.
