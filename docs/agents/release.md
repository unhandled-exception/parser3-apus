# Выпуск релиза Apus

Релизы Apus — source-only: annotated-тег, секция в `CHANGELOG.md` и страница
GitHub Release без assets. Правила и обоснование — ADR 0012. Merge, тег и
публикация Release выполняются **только по явной команде владельца**.

CHANGELOG и release notes ведутся на русском (как и пользовательская
документация проекта; см. раздел «Documentation language» в `AGENTS.md`).
Гибридный English/Russian README расширения `vscode.ext` — единственное
исключение для Marketplace-фасада.

## 1. Релизный PR

Ветка `feature/<iid>-release-<X.Y.Z>` от `apus-dev`, в ней только релизная
механика — никакой функциональности:

- `VERSION` = `X.Y.Z` (без `-dev`);
- `CHANGELOG.md`: `[Не выпущено]` → `[X.Y.Z] - <дата>`, сверху новый пустой
  `[Не выпущено]`; ссылки на сравнение — от предыдущего тега
  (`[X.Y.Z] = v<предыдущая>...vX.Y.Z`; для первого релиза —
  `parser3-base...vX.Y.Z`), `[Не выпущено] = vX.Y.Z...apus-dev`;
- `README.md`: статус, раздел «Релизы» с `--branch vX.Y.Z` и
  `git checkout vX.Y.Z`, версионирование;
- `docs/plan/parser3-apus.md`: строка тикета, порядок, блок «Релизы».

Проверки до merge: `./apus version` = `<base>-apus-X.Y.Z`, `./apus test`
зелёный (`unit/sh/t-release.sh` сверяет `VERSION`, CHANGELOG и README),
code-review (Standards + Spec) — LGTM, CI PR зелёный.

## 2. Тег

После merge релизного PR и зелёного CI на `apus-dev` (в старом клоне,
переименованном из `devel`, сначала выполните рецепт из README, раздел
«Ветки и PR»):

```sh
git switch apus-dev && git pull --ff-only
git tag -a vX.Y.Z -m "Apus X.Y.Z" <merge-commit>
git push origin vX.Y.Z
```

Merge и тег делаются в один день: в CHANGELOG дата — день тега. Если тег в
день merge невозможен, дата правится в релизном PR **до** merge; после merge
дата не меняется, тег не переставляется.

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
примеры, показывающие текущую версию `apus-dev` (`README.md`, `docker/README.md`);
релизные примеры с тегом (`--branch vX.Y.Z`, `git checkout vX.Y.Z`) не трогать.

## 5. Проверка тега

В чистом каталоге:

```sh
git clone --branch vX.Y.Z https://github.com/unhandled-exception/parser3-apus.git
cd parser3-apus && ./apus build && ./apus version
```

Ожидается `<base>-apus-X.Y.Z`; CHANGELOG в checkout содержит секцию `X.Y.Z`.
