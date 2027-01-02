# NUL как данные в unescape, путях, charset и untaint

**Проблема.** Parser3 хранит строку как CORD, но несколько слоёв обрабатывали байт `0x00` как C-терминатор. `unescape_chars()` возвращает `char*` без длины, поэтому `^string:unescape`, `^string:js-unescape`, значения формы, `HTTP_COOKIE` и `Set-Cookie` использовали `strlen()` и теряли NUL и хвост после него; ведущий `%00AB` давал пустую строку. `Charset::transcode()`, `escape()` и `escape_JSON()` также обрывались на первом NUL: `readChar()` и `readUTF8Char()` начинали с проверки `!*srcPtr`, а предрасчёт длины и запись не учитывали NUL. В `transcodeToUTF8()` ветка замены `!curVal` писала `?` сверх рассчитанного лимита, а `need_json_escape()` считал NUL управляющим JSON-символом и завышал расчётную длину. В самом untaint CORD-сборка и языковые циклы теряли хвост на NUL, а плоская C-строка не может хранить NUL: `CORD_IS_STRING` определяет её по ненулевому первому байту.

**Что меняет патч.**

- `src/include/pa_common.h`, `src/main/pa_common.C`: `unescape_chars(..., size_t* out_length)` возвращает фактическую длину результата (без завершающего нуля; результат по-прежнему завершается нулём); `uri_to_path()` передаёт `0`, сохраняя C-string семантику пути; добавлена `pa_body_from_chars()`, собирающая `String::Body` через `CORD_from_fn()` из буфера с NUL; кодирование tainted-путей (`encode_tainted_path()`) идёт по длине и сохраняет хвост.
- `src/classes/string.C`: `_js_unescape()` и `_unescape()` используют фактическую длину, транскодируют `String::C` с длиной и строят `String` через `pa_body_from_chars()`.
- `src/types/pa_vform.C`, `src/types/pa_vform.h`, `src/main/pa_http.C`, `src/types/pa_vcookie.C`: разбор формы, `HTTP_COOKIE` и `Set-Cookie` используют out-длину и `pa_body_from_chars()`, значения не обрезаются по первому NUL.
- `src/include/pa_string.h`, `src/lib/cord/cordxtra.c`: `Body::cstr()` не кэширует плоскую копию с NUL; `CORD_ec_flush_buf()` для любого буфера с NUL строит function-node через `CORD_from_fn()`.
- `src/main/untaint.C`: NUL и хвост сохраняются во всех языках: UTF-8 JSON выводит `\u0000`, XML — `!`, file-spec — `_00`, JS — `\x00`, URI и cookie без charsets — `%00`; HTML, HTTP-header, mail-header, SQL и parser-code заменяют NUL на `?`, regex — на экранированный `\?`; `as-is`/`clean`/`optimized-as-is` сохраняют сырой NUL, `optimized-html`/`optimized-xml` используют правила HTML/XML. Цикл URI идёт по длине, SQL заменяет NUL перед `quote()`, `pa_mail_header_strdup()`/`pa_mail_header_encode()` работают по длине.
- `src/main/pa_charset.C`: `readUTF8Char()` и `readChar()` проверяют только границы буфера и читают NUL как обычный байт длины 1; `transcodeToUTF8()` проверяет `outPtr>=outEnd` перед записью replacement и возвращает `-1` при нехватке места; предрасчёт длин включает NUL; `escape`/`escape_JSON` обрабатывают все байты по длине, NUL заменяется существующим `?` с сохранением хвоста; `need_json_escape()` не считает NUL управляющим символом.

**Что не меняет.**

- Входы без NUL и результаты существующих charset-ов на них не меняются; семантика replacement `?` для NUL сохраняется.
- `canonical_path()`/`uri_to_path()` сохраняют C-string семантику пути: NUL завершает путь.
- Валидный UTF-8, HTML/XML и остальные правила экранирования не меняются; патч не добавляет тестов и документации в дерево Parser3.

**Почему так и отклонённые варианты.**

- Длину `unescape_chars()` передаём отдельным out-параметром, а не меняем тип возврата: так сохраняются все существующие вызывающие с C-string семантикой пути и минимально меняется ABI внутри файла.
- Для строк с NUL выбран function-backed CORD через `CORD_from_fn()`: плоская C-строка не может представить NUL, а обрезание по NUL недопустимо для данных формы, cookie и untaint.
- В `Charset` выбран проход по фактической длине вместо специальной обработки NUL в каждом вызывающем коде: тогда `transcode`, `escape` и `escape_JSON` сохраняют хвост согласованно, а расчётные длины совпадают с записью.
- Для языков taint сохранены существующие представления NUL (`\u0000`, `\x00`, `%00`, `!`, `_00`, `?`), чтобы не менять внешний контракт; для regex добавлено экранирование `\?`, потому что голый `?` является квантификатором.

**Ориентиры.**

- RFC 8259, JSON (экранирование управляющих символов и `\uXXXX`): <https://www.rfc-editor.org/rfc/rfc8259>
- RFC 3986, URI (percent-encoding): <https://www.rfc-editor.org/rfc/rfc3986>

**Проверка.**

Патч применяется через `git am` к чистому `artlebedev/parser3` `master` (`71aa96655`):

```sh
git am /path/to/0009-nul-bytes-are-data.patch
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

Результат: 482 выхода, 15 отличий от эталонов; набор отличий тот же, что на чистом `master` (например, `490` и `493` собираются без mailreceive).

Минимальное репро:

```p
@main[]
$request:charset[UTF-8]
$response:charset[UTF-8]
$u[^string:unescape[uri;A%00B]]
unescape-len: [^u.length[]]
$html[^apply-taint[html][$u]]
html-len: [^html.length[]]
html: [^html]
```

До патча `unescape-len: 1`, `html-len: 1`, `html: A`; после — `unescape-len: 3`, `html-len: 3`, `html: A?B`. Аналогично `A\0B` в `Charset::transcode` сохраняет длину и хвост, а `escape`/`escape_JSON` дают `A?B` с согласованными `calc_*_length`.

**Применение.**

```sh
git am /path/to/0009-nul-bytes-are-data.patch
```
