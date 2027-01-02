# Дифференциальный harness строкового ядра

`tools/diff-parser3.py` — локальный дифференциальный harness для строкового
ядра Parser3 (#767). Он генерирует синтетический корпус по фиксированному seed,
собирает временную фикстуру Parser3 и прогоняет её через два бинарника
`parser3`: `base` и `current`. Для каждого запуска сравниваются stdout, stderr,
код возврата и taint-пробы, а поверх результатов работает security-oracle.

Harness не входит в CI и не заменяет `unit`/golden-тесты. Его запускают
локально перед приёмкой оптимизационного среза и при проверке исправлений
строкового ядра.

## Запуск

Бинарники задаются явно:

```sh
./tools/diff-parser3.py \
  --base /path/to/base/bin/parser3 \
  --current ./bin/parser3
```

Для приёмки оптимизационного среза `base` — HEAD ветки эпика до среза
(сборка по профилю замера из #764), `current` — HEAD среза. Канонический
baseline профиля замеров — `apus-dev` `60db6ee93`; он не заменяет `base` при
поиске регрессий внутри ветки эпика. Ожидаемые расхождения от ранее
исправленных pre-existing багов перечисляются в отчёте явно; необъяснимое
расхождение считается регрессией.

Опции:

- `--base PATH`, `--current PATH` — обязательные пути к исполняемым бинарникам
  `parser3`.
- `--seed N` — seed генерации корпуса (default `767`). Один и тот же seed
  даёт тот же корпус и тот же отчёт на одной машине.
- `--random-cases N` — число случайных входов, добавляемых к фиксированному
  корпусу (default `8`, допускается `0`).
- `--timeout SEC` — таймаут одного запуска `parser3` в секундах (default `60`).
- `--memory-mb MB` — ограничение RSS процесса `parser3` в MiB (default `1024`;
  `0` отключает; в режиме `--sanitizer` default `0`). При превышении процесс
  завершается, а запуск считается ошибочным.
- `--sanitizer` — режим ASan/UBSan: выставляет `ASAN_OPTIONS`
  с `detect_leaks=0` (LSan отключён из-за собственного GC Parser3) и
  `UBSAN_OPTIONS`, считает появление диагностик `AddressSanitizer`,
  `UndefinedBehaviorSanitizer`, `LeakSanitizer` (если они всё же появились) и
  `runtime error:` ошибкой во всех запусках, включая режимы path-safety.
  Бинарник для этого режима собирается отдельно с ASan+UBSan и передаётся
  через `--base`/`--current`.
- `--repro-dir DIR` — каталог для сохранения репро (default
  `diff-parser3-repro`). Создаётся только при расхождениях или находках
  oracle.
- `--report FILE` — дополнительно записать текст отчёта в файл.
- `--help` — справка; код возврата `0`.
- Коды возврата: `0` — нет расхождений, находок oracle и диагностик
  sanitizer; `1` — есть расхождение, находка oracle, диагностика sanitizer
  или ошибка выполнения (`timeout`, memory limit, отсутствие protocol-
  маркера); `2` — ошибка аргументов или недоступный бинарник.

Пример с ограничениями и сохранением отчёта:

```sh
./tools/diff-parser3.py \
  --base /path/to/base/bin/parser3 \
  --current ./bin/parser3 \
  --seed 767 --random-cases 8 \
  --timeout 60 --memory-mb 1024 \
  --report /tmp/diff-parser3-report.txt
```

## Корпус и что проверяется

Корпус синтетический и детерминированный. В него входят:

- фиксированные входы: пустая строка, ASCII, кириллица, опасные символы
  `<>&"'\\`, control-байты, все байты `1..255` и `0..255`, обрезанные
  последовательности UTF-8 (`2`/`3`/`4` байта), surrogate, overlong, legacy
  `5`/`6`-байтные последовательности, `0xEF 0xFF 0xFF`, одиночный `0xFF`,
  U+2028/U+2029, байты CORD-заголовков `0x01`/`0x03`, NUL в начале, середине и
  конце, длинный шаблон;
- случайные входы по `--seed` (длины из фиксированного набора, байты `1..255`);
- длинные склеивания (rope) и список из 300 элементов с периодическим
  `^memory:compact[]` в цикле.

Временная фикстура Parser3 выполняет на корпусе:

- публичные операции `^string.*` (длина, `left`/`right`/`mid`, `pos`/`rpos`/
  `lpos`, `trim`, `upper`/`lower`, `replace`, `split`/`lsplit`/`rsplit`,
  `match`, `startswith`/`endswith`, `removeprefix`/`removesuffix`,
  `base64`/декодирование, `js-escape`/`js-unescape`, `unescape`, `normalize`,
  `idna`, `int`/`double`/`bool`, `contains`, `format`, `sql`, `save`); ошибки
  методов фиксируются как отдельные результаты с типом, `source` и комментарием;
- `^taint`, `^untaint[lang]{...}`, `^apply-taint[lang][...]` и
  `^reflection:tainting[...]` для всех принимаемых `name2lang` языков
  (`clean`, `as-is`, `optimized-as-is`, `file-spec`, `http-header`,
  `mail-header`, `uri`, `sql`, `js`, `xml`, `optimized-xml`, `html`,
  `optimized-html`, `regex`, `parser-code`, `json`), смеси clean/tainted/
  мультиязычных фрагментов;
- cookie-сценарии через `$cookie` и входящий `HTTP_COOKIE`; заголовки
  `Set-Cookie` сравниваются вместе с остальным выводом, проверяются oracle по
  сырым байтам (percent-output, отсутствие CR/LF-инъекции и лишних строк
  заголовков);
- все встроенные charset-ы (`UTF-8`, `ISO-8859-1`, `windows-1250`,
  `windows-1251`, `windows-1254`, `windows-1257`, `koi8-r`, `koi8-u`,
  `cp866`, `x-mac-cyrillic`): декодирование `^string:unescape` с каждым
  charset-ом, матрица source × client charset × язык экранирования;
- `file-spec` и режимы `$MAIN:TAINTED-FILE-PATH-SAFETY`
  (`none`/`min`/`default`/`max`) через `^file:fullpath[$t]` и
  `apply-taint[file-spec]`/`untaint[file-spec]`;
- ошибки `invalid taint language`, `unknown charset`, отказ `^string:base64`
  на NUL, неверный режим `^string:unescape`, SQL без соединения;
  ожидаемые типы и комментарии проверяются отдельно.

## Security-oracle

Oracle реализован в самом harness и работает по контракту #766:

- языки/контексты: `html`, `xml`, `json`, `js`, `uri`, `regex`,
  `parser-code`, `file-spec`, `http-header`, `mail-header`, `sql`,
  `as-is`/`clean`; для `optimized-html`/`optimized-xml` действуют те же
  правила экранирования;
- все 256 байт, malformed/legacy/surrogate/truncated UTF-8; NUL подаётся через
  `^string:unescape[uri;...]`, с #831 сохраняется в unescape, а с #830
  untaint сохраняет хвост и применяет представление NUL по языкам; для
  не-UTF-8 JSON NUL заменяется на `?` по семантике #813, и oracle
  принимает это представление; regex с #862 заменяет NUL на экранированный
  `\?`; JS/JSON при не-UTF-8 client charset с #861 проверяют UTF-8 по source
  charset, заменяют невалидные последовательности на U+FFFD (`\uFFFD` при
  не-UTF-8 client) и сохраняют хвост; находок oracle не осталось;
- для `json`/`js` вывод должен быть валидным UTF-8 (требование #824);
  сырые невалидные байты и `0xFF` в JS/JSON — находка;
- `as-is`/`clean` сравниваются с входом побайтово; для `file-spec` проверяется
  сохранение длины и `_XX`-кодирование специальных символов, для успешного
  SQL-вывода — баланс кавычек; ошибки SQL проверяются по типу и тексту;
- проверки `Set-Cookie` по сырым заголовкам, тексты и типы ошибок;
- находки делятся на `pre-existing` (есть и в `base`, и в `current` с тем же
  тегом) и `new` (изменились/появились в `current`). `pre-existing` тоже
  считаются находками и блокируют приёмку среза: для оптимизаций их нужно
  закрыть отдельными фиксами из эпика #764 или явно квалифицировать по правилам
  эпика.

## Формат результата

Отчёт печатается в stdout (и дублируется в `--report`):

```text
diff-parser3: differential harness
seed: 767
corpus: 32 inputs (24 fixed, 8 random)
base: /path/to/base/bin/parser3
current: /path/to/current/bin/parser3
timeout_s: 60
memory_mb: 1024
sanitizer: off
differential: OK (results=3223, divergences=0)
security-oracle: OK (cases=3152, findings=0, pre-existing=0, new=0)
sanitizer-check: OK
path-modes: none min default max
```

При ошибках добавляются:

- `divergences:` — список расхождений (`stdout differs`, `stderr differs`,
  `exit code differs`, `result <tag> differs`, `paths[<mode>]: ...`);
- `oracle findings by group:` — счётчики находок по `mode/lang/reason`;
- `oracle findings (first 20):` — первые находки с тегом и причиной;
- `new oracle findings:` — находки, которых не было в `base`;
- `repro_dir: <path>` — каталог сохранённых репро.

В тикет среза и PR записывают блок отчёта (seed, число входов, `differential`,
`security-oracle`, `sanitizer-check`) и при наличии расхождений — минимальный
репро из `--repro-dir`.

## Репро и квалификация расхождений

При расхождении `RESULT`-тега сохраняется каталог
`<repro-dir>/diff-<tag>/`, а для расхождения в режиме path-safety —
`<repro-dir>/diff-<mode>-<tag>/`:

- `summary.txt` — тег, значения `base` и `current`;
- `base_value.bin` и `current_value.bin` — байты результатов;
- `input.bin` и `input.pct` — вход-репро (если тег относится к входу корпуса);
- `repro.html` — минимальный шаблон для запуска `parser3` на этом входе;
- для path-mode находок рядом лежит `auto.p` с нужным
  `$TAINTED-FILE-PATH-SAFETY`.

Для находок oracle сохраняется `<repro-dir>/oracle-<mode>-<tag>/` с
`summary.txt`, `input.bin`, `output.bin` и `input.pct`/`repro.html` для
входных данных. Входы находок и теговых расхождений длиннее 12 байт
уменьшаются детерминированной минимизацией (удаление частей входа с
сохранением того же расхождения/находки) и сохраняются уже в сокращённом
виде. Для расхождения только сырого stdout/stderr сохраняется
`diff-raw/` (или `diff-paths-<mode>-raw/`) с выводами соответствующего
запуска; если менялся `RESULT`-тег, сохраняется и его вход-репро.

Правила квалификации из эпика #764:

- расхождение на валидном входе или штатной ошибке — регрессия среза;
- расхождение из-за ранее исправленного pre-existing бага должно быть
  перечислено в тикете/PR как ожидаемое (например, `#824`,
  `#831`);
- ожидаемые изменения #815: `length(utf8)` на обрезанном в конце хвосте
  считает только полный префикс, `mid`/`right` возвращают его, а `skipUTF8Char`
  больше не считает NUL концом строки; полные, но невалидные
  последовательности обрабатываются как раньше, поэтому расхождения
  `differential` на обрезанных и NUL-входах не являются регрессией;
- ожидаемые изменения #809: malformed UTF-8 в UTF-8 source больше не даёт
  `Charset::escape buffer overflow`; `js-escape` возвращает вывод, а находки
  `JSON output is not valid UTF-8` для UTF-8 source/client закрыты в #824;
- ожидаемые изменения #810: плоские CORD-строки с байтом `0x01` во второй
  позиции больше не портятся в `CORD_concatenation_protect()` и `CORD_cat(CORD_EMPTY, ...)`;
  расхождения `differential` на входе `cord_headers` ожидаемы, находка
  `unescape changed input` исчезает;
- ожидаемые изменения #824: JS/JSON при UTF-8 source/client заменяют
  невалидный UTF-8 на U+FFFD; расхождения `differential` на malformed-входах
  ожидаемы (159 расхождений), находки `JS/JSON output is not valid UTF-8`
  для UTF-8 source/client исчезают; JS/JSON при не-UTF-8 client charset
  оставались вне среза #824 и закрыты в #861;
- ожидаемые изменения #862: `untaint` regex заменяет NUL на экранированный
  `\?` (например, `A\0B` → `A\?B`), сохраняя контракт #830 «NUL → ?»;
  находки `unsafe regex escaping` (12) исчезают, расхождения `differential`
  на NUL-входах regex ожидаемы;
- ожидаемые изменения #861: JS/JSON при UTF-8 source и не-UTF-8 client
  заменяют невалидный UTF-8 на U+FFFD (`\uFFFD` в JS и JSON-ветке с `\uXXXX`),
  сохраняют хвост; HTML/XML и не-UTF-8 source не меняются; 58 находок
  security-oracle закрыто; расхождения `differential` на malformed-входах
  client charset ожидаемы;
- расхождение на malformed/UB-входе, которое не является намеренным
  исправлением, требует отдельного фикса до оптимизации; фиксы не
  подмешиваются в перф-срез;
- при находке oracle в `base` и `current` она остаётся `pre-existing` и должна
  быть закрыта отдельным тикетом до приёмки оптимизации.

## Итоговая проверка после фиксов эпика

После закрытия #809, #810, #811, #813, #815, #824, #829, #830, #831, #861 и #862
harness на одном бинарнике (`--seed 767 --random-cases 8`) даёт:

- `differential: OK (results=3229, divergences=0)`;
- `security-oracle: findings=0 (pre-existing=0, new=0)`;
- `sanitizer-check: OK`, режимы `none min default max` пройдены.

Находки для UTF-8 source/client в JS/JSON закрыты в #824, regex с NUL —
в #862, JS/JSON при не-UTF-8 client charset — в #861; находок oracle нет.

## Ограничения

- Harness работает с POSIX-окружением (macOS/Linux) и локально собранными
  бинарниками; в CI он не запускается.
- SQL в публичном прогоне проверяется в режиме без соединения (ошибка и её
  текст), поскольку в `apus build` нет SQL-драйвера; для успешного SQL-вывода
  oracle проверяет баланс кавычек, а расширенное экранирование SQL проверяется
  в C++-стенде #766.
- L_HTTP_COOKIE проверяется через публичные заголовки `Set-Cookie` и
  `HTTP_COOKIE`, а не прямым доступом к языку.
- С #831 строку с NUL можно получить публично через `^string:unescape`, а с #830
  untaint сохраняет NUL и хвост; с #824 JS/JSON при UTF-8 source/client
  заменяют невалидный UTF-8 на U+FFFD; с #861 JS/JSON при не-UTF-8 client
  charset также заменяют невалидный UTF-8 на `\uFFFD`/U+FFFD и сохраняют хвост,
  находок oracle нет; regex с #862 заменяет NUL на экранированный `\?`.
  Не-UTF-8 JSON заменяет NUL на `?` по семантике #813, и oracle
  принимает это представление наряду с `\u0000`.
- `save`, `format`, `sql` и фиксированные error-пробы проверяются на
  отдельных входах, остальные операции — на всём корпусе.
- Корпус синтетический и не содержит production-данных или секретов;
  случайные входы воспроизводимы только при том же seed и той же версии
  генератора.
- В режиме `--sanitizer` бинарник должен быть собран с ASan+UBSan отдельно;
  harness не пересобирает Parser3.
