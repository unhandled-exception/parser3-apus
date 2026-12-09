# parser3-crypto-class — требования к разработке

## Область v1

Нативный класс `crypto` в Parser3:

- `^crypto:aes-encrypt` / `^crypto:aes-decrypt` — AES-128/192/256, режимы `gcm` и `cbc`;
- `^crypto:gen-key[bits]` — ASCII-ключ для кода/конфига;
- конверт P3C — внутренний формат для at-rest шифрования (БД, диск, Parser3↔Parser3), без JSON-обвязки;
- бэкенд — вендорная `cifra` (CC0) в `src/lib/cifra`;
- ГОСТ (`gost-encrypt`/`gost-decrypt`) — отдельный бэклог-тикет, не входит в v1.

## Дизайн v1

```
^crypto:gen-key[]                   default 256 бит
^crypto:gen-key(128|192|256)        22/32/43 символа

^crypto:aes-encrypt[data; secret;
    $.mode[gcm|cbc]                 default gcm
    $.bits(128|192|256)             default 256
    $.format[base64]                default base64, единственное значение
    $.aad[]                         опционально
]

^crypto:aes-decrypt[data; secret;
    $.format[base64]
]
```

- `secret` — текстовая строка, обычно из `gen-key`; HKDF-SHA256(secret, salt=IV, info=`P3C-AES-<algo>-v1`) выводит AES-ключ; для CBC — два ключа (`...-ENC-v1`, `...-MAC-v1`).
- Конверт: `magic "P3C" | version | algo | kdf | keybits | dtype | ivlen | iv | taglen | tag | body`, затем base64.
- `dtype` хранит тип входных данных `aes-encrypt`: `String`, `VFile-binary` или `VFile-text`; `aes-decrypt` возвращает тот же тип.
- GCM: nonce 12, tag 16, заголовок конверта входит в AAD.
- CBC: IV 16, PKCS#7, HMAC-SHA256 (32), encrypt-then-MAC, заголовок входит в HMAC.
- Taint: `aes-encrypt` возвращает base64 как `String::L_TAINTED`; `aes-decrypt` возвращает `String` с `L_TAINTED` или `VFile` с `set_binary(true, ...)` / `set(true, ...)`, как `^string:base64`.
- IV/nonce всегда генерируется `random_secure()`; параметра `$.iv` нет, decrypt берёт IV из конверта.
- `gen-key[]` → 256 бит; `gen-key(128|192|256)` → 22/32/43 символа из `[A-Za-z0-9!@%&*?]`, rejection sampling.
- Ошибки — исключения Parser3.
- Публичной функции `validate` нет: строгий `parse_envelope()` вызывается внутри `aes-decrypt`; невалидный конверт → исключение.

## Стандарт и стиль кода

- Целевой стандарт — **C++03/98**, как во всём Parser3. Явный `-std=` в проекте не задаётся; используется дефолт компилятора.
- Не использовать C++11+ конструкции: `auto`, `nullptr`, range-for, lambdas, `std::unique_ptr`, `constexpr`, `static_assert`, `enum class`. В проекте `override` — это макрос из `pa_memory.h`, а не ключевое слово.
- Отступы — табы; стиль и длина строк — как в соседних `src/classes/*.C`.
- Имена: `MCrypto` для Methoded-класса, `V...` для value-классов, поля с префиксом `f`, статические обработчики `_name`.
- Шапка файла: `/** @file ... Copyright ... Authors ... */`, `#define IDENT_...`, `volatile const char * IDENT_...`.
- Секции: `// includes`, `// defines`, `// class`, `// global variable`, `// methods`, `// constructor`.
- Регистрация: `DECLARE_CLASS_VAR(crypto, new MCrypto);`, `ADD_CLASS_VAR(crypto)` в `classes.C`, `add_native_method(...)`.
- Ошибки — `throw Exception(...)`; память — GC Parser3, следовать существующим паттернам.
- `cifra` — C99, а не C++03. Вендорим в `src/lib/cifra` с минимальными патчами для MSVC (designated initializers в `aes.c`/`sha256.c`, при необходимости — объявления переменных в `for`); все патчи фиксируем в `src/lib/cifra/PATCHES.md`.

## Хранение метаданных и upstream-патч

- `AGENTS.md`, `docs/agents/`, `docs/plan/` коммитятся в репозиторий, чтобы продолжить работу на другой машине.
- `UPSTREAM_PATCH.md` — перечень путей, которые исключаются из патча для `artlebedev/parser3`.
- Тикеты и спеки — GitHub Issues; обсуждение — в PR.
- Пользовательская документация (`operators.txt`, `operators.ru.txt`, `docs/crypto.md`) — часть продукта, входит в патч.
- Docker/CI (`.github/`, `docker/`) — в патч не входят.
- `upstream-proposal` стартует от `master` и содержит только crypto-коммиты; перед экспортом проверить `git diff --name-only master..upstream-proposal` на запрещённые пути.

## Авторство

- В шапках новых файлов: `Authors: Oleg Volchkov <oleg@volchkov.net>, Konstantin Morshnev <moko@design.ru>` — без завершающей `;`, как в остальных файлах проекта.
- Корневой `AUTHORS` **не трогаем**.
- Copyright — как в проекте: `Copyright (c) 2001-2026 Art. Lebedev Studio (https://www.artlebedev.com)`.

## Ветки и слияния

- Основная площадка — GitHub, приватный репозиторий `unhandled-exception/parser3-crypto`; `origin` = GitHub.
- `upstream` — `artlebedev/parser3`.
- `master` — точная копия upstream `artlebedev/parser3` (ветка `master`). Прямые коммиты запрещены.
- `devel` — интеграционная ветка. Прямые коммиты запрещены.
- **Каждый тикет выполняется строго в отдельной ветке `feature/<iid>-<slug>`, созданной от актуальной `devel`.**
- Работа ведётся только в feature-ветке. Попадание в `devel` — только через pull request.
- `upstream-proposal` — отдельная ветка от `master`, только для финального патча; в неё cherry-pick'аются исключительно crypto-коммиты.

## Pull request (PR)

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
- Примеры хранятся в исполняемом виде (`tests/` или `docs/examples/`) и являются источником истины; в документации не допускаются «непроверенные» сниппеты.
- CI запускает примеры вместе с тестами (отдельный target или общий `make tests`); падение примера — красный CI.
- Если пример демонстрирует случайные данные (IV, `gen-key`), проверяется структура/длина/round-trip, а не конкретное значение.

## CI и проверки

- Docker `debian:bookworm-slim`, платформа `linux/arm64` — основной локальный стенд; `docker/build.sh` по умолчанию использует `--platform linux/arm64`, переопределяется через `PLATFORM`.
- Основной цикл: сначала всё проверяем локально на `linux/arm64`; GitHub — только после локальной зелёной сборки.
- GitHub Actions: `linux/amd64` (нативный runner) и Windows (`windows-msvc`/`windows-msys2`, T11). QEMU/arm64 в CI не используем.
- GitHub Actions workflow — `.github/workflows/ci.yml`; в `upstream-proposal` не включается.
- Windows-сборка: проверить `parser3.sln` через MSVC/msbuild; если старые vcproj не собираются — fallback на MSYS2/MinGW.
- Сборка: `./buildall` — bundled `gc`, `pcre2`, `libxml2`, `libxslt`; системные dev-пакеты не используются.
- Тесты запускаются установленным `$HOME/parser3install/bin/parser3`.
- Копия исходников в контейнер распаковывается с `--no-same-owner`: Parser3 safe mode не читает конфиг, принадлежащий чужому пользователю (на GitHub runner исходники uid 1001, контейнер — root).
- Тесты: `cd tests && make -s -k tests`, затем `docker/check-tests.sh` (строгая проверка; upstream-`make tests` игнорирует diff-ошибки, а `-k` не даёт одному упавшему тесту оборвать прогон).
- Для crypto-тикетов: golden-only тесты — known-envelope fixtures (независимая генерация), round-trip, уникальность конвертов, tamper, `gen-key` длина/алфавит/default. Без `tests/unit` и отдельного unit-раннера.
- Тесты на битые конверты: обрезанный, неверный `magic`/`version`, неизвестный `algo`/`kdf`, некорректные `keybits`/`ivlen`/`taglen`, гигантские длины, мусорный base64, лишние байты.
- Контроль размера: дельта к baseline ≤100 KB, проверяется `docker/check-size.sh` (порог `SIZE_DELTA_LIMIT`); baseline в `docker/baseline-<arch>.txt` или `docker/baseline.txt`; замер `size`/`ls -l` до и после, цифры в PR.
- Baseline upstream в Docker: 8 известных падений для `aarch64` (`docker/known-failures-aarch64.txt`) и 4 для нативного `x86_64` (`docker/known-failures-x86_64.txt`); CI падает только на новых. `docker/known-failures-emulated.txt` добавляет падения только локального amd64 под qemu/Rosetta (сеть Docker Desktop, crash `448`).
- `pa_sha2` SHA-256 сломан на `-O2` (strict aliasing) — отдельный тикет T12.

## Definition of Done

- Код соответствует согласованному дизайну (P3C, HKDF, `random_secure`).
- Добавлены тесты, включая негативные сценарии.
- Обновлена документация: `operators.txt`, `operators.ru.txt`, `docs/crypto.md` (если тикет затрагивает публичное поведение).
- Все примеры из документации прогнаны через `parser3` и проверены по ожидаемому выводу.
- CI зелёный, code-review пройден, PR/MR смержен в `devel`.
- Issue закрыт после merge.

## Тикеты

| № | Ветка | Содержание |
|---|---|---|
| T1 | `feature/<iid>-infra` | GitHub `parser3-crypto`, `master`/`devel`, Docker arm64 + `./buildall`, `docker/check-tests.sh`, `docker/check-size.sh`, `docker/baseline.sh` + `baseline.txt`, GitHub Actions `linux/amd64`, обновить `docs/agents/issue-tracker.md` на GitHub |
| T2 | `feature/<iid>-crypto-core` | вендоринг cifra, регистрация класса, `random_secure`, P3C + HKDF |
| T3 | `feature/<iid>-aes-gcm` | GCM encrypt/decrypt + golden known-envelope/round-trip/tamper + taint + доки |
| T4 | `feature/<iid>-aes-cbc` | CBC + HMAC EtM + golden known-envelope/round-trip/tamper/padding + taint + доки |
| T5 | `feature/<iid>-gen-key` | `gen-key[]`/`gen-key(bits)` + golden проверки длины/алфавита/default + доки |
| T6 | `feature/<iid>-docs` | `operators.txt`/`.ru`, `docs/crypto.md`, примеры для класса/методов/параметров, проверенные прогоном через `parser3` |
| T7 | `feature/<iid>-upstream` | `upstream-proposal`, ChangeLog, патч-серия; проверить исключения из `UPSTREAM_PATCH.md` |
| T8 | backlog | ГОСТ 34.12-2015 / 34.13-2015, отдельный бэкенд |
| T9 | backlog | JWS HS256 / JWT sign+verify, отдельный класс `jwt` |
| T10 | backlog | JWE `dir` + `A256GCM`, отдельный класс `jwt` |
| T11 | `feature/<iid>-windows-ci` | GitHub Actions: Windows MSVC/MSYS2 (+ Linux x86_64 при необходимости), MSVC-патчи `cifra` |
| T12 | backlog | fix `pa_sha2`: SHA-256 miscompiled at `-O2` (strict aliasing) |
| T14 | local/backlog | проверить нативную сборку Parser3/crypto на macOS arm64 (`./buildall`, `make tests`) |

Порядок v1: T1 → T2 → T3 → T4 → T5 → T6 → T7. T5 может идти параллельно с T3/T4 после T2. T8–T10 — после upstream-патча, отдельными циклами.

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
- Класс: отдельный `jwt`, не смешивать с `crypto`.
- Класс `jwt` делит обязанности:
  - `^jwt:verify[token; key; $.alg[hs256]]` — только криптография: проверка подписи (JWS) или расшифровка (JWE), возвращает payload;
  - `^jwt:validate[payload; $.exp $.nbf $.iss $.aud $.leeway[60]]` — проверка claims, вызывается явно;
  - `iss`/`aud`/`leeway` задаёт приложение; `base64url` и JSON header/payload — внутри класса.

## Закрытые решения

- Q30: тип результата `aes-decrypt` — вариант (a). Конверт хранит `dtype` (`String`/`VFile-binary`/`VFile-text`), `decrypt` возвращает тот же тип; вывод помечается tainted.
- Taint: `aes-encrypt` и `aes-decrypt` помечают результат как `L_TAINTED`/`set_binary(true, ...)`, как `^string:base64`.
- Q31: публичной функции `validate` нет. Строгий `parse_envelope()` внутри `aes-decrypt`; невалидный конверт → исключение. Тесты на битые конверты обязательны.
- Q37: для будущего класса `jwt` — вариант (d): `verify` отвечает только за криптографию, `validate` — за claims.
- Q38: Windows/MSVC важен. Локально — Docker `linux/arm64`; Windows/MSVC и Linux x86_64 — GitHub Actions. `cifra` патчим под MSVC.
- Q39: основная площадка — GitHub, приватный репозиторий `parser3-crypto` (`unhandled-exception/parser3-crypto`); GitLab не используется.
- Q40: Windows-сборка — MSVC/msbuild как основная, MSYS2/MinGW как fallback и дымовой тест.
