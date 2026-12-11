# Выпуск релиза Apus

Релизы Apus — source-only: annotated-тег, секция в `CHANGELOG.md` и страница
GitHub Release без assets. Правила и обоснование — ADR 0012. Merge, тег и
публикация Release выполняются **только по явной команде владельца**.

## 1. Релизный PR

Ветка `feature/<iid>-release-<X.Y.Z>` от `devel`, в ней только релизная
механика — никакой функциональности:

- `VERSION` = `X.Y.Z` (без `-dev`);
- `CHANGELOG.md`: `[Не выпущено]` → `[X.Y.Z] - <дата>`, сверху новый пустой
  `[Не выпущено]`; ссылки на сравнение — от нового тега
  (`[X.Y.Z] = parser3-base...vX.Y.Z`, `[Не выпущено] = vX.Y.Z...devel`);
- `README.md`: статус, раздел «Релизы» с `--branch vX.Y.Z`, версионирование;
- `docs/plan/parser3-apus.md`: строка тикета, порядок, блок «Релизы».

Проверки до merge: `./apus version` = `<base>-apus-X.Y.Z`, `./apus test`
зелёный (`unit/sh/t-release.sh` сверяет `VERSION`, CHANGELOG и README),
code-review (Standards + Spec) — LGTM, CI PR зелёный.

## 2. Тег

После merge релизного PR и зелёного CI на `devel`:

```sh
git switch devel && git pull --ff-only
git tag -a vX.Y.Z -m "Apus X.Y.Z" <merge-commit>
git push origin vX.Y.Z
```

Дата в CHANGELOG — день тега. Если merge и тег разъехались по дате, дата
правится отдельным коммитом **до** тега: тег не переставляется.

## 3. GitHub Release

```sh
awk '/^## \[X\.Y\.Z\]/{f=1;next} /^## \[|^\[[^]]*\]: /{if(f)exit} f' \
	CHANGELOG.md > /tmp/notes.md
gh release create vX.Y.Z --title "Apus X.Y.Z" --notes-file /tmp/notes.md --verify-tag
```

В тело добавить блок «sources only»: `git clone --branch vX.Y.Z`, `./apus
build`, `./apus version`. Assets не прикладывать, флаг pre-release не ставить.

## 4. Bump после релиза

Отдельный PR на `devel`: `VERSION` = следующая `-dev`-версия по SemVer
(`0.1.0` → `0.2.0-dev`; патч-релиз — `0.1.1-dev`). Без этого `apus version`
на `devel` совпадает с выпущенным тегом.

## 5. Проверка тега

В чистом каталоге:

```sh
git clone --branch vX.Y.Z https://github.com/unhandled-exception/parser3-apus.git
cd parser3-apus && ./apus build && ./apus version
```

Ожидается `<base>-apus-X.Y.Z`; CHANGELOG в checkout содержит секцию `X.Y.Z`.
