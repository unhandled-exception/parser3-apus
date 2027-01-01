# parser3-apus — требования к разработке

## Область v1

Нативный класс `apus/crypto` в fork Apus (Parser3):

- `^apus/crypto:aes-encrypt` / `^apus/crypto:aes-decrypt` — AES-128/192/256, режимы `gcm` и `cbc`;
- `^apus/crypto:aes-genkey[bits]` — base64url-секрет для кода/конфига;
- конверт P3C — внутренний формат для at-rest шифрования (БД, диск, Parser3↔Parser3), без JSON-обвязки;
- криптография — вендорный OpenSSL 3.5 (ADR 0021); Argon2id через `EVP_KDF` `ARGON2ID` (ADR 0004);
- ГОСТ (`gostEncrypt`/`gostDecrypt`, Кузнечик-MGM: Кузнечик — ГОСТ Р 34.12-2015, RFC 7801; MGM — Р 1323565.1.026-2019, RFC 9058) и `digest`/Стрибог (ГОСТ Р 34.11-2012, RFC 6986) — T8c (#520) и T8d (#521); отдельного `apus/gost` нет.
- Пароли: `genpassword` — v1.1 (T20, сделано); `argon2id-crypt` (T19, #19) — сделано, с T8e (#523) — OpenSSL `EVP_KDF` `ARGON2ID`. Код и документация живут в `parser3/`, состав патч-серии для upstream решается в T7.

## Дизайн v1

```parser3
# default 256 бит
^apus/crypto:aes-genkey[]
# 22/32/43 символа base64url
^apus/crypto:aes-genkey(128|192|256)

^apus/crypto:aes-encrypt[data;secret;
  $.mode[gcm|cbc]
  $.bits(128|192|256)
  $.format[base64url|base64]
  $.charset[...]
]

^apus/crypto:aes-decrypt[data;secret;
  $.format[base64url|base64]
]
```

- `secret` — текстовая строка, обычно из `aes-genkey`; перед HKDF нормализуется из `source` в UTF-8. Пустой `secret` — ошибка.
- HKDF-SHA256: IKM = `secret` (UTF-8), HKDF salt = IV/nonce, info:
  `P3C-AES-GCM-<bits>-v1`, `P3C-AES-CBC-ENC-<bits>-v1`, `P3C-AES-CBC-MAC-<bits>-v1`.
  `<bits>` в info не даёт 128- и 256-битным ключам быть префиксами одного HKDF-выхода.
- Конверт: `magic "P3C" | version | algo | kdf | keybits | dtype | charsetlen | charset | ivlen | iv | taglen | tag | body`, затем base64.
  - `version = 1`; `algo`: 1 GCM, 2 CBC, 3 Кузнечик-MGM; `kdf`: 1 HKDF-SHA256; `keybits`: 2 байта big-endian (128/192/256 для AES, 256 для Кузнечика-MGM).
  - `dtype`: 1 `String`, 2 `VFile-text`, 3 `VFile-binary`.
  - `charsetlen`: 1 байт; 0 = UTF-8 для текста, для binary всегда 0; >0 — каноническое `Charset::NAME()`, максимум 63 байта.
  - Явный `$.charset[utf-8]` канонизируется в 0.
  - `header` = `magic..taglen` включительно; GCM и Кузнечик-MGM AAD = `header`; CBC HMAC = `header | ciphertext`.
- `dtype` хранит тип входных данных `aes-encrypt`: `String`, `VFile-text` или `VFile-binary`; `aes-decrypt` возвращает тот же тип.
- Кодировки: `$.charset` только у `aes-encrypt`; encrypt `source`→T (default UTF-8), decrypt T→`source`. `String`/`VFile-text` транскодируются, `VFile-binary` — нет. `$.charset` + binary → ошибка; неизвестная кодировка → исключение. Непереводимые символы кодируются нативно, как в `Charset::transcode`: `&#N;` для BMP и `%XX` на каждый байт UTF-8 вне BMP; адаптер их не нормализует.
- GCM: nonce 12, tag 16.
- CBC: IV 16, PKCS#7, HMAC-SHA256 (32), encrypt-then-MAC; HMAC проверяется до decrypt/padding.
- Taint: `aes-encrypt` возвращает токен (base64url или base64) как `String::L_TAINTED`; `aes-decrypt` возвращает `String` с `L_TAINTED` или `VFile` с `set_binary(true, ...)` / `set(true, ...)`, как `^string:base64`.
- IV/nonce всегда генерируется OpenSSL `RAND_bytes()`; параметра `$.iv` нет, decrypt берёт IV из конверта.
- `aes-genkey[]` → 256 бит; `(128|192|256)` → 22/32/43 символа base64url `[A-Za-z0-9_-]`. Генерируются `bits/8` случайных байт и кодируются без padding; результат — clean-строка.
- Base64: по умолчанию `base64url` без padding (алфавит `-_`), `$.format[base64]` — стандартный алфавит `+/` с padding; на чтении принимаются оба алфавита, padding и whitespace.
- Ошибки — исключения Parser3. Ядро `pa_apus_crypto` кидает `pa_apus_crypto::Error` (`Error::Code`/`enum class` + сообщение), адаптер переводит в `Exception`. Неверный secret/tamper → `P3C authentication failed: wrong secret or tampered envelope`; структурные ошибки — конкретные.
- Публичной функции `validate` нет: строгий `parse_envelope()` вызывается внутри `aes-decrypt`; невалидный конверт → исключение.
- Размер: v1 in-memory; своего лимита нет, полагаемся на `$LIMITS`/веб-сервер; ограничение документируется.

## Пароли: genpassword (T20, v1.1) и argon2id-crypt (T19, v1.1)

`genpassword` — v1.1 и уже сделан; `argon2id-crypt` (T19, #19) — реализован;
с T8e (#523) используется OpenSSL `EVP_KDF` `ARGON2ID` с `threads=1` и `lanes=p`, дизайн ниже описывает поведение. Код и
документация живут в `parser3/`, состав патч-серии решается в T7.

### `^apus/crypto:argon2id-crypt`

```parser3
^apus/crypto:argon2id-crypt[text]
^apus/crypto:argon2id-crypt[text;$argon2id$]
^apus/crypto:argon2id-crypt[text;$argon2id$v=19$m=...,t=...,p=...$]
^apus/crypto:argon2id-crypt[text;$argon2id$v=19$m=...,t=...,p=...$<salt>]
^apus/crypto:argon2id-crypt[text;<полная хеш-строка с $salt$hash>]
```

- Неполная хеш-строка задаёт параметры и/или password salt; полная — валидация (пересчёт и возврат строки). Другие алгоритмы и `v != 19` — ошибка.
- PHC-аргумент триммится; пароль не триммится. Пароль нормализуется `source`→UTF-8; пустой — ошибка.
- Дефолт: `m=65536 KiB` (64 MiB), `t=3`, `p=4`, hash 32, password salt 16, `v=19`.
- `m` 16 MiB..2 GiB и при генерации, и при валидации (оба профиля RFC 9106, дефолт — SECOND RECOMMENDED); `t` 1..10; `p` 1..8; password salt 8..64; hash при валидации 16..64.
- OpenSSL `EVP_KDF` `ARGON2ID` (T8e, #523), `threads=1`, `lanes=p`; выход clean, сравнение делает caller.
- T19: измерен размер (linux/amd64 +102560 Б); baseline переснят после merge, `SIZE_DELTA_LIMIT` снова 102400.

### `^apus/crypto:genpassword`

```parser3
# default 20
^apus/crypto:genpassword[]
# 8..256
^apus/crypto:genpassword(len)
```

- Алфавит `A-Z a-z 0-9` + `!@#$%^*()-_=+[]{}:;,.?`; минимум по одному символу каждого класса; первый символ — буква; CSPRNG; результат clean.

## Reference implementations (T21)

До T2 — независимые реализации AES-пути на Python и Go. Цель: проверить реализуемость формата и получить независимые фикстуры.

- `ref/SPEC.md` — байтовый контракт P3C, HKDF, base64, charset, dtype.
- `ref/python/` — `argparse` + `cryptography`, pinned `requirements.txt`, venv внутри Docker.
- `ref/go/` — Go 1.27.5, `flag`, `go.mod`/`go.sum`, `go mod vendor`.
- В v1 только `aes-encrypt`/`aes-decrypt`; Argon2id и `genpassword` добавлены в v1.1 (T19/T20).
- Детерминированные фикстуры через `--iv`; positives и negatives (header/tag/длины/base64). T21 проверяет Python↔Go, interop с Parser — в T17, после появления `^apus/crypto`.
- Языковые unit-тесты: Go `go test ./...`, Python `python -m unittest`; отдельный CI job `reference`.
- `docker/ref.Dockerfile` (multi-stage Go 1.27.5 + Python 3.15 slim) и `docker/run-ref.sh`; основной образ Parser не меняется.
- Если спецификация неоднозначна — правим `docs/plan`/`ref/SPEC.md` до T2, а не подгоняем реализации.

## Стандарт и стиль кода

- Целевой стандарт — **C++17** для всего дерева Parser3 и Apus. Явные флаги `c++17` заданы в `unit/Makefile`, `tools/lint-apus.sh`, `unit/build-msvc.cmd` (`/std:c++17`) и harness-сборке (`apus`/Docker); апстримные `configure`/`Makefile` не правим.
- Использовать идиоматичный C++17: `nullptr`, `noexcept`, `constexpr`, range-for, `std::array`/`std::string_view`/`std::optional` там, где безопасно; `using` вместо `typedef`; `#define` в fork-owned production-коде только для include guards/условной компиляции и обязательного `IDENT_...`; тестовый фреймворк `unit/test.h` сохраняет свои CHECK-макросы; апстримные макросы (`ALTER_EXCEPTION_COMMENT`, `override`) не меняем. Анонимный `enum` как мешок констант не используем: `inline constexpr` для размеров/лимитов и `enum class` (`AlgoId`, `Dtype`, `Error::Code`) для закрытых наборов; поля `Input`/`Opened` и ошибки ядра типизируются этими enum вместо сырых `int`. Архитектуру/GC Parser3 и поведение не меняем. Макрос `override` из `pa_memory.h` не правим: в fork-owned `.C` после include апстрим-заголовков локальный `#undef override` и реальное ключевое слово там, где безопасно.
- Отступы — табы; стиль и длина строк — как в соседних `src/classes/*.C`.
- Имена: `MApusCrypto` для Methoded-класса, `V...` для value-классов, поля с префиксом `f`, статические обработчики `_name`.
- Шапка файла: `/** @file ... Copyright ... Authors ... */`, `#define IDENT_...`, `volatile const char * IDENT_...`.
- Секции: `// includes`, `// defines`, `// class`, `// global variable`, `// methods`, `// constructor`.
- Регистрация: `DECLARE_CLASS_VAR(apus_crypto, new MApusCrypto);`, `ADD_CLASS_VAR(apus_crypto)` в `classes.C`, `add_native_method(...)`.
- Ошибки — `throw Exception(...)` в адаптере; ядро `pa_apus_crypto` кидает `pa_apus_crypto::Error`. Память — GC Parser3; временные буферы секретов затираются best-effort (`ScopedWipe`/`ScopedWipeBytes`, ADR 0013).
- Разбор аргументов метода (`MethodParams`) — по месту у вызова, как в соседних `src/classes/*.C`; в отдельный хелпер выносятся только доменные конверсии (`get_data`, `get_dtype`) и общие шаги. Чистые правила адаптера (ключи опций, `mode`/`format`, `bits`/`length`, charset+binary, NUL) — в `apus_crypto_policy.h` с юнитами; Parser-коэрции и `Request` остаются в адаптере.
- Константы протокола и общих лимитов (размеры ключей, IV, тегов, границы длин) — `inline constexpr` с единицами в именах и группировкой по сущности в `pa_apus_crypto.h`; дефолты адаптера — `constexpr`/`inline constexpr`. Магические числа в новом коде не оставляем.
- Публичный класс — `apus/<class>`. Все комментарии ошибок, которые класс выдаёт (включая переведённые ошибки ядра), начинаются с `apus/<class>: `; сырые `Error.message` ядра префикса не содержат — его добавляет адаптер.
- Тип и source исключения не меняем. Ошибки Parser3 (`number.format`, `unknown charset`, `base64.format`) сохраняют тип и текст; `base64.format` остаётся `base64.format` с позицией и дополняется контекстом (`ALTER_EXCEPTION_COMMENT`), а не переписывается.
- Arity-ошибки framework (`native method of '<class>' accepts ...`, `Source: <method>`) не оборачиваем и не дублируем ручными проверками `params.count() < min`: границы задаёт `add_native_method`.
- Тексты подробные: где есть значение и ожидаемый диапазон, указываем их. Общую константу `CALLED_WITH_INVALID_OPTION` в своём классе заменяем локальной prefixed-версией.
- Политика распространяется на все будущие `apus/<class>`; короткая версия — в `AGENTS.md`, решение — в ADR 0008.
- Линтеры — только по файлам, перечисленным в `tools/lint-apus.sh` (ядро, unit), плюс адаптер в Docker с `LINT_APUS=1`; апстрим не анализируем.
- Зависимости — перед добавлением или обновлением проверять актуальные стабильные версии (GitHub Actions, Go, Python/PyPI, Docker-образы) и брать самую свежую; версии фиксировать в репозитории.

## Хранение метаданных и upstream-патч

- После T15 upstream-код живёт в `parser3/`; в корне — `README.md`, `AGENTS.md`, `GLOSSARY.md`, `VERSION`, `CHANGELOG.md`, `LICENSE.md`, `apus`, `lib_src/`, `docs/`, `docker/`, `unit/`, `tools/`, `ref/`, `upstream-patches/`, `.github/`. Каталоги `lib/`, `build/`, `bin/` — локальные артефакты сборки (gitignore).
- `parser3/` содержит файлы, попадающие в патч для `artlebedev/parser3`; исключение — fork-only мост `apus/legacy` (ADR 0011), он в патч не входит.
- `docs/agents/upstream-patch.md` — правило «всё вне `parser3/` исключается»; экспорт Apus-патча: `git format-patch --relative=parser3 parser3-base..upstream-proposal`.
- `upstream-patches/` — самостоятельные патчи для `artlebedev/parser3`, не входящие в Apus-патч. Каждый активный патч лежит отдельным файлом `NNNN-<slug>.patch` с путями относительно корня Parser3; рядом лежат два синхронных описания (проблема, изменения, что не меняется, тесты, проверка, применение): `NNNN-<slug>.md` для репозитория и `NNNN-<slug>.textile` для Redmine. `upstream-patches/README.md` содержит активный указатель со ссылками на патч и оба описания и историю выведенных из оборота патчей с датами создания, судьбой в upstream (ссылка на коммит, дата и отличия принятой реализации) и датой удаления. Добавление, вывод из оборота или удаление патча идёт через feature-PR, который в том же PR обновляет оба описания, указатель/историю и `docs/plan/parser3-apus.md`; формат и проверка — в `docs/agents/upstream-patch.md`.
- Тикеты и спеки — GitHub Issues; обсуждение — в PR.
- Пользовательская документация: справочник `docs/apus_operators.txt` и `docs/apus_operators.ru.txt` в формате `operators` живёт вне `parser3/` и в патч не входит; `parser3/operators.txt` и `parser3/operators.ru.txt` остаются файлами upstream; `docs/crypto.md` пока в корне и в патч не входит, перенос в `parser3/docs/` — когда будет готово к апстриму.
- `unit/` (C++ unit-тесты), `tools/` (генератор/интеграция фикстур) и `ref/` (Python/Go reference implementations) в патч не входят.
- Docker/CI (`.github/`, `docker/`) — в патч не входят.
- `master` остаётся pristine upstream; на коммите переезда в `devel` стоит тег `parser3-base`; `upstream-proposal` строится от него.
- Синхронизация upstream: `git fetch upstream && git -c merge.directoryRenames=true merge upstream/master` в `devel`. Новые и изменённые upstream-файлы попадают в `parser3/`; rename/delete и коллизии дают явные конфликты. Скрипт — `tools/sync-upstream.sh` (T18).
- Golden-тесты Apus: `parser3/tests/apus-NNN-<класс>-<описание>.html`, результаты `results/apus-*.processed`; нумерация с `001`, номера только возрастают. Номер выдаётся **в момент реализации** — следующий свободный; в тикетах заранее не резервируется. Upstream-тесты `???.html` не трогаем.

## Авторство

- В шапках новых файлов Apus: `Copyright (c) 2026 Oleg Volchkov (https://unhandled-exception.ru)` и `Authors: Oleg Volchkov <oleg@volchkov.net>` — без завершающей `;`.
- В изменённых upstream-файлах исходные copyright/authors сохраняются.
- Корневой `AUTHORS` **не трогаем**.

## Ветки и слияния

- Основная площадка — GitHub, приватный репозиторий `unhandled-exception/parser3-apus`; `origin` = GitHub.
- `upstream` — `artlebedev/parser3`.
- `master` — точная копия upstream `artlebedev/parser3` (ветка `master`). Прямые коммиты запрещены.
- `devel` — интеграционная ветка. Прямые коммиты запрещены.
- **Каждый тикет выполняется строго в отдельной ветке `feature/<iid>-<slug>`, созданной от актуальной `devel`.**
- Работа ведётся только в feature-ветке. Попадание в `devel` — только через pull request.
- `upstream-proposal` — отдельная ветка от тега `parser3-base`, только для финального патча; в неё cherry-pick'аются исключительно crypto-коммиты.

## Коммиты

- Заголовок каждого коммита заканчивается ссылкой на тикет в скобках: `(#<number>)`, например `infra: ... (#15)`. Голый `#15` в теле сообщения правило не выполняет.
- Правило действует для всех коммитов feature-ветки.
- Merge-коммиты создаются GitHub; существующие коммиты T1 не переписываем.

## Pull request (PR)

- **Обязательное правило: каждый PR проходит `code-review` (Standards + Spec) относительно `devel`; merge без LGTM запрещён. После каждой правки — повторный review.**
- Шаблон PR `.github/PULL_REQUEST_TEMPLATE.md` содержит обязательный чеклист: локальная сборка, CI, `code-review`, acceptance criteria.
- **На каждый тикет обязателен PR `feature/<iid>-<slug>` → `devel`.**
- В описании PR: ссылка на issue, краткое «что сделано», «как проверено», замер размера бинарника (если применимо).
- Merge разрешён только когда:
  1. CI зелёный (GitHub Actions `linux/amd64`; Windows — в T11; локально Docker linux/arm64);
  2. пройден code-review без блокирующих замечаний;
  3. выполнены acceptance criteria из issue.
- Без squash: сохраняем атомарные коммиты для будущего upstream-патча.
- Удаление feature-ветки после merge — по желанию, но не до закрытия PR.

## Code review

- **На каждый PR запускается skill `code-review` относительно `devel`** (diff от merge-base).
- Проверяются обе оси:
  - **Standards** — стиль, соглашения и паттерны репозитория Parser3;
  - **Spec** — соответствие issue: что просили и что сделано.
- Блокирующие замечания исправляются в той же feature-ветке; затем повторный review до LGTM.
- Итог review фиксируется комментарием в PR (кратко: что проверено, что исправлено, LGTM).

## Документация и примеры

- Документация обязана содержать примеры для класса, каждого метода и каждого параметра.
- **Каждый пример должен быть рабочим и проверяться прогоном через `parser3`** в Docker с проверкой ожидаемого вывода.
- Примеры хранятся в исполняемом виде в `parser3/tests` и являются источником истины; в документации не допускаются «непроверенные» сниппеты.
- CI запускает примеры вместе с тестами (отдельный target или общий `make tests`); падение примера — красный CI.
- Если пример демонстрирует случайные данные (IV, `aes-genkey`), проверяется структура/длина/round-trip, а не конкретное значение.

## Production build profile (T22, T36)

- Parser3 собирается `./apus build --strip --lto --with-amqp --with-redis` из корня; это **production profile**. Встроенного профиля нет: без флагов сборка обычная (без strip/AMQP/Redis/mail), а CI задаёт набор явно через `env: APUS_BUILD_OPTIONS` в workflow. Ключи `buildall` сохраняют семантику, `--with-apache` и `--direct-download` не поддерживаются (T36).
- `APUS_BUILD_OPTIONS` подставляется в начало командной строки и является единственным неявным источником флагов, который надо задать явно; без него и без аргументов сборка обычная. Аргументы после него переопределяют.
- Источники библиотек вендорятся в `lib_src/` и проверяются по `lib_src/SHA256SUMS`; сеть при сборке не нужна. Библиотеки собираются в `lib/<name>/`, Parser3 — в копии `build/parser3/`, установка — в `bin/`.
- `docker/Dockerfile` добавляет `cmake` для `rabbitmq-c`; SSL для AMQP/Redis не включается.
- Локальные зеркала опциональны: `BASE_IMAGE` (Docker Hub) и `APT_MIRROR` (apt); дефолты официальные, CI их не меняет.
- Fork-версия: `VERSION` + `CHANGELOG.md`, база — `parser3/configure.ac`, без `git describe`. Нативно `PARSER_VERSION_FORK=1` по умолчанию (`-apus-$(cat VERSION)`), в Docker/CI — `0` (upstream-версия); патч `configure`/`configure.ac` только в одноразовой копии.
- Системный OpenSSL ≥ 3.0 обязателен (ADR 0015): **production profile** (`--strip --lto --with-amqp --with-redis`) включает LTO только для C++-кода Parser3 и crypto-флага не требует; старые `--with-system-openssl`/`--with-openssl` удалены и отвергаются. CI — один прогон `linux-amd64`, baseline — один набор `docker/baseline*.txt`.
- Baseline и known-failures пересчитываются для production profile; size gate остаётся ≤100 KiB от stripped-baseline и проверяет совпадение `build:` с каноническими флагами `apus build --print-config`; baseline один набор (`docker/baseline.txt` для arm64, `docker/baseline-x86_64.txt` для amd64).
- Локально и в CI используется один и тот же профиль и один и тот же скрипт.

## Upstream sync (T18)

- `tools/sync-upstream.sh` делает fetch + `merge.directoryRenames=true`, оставляет merge незакоммиченным; push/commit вручную.
- Синхронизация идёт merge-коммитом в `feature/<iid>-sync-upstream` + PR; squash и rebase запрещены — они теряют upstream-ancestry, и следующая синхронизация даёт конфликты во всём дереве.
- В теле merge-коммита — блок `Upstream:`: `base..tip`, число коммитов, даты, `git describe` и ссылка на tip. Блок печатает `tools/sync-upstream.sh`; ссылка, дата и `describe` дублируются в `CHANGELOG` (`[Не выпущено]`).
- Локальные правки upstream-файлов при синхронизации сводятся к нулю: если upstream исправил то же место, fork-версия отбрасывается (пример — `pa_sha2`, T12).
- `parser3/ChangeLog` и `parser3/operators.txt`/`.ru` остаются файлами upstream: история форка ведётся в корневом `CHANGELOG.md`, справочник классов форка — в `docs/apus_operators.txt` и `docs/apus_operators.ru.txt`.
- Golden-тесты Apus — `parser3/tests/apus-NNN-<класс>-<описание>.html`, результаты `results/apus-*.processed`; номера с `001`, только возрастают. Имена не должны заканчиваться на `-curl`/`-sql`, чтобы не попасть в другие targets.
- `parser3/tests/Makefile` включает `apus-*.html`; `docker/check-tests.sh` проверяет оба glob.

## CI и проверки

- Docker `debian:bookworm-slim`, платформа `linux/arm64` — основной локальный стенд; `docker/build.sh` по умолчанию использует `--platform linux/arm64`, переопределяется через `PLATFORM`.
- Основной цикл: сначала всё проверяем локально на `linux/arm64`; GitHub — только после локальной зелёной сборки.
- GitHub Actions: `unit-linux` (gcc + clang, без Docker), `harness-sh`, `linux-amd64` (OpenSSL-only, production profile), Windows unit (`windows-msvc`/`windows-msys2`, T11, OpenSSL обязателен) и отдельный `windows-full` (T28: полная сборка и `run_tests.cmd`; триггеры: тег `v*`, `workflow_dispatch` и Windows-специфичные изменения). QEMU/arm64 в CI не используем.
- GitHub Actions workflow — `.github/workflows/ci.yml` и `.github/workflows/windows-full.yml`; в `upstream-proposal` не включается.
- Reference implementations (T21): отдельный `docker/ref.Dockerfile` + `docker/run-ref.sh`, Parser-образ не меняется; CI job собирает и гоняет Python/Go/interop на linux/amd64.
- Windows-сборка: основной путь — MSYS2/MinGW (`tools/windows/build.sh` и `adapt-mingw.sh`, зависимости из pacman, Boehm GC и rabbitmq-c из `lib_src/`, `parser3/tests/run_tests.cmd`); legacy VS2008 `.vcproj`/`parser3.sln` в объём T28 не входят.
- Сборка: `./apus build` из корня — bundled `gc`, `pcre2`, `libxml2`, `libxslt`, `rabbitmq-c`, `hiredis` из `lib_src/` (T36); системный OpenSSL ≥ 3.0 обязателен (ADR 0015), остальные системные dev-пакеты не используются.
- Тесты запускаются установленным `./bin/parser3` (в контейнере — `/work/bin/parser3`).
- Копия исходников в контейнер распаковывается с `--no-same-owner`: Parser3 safe mode не читает конфиг, принадлежащий чужому пользователю (на GitHub runner исходники uid 1001, контейнер — root).
- Тесты: `./apus test [unit|sh|golden|ref|lint|sanitize|all]`, default `unit sh` (без Docker). `golden` собирает `bin/parser3`, если его нет, затем запускает `make -C parser3/tests -s -k tests PARSER_EXECUTABLE="$PWD/bin/parser3"` и `docker/check-tests.sh` (строгая проверка; upstream-`make tests` игнорирует diff-ошибки). `all` = `unit sh golden ref lint sanitize`; `ref` требует Docker. `check-tests.sh` проверяет `results/???.processed` и `results/apus-*.processed`; `*-curl`/`*-sql` не трогает. Тест, неприменимый на платформе, печатает `SKIP` и завершается кодом 77.
- Уровни тестов:
  - **Core unit** в корневом `unit/`: `pa_apus_crypto` (OpenSSL), P3C/HKDF/KAT; собираются напрямую, без полной сборки Parser; `unit/test.h` — мини-фреймворк C++17 без внешних зависимостей; `unit/config/pa_config_auto.h` — тестовый POSIX-конфиг для юнитов, которым нужен `pa_config_includes.h` (MSVC использует `pa_config_fixed.h`).
  - **Adapter policy unit** (T41): чистая логика адаптера, вынесенная из `apus_crypto.C`.
  - **Harness sh** (T40): `unit/sh/`, POSIX sh.
  - **Golden** в `parser3/tests`: публичный `^apus/crypto`, known-envelope fixtures (независимая генерация), round-trip, уникальность конвертов, tamper, кодировки, `aes-genkey`.
  - **Reference**: Python/Go в отдельном CI job.
- Coverage — не CI-гейт; `make -C unit coverage` или `./apus test coverage [unit|adapter|all]`, отчёты в `unit/build-coverage/` (и `build/parser3/src/classes` для адаптера); цифры зависят от компилятора/платформы.
- Решение по уровням и `apus test` — ADR `0009-apus-test-tiers.md`.
- Тесты на битые конверты: обрезанный, неверный `magic`/`version`, неизвестный `algo`/`kdf`, некорректные `keybits`/`dtype`/`charsetlen`/`charset`/`ivlen`/`taglen`, binary+charset, гигантские длины, мусорный base64, лишние байты.
- Контроль размера: дельта к baseline ≤100 KiB, проверяется `docker/check-size.sh` (порог `SIZE_DELTA_LIMIT`); baseline в `docker/baseline-x86_64.txt`/`docker/baseline.txt`; замер `size`/`ls -l` до и после, цифры в PR.
- Baseline upstream в Docker: 10 известных падений для `aarch64` (`docker/known-failures-aarch64.txt`) и 6 для нативного `x86_64` (`docker/known-failures-x86_64.txt`); CI падает только на новых. `docker/known-failures-emulated.txt` добавляет падения только локального amd64 под qemu/Rosetta (сеть Docker Desktop, crash `448`).
- `pa_sha2` strict aliasing (T12) исправлен в upstream-коммите `7db25fb8` (bug #1243): fork-фикс и golden `apus-005-sha256` удалены при синхронизации T54; SHA-2 покрыт upstream-тестом `141` и юнитами `test_sha2*`.

## Definition of Done

- Код соответствует согласованному дизайну (P3C, HKDF, OpenSSL RAND).
- Добавлены unit- и golden-тесты, включая негативные сценарии.
- Обновлена root-документация: `docs/crypto.md` (если тикет затрагивает публичное поведение); `docs/apus_operators.txt` и `docs/apus_operators.ru.txt` — в тикете, добавляющем публичный метод или класс; `parser3/operators.*` не правится форком.
- Все примеры из документации прогнаны через `parser3` и проверены по ожидаемому выводу.
- CI зелёный, code-review пройден, PR/MR смержен в `devel`.
- Issue закрыт после merge.

## Тикеты

| № | Ветка | Содержание |
|---|---|---|
| T1 | `feature/<iid>-infra` | GitHub `parser3-apus`, `master`/`devel`, Docker arm64 + `./buildall`, `docker/check-tests.sh`, `docker/check-size.sh`, `docker/baseline.sh` + `baseline.txt`, GitHub Actions `linux/amd64`, обновить `docs/agents/issue-tracker.md` на GitHub |
| T2 | `feature/<iid>-crypto-core` | вендоринг `cifra`, `pa_apus_crypto` (P3C + HKDF + `pa_apus_crypto::Error`), `random_secure`, регистрация класса, `unit/`, P3C с `charsetlen/charset`, без пользовательского AAD |
| T3 | `feature/<iid>-aes-gcm` | GCM encrypt/decrypt + `$.charset` + unit KAT + golden known-envelope/round-trip/tamper + taint + доки |
| T4 | `feature/<iid>-aes-cbc` | CBC + HMAC EtM + `$.charset` + unit KAT/tamper/padding + golden + taint + доки |
| T5 | `feature/<iid>-aes-genkey` | `aes-genkey[]`/`aes-genkey(bits)` base64url + unit/golden длины/алфавит/default + round-trip + доки |
| T6 | `feature/<iid>-docs` | root-документация Apus: README, `docs/crypto.md`, совместимость, примеры; upstream `operators.*` не входит |
| T26 | `feature/<iid>-upstream-docs` | `parser3/operators.txt`/`.ru`, `parser3/ChangeLog` для `apus/crypto`; входит в upstream-патч (отменено в T79: записи форка из `ChangeLog` и блок `apus/crypto` из `operators.*` удалены, справочник перенесён в `docs/apus_operators.*`) |
| T27 | `feature/<iid>-ref-apus` | Python `apus.Crypto`, Go `apus` package, NIST/HKDF KAT, русский `ref/README.md` |
| T28 | `feature/45-windows-full-build` | полная сборка Parser3 под Windows в MSYS2/MinGW: `tools/windows/build.sh`, `adapt-mingw.sh` (адаптация сборочной копии, upstream-исходники не тронуты — ADR 0019), `run_tests.cmd`, workflow `windows-full` с триггерами: тег `v*`, `workflow_dispatch`, Windows-пути и макросы; известные Windows-отличия (#45) |
| T29 | `feature/<iid>-crypto-constants` | именованные константы AES/IV/ключа/пароля, `is_aes_bits`/`is_password_length`, пустые строки в `apus_crypto.C` |
| T30 | `feature/<iid>-lint` | `tools/lint-apus.sh`, cppcheck + clang-tidy + ASan/UBSan, job `lint`; апстрим и `cifra` не линтуются |
| T7 | `feature/<iid>-upstream` | `upstream-proposal` от `parser3-base`, патч-серия `--relative=parser3`; проверить исключения из `docs/agents/upstream-patch.md`; **on hold** — по особому распоряжению (T11 закрыт) |
| T8 | — | зонтик: ГОСТ в `apus/crypto` и вендоринг OpenSSL; T8a–T8e закрыты, API закреплён в #551 (done) |
| T8a | — | `apus/crypto`: токен из файла в decrypt-методах (`aesDecrypt` и `gostDecrypt` принимают строку или `VFile`, общий `get_token`); done (#363) |
| T8b | — | вендоринг OpenSSL 3.5.10 + `gost-engine` v3.0.5, `bin/lib` (Unix) / DLL рядом с `.exe` (Windows), отказ от системного OpenSSL, стандартные имена библиотек, токены версий `openssl/<ver>` и `gost-engine/<ver>`, ADR 0021 и CVE-политика; полный ABI `libcrypto` вместо компактного набора (#671); done (#519) |
| T8c | — | ГОСТ Кузнечик-MGM в `apus/crypto`: `gostEncrypt`/`gostDecrypt`, P3C `algo=3`, `tokenInfo.decryptMethod=gostDecrypt`, ленивый провайдер и ошибки OpenSSL; done (#520) |
| T8d | — | `apus/crypto:digest`: паритет с `math:digest` (`md5`/`sha1`/`sha256`/`sha512`) + `streebog-256`/`streebog-512`, HMAC поверх `EVP_MD`, golden-сравнение с `math:digest`; done (#521) |
| T8e | — | `apus/crypto`: Argon2id на OpenSSL `EVP_KDF` `ARGON2ID`, удаление вендорного `parser3/src/lib/argon2`, `threads=1` на первом шаге, контракт PHC/лимитов/ошибок без изменений; done (#523) |
| T9 | backlog | JWS HS256 / JWT sign+verify, отдельный класс `apus/jwt` |
| T10 | backlog | JWE `dir` + `A256GCM`, отдельный класс `apus/jwt` |
| T11 | `feature/<iid>-windows-ci` | Windows CI для crypto core: MSVC + MSYS2, MSVC-патчи `cifra` |
| T12 | — | `pa_sha2`: strict aliasing (bug #1243) исправлен в upstream `7db25fb8`; локальный фикс и golden сняты при синхронизации T54 |
| T14 | local/backlog | проверить нативную сборку Parser3/crypto на macOS arm64 (`cd parser3 && ./buildall`, `make tests`) |
| T15 | `feature/<iid>-restructure` | перенос upstream-кода в `parser3/`, тег `parser3-base`, README, обвязка |
| T16 | `feature/<iid>-domain-docs` | `GLOSSARY.md`, ADR на P3C charset, отказ от AAD, secret/HKDF и Argon2id defaults, синхронизация плана |
| T17 | `feature/<iid>-test-fixtures` | генератор и интеграция векторов T21 в `unit/vectors`; golden `apus-*` — в T3/T4/T5 |
| T18 | `feature/<iid>-sync-upstream` | `tools/sync-upstream.sh`, синхронизация через `merge.directoryRenames`, namespace `apus/` в тестах |
| T19 | `feature/<iid>-argon2id` | vendored Argon2id, `argon2id-crypt` (хеш-строка/валидация), unit RFC 9106 + golden, docs, size-gate |
| T20 | `feature/<iid>-genpassword` | `genpassword[]`/`genpassword(len)`, unit/golden, docs |
| T21 | `feature/<iid>-reference-impl` | Python+Go reference implementations AES-пути, `ref/SPEC.md`, Docker, Python↔Go interop и фикстуры для T17 |
| T22 | `feature/<iid>-prod-profile` | production profile `--strip --lto --with-amqp --with-redis`, `APUS_BUILD_OPTIONS`, cmake, re-baseline |
| T23 | `feature/<iid>-docs-aes` | AES/GCM/CBC, поля P3C, пробелы после `;` у простых параметров, CLI-примеры |
| T24 | `feature/<iid>-apus-rename` | Apus: repo/папка, `apus-crypto` (T37 → `apus/crypto`), C++/файлы/`pa_apus_crypto`, golden `apus-NNN`, версия `-apus-`, Docker/Go, build-time copyright/author |
| T25 | `feature/<iid>-macos-timeout` | macOS `response-timeout`: dispatch timer + `pthread_kill(SIGVTALRM)`; заменено upstream-реализацией `e21eb060e` в T77 (#359) |
| T36 | `feature/<iid>-apus-build` | `apus build`: вендоринг библиотек в `lib_src/`, сборка в `lib/` и `build/parser3`, установка в `bin/`, переключение Docker/CI, ADR 0006 |
| T37 | `feature/<iid>-apus-namespace` | публичное имя `apus-crypto` → `apus/crypto` (namespace `apus/`), без алиаса; docs, golden, ADR 0007 |
| T42 | `feature/<iid>-apus-error-texts` | единый префикс ошибок `apus/<class>` для класса и ядра, политика в ADR 0008, golden arity |
| T38 | `feature/<iid>-test-infra` | `unit/test.h`, POSIX-конфиг, `./apus test`, CI `unit-linux`, ADR 0009 |
| T39 | `feature/<iid>-sha2-timer` | SHA-2 юнит (оба transform) и macOS-таймер, SKIP вне Darwin |
| T40 | `feature/<iid>-harness-sh` | `unit/sh` тесты `apus`/`build`/`patch-branding`/`check-tests`, CI `harness-sh` |
| T41 | `feature/<iid>-crypto-policy` | `apus_crypto_policy.h`, адаптер на policy, юнит |
| T43 | `feature/<iid>-coverage` | `make -C unit coverage`, `apus test coverage`, gcov/llvm-cov |
| T44 | `feature/<iid>-pg-aes` | временные `apus/legacy:pg-aes-encrypt`/`pg-aes-decrypt` для миграции с `cbc-no-iv`/pgcrypto; byte-faithful, исключается из upstream-патча |
| T45 | `feature/<iid>-adr-algo-registry` | ADR 0010: magic = формат, version = раскладка, стабильный реестр `algo`; глоссарий cipher/mode/algorithm id |
| T46 | `feature/<iid>-plan-sync` | синхронизация плана с состоянием тикетов: T7 on hold, нумерация T38/T44/T45 |
| T47 | `feature/<iid>-lint-tests` | lint-списки: новые unit-тесты и все адаптеры `apus_*.C` |
| T48 | `feature/84-p3c-info` | `apus/crypto:p3c-info` — метаданные конверта без секрета; `parse_header()` из `open()` (#84) |
| T49 | `feature/<iid>-adr-mgm` | ADR 0010 → Кузнечик-MGM, правило нумерации golden |
| T50 | `feature/<iid>-release-0.1.0` | релиз `0.1.0`: `VERSION`, CHANGELOG, README («Релизы», статус), ADR 0012, `docs/agents/release.md`, тег `v0.1.0` без артефактов |
| T51 | `feature/<iid>-crypto-error-privacy` | ошибки `apus/crypto` без данных: `parse_int` для `$.bits`/длин, `unknown charset` без source, golden `apus-008`, unit no-data, ADR 0008 |
| T52 | `feature/<iid>-secret-hygiene` | `ScopedWipe`/`ScopedWipeBytes` в `pa_apus_crypto.h`; затирание ключей/plaintext на всех выходах; ADR 0013, AGENTS, ADR 0010, глоссарий, unit `test_wipe` |
| T53 | `feature/<iid>-release-0.1.1` | патч-релиз `0.1.1`: `VERSION`, CHANGELOG (T51, T52, #109, #111), README, план, тег `v0.1.1` без артефактов |
| T55 | `feature/<iid>-apus-class-layout` | раскладка классов апстрима: `V` и `extern Methoded*` — в `types/pa_v<name>.h`, `M` — в `classes/<name>.C`; удалены `classes/apus_*.h`; lint/`AGENTS.md`/`docs/agents/upstream-patch.md` |
| T56 | `feature/<iid>-remove-legacy` | удаление временного моста `pg-aes-encrypt`/`pg-aes-decrypt`: класс, golden, хелперы `cbc-no-iv`, ADR моста, docs, lint |
| T57 | `feature/<iid>-restore-legacy` | восстановление временного моста `apus/legacy` без изменения контракта (#123): класс, golden `apus-007`, хелперы `cbc-no-iv`, ADR 0011, docs, lint |
| T58 | `feature/<iid>-sync-upstream` | синхронизация с upstream `master` (`50711a52`, 102 коммита, `3.5.2rc`): merge-коммит с `Upstream:`-блоком, конфликт `parser3/ChangeLog` по правилу T54, новые тесты 483–489 и httpd 045–055, актуальные примеры версии в README/docker README |
| T60 | `feature/<iid>-release-0.2.0` | релиз `0.2.0`: `VERSION`, CHANGELOG, README (статус, «Релизы», авторы), docker/README, план, тег `v0.2.0` без артефактов |
| T62 | `feature/<iid>-adr-crypto-backend` | ADR 0014 «Системный OpenSSL как опциональный crypto backend»: два взаимоисключающих backend'а (`cifra` / системный OpenSSL), opt-in `--with-system-openssl`, полный отказ от `cifra` в OpenSSL-сборке, версия/токен `openssl`, size-baseline, Windows-контракт, критерий успеха; правки ADR 0006/0013/0009, термин **crypto backend** в глоссарии (#138) |
| T63 | `feature/<iid>-crypto-backend-seam` | выделить шов crypto backend и `cifra`-реализацию в `pa_apus_crypto` без изменения поведения/API/ошибок/wipe; обновить сборки unit/MSVC/Mingw/lint (#139) |
| T64 | `feature/<iid>-system-openssl` | **crypto backend** «системный OpenSSL» (AES-GCM/CBC/legacy, HKDF, HMAC, SHA-256 через EVP/fetch, ≥3.0), `--with-system-openssl` в `configure` и `apus build`, `WITH_OPENSSL`, исключение `cifra` из OpenSSL-сборки, токен `openssl` в версии, backend-agnostic unit-тесты (#140) |
| T65 | `feature/<iid>-system-openssl-ci` | Linux CI/Docker: `libssl-dev`, отдельный OpenSSL-прогон полной сборки/тестов, проверка версии и динамической `libcrypto`, отдельный size-baseline (+100 KiB), lint; `cifra`-прогон и baseline сохраняются (#141) |
| T66 | `feature/<iid>-windows-openssl` | Windows opt-in OpenSSL для MSVC/MinGW: `OPENSSL=1`/`WITH_OPENSSL=1`, `OPENSSL_DIR` (headers + import lib), `libcrypto-<major>-x64.dll` рядом с `.exe`/в `PATH`, без `LoadLibrary`/fallback; CI MSYS2-пакет и vcpkg; `cifra` остаётся дефолтом (#142) |
| T67 | `feature/<iid>-system-openssl-docs` | пользовательская документация: README, `docs/crypto.md`, `docker/README.md`, Windows-инструкция `OPENSSL_DIR`/DLL, CHANGELOG, синхронизация плана тикетов T62–T69 (#143) |
| T68 | `feature/<iid>-crypto-bench` | бенчмарк ядра `pa_apus_crypto`: `unit/bench_apus_crypto.C` + `tools/bench-crypto.sh`, сравнение `cifra` vs OpenSSL на матрице GCM/CBC/legacy × 128/256 × размеры, `ns/op`/`MB/s`, без blocking-порогов (#144) |
| T69 | `feature/145-remove-cifra` | OpenSSL ≥ 3.0 обязателен: удалить `cifra` и шов backend, флаги выбора, `OPENSSL=1`/`openssl`; один Linux CI и baseline, Windows unit с OpenSSL, OpenSSL-only бенчмарк, ADR 0015, глоссарий, docs (#145) |
| T70 | `feature/<iid>-release-0.3.0` | релиз `0.3.0`: `VERSION`, CHANGELOG, README (статус, «Релизы»), docker/README, план, тег `v0.3.0` без артефактов (#153) |
| T71 | `feature/156-openssl-version` | `apus/crypto:openssl-version` — tainted runtime-строка OpenSSL (`OpenSSL_version(OPENSSL_VERSION)`),docs/golden-тест без привязки к версии хоста (#156) |
| T72 | `feature/157-openssl-primitives` | заменить в apus-коде `random_secure` на OpenSSL RAND, `equal_constant_time` на `CRYPTO_memcmp`, `wipe`/`wipe_bytes` на `OPENSSL_cleanse`; убрать зависимость от `pa_random` (#157) |
| T73 | `feature/161-cpp17` | весь fork-owned C++ на C++17: `inline constexpr`/`enum class` вместо анонимных enum, typed core API (`AlgoId`, `Dtype`, `Error::Code` в `Input`/`Opened`/`Error`), явные флаги `c++17` в Makefile/lint/MSVC/harness; без изменения поведения, конверта P3C, ошибок и golden (#161) |
| T74 | `feature/192-sync-upstream` | синхронизация с upstream `master` (`008356c3`, 10 коммитов с `50711a52`, `v3.5.1-587-g008356c3`, версия upstream остаётся `3.5.2rc`): merge-коммит с `Upstream:`-блоком без конфликтов, httpd/056 перенесён в `parser3/tests/httpd/`, обновлены upstream-тесты 097, 223, 223-curl, 275, 276, 383, 388-sql, 476, 489, CHANGELOG и план (#192) |
| T75 | `feature/194-release-0.4.0` | релиз `0.4.0`: `VERSION`, CHANGELOG, README (статус, «Релизы»), docker/README, план, тег `v0.4.0` без артефактов (#194) |
| T76 | `feature/292-sync-upstream` | синхронизация с upstream `master` (`3e6cc8ef`, 32 коммита с `008356c3`, tip от 2026-12-17, `v3.5.1-619-g3e6cc8efe`, версия upstream остаётся `3.5.2rc`): merge-коммит с `Upstream:`-блоком без конфликтов, новые upstream-тесты 490–492, 491-curl, console/003, httpd/057–059 перенесены в `parser3/tests/`, CHANGELOG и план; правила скиллов не затронуты (#292) |
| T77 | `feature/359-sync-upstream` | синхронизация с upstream `master` (`2a7a09b2`, 27 коммитов с `3e6cc8ef`, tip от 2026-12-18, `v3.5.1-646-g2a7a09b27`, версия upstream остаётся `3.5.2rc`): merge-коммит с `Upstream:`-блоком, конфликт `pa_config_includes.h` решён upstream-версией, fork-реализация macOS `response-timeout` (T25) заменена upstream `e21eb060e`, standalone-патч перенесён в историю `upstream-patches/README.md`, добавлен upstream-тест 493 (известное падение production profile без `--with-mailreceive`) и обновлены 027, 029, 041, 063, 071, 200, 255, 268, 313, 339, 339-curl, 343, 370, 431, 451-curl, 484, 489, 490, unit-сборка `test_timer` переведена на `PA_DEBUG_DISABLE_GC`, CHANGELOG и план (#359) |
| T78 | `feature/442-sync-upstream` | синхронизация с upstream `master` (`70fcc092a`, 18 коммитов с `2a7a09b2`, tip от 2026-12-21, `v3.5.1-664-g70fcc092a`, версия upstream остаётся `3.5.2rc`): merge-коммит с `Upstream:`-блоком без конфликтов, новые upstream-тесты `182_dir/a8.p` и `182_dir/a9.p` перенесены в `parser3/tests/`, обновлены upstream-тесты 063, 182, 295, 376, 400, 487, CHANGELOG и план (#442) |
| T79 | `feature/463-sync-upstream` | синхронизация с upstream `master` (`5960f1ef6`, 51 коммит с `70fcc092a`, tip от 2026-12-22, `v3.5.1-715-g5960f1ef6`, версия upstream остаётся `3.5.2rc`): merge-коммит с `Upstream:`-блоком, конфликт `parser3/ChangeLog` решён upstream-версией, `parser3/operators.*` возвращены к upstream, справочник классов форка перенесён в `docs/apus_operators.txt`/`.ru.txt` (включая временный `apus/legacy`), правило, что `ChangeLog` и `operators.*` остаются файлами upstream, закреплено в `AGENTS.md`, плане и `docs/agents/upstream-patch.md`, обновлены `CHANGELOG.md` и план (#463) |
| T80 | `feature/507-release-0.5.0` | релиз `0.5.0`: `VERSION`, CHANGELOG, README (статус, «Релизы»), docker/README, план, тег `v0.5.0` без артефактов (#507) |
| T81 | `feature/573-release-0.6.0` | релиз `0.6.0`: `VERSION`, CHANGELOG, README (статус, «Релизы»), docker/README, план, тег `v0.6.0` без артефактов (#573) |
| T82 | `feature/624-release-0.7.0` | релиз `0.7.0`: `VERSION`, CHANGELOG, README («Быстрый старт» и теги), `builtin-meta.json`, план, первый релиз с архивами (ADR 0022); тег `v0.7.0` (#624) |
| T83 | `feature/667-release-0.7.1` | патч-релиз `0.7.1`: `VERSION`, CHANGELOG (синхронизация upstream `#640`, standalone-патч `0006`, отказ от `_GLIBCXX_ASSERTIONS`), README («Быстрый старт» и теги), `builtin-meta.json`, план, без macOS по решению владельца; тег `v0.7.1` (#667) |
| T84 | `feature/762-release-0.8.0` | релиз `0.8.0`: `VERSION`, CHANGELOG (полный ABI `libcrypto`, `lto`-токен, строгий `secret` и типы опций, camelCase `tokenInfo`, `apusNet`), README («Быстрый старт» и теги), `builtin-meta.json`, план, без macOS по решению владельца; тег `v0.8.0` (#762) |

Порядок v1: T1 (done) → T16 (done) → T22 (done) → T15 (done) → T21 (done) → T18 (done) → T2 (done) → T17 (done) → T3 (done) → T4 (done) → T5 (done) → T23 (done) → T24 (done) → T25 (done) → T14 (done) → T6 (done) → T26 (done) → T27 (done) → T11 (done). **T7 — on hold, по особому распоряжению владельца.** v1.1: T20 (done); T19 (argon2id, #19) — done; T29/T30 (done). **T8 — ГОСТ в `apus/crypto`: T8a–T8e сделаны (вендоринг, Кузнечик-MGM, `digest`/Стрибог, Argon2id), API закреплён (#551).** T9–T10 — после upstream-патча, отдельными циклами. T36 — инфраструктура сборки, до следующих фич. T37 — переименование в `apus/crypto`. T42 — унификация ошибок `apus/crypto` до T38. T38 → T39/T40/T41/T43 (done). T45 (ADR 0010) — done. T44 (legacy-мост) — done. T46 — синхронизация плана (done). T49 (ADR: Кузнечик-MGM + правило golden) — done; T47 (lint) — done. T50 (релиз `0.1.0`) — done; T51 (ошибки без данных) — done; T52 (гигиена секретов) — done; T53 (патч-релиз `0.1.1`) — done; T12 — fixed upstream (`7db25fb8`), fork-фикс снят в T54 (done); T54 (синхронизация с upstream `master`) — done; T73 (C++17) — done; T48 (`p3c-info`) — done; T55 (раскладка apus-классов, #118) — done; T56 (удаление временного моста, #120) — done; T57 (восстановление временного моста, #123) — done; T58 (синхронизация с upstream `master`, #129) — done; T60 (релиз `0.2.0`) — done. **OpenSSL crypto backend:** T62 (#138) — done; T63 (#139) — done; T64 (#140) — done; T65 (#141) — done; T66 (#142) — done; T67 (#143) — done (документация); T68 (#144) — done (бенчмарк `cifra` vs OpenSSL); T69 (#145) — done (OpenSSL обязателен, `cifra` удалена); T70 (#153) — done (релиз `0.3.0`); T71 (#156) — done (`openssl-version`); T72 (#157) — done (OpenSSL RAND/memcmp/cleanse); T73 (#161) — done (C++17); T48 (#84) — done (`p3c-info`); T74 (#192, синхронизация с upstream `master`) — done; T75 (#194, релиз `0.4.0`) — done; T76 (#292, синхронизация с upstream `master`) — done; T77 (#359, синхронизация с upstream `master`) — done; T28 (#45, полная Windows-сборка) — done; T80 (#507, релиз `0.5.0`) — done; T81 (#573, релиз `0.6.0`) — done; T82 (#624, релиз `0.7.0`) — done; T83 (#667, релиз `0.7.1`) — done; T84 (#762, релиз `0.8.0`) — done.

## Релизы

- `0.1.0` — первый публичный релиз (T50), вышел 2026-12-11: source-only,
  annotated-тег `v0.1.0` на merge-коммите в `devel`, без бинарных артефактов
  (ADR 0012). Включает всё, что смержено в `devel` до T50; upstream-патч (T7)
  в релиз не входит и остаётся on hold.
- `0.1.1` — патч-релиз (T53) от 2026-12-11: T51 (ошибки без данных),
  T52 (гигиена секретов), починка `apus build` (#109) и правило AGENTS.md
  (#111); source-only,
  annotated-тег `v0.1.1` на merge-коммите в `devel`.
- `0.2.0` — релиз (T60) от 2026-12-15: Argon2id (T19, #19), восстановленный
  `apus/legacy` (#123), `base64url` по умолчанию, синхронизация с upstream
  `50711a52` (`3.5.2rc`, #129), переименование ветки и обязательные PR
  (#125), рецепты релиза в README (#131); source-only, annotated-тег `v0.2.0`
  на merge-коммите в `apus-dev`.
- `0.3.0` — релиз (T70) от 2026-12-15: opt-in crypto backend
  `--with-system-openssl` (OpenSSL ≥ 3.0, ADR 0014; T62–T68, #138–#144),
  Linux/Docker CI и отдельный baseline, Windows unit-сборки, документация и
  бенчмарк `cifra` vs OpenSSL; `cifra` остаётся backend'ом по умолчанию;
  source-only, annotated-тег `v0.3.0` на merge-коммите в `apus-dev`.
- `0.4.0` — релиз (T75) от 2026-12-16: OpenSSL ≥ 3.0 обязателен, `cifra`
  удалена (T69, #145); `openssl-version` (T71, #156); OpenSSL
  RAND/memcmp/cleanse (T72, #157); весь fork-owned C++ на C++17 (T73, #161);
  `p3c-info` (T48, #84); экспериментальный класс на Parser3 `apusArgparse`
  (#173); синхронизация с upstream `008356c3` (10 коммитов, база остаётся
  `3.5.2rc`, #192); source-only, annotated-тег `v0.4.0` на merge-коммите в
  `apus-dev`.
- `0.5.0` — релиз (T80) от 2026-12-24: полная сборка Parser3/Apus под Windows
  в MSYS2/MinGW (T28, #45); hardening flags `apus build` (#383);
  `apus/crypto:argon2id-verify` (#364); ломающее переименование публичных
  методов `apus/crypto` в camelCase (ADR 0020, #458), защита вычисления
  опций (#467) и общие хелперы разбора (#362); `apus build --lto` (#345);
  бенчмарк Parser3 (#344); процесс standalone-патчей в `upstream-patches/`
  (#290); перелицензирование `lab/**` и `vscode.ext/**` под MIT (#215);
  `apusNet` в `lab/net` (#255); синхронизации с upstream: T76 (`3e6cc8ef`,
  32 коммита, #292), T77 (`2a7a09b27`, 27 коммитов, #359), T78 (`70fcc092a`,
  18 коммитов, #442), T79 (`5960f1ef6`, 51 коммит, #463) и `master@7e6f31f4`
  (7 коммитов с `5960f1ef6`, #497), база остаётся `3.5.2rc`; source-only,
  annotated-тег `v0.5.0` на merge-коммите в `apus-dev`.
- `0.6.0` — релиз (T81) от 2026-12-26. T8 завершён: вендоринг OpenSSL
  3.5.10 LTS и `gost-engine` v3.0.5, герметичная сборка без системного OpenSSL
  (ADR 0021, #519), ГОСТ Кузнечик-MGM (`gostEncrypt`/`gostDecrypt`, #520),
  `digest`/HMAC и Стрибог-256/512 (#521), Argon2id через OpenSSL `EVP_KDF`
  `ARGON2ID` (#523); ломающее переименование методов `apus/crypto`
  (`aesGenKey` → `genKey`, `p3cInfo` → `tokenInfo`, `argon2idCrypt` →
  `argonCrypt`, `argon2idVerify` → `argonVerify`) и поле
  `${apus/crypto:versions}` вместо методов версий (#551); `aesDecrypt`
  принимает токен строкой или файлом (#363); source-only, annotated-тег
  `v0.6.0` на merge-коммите в `apus-dev`.
- `0.7.0` — релиз (T82) от 2026-12-28, впервые с готовыми архивами
  (ADR 0022, #599): `./apus dist` и `apus-release` публикуют архивы для
  Linux x86_64 и Windows UCRT64 x86_64 с `SHA256SUMS`; релизная публикация
  для macOS arm64 временно приостановлена. Возврат macOS в релиз — отдельным PR по решению
  владельца; перед каждым релизом владелец решает, пытаться ли выпускать macOS;
  если macOS включена в релиз, её сборка не блокирует релиз;
  `unit-macos` остаётся в `platforms`, его отмена из-за нехватки macOS-раннеров не блокирует стадию (падение тестов блокирует); исправлены переполнение `signed int` и выбор алфавита
  в `pa_base64_decode` (#629, #634); методы
  `string` `startswith`/`endswith`/`removeprefix`/`removesuffix` (#590);
  `lab/*` переведены на методы `string` (#602); tainted `apus/crypto:digest[file]` (#608);
  затирание буферов digest/HMAC на путях ошибок (#609); предупреждения о неверном использовании в документации (#610);
  production profile с `--lto` (#603);
  standalone-патч `0005-buildall-hardening-lto` (#606); сквозная нумерация
  standalone-патчей и `0004-new-delete-abort` (#384); типы исключений `apus/*`
  и `lab/*` (#589, #598); Windows CI и сборка в UCRT64 (#596); PR CI с 
  отдельной платформенной стадией (#593); бенчмарки убраны из PR CI (#591);
  синхронизация с upstream `master@1f79c9d9` (#586); annotated-тег `v0.7.0`
  на merge-коммите в `apus-dev`.
- `0.7.1` — патч-релиз (T83) от 2026-12-29: синхронизация с upstream
  `master@8e90facf` (#640), standalone-патч `0006-base64-signed-overflow`
  (#631, #634), отказ от `_GLIBCXX_ASSERTIONS` и вывод `0004-new-delete-abort`
  из активных (#644, #662); релизная публикация macOS arm64 в этот релиз
  не входит по решению владельца; архивы Linux x86_64 и Windows UCRT64
  x86_64 с `SHA256SUMS`; annotated-тег `v0.7.1` на merge-коммите
  в `apus-dev`.
- `0.8.0` — релиз (T84) от 2027-01-01: полный экспортируемый ABI вендорной
  `libcrypto.so.3` и токен `lto` в версии сборки (#671); строгая нормализация
  `secret`, типы опций и расшифровка GCM/MGM в `apus/crypto` (#705, #706, #709); camelCase-ключи
  `tokenInfo` (#707); исправление длинных портов в `apusNet` (#714); без
  macOS по решению владельца; архивы Linux x86_64 и Windows UCRT64 x86_64
  с `SHA256SUMS`; annotated-тег `v0.8.0` на merge-коммите в `apus-dev`.
- После каждого тега `VERSION` поднимается до следующей `-dev`-версии
  (`0.8.0-dev`), чтобы `apus-dev` не совпадал с тегом; `master` остаётся
  upstream-базой.
- Площадка — GitHub Releases: notes = секция CHANGELOG + блок «Установка»,
  ассеты — два архива (Linux и Windows) и `SHA256SUMS`, pre-release не ставится
  (ADR 0022); macOS включается только по решению владельца.
  Процедура — `docs/agents/release.md`.

## Бэклог: JWT/JWS/JWE

P3C и JWT не дублируют друг друга:

| Формат | Назначение |
|---|---|
| P3C | внутреннее at-rest шифрование: БД, диск, Parser3↔Parser3; без JSON-обвязки |
| JWS/JWT | подпись обычных (не секретных) данных и токенов; payload читаем |
| JWE | стандартное шифрование токенов и внешняя совместимость; JSON header + base64url |

- P3C остаётся в v1; JWE его не заменяет.
- JWS/JWE — отдельные тикеты после upstream-патча (T9/T10).
- Базовые алгоритмы: JWS HS256 (общий секрет), JWE `dir` + `A256GCM`.
- Асимметричные алгоритмы (RS256/ES256/EdDSA, RSA-OAEP/ECDH-ES) — только при внешней совместимости, отдельный бэкенд и бюджет размера.
- Класс: отдельный `apus/jwt`, не смешивать с `apus/crypto`.
- Класс `apus/jwt` делит обязанности:
  - `^apus/jwt:verify[token;key;$.alg[hs256]]` — только криптография: проверка подписи (JWS) или расшифровка (JWE), возвращает payload;
  - `^apus/jwt:validate[payload;$.exp $.nbf $.iss $.aud $.leeway[60]]` — проверка claims, вызывается явно;
  - `iss`/`aud`/`leeway` задаёт приложение; `base64url` и JSON header/payload — внутри класса.

## Закрытые решения

- `_GLIBCXX_ASSERTIONS`: standalone-патч `0004-new-delete-abort` отклонён upstream 28 декабря 2026 года и выведен из активных; вариант upstream с `PA_CHECK_REGULAR_ALLOC_UNAVAILABLE` в `apus_crypto.C`/`apus_legacy.C` тоже отклонён, флаг окончательно не включается, криптоадаптеры остаются на `std::string` (ADR 0018, ADR 0013, #644, #662).
- Q30: тип результата `aes-decrypt` — вариант (a). Конверт хранит `dtype` (`String`/`VFile-binary`/`VFile-text`), `decrypt` возвращает тот же тип; вывод помечается tainted.
- Taint: `aes-encrypt` и `aes-decrypt` помечают результат как `L_TAINTED`/`set_binary(true, ...)`, как `^string:base64`.
- Q31: публичной функции `validate` нет. Строгий `parse_envelope()` внутри `aes-decrypt`; невалидный конверт → исключение. Тесты на битые конверты обязательны.
- Q37: для будущего класса `apus/jwt` — вариант (d): `verify` отвечает только за криптографию, `validate` — за claims.
- Q38: Windows/MSVC важен. Локально — Docker `linux/arm64`; Windows/MSVC и Linux x86_64 — GitHub Actions. Криптография — системный OpenSSL (T69).
- Q39: основная площадка — GitHub, приватный репозиторий `parser3-apus` (`unhandled-exception/parser3-apus`); GitLab не используется.
- Q40: Windows-сборка — MSYS2/MinGW как основной путь (T28); legacy MSVC/msbuild `.vcproj` вне объёма.

## Решения по charset и формату (2026-12-10)

- `aes-genkey`: генерируются `bits/8` случайных байт, кодируются base64url без padding; 22/32/43 символа; результат clean.
- `secret` нормализуется из `source` в UTF-8 перед HKDF; пустой secret — ошибка.
- HKDF info включает `<bits>`: `P3C-AES-GCM-<bits>-v1`, `P3C-AES-CBC-ENC-<bits>-v1`, `P3C-AES-CBC-MAC-<bits>-v1`; HKDF salt = IV/nonce.
- Конверт: `version=1`; `algo` 1 GCM/2 CBC; `kdf` 1 HKDF-SHA256; `keybits` 2 байта BE; `dtype` 1 String/2 VFile-text/3 VFile-binary; `charsetlen` 1 байт (0 = UTF-8, для binary 0); `ivlen`/`taglen` по 1 байту; `header = magic..taglen`.
- `$.charset` только у `aes-encrypt`; default UTF-8; явный `utf-8` или пустое значение канонизируется в 0 (допустимо и для binary); decrypt читает из конверта; binary+непустой charset — ошибка; неизвестная кодировка — исключение; непереводимые символы — нативное `Charset::transcode` (`&#N;`/`%XX`).
- Base64: `base64url` без padding по умолчанию, `base64` с padding по опции; на чтении оба алфавита, padding и whitespace.
- Ядро `pa_apus_crypto` кидает `pa_apus_crypto::Error`; адаптер переводит в Parser `Exception`. Auth failure — обезличенный `P3C authentication failed: wrong secret or tampered envelope`; структурные ошибки — конкретные.
- Сборка: `libpa_apus_crypto.la` в `parser3/src/lib` и системный OpenSSL ≥ 3.0; unit-тесты компилируют те же исходники напрямую.
- v1 in-memory; своего лимита размера нет, полагаемся на `$LIMITS`/веб-сервер.
- Golden-тесты charset: UTF-8 тест-файл, 1251-байты через `^string:base64[...]` и `^from-1251[]`; плюс known-envelope fixture 1251, расшифрованный в UTF-8.
