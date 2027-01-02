# Changelog

Все заметные изменения форка `parser3-apus`. Формат — Keep a Changelog,
версии — SemVer. Релизы публикуются с готовыми архивами для Linux и Windows;
релизная публикация для macOS arm64 временно приостановлена (ADR 0022,
`docs/agents/release.md`).

## [Не выпущено]

### Добавлено

- Характеризационный стенд строкового ядра `test_apus_string_core` в `unit/`
  собирает настоящие исходники Parser3 (`String`/`Body`, `Languages`,
  charset-ы, CORD, `untaint`, escape) с `PA_DEBUG_DISABLE_GC` и проверяет
  матрицу языков, все 256 байт, malformed/legacy UTF-8, NUL, CORD-разрывы,
  charset-ы, ошибки, кэши хеша и отсутствие утечек состояния. Добавлены
  golden-тесты `apus-022`–`apus-024`, сборка в POSIX и MSVC, проверка
  `tools/lint-apus.sh`, ASan+UBSan и локальный `make -C unit check-tsan`
  (#766).
- Дифференциальный harness `tools/diff-parser3.py` генерирует синтетический
  корпус по фиксированному seed, прогоняет его через `base` и `current`,
  сравнивает stdout/stderr/код возврата и taint-пробы, проверяет
  security-oracle по контракту #766, поддерживает ASan/UBSan-режим,
  ограничения времени и памяти и сохраняет минимальные репро при
  расхождениях. Добавлены shell-тест `unit/sh/t-diff-parser3.sh` и
  документация `docs/parser3-diff.md`; в CI harness не входит (#767).

### Исправлено

- untaint `L_JS`/`L_JSON` проверяет UTF-8 по source charset независимо от client:
  при UTF-8 source и не-UTF-8 client невалидные последовательности заменяются
  на U+FFFD (`\uFFFD` в JS и JSON-ветке с `\uXXXX`), хвост сохраняется;
  JSON при не-UTF-8 client валидирует фрагмент до `Charset::escape_JSON`.
  HTML/XML, не-UTF-8 source и NUL-представления #813/#830 не меняются;
  закрыто 58 оставшихся находок security-oracle. Обновлены
  `test_untaint_client_charsets`, golden `apus-019`/`apus-022`,
  `docs/parser3-diff.md`; исправление вошло в состав патча
  `0010-utf8-malformed-robustness` (#861).

- `untaint` `L_REGEX` заменяет NUL на экранированный `\?` (`A\0B` →
  `A\?B`), сохраняя контракт #830 «NUL → ?»; 12 находок
  `unsafe regex escaping` security-oracle #767 закрыто, оставшиеся 58
  относятся к #861. Обновлены `test_nul_contract`, golden
  `apus-026-string-regex-nul`, `docs/parser3-diff.md`, `skills/parser3-apus`;
  исправление вошло в состав патча `0009-nul-bytes-are-data` (#862).

- untaint `L_JS`/`L_JSON` при UTF-8 source/client проверяет UTF-8 и заменяет
  невалидные последовательности на U+FFFD: `case '\xFF'` в JS и сырые
  невалидные байты JSON устранены, U+2028/U+2029 по-прежнему экранируются;
  HTML/XML и путь с не-UTF-8 client charset не меняются. Строгий UTF-8
  включён в oracle-проверки теста без исключения для `0xFF`, обновлены
  golden `apus-019-string-json-malformed-utf8` и `apus-022-string-escape`,
  upstream-результаты 339/343 и `docs/parser3-diff.md`; исправление вошло
  в состав патча `0010-utf8-malformed-robustness` (#824).
- `CORD_fill_proc()` и `CORD_batched_fill_proc()` больше не пишут в буфер при
  нулевом лимите или исчерпанном `count`: при `count>=len` функции возвращают
  1 и не обращаются к `s`/`buf`. Усечённое копирование на ненулевом лимите
  и коды возврата для короткой строки, строки длины `len` и длинной строки
  сохранены; `CORD_fill_buf()` с нулевым лимитом на function-backed CORD
  не пишет в буфер. Пометка `#811` в `test_apus_string_core` заменена
  регрессиями, обновлены `docs/parser3-diff.md`; исправление вошло в состав
  патча `0008-cord-memory-safety` (#811).
- `CORD_concatenation_protect()` снова проверяет
  `x && !CORD_IS_STRING(x) && IS_RW_CONCATENATION(x)`: плоские CORD-строки
  с байтом `0x01` во второй позиции больше не воспринимаются как RW-узлы
  и не портятся, `CORD_EMPTY` безопасен. `CORD_cat(CORD_EMPTY, строка)`
  сохраняет строку, настоящие RW-узлы по-прежнему переводятся в read-only.
  Снята пометка `#810` в `test_apus_string_core`; из `docs/parser3-diff.md`
  убрано ограничение oracle для `cord_headers` и добавлено ожидаемое
  изменение; исправление вошло в состав патча `0008-cord-memory-safety`
  (#810).
- `Charset::calc_escaped_length_UTF8()`/`calc_JSON_escaped_length_UTF8()`
  учитывают фактический размер записи `escape`/`escape_JSON`: для malformed
  последовательностей, декодируемых выше U+FFFF, резервируется 12 байт под
  surrogate pair. Переполнение буфера и `Charset::escape buffer overflow` на
  `\xEF\xFF\xFF` и других невалидных входах устранены; вывод на валидном
  UTF-8 и однобайтных charset-ах не изменился. Убраны обходные ограничения
  `#809` в тестах, добавлены проверки `calc_*` на malformed/legacy/truncated
  входах и untaint `L_HTTP_COOKIE`/`L_JSON` с не-UTF-8 client; обновлены
  `docs/parser3-diff.md`; исправление вошло в состав патча
  `0010-utf8-malformed-robustness` (#809).
- `skipUTF8Char()`, `lengthUTF8()`, `getUTF8BytePos()` и `getUTF8CharPos()`
  больше не читают за границей `srcEnd` на обрезанном в конце UTF-8:
  проверка границы и длины последовательности выполняется до доступа
  к байту, неполная последовательность не считается символом,
  `String::length(utf8)`/`mid`/`right` работают с префиксом до неё,
  `pos`/`rpos` при совпадении только внутри обрезанного хвоста возвращают
  `STRING_NOT_FOUND`, а `getUTF8CharPos` по-прежнему бросает
  `Error conversion byte pos to char pos`. `skipUTF8Char` больше не считает
  NUL концом строки. Добавлены `test_utf8_truncated_bounds`, обновлены
  `test_utf8_matrix_and_caches`, golden `apus-019-string-json-malformed-utf8`
  и `docs/parser3-diff.md`; исправление вошло в состав патча
  `0010-utf8-malformed-robustness` (#815).
- `Charset::escape`/`escape_JSON` согласованы с расчётом на NUL:
  `need_json_escape()` не считает NUL управляющим JSON-символом, поэтому
  `calc_JSON_escaped_length` для UTF-8 и однобайтных charset-ов равна
  фактической длине. `test_charset_calc_lengths` проверяет равенство на NUL
  и байтах 0–255 и результат `escape`/`escape_JSON` для NUL,
  `test_charset_extended` включает байт 0,
  `test_security_oracle_extended` проверяет байты 1–255,
  `test_nul_contract` — UTF-8, windows-1251, cookie с charsets
  и не-UTF-8 JSON (replacement `?`). Валидатор percent-вывода
  в стенде и harness допускает replacement `?` в Set-Cookie (только для
  NUL) и в JSON при не-UTF-8 client charset; обновлены
  `docs/parser3-diff.md`; исправление вошло в состав патча
  `0009-nul-bytes-are-data` (#813).
- `Charset::transcode` обрабатывает NUL по длине в обоих направлениях:
  `readChar()`/`readUTF8Char()` больше не считают NUL концом строки, предрасчёт
  `transcodeToUTF8`/`transcodeFromUTF8` включает NUL и даёт длину не меньше
  фактической записи, `transcodeToUTF8` проверяет границу перед replacement и возвращает
  `-1` при нехватке места. NUL в UTF-8→windows-1251 остаётся байтом `0`,
  в windows-1251→UTF-8 заменяется на `?`, хвост сохраняется;
  `Charset::escape`/`escape_JSON` теперь обрабатывают NUL с существующей
  семантикой replacement `?` (согласование `calc_*` — #813). Обновлены
  `test_nul_contract` и `test_charset_calc_lengths`; исправление вошло
  в состав патча `0009-nul-bytes-are-data` (#829).
- NUL в untaint больше не обрывает строку: `CORD_ec_flush_buf()` строит CORD
  через `CORD_from_fn()` для буфера с NUL, а ветки языков применяют
  представление NUL по контракту #830 (JSON UTF-8 — `\u0000`, XML — `!`,
  file-spec — `_00`, JS — `\x00`, URI и cookie без charsets — `%00`, HTML,
  HTTP-header, mail-header, SQL, regex и parser-code — `?`,
  `as-is`/`clean`/`optimized-as-is` сохраняют сырой NUL, а
  `optimized-html`/`optimized-xml` используют правила HTML/XML).
  `pa_mail_header_encode()` и
  `pa_mail_header_strdup()` работают по длине, path safety кодирует NUL как
  `_00` и сохраняет хвост; не-UTF-8 JSON и cookie с charsets
  обработаны в #813/#829. Обновлён `test_nul_contract`; исправление вошло
  в состав патча `0009-nul-bytes-are-data` (включая #831), обновлены
  `docs/parser3-diff.md` и `skills/parser3-apus` (#830).
- `^string:unescape` и `^string:js-unescape` больше не теряют NUL и хвост
  строки: `unescape_chars()` получила out-параметр фактической длины, поэтому
  результат сохраняет байты (`A\0B`, ведущий `%00AB`) целиком;
  `String::Body::cstr()` не кэширует плоскую CORD-копию с NUL, а
  `CORD_ec_flush_buf()` строит корректный CORD для буфера с ведущим NUL.
  Вызывающие (`string.C`, `pa_vform.C`, `pa_vcookie.C`, `pa_http.C`)
  используют длину и сохраняют NUL в значениях формы и cookie;
  `canonical_path`/`uri_to_path()` сохраняют C-string семантику пути.
  Добавлены golden `apus-025-string-unescape-nul`, shell-тест
  `unit/sh/t-unescape-nul.sh`, обновлены ограничения в `docs/parser3-diff.md`;
  исправление вошло в состав патча `0009-nul-bytes-are-data` (#831).
- Выход за границы кэша `CORD_chars`: `cord_chars_cache` объявлен как
  `[256][15]`, а кэшировались длины 1–15, поэтому `CORD_chars(c,15)` читал и
  писал `cord_chars_cache[...][15]` за пределами массива: OOB-чтение и запись,
  undefined behavior и возможный неверный указатель. Размер кэша увеличен до
  `[256][16]`; результаты и представление CORD для всех длин не изменились.
  Добавлены golden `apus-021-cord-chars-cache-len15`; исправление вошло
  в состав патча `0008-cord-memory-safety` (#778).
- Выход за границы и исключение в `change_case_UTF8` (`^string.upper[]`/`lower[]`)
  на обрезанном и невалидном UTF-8: функция проверяет доступные входные байты
  и место в выходном буфере, обрезанные хвосты и байты `0x80`–`0xBF` копирует
  байт-в-байт, а полные последовательности с несовпадающей длиной результата
  по-прежнему завершает ошибкой `end pointers do not match` без выхода за
  границы. Результат остаётся
  NUL-терминирован по индексу `length()`, поведение валидного UTF-8 не
  изменилось, исключение `end pointers do not match` на `0x80` устранено.
  Добавлены golden `apus-020-string-change-case-malformed-utf8`; исправление
  вошло в состав патча `0010-utf8-malformed-robustness` (#776).
- Пустой результат экранирования в `untaint` (`Charset::escape()`/`escape_JSON()`
  на обрезанной UTF-8-последовательности при клиентской кодировке, отличной
  от UTF-8, либо в значении cookie) больше не превращается в невалидный CORD:
  `to_string` пропускает пустую C-строку как `CORD_EMPTY` через `AS_CORD()`,
  поэтому assert `Body(CORD)` в debug-сборке, чтение за границей буфера и падение
  в release устранены. Поведение на валидных входах и на обрезанном хвосте
  не изменилось. Добавлены golden `apus-019-string-json-malformed-utf8`;
  исправление вошло в состав патча `0008-cord-memory-safety` (#775).
- Гонка ленивой инициализации таблицы имён taint-языков
  `Name2lang_hash` в `String::name2lang`/`String::lang2name`: одновременные
  первые вызовы в потоках встроенного httpd могли дважды инициализировать
  таблицу и читать её без синхронизации. Инициализация переведена на
  `SYNCHRONIZED`/`global_mutex`, исключение `invalid taint language`
  остаётся вне блокировки; поведение и тексты ошибок не изменились.
  Добавлены standalone-патч `0007-name2lang-race`, его описания
  `.md`/`.textile` и строка в `upstream-patches/README.md` (#768).

### Изменено

- Строковое ядро: `String::replace(const Dictionary&)` для одного правила собирает результат в один GC-буфер за два прохода по исходной строке (`strstr`), перенося языковые фрагменты по длине без промежуточных `String::Body` и CORD-склейки; вставленный текст не сканируется повторно; перекрывающиеся вхождения, длинные шаблоны, удаление, пустой `from` и табличная форма с первой совпавшей строкой и `starting_line_of` сохранены. Встроенный NUL в исходной строке и замене сохраняется через `pa_body_from_chars`; taint/языки и `L_OPTIMIZE_BIT` не менялись; многорядный путь `first_that_begins`/`starts` не затронут. На `tools/bench-parser3.sh` (`--repeats 5 --warmup 1`) `data.data_replace` 14,5→11,8 мс, `data` 171→169 мс; остальные сценарии и named metrics в пределах guardrails, RSS `data` снизился, размер бинарника 3 553 064 Б не изменился; добавлены `replace_fast_paths` и golden `apus-028-string-replace`; unit, golden, differential #767, security-oracle #766, ASan+UBSan и Docker — OK (#877).

- Строковое ядро: `pa_base64_decode` декодирует группы из 4 допустимых base64-символов быстрым путём без посимвольного `switch`, когда `state==0` и все четыре ранга лежат в 0–63; whitespace, `=`, невалидные символы в режиме non-strict, точные ошибки `BASE64_FORMAT` и режимы `strict`/`pad` по-прежнему разбирает исходный автомат. Энкодер, алфавиты standard/url-safe, `wrap` (новые строки после 19 групп), `pad(false)`, нормализация переводов строк (`fix_line_breaks`), NUL-контракт C++ API и `_base64` (`strlen`, отказ при NUL в декодированной строке) сохранены. На `tools/bench-parser3.sh` (`--repeats 5 --warmup 1`) `strings.base64` 13,3→9,3 мс, `strings` 228,1→228,4 мс; остальные сценарии и named metrics в пределах guardrails, RSS и размер бинарника 3 553 064 Б не выросли; добавлены `base64_fast_paths` и golden `apus-027-string-base64`; unit, golden, differential #767, security-oracle #766, ASan+UBSan и Docker — OK (#876).

- Строковое ядро: `change_case_UTF8` для ASCII-символов использует быстрый путь по указателю таблицы `UTF8CaseToUpper`/`UTF8CaseToLower` вместо бинарного поиска по `UTF8CaseTable`; для нестандартных таблиц остаётся прежний бинарный поиск. Не-ASCII BMP/astral, malformed и обрезанный UTF-8, legacy-последовательности, NUL (`?`), контракт `end pointers do not match` и in-place `String::change_case` сохранены. На `tools/bench-parser3.sh` (`--repeats 5 --warmup 1`) `strings.upper` 30,8→12,0 мс, `strings.lower` 35,2→12,4 мс, `strings` 272→229 мс; остальные сценарии и named metrics в пределах guardrails, RSS и размер бинарника не выросли; добавлены проверки ASCII 0–127, NUL и нестандартной таблицы в unit, golden, differential #767, security-oracle #766, ASan+UBSan и Docker — OK (#875).

- Строковое ядро: `Charset::escape` для коротких строк (до 1024 байт) экранирует в стековый буфер с запасом 3 байта на вход для UTF-8 и 12 байт для табличных charset-ов и отдаёт точную GC-копию одним проходом, без предрасчёта `calc_escaped_length`/`calc_escaped_length_UTF8`; длинные строки идут прежним путём, семантика JS/JSON, malformed/обрезанного UTF-8, NUL и `U+2028`/`U+2029` сохранена. На `tools/bench-parser3.sh` (`--repeats 5 --warmup 1`) `strings.js_escape` 19,9→14,8 мс, `strings` 278→269 мс; остальные сценарии и named metrics в пределах guardrails, RSS и размер бинарника не выросли; добавлен `escape_fast_paths`, `unit`, golden, differential #767, security-oracle #766, ASan+UBSan и Docker — OK (#873).

- Строковое ядро: `Charset::transcodeToUTF8`/`transcodeFromUTF8` обрабатывают короткие строки одним проходом через стековый буфер и быстрый UTF-8-цикл (без проверок границ при гарантированном запасе), откатываясь к прежнему предрасчёту длины для длинных строк; `unescape`-хендлер пропускает `unescape_chars` без escape-последовательностей и избегает лишней CORD-обёртки для результата без NUL; в `untaint` JS/JSON при source не в UTF-8 безопасные байты копируются сериями. Семантика всех charset-ов, malformed/legacy UTF-8, surrogate, NUL, `unescape` URI/JS/cookie/форм и текстов ошибок сохранена. На `tools/bench-parser3.sh` (`--repeats 5 --warmup 1`) `strings.charset_1251_to_utf8` 46,4→14,6 мс, `strings.charset_utf8_to_1251` 52,9→13,1 мс, `render_charset_1251_to_utf8` 17,8→15,1 мс, `render_charset_utf8_to_1251` 22,3→19,0 мс, `data_charset_1251` 5,9→5,2 мс, `data_charset_utf8` 6,9→5,6 мс, `strings` 353→280 мс; остальные сценарии и named metrics в пределах guardrails, RSS снизился или не вырос, размер бинарника 3 553 064 Б не изменился; добавлен `transcode_and_unescape_fast_paths` (включая одиночные 0x80–0x9F), `unit`, golden, differential #767, security-oracle #766, ASan+UBSan и Docker — OK (#872).

- Строковое ядро: `untaint` HTML/URI/as-is обрабатывает непрерывные листья CORD пакетно, без копирования всего фрагмента и посимвольного `CORD_pos_fetch`/`CORD_next`; HTML экранирует специальные символы одним `ec_append_bytes` на замену, URI пишет безопасные ASCII-серии пакетно и проверяет `uri_safe_ascii` напрямую, as-is копирует не-whitespace серии с сохранением `L_OPTIMIZE_BIT`; семантика HTML/URI/as-is, whitespace-оптимизации, NUL, client charset и языковых границ сохранена. На `tools/bench-parser3.sh` (`--repeats 5 --warmup 1`) `render_html` 136,6→120,8 мс, `untaint_html` 19,1→13,3 мс, `untaint_uri` 27,5→22,8 мс, `untaint_as_is` 19,1→6,1 мс, `render` 352→324 мс, `strings` 385→362 мс; остальные сценарии и named metrics в пределах guardrails, RSS снизился, размер бинарника 3 553 064 Б не изменился; добавлен `untaint_html_uri_as_is_batch`, `unit`, golden, differential #767, security-oracle #766, ASan+UBSan и Docker — OK (#871).

- Строковое ядро: `getUTF8BytePos`/`getUTF8CharPos` считают ASCII-серии пакетно по 8 байт через `uint64_t`/`memcpy` и обходят остальные последовательности по таблице `gUTFBytes`, а `String::pos` ищет подстроку в плоских CORD без NUL-байтов через `strstr` (остальные случаи идут через `CORD_str`); смещения, `STRING_NOT_FOUND` и поведение на обрезанном и невалидном UTF-8, NUL и CORD-разрывах сохранены. На `tools/bench-parser3.sh` (`--repeats 5 --warmup 1`) `strings.mid` 64,5→25,0 мс, `strings.pos` 32,3→24,9 мс, `data.data_pos` 63,8→39,6 мс, `strings` 421→378 мс, `data` 200→175 мс; временный микрозамер `rpos` 168,0→51,8 мс; остальные сценарии и named metrics в пределах guardrails, RSS в пределах spread, размер бинарника 3 553 064 Б не изменился; добавлен `utf8_position_fast_paths`, `unit`, golden, differential #767, security-oracle #766, ASan+UBSan и Docker — OK (#870).

- Строковое ядро: `lengthUTF8` считает длину UTF-8 пакетно для ASCII-серий по 8 байт (проверка старших битов через `uint64_t`) и обходит строку без посимвольного `skipUTF8Char`; не-ASCII, legacy 5–6-байтные последовательности, обрезанные и malformed хвосты, NUL и CORD-разрывы дают прежнюю длину. На `tools/bench-parser3.sh` (`--repeats 5 --warmup 1`) `strings.length` 88,0→35,9 мс, `strings` 485→430 мс; остальные сценарии и named metrics в пределах guardrails, RSS не вырос, размер бинарника 3 553 064 Б не изменился; добавлен `length_utf8_ascii_scan`, `unit`, golden, differential #767, security-oracle #766, ASan+UBSan и Docker — OK (#869).

- Строковое ядро: `untaint` JS/JSON при UTF-8 source валидирует и выводит фрагмент без `body->fetch`/`CORD_pos` на каждый байт: обход идёт по непрерывному буферу с ASCII fast path и пакетной записью в `CORD_ec` (`ec_append_bytes`), а `to_string` пишет экранированные строки в буфер вместо `CORD_ec_append_cord` на каждый escape. На `tools/bench-parser3.sh` (`--repeats 5 --warmup 1`) `strings.untaint_json` 74,4→18,1 мс, `render_json` 52,5→38,2 мс, `render_js` 49,0→34,4 мс, `render` 394→351 мс, `strings` 553→481 мс; RSS `strings`/`render` снизился, `data` 213 504→213 520 КБ в пределах spread; размер бинарника 3 553 096→3 553 064 Б; добавлен `untaint_utf8_buffered_paths`, `unit`, golden, differential #767, security-oracle #766, ASan+UBSan и Docker — OK (#868).

- Свёрнуты upstream-патчи 0008–0017 в три тематических патча:
  `0008-cord-memory-safety` (0008+0010+0015+0016),
  `0009-nul-bytes-are-data` (0011+0012) и
  `0010-utf8-malformed-robustness` (0009+0013+0014+0017). При перенумерации
  номера 0008–0010 переиспользованы до переноса ветки в `apus-dev`, описания
  и README обновлены, старые упоминания в записях `[Не выпущено]` переписаны
  на новые имена (#866).

## [0.8.0] - 2027-01-01

### Исправлено

- Вендорная `libcrypto.so.3` снова собирается с полным экспортируемым ABI
  OpenSSL 3.x (`shared no-tests no-apps no-docs`): компактный набор с
  `no-ocsp` и другими `no-*` подменял системную `libcrypto` для загружаемой
  через `dlopen` системной `libssl.so.3` из `libcurl` и ломал `^curl`
  ошибкой `undefined symbol: OCSP_RESPID_free, version OPENSSL_3.0`.
  Добавлены проверка ABI в CI (`tools/apus/check-openssl-abi.sh`),
  smoke-проверка `linux-x86_64` в `dist-smoke.sh` (загрузка системного
  `libcurl` с OpenSSL), правило в ADR 0021 и обновлены `lib_src/README.md`,
  `tools/apus/vendored.sh` (#671).
- `apusNet:parseURL` разбирает порт любой длины без переполнения: снимает
  ведущие нули, принимает `1..65535`, а порт вне диапазона даёт пустой
  `port` при разобранном authority; schemeless-эвристика `host:port` работает
  с длинной записью (#714).
- `apus/crypto`: расшифровка GCM и Кузнечик-MGM пишет plaintext только
  после проверки tag и затирает временный буфер; ошибки getter-функций
  для file-скалярных опций пробрасываются, а неизвестный формат `digest`
  отклоняется ошибкой класса (#709).

### Изменено

- `apus/crypto:tokenInfo` возвращает ключи `ivLen`, `tagLen` и `bodyLen`
  вместо `ivlen`, `taglen` и `bodylen` (ADR 0020); старые ключи удалены
  без алиасов (#707).
- `apus/crypto`: нестроковые значения `$.mode`, `$.format` и `$.charset`
  (а также `$.format` в `aesDecrypt`/`gostDecrypt`) отклоняются с ошибкой
  `apus.crypto.argument.invalid` и статическими сообщениями класса вместо
  `parser.runtime`; для `$.charset` добавлено сообщение
  `apus/crypto: charset must be a string` (#706).
- `apus/crypto` строго нормализует `secret` из исходной кодировки в UTF-8:
  невалидный UTF-8 и непереводимые байты отклоняются с ошибкой
  `apus.crypto.argument.invalid` и статическим сообщением без значения
  секрета, поэтому разные непереводимые секреты больше не дают одинаковый
  ключ HKDF (#705).
- При сборке с `--lto` в строку версии (`parser3 -h`, `$env:PARSER_VERSION`)
  добавляется токен `lto` перед `openssl/<ver>`; `apus build --lto` и
  `tools/windows/build.sh --lto` передают `configure` `APUS_LTO=1`, без
  флага токена нет. `dist-smoke.sh` требует `lto` в версии проверяемого архива
  (релизные архивы собираются с `--lto`); `unit/test_version.C` и
  `unit/test_version_lto.C` проверяют согласованность макроса и токена в обоих
  состояниях (#671).
- Справочник операторов разделён: `docs/apus_operators.*` содержит только
  классы и методы форка, `docs/operators_additions.*` — уточнения, закрытые
  наборы опций и добавления для встроенных классов. Генератор каталога
  читает `parser3/operators.txt`, `docs/operators_additions.txt` и
  `docs/apus_operators.txt`, а `npm run catalog:drift` проверяет актуальность
  `builtin.json` (#678).

## [0.7.1] - 2026-12-29

### Изменено

- Standalone-патч `0004-new-delete-abort` выведен из активных после отказа
  upstream: ловушка `new_disabled()` намеренная, а чистый upstream собирается
  с `-D_GLIBCXX_ASSERTIONS` без патча; флаг в `apus build` окончательно не
  включается, код криптоадаптеров остаётся на `std::string`. ADR 0018,
  `docs/development.md`, план и исследование 366 исправлены (#644).
- Правило об отказе от `_GLIBCXX_ASSERTIONS` зафиксировано в `AGENTS.md`,
  ADR 0018, `docs/development.md`, `docs/research/366-hardening-flags.md`,
  `docs/plan/parser3-apus.md` и `upstream-patches/README.md`: отклонены
  локальный `PA_CHECK_REGULAR_ALLOC_UNAVAILABLE` и переход криптоадаптеров,
  политики `apus_crypto_policy` и криптоядра на `String`/`gc_allocator`,
  а форк не меняет `pa_memory.h` в upstream (#662).
- Добавлен standalone-патч `0006-base64-signed-overflow`: в `pa_base64_decode`
  накопитель `saved` объявлен как `unsigned int` и сбрасывается после группы
  и паддинга, а таблица алфавита выбирается по символу в позиции 62
  (`options.abc[62] == '-'`), а не по сравнению указателей; патч устраняет
  переполнение `signed int` и неверное декодирование base64 в сборке с LTO;
  описания `.md`/`.textile` и индекс `upstream-patches/README.md` обновлены
  (#631, #634).
- Синхронизация с upstream [master@8e90facf](https://github.com/artlebedev/parser3/commit/8e90facf6f53cc24d6ff7c5382ceac2ffd64b5e3)
  (2 коммита с `1f79c9d9`, tip от 2026-12-27, версия upstream остаётся
  `3.5.2rc`). `^math:convert[;$.format[file]]` с пустым входом возвращает
  пустой бинарный tainted-файл. `^file::base64[encoded; $.content-type[...] $.pad(bool) $.strict(bool) $.url-safe(bool)]`
  принимает опции без режима и имени файла; исправлены `operators*.txt`
  и тесты `389`/`397` (#640).

## [0.7.0] - 2026-12-28

### Добавлено

- Релизные артефакты Apus: команда `./apus dist` упаковывает готовый `bin/` в
  архив с именем `apus-<X.Y.Z>-<platform>.<ext>`, а workflow
  `.github/workflows/apus-release.yml` собирает архивы для `linux-x86_64` и
  `windows-ucrt64-x86_64` с production profile и `--lto`,
  прогоняет тесты и smoke-проверку распакованных архивов, формирует
  `SHA256SUMS` и по тегу `v*` создаёт GitHub Release с двумя архивами и
  `SHA256SUMS`; `workflow_dispatch` собирает архивы и `SHA256SUMS` без
  Release. Windows-сборка получила `--lto` и подготовку входных файлов для
  упаковки, Linux собирается в `debian:bookworm-slim`; релизная публикация
  для macOS arm64 временно приостановлена: job `macos` с
  `MACOSX_DEPLOYMENT_TARGET=13.0` убран из `apus-release`; `unit-macos` остаётся
  в `platforms.yml`, но его отмена со стороны GitHub из-за нехватки macOS-раннеров не
  блокирует платформенную стадию (реальное падение тестов блокирует);
  локальные `apus build` и `./apus dist --platform macos-arm64` сохраняются. Возврат macOS в релиз — отдельным PR по решению владельца;
  перед каждым релизом владелец решает, пытаться ли выпускать macOS; если
  macOS включена в релиз, её сборка не блокирует релиз Linux и Windows. README переведён на установку из архивов,
  ADR 0012 переведён в статус superseded, добавлен ADR 0022, зафиксированы минимумы
  glibc/`GLIBCXX` со ссылкой на #605 (#599, #632).
- Встроенный класс `string`: методы `startswith[prefix]` и `endswith[suffix]`
  проверяют начало и конец строки, а `removeprefix[prefix]` и
  `removesuffix[suffix]` удаляют одно вхождение префикса/суффикса (семантика
  Python, только строка: массив неоднозначен при удалении). Сравнение точное,
  регистрозависимое, побайтовое, в source-кодировке; аргумент
  `startswith`/`endswith` — строка или массив значений с ленивой проверкой до
  первого совпадения; пустой префикс/суффикс всегда совпадает, пустой массив
  даёт `false`. Методы входят в Apus-патч; для upstream подготовлен
  standalone-патч `0003-string-boundary-methods`; golden-тесты
  `parser3/tests/900.html` и `901.html`. Обновлены README, справочник
  operators, скилл и каталог VS Code (#590).

### Изменено

- Добавлен standalone-патч `0005-buildall-hardening-lto`: `buildall`
  по умолчанию включает hardening для исходников Parser3 на Linux
  (`-D_FORTIFY_SOURCE=3` с откатом до `=2` по пробнику,
  `-fstack-protector-strong`, полный RELRO/BIND_NOW) и `-fstack-protector-strong`
  на macOS, а флаг `--lto` включает LTO для C++ с пробником компиляции,
  линковки и запуска; описания `.md`/`.textile` и индекс
  `upstream-patches/README.md` обновлены (#606).

- В `apusArgparse` и `apusNet` ручные проверки префиксов и суффиксов заменены
  методами `string` `startswith`, `endswith` и `removeprefix` из #590 без
  изменения поведения; в `lab/README.md` зафиксировано требование к Parser3:
  Apus 0.7.0+ или сборка `apus-dev` (#602).

- `apus/crypto:digest` с `$.format[file]` возвращает tainted `VFile` (как
  `math:digest`), чтобы дайджест из недоверенных данных не попадал
  в clean-контекст; `hex`/`base64` остаются clean. Добавлен golden
  `apus-017-digest-file-taint`, обновлены `apus-016-crypto-digest`,
  документация, справочник operators и скилл (#608).

- Временные буферы `apus/crypto:digest` и HMAC затираются на путях
  ошибок (#609).

- В `docs/legacy.md`, `docs/crypto.md`, справочник operators и скилл добавлены
  предупреждения о неверном использовании `apus/legacy` (padding oracle,
  только миграция, не для недоверенных токенов) и об ограничении частоты
  и числа одновременных проверок Argon2id (#610).

- Production profile теперь включает `--lto`: штатная и CI-сборка идут
  с `./apus build --strip --lto --with-amqp --with-redis`, LTO применяется
  только к C++-коду Parser3. Файлы `docker/baseline*.txt` получили новые
  метрики LTO-профиля, а size gate больше не пропускает LTO-профиль без
  своего baseline (#603).

- Standalone-патчи в `upstream-patches/` получили сквозную нумерацию:
  `0001-sha2-strict-aliasing` сохраняет номер `0001`, бывший
  `0001-macos-response-timeout` перенумерован
  в `0002-macos-response-timeout`, активный патч переименован
  в `0003-string-boundary-methods`; правило закреплено
  в `docs/agents/upstream-patch.md`. Добавлен standalone-патч
  `0004-new-delete-abort`: `new_disabled()` и `delete_disabled()` вызывают
  `abort()` вместо неопределённой ссылки, что разблокирует сборку дерева
  с `-D_GLIBCXX_ASSERTIONS`; C-аллокаторы сохраняют линковочные ловушки (#384).

- `lab/argparse`: тип ошибки пользовательского `type`-колбэка
  `apus.argparse.argumentTypeError` переименован в `apus.argparse.type.invalid`
  без алиаса; сообщение берётся из `.comment`, а если он пуст — из
  `.source`. Управляющее `apus.argparse.exit` не изменилось: статус
  в `.source`, Python-совместимый текст в `.comment`. Типы собственных
  исключений lab-классов приведены к стилю типов apus, правило закреплено
  в ADR 0008, `AGENTS.md`, README модулей и скилле `parser3-apus` (#598).

- Windows CI и локальная сборка переведены с MSYS2-окружения `MINGW64` (msvcrt) на `UCRT64` (UCRT). Job’ы `windows-msys2` и `windows-full` используют `msystem: UCRT64` и пакеты `mingw-w64-ucrt-x86_64-*`; `tools/windows/build.sh` по умолчанию берёт префикс `/ucrt64`, `docs/development.md` описывает окружение UCRT64. Ключ кэша OpenSSL в `platforms.yml` сменён на `...-ucrt64-openssl-...`, чтобы не восстанавливать сборку от MINGW64 (#596).

- `apus/crypto` и `apus/legacy`: собственные исключения получили префиксные типы
  `apus.<class>.<область>.<вид>` вместо `parser.runtime` — например,
  `apus.crypto.p3c.authentication`, `apus.crypto.p3c.invalid`,
  `apus.crypto.argument.invalid`, `apus.crypto.argon2id.invalid`,
  `apus.crypto.charset.unknown`, `apus.crypto.backend.failed`,
  `apus.crypto.backend.unavailable`, `apus.legacy.argument.invalid`,
  `apus.legacy.authentication`, `apus.legacy.backend.failed`. Тексты
  комментариев и `source` не изменились; `base64.format`, `parser.interrupted`
  и ошибки фреймворка сохранили типы. Правило и словари закреплены в ADR 0008,
  обновлены `AGENTS.md`, `docs/crypto.md`, `docs/legacy.md`, golden-тесты и unit-тесты (#589).

- PR CI разделён на Linux-прогон и платформенную стадию: `.github/workflows/ci.yml` на push в PR запускает Linux и быстрые проверки (`linux-amd64`, `unit-linux`, `lint`, `harness-sh`, `reference`, `vscode-*`, `catalog-drift`, `skills-check`), а Windows (`windows-msvc`, `windows-msys2`, `windows-full` при Windows-путях) и `unit-macos` вынесены в `.github/workflows/platforms.yml` и запускаются один раз на финальном HEAD перед merge через `workflow_dispatch`. Агрегатор `ci` остался единственным required check; правка `ci.yml` без Windows-путей не запускает `windows-full`. В `linux-amd64` образ собирается через buildx с кэшем слоёв GitHub Actions, а вендорные библиотеки кэшируются через `actions/cache`. `apus-implement` и `AGENTS.md` описывают локальный цикл ревью без промежуточных push, один финальный push, один финальный CI и платформенную стадию (#593).

- Бенчмарки `apus/crypto` и Parser3 убраны из PR CI: шаги `Crypto benchmark`
  и `Parser3 benchmark` в job `linux-amd64` больше не запускаются, потому что
  были информационными и не влияли на статус проверки. Скрипты
  `tools/bench-crypto.sh` и `tools/bench-parser3.sh`, docker-обёртки,
  фикстуры и shell-тесты сохранены для ручного запуска; обновлены
  `docs/crypto-bench.md`, `docs/parser3-bench.md` и `docker/README.md` (#591).

- Синхронизация с upstream [master@1f79c9d9](https://github.com/artlebedev/parser3/commit/1f79c9d945e3de72b8fd7fe5460dc8d5ddc76715)
  (48 коммитов с `7e6f31f4`, tip от 2026-12-27, `v3.5.1-770-g1f79c9d94`,
  версия upstream остаётся `3.5.2rc`). `$MAIN:TAINTED-FILE-PATH-SAFETY`
  (`none|min|default|max`) задаёт, какие символы tainted-частей файловых
  путей экранируются как `_XX`: по умолчанию `\` (вне Windows) и управляющие
  символы, `max` дополнительно `/`, `\` и `..`; taint-проверки игнорируют
  флаг оптимизации пробелов. Файлы: `^file:canonical[path]` приводит путь к 
  каноническому веб-пути; `save` получили `$.bom(true)` для нового или
  пустого UTF-8-файла, BOM не дублируется; `^table.save[append]` проверяет и 
  пишет файл под одной блокировкой и добавляет имена столбцов только в новый
  или пустой файл; исправлены `^file:find`/`move`/`copy`/`stat`/`::stat`/`::create`,
  `-d`/`-f`, чтение каталога как ошибка и `MAXPATH` 4096. В CGI/httpd
  повторяющиеся заголовки склеиваются, ответы 204/304 идут без тела и 
  `Content-Length`, `Range` учитывает явный статус и регистр единицы,
  `$response:location` не затирает явный статус, исправлены загрузка
  `auto.p` из `document_root` и нормализация URI; в memcached лимит ключа
  250 байт и отказ от ключей с пробелами и переводами строк. Обновлены
  upstream-тесты (включая 489, console/003–004 и httpd/060–065),
  `operators*.txt`, скилл и каталог VS Code (#586).

### Исправлено

- В `pa_base64_decode` сдвиг `saved` на длинных base64-строках сделан
  беззнаковым с явным сбросом после группы и паддинга; устраняет переполнение
  `signed int` (#629).
- В `pa_base64_decode` алфавит выбирается по символу, а не по сравнению
  указателей; устраняет неверное декодирование base64 в Windows-сборке
  с `--lto` (#634).
- `apus dist` на Windows принимает вывод `unzip -Z1` с CRLF и не теряет
  обязательные runtime DLL при проверке архива (#636).

## [0.6.0] - 2026-12-26

### Добавлено

- `apus/crypto`: метод `digest` — дайджесты `md5`, `sha1`, `sha256`, `sha512`
  и Стрибог-256/512 (ГОСТ Р 34.11-2012, RFC 6986). Алгоритмы берутся
  через OpenSSL `EVP_MD_fetch`, HMAC считается по RFC 2104 поверх того же
  `EVP_MD`; поддержаны форматы `hex`/`base64`/`file` и ключ строкой или
  `VFile` (включая пустой и длиннее блока). `streebog-*` при первом вызове
  лениво загружают `gostprov` и при его недоступности дают статическую
  ошибку `apus/crypto: GOST provider is not available`; результат clean,
  ошибки статические по ADR 0008. Golden `apus-016-crypto-digest`,
  unit-векторы RFC 4231, 6986 и 7836, shell-тест недоступного провайдера;
  обновлены документация, справочник operators, скилл и каталог VS Code (#521).
- Вендоринг OpenSSL 3.5.10 LTS и `gost-engine` v3.0.5 (с `libprov` под CC0)
  в `lib_src/`; `./apus build` собирает `libcrypto` и `gostprov` офлайн, без
  системного OpenSSL и `libssl-dev`, и кладёт runtime-библиотеки в `bin/lib`
  (Unix) или рядом с `parser3.exe` (Windows); `cmake` обязателен всегда;
  `check-links.sh` проверяет загрузку `libcrypto` из `bin/lib`, а
  `--print-config` и `receipt.txt` фиксируют версии вендорных компонентов
  (#519, ADR 0021).
- В строке версии (`bin/parser3 -h`, `$env:PARSER_VERSION`) вместо токена
  `openssl` печатаются `openssl/<ver>` и `gost-engine/<ver>` (например,
  `openssl/3.5.10 gost-engine/3.0.5`); версии берутся из имён вендорных
  архивов, сверяются с `OPENSSL_VERSION_STR` и проверяются в
  `unit/test_version` (#519).
- `apus/crypto`: ГОСТ Кузнечик-MGM (Кузнечик — ГОСТ Р 34.12-2015, RFC 7801; MGM — Р 1323565.1.026-2019, RFC 9058; `gostEncrypt`, `gostDecrypt`) в конверте
  P3C `algo=3` (keybits 256, IV/tag 16, HKDF info
  `P3C-GOST-KUZNYECHIK-MGM-256-v1`, AAD — заголовок) через вендорный
  `gost-engine`; провайдер `gostprov` грузится лениво из каталога бинарника,
  при недоступности — статическая `apus/crypto: GOST provider is not available`;
  версии и доступность провайдера отдаёт `${apus/crypto:versions}`; unit-вектор
  Р 1323565.1.026-2019, golden
  `apus-015-crypto-gost`, расширен `apus-010`; обновлены ADR 0010/0013/0020/0021,
  `docs/crypto.md`, справочник operators, скилл и каталог VS Code (#520).

### Изменено

- Ломающее изменение `apus/crypto`: методы `aesGenKey` → `genKey`,
  `p3cInfo` → `tokenInfo`, `argon2idCrypt` → `argonCrypt`,
  `argon2idVerify` → `argonVerify`; методы `opensslVersion`, `versions` и
  `gostAvailable` удалены. Версии и доступность ГОСТ-провайдера отдаёт
  статическое поле `${apus/crypto:versions}`: на каждое обращение оно
  возвращает новый hash с tainted `openssl` и `gostEngine` и clean
  `bool` `gostAvailable`, а чтение поля лениво загружает `gostprov`.
  Старые имена удалены без алиасов; алгоритм Argon2id, PHC-формат, лимиты,
  taint и тексты ошибок не изменились. Обновлены документация, скилл,
  каталог VS Code, фикстуры, golden и юнит-тесты, комментарии `Parser3:`
  в ref/ и референсы Python/Go (#551).
- `apus/crypto`: `argonCrypt`/`argonVerify` переведены с вендорного reference Argon2 на OpenSSL `EVP_KDF` `ARGON2ID` из вендорного OpenSSL 3.5.10 (`threads=1`, `lanes=p`); вендорный `parser3/src/lib/argon2` удалён, PHC-формат, лимиты, taint и ошибки валидации не изменились, ошибка OpenSSL теперь статическая `apus/crypto: OpenSSL Argon2id operation failed` (#523, ADR 0004).
- `tokenInfo`: `decryptMethod` для `algo=3` теперь `gostDecrypt` (было `kuzDecrypt`);
  `aesDecrypt` по-прежнему принимает только AES-конверты, а `gostDecrypt` —
  только Кузнечик-MGM (#520).

- `^apus/crypto:aesDecrypt` принимает P3C token строкой или файлом (`VFile`),
  как `tokenInfo`; тип результата по-прежнему определяется `dtype` конверта.
  Для недопустимого типа аргумента `aesDecrypt` и `tokenInfo` дают
  `apus/crypto: token must be string or file`, а `aesEncrypt` —
  `apus/crypto: data must be string or file` (#363).

## [0.5.0] - 2026-12-24

### Добавлено

- Полная сборка Parser3/Apus под Windows в MSYS2/MinGW: `tools/windows/build.sh`
  собирает Boehm GC и rabbitmq-c из `lib_src/`, использует PCRE2,
  libxml2/libxslt, hiredis и обязательный OpenSSL ≥ 3.0 из pacman, собирает
  Parser3 в копии `build/windows/parser3` и отключает safe mode (как в
  MSVC-сборке); `tools/windows/adapt-mingw.sh` применяет MinGW-адаптацию
  (`_MSC_VER` → `_WIN32`, `configure` и т. п.) к копии сборки с проверками
  шаблонов, не трогая отслеживаемый `parser3/` (ADR 0019);
  `parser3/tests/run_tests.cmd` принимает пути и `DIFF_DIR` из
  окружения и находит `diff.exe -b` в `PATH`, а фикстура `cat-windows.sh`
  использует `sh`/`cat` из `PATH` вместо путей Cygwin; добавлены
  `.gitattributes` с LF-концами строк (CRLF для `.cmd`/`.bat`) и известные Windows-отличия
  `docker/known-failures-windows.txt`; workflow `windows-full` запускает
  сборку и тесты по тегу `v*`, вручную, по Windows-специфичным изменениям и
  метке PR `ci:windows` (#45).
- `^apus/crypto:argon2id-verify` — проверка пароля Argon2id по полной
  хеш-строке за постоянное время через `CRYPTO_memcmp`; возвращает `bool`,
  неполная или битая хеш-строка отклоняется (ADR 0004); unit-тесты и golden
  `apus-012-crypto-argon2id-verify` (#364).
- `apus build --lto`: opt-in LTO только для C++-кода Parser3 (GCC, Clang,
  Apple Clang); `apus build` проверяет компиляцию и линковку; флаг отражается
  в `build:`/`--print-config`, `build/config-flags` и `build/receipt.txt`,
  LTO-профиль без baseline не сравнивается с обычным в size gate; отчёт по
  матрице `-O2`/`-O3` и LTO — в `docs/parser3-bench.md` (#345).
- `tools/bench-parser3.sh` и фикстуры `bench/parser3/`: воспроизводимый
  бенчмарк Parser3 для сравнения вариантов сборки по времени
  компиляции/выполнения, CPU, wall-clock, RSS и размеру бинарника; в CI
  запускается информационно (`continue-on-error`), методика и базовый отчёт —
  в `docs/parser3-bench.md` (#344).
- `upstream-patches/`: восстановлена папка самостоятельных патчей для
  `artlebedev/parser3` и процесс их подготовки в `docs/agents/upstream-patch.md`,
  `AGENTS.md`, `README.md` и `docs/plan/parser3-apus.md`;
  `upstream-patches/README.md` ведёт активный индекс и историю standalone-патчей
  с датами и ссылками на коммиты (#290).

### Изменено

- Синхронизация с upstream [master@7e6f31f4](https://github.com/artlebedev/parser3/commit/7e6f31f45f937f565f1350b6ef4fe421a35478d2)
  (7 коммитов с `5960f1ef6`, tip от 2026-12-23, `v3.5.1-722-g7e6f31f45`,
  версия upstream остаётся `3.5.2rc`). `$request:path` и проверка `/dir/`
  используют декодированный путь запроса, а `+` в пути запроса не
  преобразуется в пробел для `$request:path`, `^file:find` и файлов,
  отдаваемых httpd. Относительное имя в `^file:find` ищется от
  декодированного пути запроса. В CGI без `REQUEST_URI` и в ISAPI
  `PATH_INFO` для `$request:uri` кодируется как `REQUEST_URI`; CGI без
  `DOCUMENT_ROOT` требует, чтобы `PATH_INFO` начинался с `/`,
  а `REQUEST_URI` без ведущего `/` (в том числе пустой) заменяется на
  `PATH_INFO`. `VRequest` теперь хранит ссылку на `Request`,
  декодирование пути вынесено в `Request::uri_path()`, а `unescape_chars`
  использует явные флаги `Unescape_options`.
- `apus/crypto`: значения опций исполняются как код с защитой от `^break`,
  `^continue`, `^return` и изменения хеша опций во время обработки; общий
  хелпер `apus_options.h`; `resolve_charset_no_source` переведён на
  `pa_charsets.get_if_exists`; таймаут проверяется до и после Argon2id и AES.
  Добавлен golden `apus-013-crypto-options` (#467).
- Ломающее изменение `apus/crypto`: публичные методы переименованы в camelCase
  по ADR 0020 — `aesEncrypt`, `aesDecrypt`, `aesGenKey`, `genPassword`,
  `argon2idCrypt`, `argon2idVerify`, `opensslVersion`, `p3cInfo`; старые
  kebab-имена удалены без алиасов. `p3cInfo` возвращает `algoID`, `kdfID`,
  `decryptMethod` со значениями `aesDecrypt`, `kuzDecrypt`, `none`.
  У `apus/legacy` канонические методы `pgAESEncrypt`/`pgAESDecrypt`, старые
  `pg-aes-encrypt`/`pg-aes-decrypt` остаются временными алиасами, а ошибки
  всегда называют канонический `pgAESDecrypt`. Обновлены документация,
  скилл, каталог VS Code, фикстуры, тесты и комментарии `Parser3:` в `ref/`
  (#458).
- Синхронизация с upstream [master@5960f1ef6](https://github.com/artlebedev/parser3/commit/5960f1ef63bdd5685f793627096ec9a52f7d9c56)
  (51 коммит с `70fcc092a`, tip от 2026-12-22, `v3.5.1-715-g5960f1ef6`,
  версия upstream остаётся `3.5.2rc`). `$response:timeout` сообщает
  `parser.interrupted` и выполняет код `^try`/`^cache`, если нативный метод
  (`file::cgi`, `curl::load`) упал после таймаута со своим исключением.
  `@unhandled_exception` не сбрасывает `$response:untaint`, поля и заголовки
  при уже начатом ответе (`^response:stream`/websocket), а `^response:stream`
  и `^websocket:send` сохраняют пробелы на границах частей и пустую строку
  между SSE-событиями. В `^while` `^break` в условии завершает только текущую
  итерацию, `^continue` запускает следующую. Изменение коллекции в key-maker
  `^array.sort`/`^hash.sort`/`^table.sort` теперь приводит к исключению,
  `^table.sort` сортирует таблицу на месте. Исправлены `hash.foreach`,
  `^array.select` с `$.reverse`, `^array.compact[undef]`, `^hash.intersects`
  с `_default`, `^table.locate`, `^table.select` с отрицательным `$.offset`,
  `table.save[append]`, `^array.pop`, `^array.add`, а также операции `at`/`set`
  массивов и хешей. Числа `0x` без hex-цифр, `nan`, `inf` и значения вне
  диапазона отклоняются; `-0.00`, а также `^double.mod`, `^double.mul` и
  `^double.div` дают `0` вместо `-0`. Константы `math`/`xnode`
  неизменяемы, `^return(number)` и `^reflection:stack` копируют числовой
  литерал. `json:string` передаёт `_default`-обработчику `$options.indent`,
  позволяет менять сериализуемый массив и передаёт поля файла на уровень
  глубже. `^regex.create` с ошибкой опции сохраняет прежнюю регулярку, вызов
  конструктора как метода не ломает объект (`date`, `image`, `amqp`),
  `date.roll[TZ]` при ошибке сохраняет часовой пояс. Обновлены
  `image.text`/`length` в UTF-8, sqlite, base64, mail и amqp; обновлены
  upstream-тесты 014, 027, 041, 063, 158, 200, 256, 262, 275, 287, 325, 339,
  339-curl, 341, 377, 388-sql, 397, 398, 431, 435, 439, 457, 463, 465, 467,
  480 и `tests/httpd/response-timeout/*` (#463).
- `parser3/ChangeLog` и `parser3/operators.txt`/`.ru` остаются файлами upstream:
  записи форка из `parser3/ChangeLog` удалены, `parser3/operators.*` возвращены
  к upstream-версиям, справочник встроенных классов и методов форка перенесён
  в `docs/apus_operators.txt` и `docs/apus_operators.ru.txt` (включая временный
  `apus/legacy`); правило закреплено в `AGENTS.md`, плане и
  `docs/agents/upstream-patch.md` (#463).
- `apus build` на Linux всегда собирает Parser3 с hardening flags:
  `-D_FORTIFY_SOURCE=3` (пробник: при отказе `=3` берётся `=2`, при отказе
  обоих FORTIFY отключается с предупреждением), `-fstack-protector-strong`
  и `-Wl,-z,relro,-z,now`
  (`CFLAGS`, `CXXFLAGS`, `LDFLAGS`); на macOS — только
  `-fstack-protector-strong`. Набор печатается в выводе сборки и пишется в
  `build/receipt.txt` строкой `hardening:`; `build:`-профиль не меняется.
  `_GLIBCXX_ASSERTIONS` не включён до upstream-патча, vendored-библиотеки не
  усиливаются; baseline size gate перезаписан, подробности — ADR 0018 и
  `docs/research/366-hardening-flags.md` (#383).
- Синхронизация с upstream [master@70fcc092a](https://github.com/artlebedev/parser3/commit/70fcc092a221f2d1d2da629dbbf22c582a247af2)
  (18 коммитов с `2a7a09b2`, tip от 2026-12-21, `v3.5.1-664-g70fcc092a`,
  версия upstream остаётся `3.5.2rc`): отрицательные числа и числа вида `.5`
  стали числовыми литералами (bug #1328), числовой литерал в `*args`
  передаётся копией, как в массивах; `@OPTIONS` перед `partial` при
  расширении существующего класса теперь ошибка компиляции; `^use` с 
  `$.replace(true)` заменяет классы, объявленные после `@USE` в файле,
  вложенный `@USE` не сбрасывает это разрешение; исключение в `finally` или
  в неперехватывающем `catch` отменяет `^return`/`^break`/`^continue`;
  `$MAIN:LOCALS` передаётся в code cache, и код перекомпилируется, если оно
  отличается от значения при компиляции; оптимизация результата метода
  выставляется в конце завершённого вызова, а метод без `$result` отдаёт
  пустую строку в первом вызове и `void` в последующих; внутренний
  рефакторинг `NATIVE_METHOD()` и TO-DO про `^BASE:`/`^ancestor:`; обновлены
  upstream-тесты 063, 182, 295, 376, 400, 487 и добавлены `182_dir/a8.p`,
  `182_dir/a9.p` (#442).
- Синхронизация с upstream [master@2a7a09b27](https://github.com/artlebedev/parser3/commit/2a7a09b274429d333b43d7be424f669acb5bcafe)
  (27 коммитов с `3e6cc8ef`, tip от 2026-12-18, `v3.5.1-646-g2a7a09b27`,
  версия upstream остаётся `3.5.2rc`): charset/content-type/BOM — `file::*`
  сохраняет charset бинарного файла в `$f.charset` и возвращает параметр
  charset в `content-type` на выводе для любого типа (feature #1325);
  `file.save` в текстовом режиме пропускает BOM бинарного файла; `json:string`
  файла восстанавливает charset в `content-type`; `json:parse` показывает
  однобайтовый исходный текст и указатель в сообщении об ошибке;
  `file::exec`/`file::cgi` транскодируют URI-части `$.stdin` в charset
  сценария; `UTF8` — синоним `UTF-8`; NBSP считается пробелом;
  `x-mac-cyrillic` получил регистр и буквы для regex; `^string.upper/lower`
  в UTF-8 исправлены для греческих букв (йота, мю, финальная сигма, омега);
  mail parsing транскодирует текстовые части в исходный charset, `output_charset`
  используется в `mail:send`; числовой литерал, переданный параметром или
  в `array`/`hash.set`, копируется при изменении `^inc` и аналогами
  (bug #1328); `^table.cells` пустой таблицы возвращает пустой массив,
  `^table.flip` и `^table.join` сохраняют ячейки после колонок; пустой
  multipart boundary — ошибка, расширена проверка размера заголовков; `^eval`
  принимает константу (`^eval(42)[%04d]`); `$MAIN:LOCALS` сбрасывается перед
  каждым запросом; `@USE` создаёт отдельный options hash на поток; добавлен
  upstream-тест 493 и обновлены тесты 027, 029, 041, 063, 071, 200, 255, 268,
  313, 339, 339-curl, 343, 370, 431, 451-curl, 484, 489, 490 и httpd/ok.log;
  upstream-тест 493 требует `--with-mailreceive` и добавлен в известные падения
  production profile; unit-сборка `test_timer` компилирует `pa_os.C` с
  `PA_DEBUG_DISABLE_GC` и заглушкой `pa_fail_alloc`, не затягивая libgc из
  Parser-сборки (#359).
- Upstream принял standalone-патч `0001-macos-response-timeout` (feature #1327)
  коммитом [`e21eb060e`](https://github.com/artlebedev/parser3/commit/e21eb060eab9f540a956a08390bf3f5e88cfca01)
  от 2026-12-18T16:22:56Z, переписав реализацию после ревью: интервал задаёт
  повторяющийся `dispatch_source_set_timer`, состояние выделяется через
  `PointerFreeGC`/`pa_free`, ручной перезапуск и `cancelled` удалены, очередь
  называется `parser3.timer`. Fork-реализация T25 заменена upstream-версией,
  standalone-патч удалён; запись о создании, принятии и отличиях перенесена
  в `upstream-patches/README.md` (#359).
- Синхронизация с upstream [master@3e6cc8ef](https://github.com/artlebedev/parser3/commit/3e6cc8efe15c141a5b6919dd7ca531aa0b7d18f5)
  (32 коммита с `008356c3`, tip от 2026-12-17, `v3.5.1-619-g3e6cc8efe`,
  версия upstream остаётся `3.5.2rc`): charset/кодировки — `$form` получает
  тип загруженного файла по расширению; `file::create` помнит явный
  `$.charset`, даже совпадающий с исходным; `file::base64` и `file::cgi` без
  `$.charset` сохраняют charset из `content-type`; `file::base64`,
  `file::exec`, `mail:parse` и `$mail:received` пропускают BOM текста и берут
  charset из него; `xdoc.file` возвращает текст в своей кодировке;
  `response:stream` транскодирует текст с явным charset в `$response:charset`;
  `file::load`/`http` перекодируют non-ASCII URL один раз; `curl:load` берёт
  имя файла из исходного URL; вложения `mail:send` помечаются charset, а
  вложенное письмо не меняет charset имён файлов внешнего письма;
  `taint mail-header`
  метит encoded-words charset исходных байтов; `content-type:charset`
  заканчивается на пробеле или табе; опции-код вычисляются (`curl` charset —
  один раз); `json:string` файла использует пользовательские обработчики
  полей, пустая строка таблицы — `[]` в array/compact, `$json:array`
  сбрасывается при начале запроса; `TZ` по умолчанию задаётся на запрос,
  `gmtime`/`localtime` и переключение `TZ` потокобезопасны, offset
  `iso-string` учитывает летнее время, `date::create` пропускает пробелы
  вокруг чисел; `^cache` не затирает обновлённую параллельно копию после
  `$.extend`; `table.save`/`csv-string` безымянной таблицы берут имена
  колонок по самой длинной строке; `math:convert` использует локальную
  таблицу алфавита; `If-Range` с несовпавшим `Last-Modified` отдаёт файл
  целиком; `.`/`..` в относительных путях CLI разрешаются от текущего
  каталога; добавлены upstream-тесты 490, 491, 491-curl, 492, console/003,
  httpd/057–059 и обновлены 057, 131, 235, 256, 268, 293, 397, 411, 464,
  480, 489; upstream-тест 490 требует `--with-mailreceive` и добавлен в
  известные падения production profile (#292).
- `lab/**` и `vscode.ext/**` перелицензированы под MIT (файлы `LICENSE.md`,
  поле `license` во всех `package.json`); ранее проставленный в этих деревьях
  GPLv2 был ошибкой и исправлен, MIT распространяется на все версии, включая
  ранее опубликованные `0.1.0`/`code-v0.1.0`. Остальные файлы репозитория,
  включая корневой `LICENSE.md` и `parser3/`, остаются под GPLv2 (ADR 0016).
  Добавлены `THIRD_PARTY_NOTICES.md` для упакованных зависимостей
  `vscode.ext` (генерация `notices:generate` и drift-check `notices:drift` в
  `npm run check`) и атрибуция CPython/PSF и pf2 в `lab/argparse` (#215).
- `lab/*`: вендоренный тестовый каркас pf2 перенесён в общий
  `lab/vendor/pf2/`, самотест — в `lab/vendor/pf2/tests/`, модульный
  `lab/argparse/run_tests.p` заменён общим раннером `lab/run_tests.p` с `-v`,
  `-l`, `-r[=seed]` и фильтром по имени теста; добавлены `lab/README.md` и
  `lab/THIRD_PARTY_NOTICES.md`, обновлены атрибуция и `docs/adr/0016` (#260).
- `lab/net`: класс `apusNet` с ленивым regexp-разбором URL
  `^apusNet:parseURL[$aURL;$aOptions]` (scheme, userinfo, host, port,
  path/query/fragment, params, kind, `$.decode(true)`), тесты
  `TestApusNet` и README; экспериментальный класс вне namespace `apus/`
  (#255).
- `apus/crypto` и `apus/legacy`: общие хелперы разбора числового
  аргумента и чтения сырых байтов строки, один разбор префикса заголовка
  и меньше копий заголовка/тела в `seal`/`open_into`, HMAC и HKDF без
  `EVP_MD_fetch` (#362).

### Исправлено

- `apus/crypto`: `$.bits` отклоняет значения без строкового представления
  (`bool`, `hash`, `array`, `date`) статическим сообщением
  `apus/crypto: bits must be 128, 192 or 256` вместо приведения к числу
  и ошибки `invalid P3C key size` (#362).

## [0.4.0] - 2026-12-16

### Добавлено

- `lab/argparse`: класс `apusArgparse` — экспериментальный порт публичного
  интерфейса Python `argparse` на чистом Parser3 (без C++); интерфейс и
  ограничения описаны в `lab/argparse/README.md`. В бинарник не входит,
  подключается через `@USE` из `lab/argparse/argparse.p`; ошибки, help и
  version — через исключение `apus.argparse.exit`, тексты ошибок
  Python-совместимые, без префикса `apus/<class>: ` (лаборатория вне ADR 0008)
  (#173).
- `^apus/crypto:p3c-info[token]` — инспектор метаданных P3C-конверта без
  секрета и расшифровки: hash с `version`, `algo`/`algo_id`, `mode`, `kdf`/
  `kdf_id`, `bits`, `dtype`, `charset`, `ivlen`, `taglen`, `bodylen`,
  `decrypt_method`; неизвестные `algo`/`kdf` возвращаются как `unknown`, для
  будущего `algo=3` — `kuz-decrypt`; строковые поля tainted, числовые clean
  (#84). Метаданные неаутентифицированы до decrypt.
- `^apus/crypto:openssl-version[]` — tainted runtime-строка версии OpenSSL
  (`OpenSSL_version(OPENSSL_VERSION)`) без compile-time строки, путей сборки и
  данных о платформе (#156).

### Изменено

- Синхронизация с upstream [master@008356c3](https://github.com/artlebedev/parser3/commit/008356c3540278654190989e58988ed13496cf6c)
  (10 коммитов с `50711a52`, tip от 2026-12-15, `v3.5.1-587-g008356c3`,
  версия upstream остаётся `3.5.2rc`): `^reflection` удаляет статическое поле
  и из производных классов; void-аргументы в `*args` в stack; `file::load`
  понимает URL с query сразу после хоста, а безымянный файл в multipart
  `$.form` отправляется как `filename="noname.dat"`; неизвестный charset у
  `$form` из POST игнорируется как отсутствующий, у `file::load`/`curl:load`
  — игнорируется с сохранением заголовка; сравнения строк `lt`/`gt`/`le`/`ge`
  используют порядок сортировки (кириллица на своих местах, related to
  bug #49); content-type по имени URL игнорирует query, пустой/NULL
  content-type берётся по имени; `file::sql` для пустого/NULL значения даёт
  пустой файл; `double:inc`/`dec`/`mul`/`div` при переполнении бросают
  `number.format`; обновлены upstream-тесты 097, 223, 223-curl, 275, 276, 383,
  388-sql, 476, 489 и добавлен httpd 056 (#192).
- Весь fork-owned C++ переведён на C++17 (#161): явные флаги `c++17` в
  `unit/Makefile`, `tools/lint-apus.sh`, `unit/build-msvc.cmd` и `apus build`;
  `inline constexpr` вместо анонимного `enum`, `enum class` для `AlgoId`,
  `Dtype`, `Error::Code` и политики, типизированные `Input`/`Opened`, `using`,
  `nullptr`, `noexcept`, `std::array`/`std::string_view`; поведение, формат P3C,
  тексты ошибок и golden не изменились.
- Apus-код переведён на примитивы OpenSSL (#157): `RAND_priv_bytes` для
  AES-ключей, паролей и солей Argon2id, `RAND_bytes` для IV/nonce,
  `CRYPTO_memcmp` для проверки CBC HMAC, `OPENSSL_cleanse` для
  `wipe`/`wipe_bytes`; `apus_crypto.C` больше не включает `pa_random.h`.
  Ошибка RAND — статическая `apus/crypto: OpenSSL random generation failed`
  без OpenSSL error stack. Wire-формат, существующие тексты ошибок и golden
  не изменились.
- OpenSSL ≥ 3.0 стал обязательной системной зависимостью сборки и рантайма
  (ADR 0015, #145): `configure`/`apus build` всегда проверяют headers и
  `libcrypto`, флаги `--with-system-openssl`/`--with-openssl` удалены и
  отвергаются с подсказкой, production profile crypto-флага не требует. Токен
  `openssl` в версии теперь присутствует всегда. Linux CI сведён к одному job
  `linux-amd64`, baseline — к одному набору `docker/baseline*.txt`, Windows
  unit-сборки всегда используют OpenSSL (`OPENSSL_DIR`/DLL, без переключателей
  `OPENSSL=1`/`openssl`).
- Argon2id остаётся vendored reference Argon2 без потоков: Argon2 KDF есть
  только в OpenSSL ≥ 3.2, а на серверах ещё Ubuntu 22.04 с OpenSSL 3.0.2.
- `docs/crypto-bench.md` сохраняет сравнительную таблицу `cifra` vs OpenSSL
  как исторический замер (именно она мотивировала полный переход); запускаемый
  бенчмарк (`unit/bench_apus_crypto.C`, `tools/bench-crypto.sh`,
  `docker/run-bench.sh`) переведён на OpenSSL-only.

### Удалено

- Vendored `cifra`, обёртка `pa_apus_crypto_cifra.C`, тест
  `test_cifra_primitives.C`, шов `pa_apus_crypto_backend.h`/`namespace backend`
  и все ссылки на них в autotools, Makefile, CI, baseline и документации.

## [0.3.0] - 2026-12-15

### Добавлено

- Opt-in crypto backend `--with-system-openssl` (ADR 0014): ядро
  `pa_apus_crypto` может собираться с системным OpenSSL ≥ 3.0 вместо vendored
  `cifra`; в OpenSSL-сборке `cifra` не компилируется и не линкуется,
  AES-GCM/CBC/legacy, HKDF-SHA256, HMAC-SHA256 и SHA-256 идут через
  EVP/fetch API, бинарник динамически зависит от `libcrypto`, а в строке
  версии появляется токен `openssl`. По умолчанию backend остаётся `cifra`;
  удаление `cifra` — отдельное будущее решение (T69, `#145`). Реализация
  backend — `#140`; для OpenSSL-профиля добавлены отдельный Linux CI-прогон и
  size-baseline (`#141`).
- Opt-in OpenSSL для Windows unit-сборок MSVC и MinGW/MSYS2 (`#142`):
  `OPENSSL=1`/`WITH_OPENSSL=1` (или аргумент `openssl` у
  `unit\build-msvc.cmd`), `OPENSSL_DIR` с headers и import library,
  динамическая зависимость от `libcrypto-<major>-x64.dll` рядом с `.exe`/в
  `PATH`; без `LoadLibrary`/`GetProcAddress` и fallback на `cifra`. `cifra`
  остаётся режимом по умолчанию.
- Документация по crypto backend: сборка с `--with-system-openssl`,
  ограничения OpenSSL-режима, Windows-инструкция `OPENSSL_DIR`/DLL и
  синхронизация плана (`#143`).
- Бенчмарк ядра `pa_apus_crypto` (`unit/bench_apus_crypto.C`,
  `tools/bench-crypto.sh`): сравнение `cifra` и OpenSSL на GCM/CBC/legacy,
  ключах 128/256 и матрице размеров, `ns/op`/`MB/s` и скорость OpenSSL/cifra;
  методика и эталонный прогон — в `docs/crypto-bench.md` (`#144`).

## [0.2.0] - 2026-12-15

### Добавлено

- `^apus/crypto:argon2id-crypt` — хеширование и проверка паролей Argon2id через
  строку вида `$argon2id$...` (`#19`): дефолты `m=65536`, `t=3`, `p=4`, `v=19`, случайная соль 16,
  валидация параметров и лимиты, unit-вектор RFC 9106 и golden
  `apus-009-crypto-argon2id`. Дефолт — SECOND RECOMMENDED RFC 9106 (64 МиБ, `t=3`,
  `p=4`); поддерживаются также FIRST RECOMMENDED (2 ГиБ, `t=1`, `p=4`) и
  минимальные конфигурации OWASP (46 МиБ/`t=1`/`p=1`, 19 МиБ/`t=2`/`p=1`). Vendored reference Argon2 `20190702` (CC0/Apache-2.0),
  сборка без потоков (`ARGON2_NO_THREADS`): `p` считается последовательно.
- Временный класс `apus/legacy` (`pg-aes-encrypt`/`pg-aes-decrypt`), его
  golden `apus-007` и хелперы ядра `cbc-no-iv` восстановлены (`#123`) после
  удаления в `#120`: миграция старых данных снова понадобилась. Контракт
  прежний (ADR 0011); класс по-прежнему временный и исключён из
  upstream-патча.

### Изменено

- Синхронизация с upstream [master@50711a52](https://github.com/artlebedev/parser3/commit/50711a52f16e18f004746b53bd334635a8031a24)
  (102 коммита с `7097665d`, tip от 2026-12-14, `v3.5.1-577-g50711a52`,
  версия upstream `3.5.2b` → `3.5.2rc`): `-d` задаёт document root
  (feature #1324); `file::create`/`file::load`/`file::copy` и charset
  бинарного/текстового содержимого (feature #1325, #935, #1299), `file::exec/cgi`
  передаёт `CONTENT_LENGTH`; mail/`^mail:send` (content-type частей, RFC 2047,
  комментарии в адресах), `^curl:load`/`^curl` (httppost, resolve, утечки),
  AMQP/Redis (переподключение, типы, taint); `^string`/`^string:js-escape`/
  `json` корректно работают с символами после U+FFFF; wide int для `^for` и
  битовых операций; исправления `^table`, массивов, `^regex`, `^xdoc`,
  `^cache`, `try/finally`, `^use` и преобразований строк в числа; добавлены
  upstream-тесты 483–489 и httpd 045–055. Актуальные примеры версии в
  `README.md` и `docker/README.md` обновлены до `3.5.2rc`.
- Ветка `devel` переименована в `apus-dev`; `apus-dev` и `master` защищены
  на GitHub (только PR, запрет force-push и удаления, обязательные job'ы CI).
  Любые изменения репозитория — только через PR из `feature/<iid>-<slug>`,
  синхронизация upstream тоже идёт через PR; скрипт `tools/sync-upstream.sh`
  отказывается работать в `apus-dev`/`master` (`#125`).
- `apus/crypto:aes-encrypt`/`aes-decrypt`: P3C-конверт по умолчанию кодируется
  в `base64url` без padding; стандартный `base64` с padding доступен опцией
  `$.format[base64]`. Чтение принимает оба алфавита и padding.

- Синхронизация с upstream [master@7097665d](https://github.com/artlebedev/parser3/commit/7097665df22c9f35d0e953496a4a8cacd648e395)
  (35 коммитов с `06a4d5ab`, tip от 2026-12-10, `v3.5.1-475-g7097665d`):
  сортировка строк в UTF-8 с «нестандартными» кириллическими буквами на
  своих местах (bug #49), `^hash.delete` с несколькими ключами,
  `$.separator`/`$.encloser` у `^table.append`/`^table.insert`,
  `^string.match` с replacement, RFC 2047 и IDNA в `^mail:send`,
  `file::exec` под Windows через UTF-16 (bug #1323); добавлены
  upstream-тесты 476 и 479–482.
- `pa_sha2` больше не содержит fork-правки: strict aliasing в `Final`/`Last`
  исправлен в upstream (`#1243`).

### Удалено

- `upstream-patches/`: патч strict aliasing для `artlebedev/parser3`
  неактуален после upstream-фикса и никогда не отправлялся.
- Golden `apus-005-sha256`: end-to-end sha256/HMAC/sha512 уже покрыт
  upstream-тестом `141`.

## [0.1.1] - 2026-12-11

### Добавлено

- ADR 0013 (secret hygiene): правило затирания временных копий секретов,
  `ScopedWipe`/`ScopedWipeBytes` в `pa_apus_crypto.h`.
- Golden `apus-008-crypto-error-privacy` и unit-тесты на отсутствие данных в
  ошибках (`test_apus_crypto_policy`) и на затирание (`test_wipe`).

### Изменено

- Ошибки `apus/crypto` не содержат секретов, шифро- и открытого текста и
  значений опций: нечисловые `bits` и длины дают статическое сообщение
  класса, `unknown charset` приходит без charset в `source`. Golden
  `apus-001/002/006/007` обновлены под новые тексты.
- Временные копии секретов (PRK, производные ключи, plaintext) затираются на
  всех выходах; секретные буферы освобождаются через `wipe()` + `swap()`, а не
  присваиванием.
- Агентам запрещено подключаться к прод-хостам даже при наличии доступа
  (`AGENTS.md`).

### Исправлено

- `apus build` больше не передаёт `tar -U` при распаковке `parser3/`: на
  Ubuntu 22.04/24.04 падал уже первый прогон (`tar: .: Cannot unlink:
  Invalid argument`), а на GNU tar в любом дистрибутиве — любая повторная
  сборка в тот же `build/parser3`.

## [0.1.0] - 2026-12-11

### Добавлено

- Инфраструктура репозитория: Docker-стенд `linux/arm64`, CI `linux/amd64`,
  baseline, known-failures и контроль размера бинарника.
- `GLOSSARY.md` и ADR по P3C charset, отказу от пользовательского AAD,
  secret/HKDF и дефолтам Argon2id.
- Production profile: `apus build --strip --with-amqp --with-redis`
  (задаётся явно; в CI — через `env:` в workflow).
- Локальная fork-версия: `3.5.2b-apus-0.1.0` при `PARSER_VERSION_FORK=1`.
- Python/Go reference implementations AES-пути и независимые JSON-фикстуры.
- AES-GCM 128/192/256: `^apus/crypto:aes-encrypt` / `^apus/crypto:aes-decrypt`, P3C,
  HKDF-SHA256, charset, taint и golden-тесты.
- AES-CBC 128/192/256 с PKCS#7 и HMAC-SHA256 encrypt-then-MAC, те же
  P3C/charset/taint-правила.
- `^apus/crypto:aes-genkey` — clean base64url-секрет 128/192/256 бит (22/32/43
  символа) через `random_secure()`.
- `^apus/crypto:genpassword` — clean-пароль длиной 8..256 символов (по
  умолчанию 20): гарантированы заглавная, строчная, цифра и спецсимвол,
  первый символ — буква, источник — `random_secure()`.
- `apus build` — герметичная сборка Apus: вендорные источники библиотек в
  `lib_src/` с `SHA256SUMS`, библиотеки в `lib/`, Parser3 в одноразовой копии
  `build/parser3/`, результат в `bin/`; сеть не нужна.
- `apus` — диспетчер команд форка (`build`, `version`), точка расширения.
- Временный класс `apus/legacy` с `pg-aes-encrypt`/`pg-aes-decrypt` для
  миграции данных `cbc-no-iv`/pgcrypto на нативное шифрование (сразу помечен
  устаревшим, см. «Устарело»); не входит в upstream-патч.

### Изменено

- Проект переименован в **Apus**; репозиторий — `parser3-apus`.
- Публичный класс `crypto` переименован в `apus/crypto` (namespace `apus/`);
  `^apus-crypto:*` больше не работает, алиаса нет; внутренние имена —
  `MApusCrypto`, `VApusCrypto`, `pa_apus_crypto` — не менялись.
- Ошибки `apus/crypto` унифицированы: адаптер добавляет префикс `apus/crypto: `
  к своим сообщениям и к ошибкам ядра; мёртвые arity-проверки убраны.
- Golden-тесты форка переименованы в `apus-NNN-crypto-*.html`.
- `PARSER_VERSION_FORK=1` даёт `3.5.2b-apus-0.1.0` и добавляет fork-copyright
  и автора в `-h` через build-time патч одноразовой копии.
- Сборка переведена на `apus build`: `BUILDALL_OPTIONS` заменена на
  `APUS_BUILD_OPTIONS`, Docker/CI собирают тем же скриптом, `tools/build-native.sh`
  удалён. Встроенного профиля нет: production profile задаётся явно, в CI —
  через `env:` в workflow. `--jobs N` применяется ко всем bundled-библиотекам,
  включая `rabbitmq-c`.
- `--with-apache` и `--direct-download` из `buildall` не поддерживаются.
- macOS `response-timeout` через `dispatch_source_t` + `pthread_kill(SIGVTALRM)`; grace period отсчитывается от предыдущего срабатывания.
- Каждый PR обязан проходить `code-review` до LGTM.
- Заголовок каждого коммита заканчивается на `(#<number>)`.

### Устарело

- `apus/legacy:pg-aes-encrypt`/`pg-aes-decrypt` — временный мост, удаляется
  после миграции данных `cbc-no-iv`/pgcrypto; для новых данных используйте
  `apus/crypto:aes-encrypt`.

[Не выпущено]: https://github.com/unhandled-exception/parser3-apus/compare/v0.8.0...apus-dev
[0.8.0]: https://github.com/unhandled-exception/parser3-apus/compare/v0.7.1...v0.8.0
[0.7.1]: https://github.com/unhandled-exception/parser3-apus/compare/v0.7.0...v0.7.1
[0.7.0]: https://github.com/unhandled-exception/parser3-apus/compare/v0.6.0...v0.7.0
[0.6.0]: https://github.com/unhandled-exception/parser3-apus/compare/v0.5.0...v0.6.0
[0.5.0]: https://github.com/unhandled-exception/parser3-apus/compare/v0.4.0...v0.5.0
[0.4.0]: https://github.com/unhandled-exception/parser3-apus/compare/v0.3.0...v0.4.0
[0.3.0]: https://github.com/unhandled-exception/parser3-apus/compare/v0.2.0...v0.3.0
[0.2.0]: https://github.com/unhandled-exception/parser3-apus/compare/v0.1.1...v0.2.0
[0.1.1]: https://github.com/unhandled-exception/parser3-apus/compare/v0.1.0...v0.1.1
[0.1.0]: https://github.com/unhandled-exception/parser3-apus/compare/parser3-base...v0.1.0
