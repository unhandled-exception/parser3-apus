# Выпуск релиза Apus

Релизы Apus включают готовые архивы для Linux x86_64 и Windows x86_64
(UCRT64); установка — скачать архив и распаковать. Релизная публикация для
macOS arm64 временно приостановлена. Перед каждым релизом спросите владельца,
пытаться ли выпускать версию для macOS: без его явного решения macOS в релиз не
входит, а положительный ответ означает возврат macOS в релиз отдельным PR;
невозможность сборки для macOS не блокирует релиз Linux и Windows. Сборка и
упаковка macOS (`apus build`, `./apus dist --platform macos-arm64`, smoke-тест и
`known-failures-arm64`) сохраняются для будущего возврата; job `macos` в
`apus-release` временно исключён, а `unit-macos` остаётся в `platforms`: его
отмена со стороны GitHub из-за нехватки macOS-раннеров не блокирует
платформенную стадию, а реальное падение тестов по-прежнему блокирует. Правила и обоснование — ADR 0022
(ADR 0012 сохранён как superseded). Merge, тег и публикация Release выполняются
**только по явной команде владельца**.

CHANGELOG и release notes ведутся на русском (как и пользовательская
документация проекта; см. раздел «Documentation language» в `AGENTS.md`).
Двуязычный README расширения `vscode.ext` (русский блок, затем английский
перевод) — единственное исключение для Marketplace-фасада.

## 1. Релизный PR

Ветка `feature/<iid>-release-<X.Y.Z>` от `apus-dev`, в ней только релизная
механика — никакой функциональности:

- `VERSION` = `X.Y.Z` (без `-dev`);
- `CHANGELOG.md`: `[Не выпущено]` → `[X.Y.Z] - <дата>`, пустой
  `[Не выпущено]` не добавляется; ссылки на сравнение — от предыдущего тега
  (`[X.Y.Z] = v<предыдущая>...vX.Y.Z`; для первого релиза —
  `parser3-base...vX.Y.Z`). Новый раздел `[Не выпущено]` и ссылку
  `[Не выпущено] = vX.Y.Z...apus-dev` добавляет первый после релиза PR,
  который меняет Apus;
- `README.md`: в блоке «Быстрый старт» заменить версию в именах архивов и
  каталога, а в блоке «Сборка из исходников» и разделе «Обновление релиза» —
  тег `vX.Y.Z` в строках `git clone --branch vX.Y.Z` и
  `git checkout vX.Y.Z`;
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
`apus-release`: он собирает архивы платформ, включённых в релиз (сейчас Linux и
Windows), с production profile и `--lto`, прогоняет тесты и smoke-проверку
распакованных архивов и создаёт GitHub Release после успеха всех собираемых
платформ. macOS arm64 возвращается в релиз отдельным PR по решению владельца;
если она включена в релиз, её сборка запускается отдельно и не входит в `needs`
job’ов `checksums` и `publish`: Release для Linux и Windows создаётся
независимо, а macOS-архив и его строка в `SHA256SUMS` добавляются отдельным
последующим шагом (или отдельной публикацией) только после успешной сборки
macOS. Workflow
`windows-full` также запускается по тегу и остаётся независимой полной
проверкой Windows.

## 3. GitHub Release

Release создаёт job `publish` workflow `apus-release` после успешных сборок,
проверок всех собираемых платформ и формирования `SHA256SUMS` job’ом
`checksums`:

- заголовок `Apus X.Y.Z`;
- release notes — секция `[X.Y.Z]` из `CHANGELOG.md` и блок «Установка»;
- ассеты — `apus-X.Y.Z-linux-x86_64.tar.gz`,
  `apus-X.Y.Z-windows-ucrt64-x86_64.zip` и `SHA256SUMS`; если macOS включена
  в релиз по решению владельца и её сборка прошла, архив
  `apus-X.Y.Z-macos-arm64.tar.gz` и его строка в `SHA256SUMS` добавляются
  последующим шагом;
- без флага pre-release и без подписи артефактов.

После push тега проверьте прогон:

```sh
gh run list --workflow apus-release --limit 1
gh release view "vX.Y.Z"
```

Проверочная сборка без создания Release запускается вручную
(`workflow_dispatch` на нужной ветке или теге): workflow собирает архивы
выбранных платформ, прогоняет тесты и smoke-проверку, формирует `SHA256SUMS`
и не создаёт Release. При падении любого job’а обязательных платформ Release
не создаётся.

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

## 5. Проверка релиза

В чистом каталоге сборка из исходников:

```sh
git clone --branch vX.Y.Z https://github.com/unhandled-exception/parser3-apus.git
cd parser3-apus && ./apus build && ./apus version
```

Ожидается `<base>-apus-X.Y.Z`; CHANGELOG в checkout содержит секцию `X.Y.Z`.

Релизные архивы:

1. Скачать со страницы GitHub Release архивы Linux и Windows (и macOS, если
   она включена в релиз) и `SHA256SUMS`.
2. Проверить суммы: `sha256sum -c SHA256SUMS` (в каталоге с архивами).
3. Распаковать архив своей платформы в чистый каталог и запустить
   `./parser3 -h` (на Windows — `parser3.exe -h`): строка версии должна
   содержать `<base>-apus-X.Y.Z`, а `charsets/` и `auto.p.dist` лежать рядом с
   бинарником.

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
4. Выпустить патч-релиз Apus по обычной процедуре (ADR 0022) и описать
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
  `vscode.ext/package-lock.json`: dev-база `X.Y.Z-dev` → `X.Y.Z`; при
  патч-релизе с более высокой dev-линии манифесты переводятся в целевую
  патч-версию, а bump-PR после релиза возвращает прежнюю dev-линию;
- `vscode.ext/CHANGELOG.md`: `[Unreleased]` → `[X.Y.Z] - <дата>`, новый
  `[Unreleased]` не добавляется — его создаёт первый после релиза PR, который
  меняет расширение;
- при необходимости версии `@parser3-apus/*` в зависимостях `packages/server`.

В упаковку VSIX попадают `SKILL.md` из `skills/` как есть, включая dev-суффикс
`metadata.version` (например, `0.9.0-dev`). Релиз расширения не требует
предварительного релиза скиллов: пустой релиз скиллов ради чистой метки версии
не делается.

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

- `skills/CHANGELOG.md`: `[Unreleased]` → `[X.Y.Z] - <дата>`, новый
  `[Unreleased]` не добавляется — его создаёт первый после релиза PR, который
  меняет скилл;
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
