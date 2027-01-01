# Standalone upstream patches

Патчи из этой папки не входят в Apus-патч и предназначены для предложения в
`artlebedev/parser3`. Формат и правила подготовки описаны в
[`docs/agents/upstream-patch.md`](../docs/agents/upstream-patch.md).

## Активные патчи

| Патч | О чём патч | Описание | Redmine |
| --- | --- | --- | --- |
| [0003-string-boundary-methods.patch](./0003-string-boundary-methods.patch) | Проверка и удаление префикса и суффикса строки | [0003-string-boundary-methods.md](./0003-string-boundary-methods.md) | [0003-string-boundary-methods.textile](./0003-string-boundary-methods.textile) |
| [0005-buildall-hardening-lto.patch](./0005-buildall-hardening-lto.patch) | Сборка Parser3 с hardening-флагами и LTO в buildall | [0005-buildall-hardening-lto.md](./0005-buildall-hardening-lto.md) | [0005-buildall-hardening-lto.textile](./0005-buildall-hardening-lto.textile) |
| [0006-base64-signed-overflow.patch](./0006-base64-signed-overflow.patch) | Исправление переполнения signed int и выбора алфавита при декодировании base64 | [0006-base64-signed-overflow.md](./0006-base64-signed-overflow.md) | [0006-base64-signed-overflow.textile](./0006-base64-signed-overflow.textile) |
| [0007-name2lang-race.patch](./0007-name2lang-race.patch) | Гонка ленивой инициализации таблицы имён taint-языков при параллельных запросах | [0007-name2lang-race.md](./0007-name2lang-race.md) | [0007-name2lang-race.textile](./0007-name2lang-race.textile) |
| [0008-untaint-empty-cord.patch](./0008-untaint-empty-cord.patch) | Пустой результат экранирования в untaint превращался в невалидный CORD | [0008-untaint-empty-cord.md](./0008-untaint-empty-cord.md) | [0008-untaint-empty-cord.textile](./0008-untaint-empty-cord.textile) |
| [0009-change-case-utf8-bounds.patch](./0009-change-case-utf8-bounds.patch) | Выход за границы буфера в change_case_UTF8 на обрезанном UTF-8 | [0009-change-case-utf8-bounds.md](./0009-change-case-utf8-bounds.md) | [0009-change-case-utf8-bounds.textile](./0009-change-case-utf8-bounds.textile) |
| [0010-cord-chars-cache-bounds.patch](./0010-cord-chars-cache-bounds.patch) | Выход за границы кэша CORD_chars при длине 15 | [0010-cord-chars-cache-bounds.md](./0010-cord-chars-cache-bounds.md) | [0010-cord-chars-cache-bounds.textile](./0010-cord-chars-cache-bounds.textile) |
| [0011-unescape-nul.patch](./0011-unescape-nul.patch) | Сохранение NUL в unescape_chars, путях и untaint | [0011-unescape-nul.md](./0011-unescape-nul.md) | [0011-unescape-nul.textile](./0011-unescape-nul.textile) |
| [0012-transcode-nul.patch](./0012-transcode-nul.patch) | NUL в Charset::transcode и escape: длина, предрасчёт и границы буфера | [0012-transcode-nul.md](./0012-transcode-nul.md) | [0012-transcode-nul.textile](./0012-transcode-nul.textile) |
| [0013-skip-utf8-bounds.patch](./0013-skip-utf8-bounds.patch) | Границы skipUTF8Char и lengthUTF8 на обрезанном UTF-8 | [0013-skip-utf8-bounds.md](./0013-skip-utf8-bounds.md) | [0013-skip-utf8-bounds.textile](./0013-skip-utf8-bounds.textile) |
| [0014-escape-malformed-utf8.patch](./0014-escape-malformed-utf8.patch) | Расчёт размера escape и escape_JSON для malformed UTF-8 | [0014-escape-malformed-utf8.md](./0014-escape-malformed-utf8.md) | [0014-escape-malformed-utf8.textile](./0014-escape-malformed-utf8.textile) |
| [0015-cord-concatenation-protect.patch](./0015-cord-concatenation-protect.patch) | Плоские CORD-строки в CORD_concatenation_protect | [0015-cord-concatenation-protect.md](./0015-cord-concatenation-protect.md) | [0015-cord-concatenation-protect.textile](./0015-cord-concatenation-protect.textile) |
| [0016-cord-fill-limit.patch](./0016-cord-fill-limit.patch) | Нулевой лимит в CORD_fill_proc и CORD_batched_fill_proc | [0016-cord-fill-limit.md](./0016-cord-fill-limit.md) | [0016-cord-fill-limit.textile](./0016-cord-fill-limit.textile) |
| [0017-untaint-utf8.patch](./0017-untaint-utf8.patch) | Замена невалидного UTF-8 на U+FFFD в untaint JS/JSON | [0017-untaint-utf8.md](./0017-untaint-utf8.md) | [0017-untaint-utf8.textile](./0017-untaint-utf8.textile) |

## История

Здесь собраны созданные standalone-патчи и их судьба в upstream. Файлы
принятых или устаревших патчей удаляются из папки, а даты и ссылки на коммиты
остаются в истории.

| Патч | О чём | Создан | Судьба в upstream | Удалён |
| --- | --- | --- | --- | --- |
| `0001-sha2-strict-aliasing` | Строгий алиасинг в SHA-2: загрузка bit-count в `Transform` | 2026-12-10 ([#12](https://github.com/unhandled-exception/parser3-apus/issues/12), [PR #46](https://github.com/unhandled-exception/parser3-apus/pull/46)) | Отправлен в upstream. Upstream исправил bug #1243 иначе в коммите [`7db25fb8`](https://github.com/artlebedev/parser3/commit/7db25fb8b7b6e025edd946d36aa516b9e995eb10) (2026-12-10T21:46:00Z): записывает bit-count через `MEMCPY_BCOPY` в `Final`/`Last`, не меняя загрузку блоков в `Transform`. | 2026-12-12 ([#116](https://github.com/unhandled-exception/parser3-apus/issues/116)) |
| `0002-macos-response-timeout` | Тайм-аут ответа на macOS | 2026-12-18 ([#290](https://github.com/unhandled-exception/parser3-apus/issues/290)) | Отправлен в upstream (feature #1327). Upstream принял предложение 2026-12-18T16:22:56Z коммитом [`e21eb060e`](https://github.com/artlebedev/parser3/commit/e21eb060eab9f540a956a08390bf3f5e88cfca01) («adopted Sumo patch»), но после ревью реализовал иначе: интервал задаёт повторяющийся `dispatch_source_set_timer`, состояние выделяется через `PointerFreeGC`/`pa_free`, ручной перезапуск и `cancelled` удалены, очередь называется `parser3.timer`. | 2026-12-19 ([#359](https://github.com/unhandled-exception/parser3-apus/issues/359), [PR #360](https://github.com/unhandled-exception/parser3-apus/pull/360)) |
| `0004-new-delete-abort` | Сборка с `_GLIBCXX_ASSERTIONS` без ошибок линковки | 2026-12-27 ([#384](https://github.com/unhandled-exception/parser3-apus/issues/384), [PR #604](https://github.com/unhandled-exception/parser3-apus/pull/604)) | Отправлен в upstream. Upstream отклонил 2026-12-28: переопределение `new`/`delete` в `pa_memory.h` намеренно обнаруживает использование стандартных аллокаторов на этапе линковки, а `abort()` переносит ошибку на этап исполнения; чистый upstream (`1f79c9d94`) на GCC 12.2 с `-D_GLIBCXX_ASSERTIONS` собирается без патча. Проблема воспроизводится только в форке: `std::string` со стандартным аллокатором в `apus_crypto.C`, `apus_legacy.C` и `apus_string_bytes.h`; upstream предложил `String` Parser3, `std::basic_string` с `gc_allocator<char>` или изоляцию модуля. Позже upstream предложил определять `PA_CHECK_REGULAR_ALLOC_UNAVAILABLE` в `apus_crypto.C` и `apus_legacy.C`; форк отклонил и этот обход 2026-12-29 ([#662](https://github.com/unhandled-exception/parser3-apus/issues/662)): макрос отключил бы в этих единицах трансляции не только ловушки `new`/`delete`, но и `malloc`/`calloc`/`realloc`/`free`/`strdup`, а флаг `_GLIBCXX_ASSERTIONS` в сборку не включён. | 2026-12-28 ([#644](https://github.com/unhandled-exception/parser3-apus/issues/644)) |
