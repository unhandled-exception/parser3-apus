# Безопасная обработка невалидного и обрезанного UTF-8

**Проблема.** Несколько функций строкового ядра разбирали UTF-8 без проверки границ или корректности. `change_case_UTF8()` читала и писала байты без проверки доступного входа и места в выходном буфере: на обрезанной последовательности возникали чтение за `srcEnd`, запись без терминатора и последующее чтение за границей буфера. `skipUTF8Char()` разыменовывала байт до проверки `srcPtr>=srcEnd` и сдвигала указатель за конец для неполной последовательности, из-за чего `lengthUTF8()`, `getUTF8BytePos()`, `getUTF8CharPos()`, `String::length/mid/right/pos/rpos` читали за границей буфера. `calc_escaped_length_UTF8()`/`calc_JSON_escaped_length_UTF8()` резервировали 6 или 12 байт по длине последовательности, но `append_hex_utf16()` пишет 12 байт для значения выше U+FFFF; malformed-последовательность из 2–3 байт могла декодироваться выше U+FFFF, и экранирование писало за границу буфера. В `untaint` JS/JSON при UTF-8 source невалидные байты проходили сырыми, а JSON-ветка с не-UTF-8 client обрывалась на невалидной последовательности, теряя хвост.

**Что меняет патч.**

- `src/main/pa_charset.C`: `change_case_UTF8()` проверяет доступные входные байты и место в выходном буфере до чтения/записи; обрезанные последовательности и не-ASCII байты с `trailingBytes==0` (`0x80`–`0xBF`) копируются байт-в-байт без исключения; полные последовательности с несовпадающей длиной результата по-прежнему завершаются ошибкой `end pointers do not match` без записи за `outEnd`; проверка в конце сравнивает число прочитанных и записанных байт. `skipUTF8Char()` проверяет `srcPtr>=srcEnd` и `trailingBytes <= srcEnd-srcPtr` до доступа к байту, неполная последовательность не считается символом и NUL не является терминатором.
- `src/main/pa_string.C`: `String::right()`, `pos()`/`rpos()` согласованы с префиксом до обрезанного хвоста; совпадение только внутри обрезанного хвоста не возвращается как найденное.
- `src/main/pa_charset.C`: `calc_escaped_length_UTF8()`/`calc_JSON_escaped_length_UTF8()` резервируют 12 байт для значений выше U+FFFF и 6 байт для остальных не-ASCII значений; расчёт совпадает с фактической записью `escape_UTF8()`/`escape_JSON_UTF8()`.
- `src/main/untaint.C`: добавлены строгий декодер `utf8_next_sequence()`, обход `escape_fragment_utf8()` и `sanitize_utf8_fragment()`; валидация JS/JSON включается по `source().isUTF8()` независимо от client charset. Каждая невалидная последовательность заменяется на `U+FFFD` с сохранением хвоста; при UTF-8 client выводится `EF BF BD`, при не-UTF-8 client JS и JSON выводят `\uFFFD`, а JSON валидирует фрагмент до `Charset::escape_JSON` и сохраняет прежнее экранирование не-ASCII как `\uXXXX`. При UTF-8 client валидный UTF-8 выводится байт-в-байт; `U+2028`/`U+2029` экранируются как `\u20XX`.
- `tests/185.html`, `tests/results/185.processed`, `tests/results/339.processed`, `tests/results/343.processed`: обновлены ожидаемые результаты для `length(utf8)`, `mid`/`right` и `json:string` с `U+FFFD`.

**Что не меняет.**

- Валидный UTF-8, HTML/XML, не-UTF-8 source и публичные результаты на корректных входах не меняются; `U+2028`/`U+2029` и другие экранирования сохраняются.
- Представление NUL в JS/JSON не входит в автономный патч: `case '\0'` в JS и обработка NUL в `readUTF8Char()` приходят из `0009-nul-bytes-are-data`; в серии `0008 → 0009 → 0010` сохраняется контракт NUL (`\x00` в JS, `\u0000` в UTF-8 JSON, `?` в JSON при не-UTF-8 client). Автономный 0010 проверяет UTF-8-валидацию; NUL-контракт обеспечивается только в серии с `0009-nul-bytes-are-data`.
- Полная валидация UTF-8 (continuation-байты, overlong) в `change_case_UTF8()` и `skipUTF8Char()` не входит.
- Формат CORD, API и тексты ошибок не меняются; патч не добавляет новых тестов и документации в дерево Parser3.

**Почему так и отклонённые варианты.**

- В `change_case_UTF8()` невалидный фрагмент копируется байт-в-байт, а `skipUTF8Char()` не считает неполную последовательность символом: строковые методы должны оставаться безопасными на произвольных байтах, а не падать на malformed-входе.
- В `untaint` выбран строгий разбор по максимальной невалидной подпоследовательности с заменой на `U+FFFD`: отбрасывание байтов или замена на `?` меняет длину/данные, а пропуск сырых байтов нарушает UTF-8 и JSON.
- Для JS/JSON с не-UTF-8 client выбран ASCII-escape `\uFFFD`: сырой `EF BF BD` при последующей перекодировке source→client превращается в литерал `&#65533;` внутри JS, а JSON-ветка уже экранирует не-ASCII как `\uXXXX`.
- Ограничения на `getUTF8CharPos()` при недопустимой позиции и C-string семантику путей не меняем, чтобы не расширять контракт патча.

**Ориентиры.**

- RFC 3629, UTF-8: <https://www.rfc-editor.org/rfc/rfc3629>
- RFC 8259, JSON (UTF-8): <https://www.rfc-editor.org/rfc/rfc8259>
- Unicode Standard 15.0.0, Chapter 3 (Maximal Subpart of an Ill-Formed Subsequence): <https://www.unicode.org/versions/Unicode15.0.0/ch03.pdf>

**Проверка.**

Патч применяется через `git am --keep-cr` к чистому `artlebedev/parser3` `master` (`71aa96655`): в `tests/results/185.processed` сохраняются CRLF, поэтому без `--keep-cr` `git am` может не применить патч. Серия `0008 → 0009 → 0010` применяется одним вызовом `git am --keep-cr` с файлами в этом порядке.

```sh
git am --keep-cr /path/to/0010-utf8-malformed-robustness.patch
```

Сборка и upstream-тесты на macOS (Apple clang 21):

```sh
LIB=/path/to/libs
PREFIX=/path/to/install
CXXFLAGS='-g -O2 -std=c++17 -Wno-narrowing' CFLAGS='-g -O2' ./configure \
  --prefix="$PREFIX" --sysconfdir="$PREFIX/bin" --datadir="$PREFIX/bin" \
  --datarootdir='$confdir' --libdir='$confdir/lib' \
  --with-sendmail='/usr/sbin/sendmail -i -t -f postmaster' \
  --with-included-ltdl --with-pic --disable-shared \
  --with-gc="$LIB/gc/lib" --with-pcre="$LIB/pcre2" --with-xml="$LIB/xml"
make -j16
make -C tests tests
```

Результат: 482 выхода, 15 отличий от эталонов; набор отличий тот же, что на чистом `master` до патчей (например, `490` и `493` собираются без mailreceive).

Минимальные репро:

```cpp
Charset& utf8=pa_charsets.get_direct("UTF-8");
Charset& win1251=pa_charsets.get_direct("WINDOWS-1251");
Request_charsets charsets(utf8, utf8, utf8);
Request_charsets charsets1251(utf8, win1251, utf8);
String s(String::C("A\xFF" "B", 3), String::L_TAINTED);
String::Body js=s.cstr_to_string_body_untaint(String::L_JS, 0, &charsets);
String::Body json=s.cstr_to_string_body_untaint(String::L_JSON, 0, &charsets);
String::Body js1251=s.cstr_to_string_body_untaint(String::L_JS, 0, &charsets1251);
String::Body json1251=s.cstr_to_string_body_untaint(String::L_JSON, 0, &charsets1251);
// после: js/json == "A\xEF\xBF\xBDB", js1251/json1251 == "A\uFFFDB"
```

Для обрезанных `0xD0`, `0xE2 0x80`, `0xF0 0x9F 0x98` `upper`/`lower`, `length(utf8)`, `mid`, `right`, `pos` и `rpos` не читают и не пишут за границами буфера; `A\xFFB` в JS/JSON заменяет невалидный байт на `U+FFFD`/`\uFFFD` и сохраняет `A`/`B`; в серии с `0009-nul-bytes-are-data` сохраняется и хвост после NUL (`A\0\xFFB`).

**Применение.**

```sh
git am --keep-cr /path/to/0010-utf8-malformed-robustness.patch
```
