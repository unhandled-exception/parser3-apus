# Сохранение NUL в unescape_chars, путях и untaint

**Проблема.** В `src/main/pa_common.C` `unescape_chars()` возвращает `char*` без длины, и вызывающие обрабатывают результат как C-строку. Если вход содержит `%00` или декодированный байт `0x00`, NUL и хвост после него теряются: `_unescape()` проверяет `*unescaped` и передаёт C-строку в `Charset::transcode()`, `_js_unescape()` создаёт `String` из C-строки, разбор cookie в `pa_vcookie.C` и `pa_http.C` и значения формы в `pa_vform.C` используют `strlen()`, а `AppendFormEntry()` обрезает значение по первому NUL. Ведущий NUL (`%00AB`) даёт пустую строку.

Строка Parser3 хранит тело как CORD; плоская C-строка не может содержать NUL (`CORD_IS_STRING` определяет её по ненулевому первому байту, а `CORD_cat_char_star()` возвращает буфер как C-строку). Поэтому `Body::cstr()` не должен сохранять плоскую копию результата с NUL, а `CORD_ec_flush_buf()` должен строить function-node для любого буфера с NUL. Без этого untaint и `^apply-taint` теряют хвост и падают на строках с NUL: `CORD_ec` собирает результат побайтово, цикл URI в `untaint.C` останавливается на NUL, `pa_mail_header_encode()` и `pa_mail_header_strdup()` используют C-циклы, а кодирование tainted-путей в `pa_common.C` не видит NUL и следующие за ним байты.

**Что меняет патч.**

- `src/include/pa_common.h`, `src/main/pa_common.C`: `unescape_chars(..., size_t* out_length)` записывает фактическую длину результата (без завершающего NUL) и по-прежнему завершает его нулём; `uri_to_path()` передаёт `0`, сохраняя C-string семантику пути. Добавлена `pa_body_from_chars()`, собирающая `String::Body` через `CORD_from_fn()` из буфера с NUL.
- `src/classes/string.C`: `_js_unescape()` и `_unescape()` используют фактическую длину; `_unescape()` проверяет `unescaped_length`, транскодирует `String::C(unescaped, unescaped_length)` и строит `String` через `pa_body_from_chars()`.
- `src/types/pa_vform.C`, `src/types/pa_vform.h`: `AppendFormEntry()` принимает длину имени, `ParseFormInput()` передаёт длины `attr` и `value`, значение больше не обрезается по первому NUL; имя и значение собираются через `pa_body_from_chars()`.
- `src/main/pa_http.C`, `src/types/pa_vcookie.C`: разбор `HTTP_COOKIE` и `Set-Cookie` использует out-длину и `pa_body_from_chars()` для имён и значений.
- `src/include/pa_string.h`: `String::Body::cstr()` не заменяет тело плоской копией, если она содержит NUL.
- `src/lib/cord/cordxtra.c`: `CORD_ec_flush_buf()` для буфера с NUL (в том числе ведущим) строит `CORD_from_fn()` и присоединяет его через `CORD_cat()`.
- `src/main/untaint.C`: NUL и хвост сохраняются во всех языках untaint: UTF-8 JSON выводит `\u0000`, XML — `!`, file-spec — `_00`, JS — `\x00`, URI и cookie без charsets — `%00`, HTML, HTTP-header, mail-header, SQL и parser-code заменяют NUL на `?`, regex — на экранированный `\?`; `as-is`/`clean`/`optimized-as-is` сохраняют сырой NUL, а `optimized-html`/`optimized-xml` используют правила HTML/XML. Цикл URI идёт по длине, SQL заменяет NUL перед `quote()`, `pa_mail_header_strdup()`/`pa_mail_header_encode()` работают по длине и заменяют NUL на `?`.
- `src/main/pa_common.C`: кодирование tainted-путей (`encode_tainted_path()`) идёт по длине строки, поэтому NUL и управляющие байты кодируются как `_XX` и хвост пути сохраняется.

**Что не меняет.**

- Результаты на входах без NUL и поведение `^string:unescape`/`js-unescape` без NUL не меняются; `unescape_chars()` по-прежнему завершает результат нулём.
- `canonical_path()`/`uri_to_path()` сохраняют C-string семантику пути: NUL завершает путь.
- Поведение NUL в `Charset::escape`/`escape_JSON`/`transcode` для не-UTF-8 charset-ов и в ветках JSON при не-UTF-8 client и cookie с `charsets != NULL` не меняется и в патч не входит.
- Патч не добавляет тестов и документации в дерево Parser3.

**Проверка.**

Патч применяется через `git am` к чистому `artlebedev/parser3` `master` (`71aa96655`):

```sh
git am /path/to/0011-unescape-nul.patch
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

Результат: 482 выхода, 15 отличий от эталонов; набор отличий до и после патча одинаковый (например, `490` и `493` собираются без mailreceive).

Минимальное репро на скрипте Parser3:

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

До патча `unescape-len: 1`, `html-len: 1`, `html: A`; после патча — `unescape-len: 3`, `html-len: 3`, `html: A?B`. Ведущий `%00AB` в `^string:unescape` до патча даёт длину `0`, после — `3`; значения формы и cookie в CGI с `QUERY_STRING='v_mid=A%00B&v_lead=%00AB'` и `HTTP_COOKIE='req_mid=A%00B; req_lead=%00AB'` до патча имеют длины `1`/`0`, после — `3`/`3`.

**Применение.**

```sh
git am /path/to/0011-unescape-nul.patch
```
