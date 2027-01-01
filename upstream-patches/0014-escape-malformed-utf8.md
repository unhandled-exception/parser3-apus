# Расчёт размера escape и escape_JSON для malformed UTF-8

**Проблема.** В `src/main/pa_charset.C` функции `calc_escaped_length_UTF8()` и `calc_JSON_escaped_length_UTF8()` резервируют 6 байт для любой 2- или 3-байтной последовательности и 12 байт для последовательности длиннее 3 байт. Но `append_hex_utf16()` записывает 12 байт (surrogate pair), если декодированное значение больше U+FFFF. `readUTF8Char()` не проверяет continuation-байты, поэтому malformed-последовательность из 2–3 байт может декодироваться в значение выше U+FFFF: например, `\xEF\xFF\xFF` даёт 0x1103F. Расчётная длина оказывается меньше фактической записи, `escape_UTF8()`/`escape_JSON_UTF8()` пишут за границу буфера (heap-buffer-overflow под ASan), а `Charset::escape()`/`escape_JSON()` бросают `buffer overflow`. Затрагиваются untaint `L_HTTP_COOKIE` с charsets (UTF-8 source), `L_JSON` с не-UTF-8 client и публичный `^string.js-escape[]`.

**Что меняет патч.**

- `src/main/pa_charset.C`: в `calc_escaped_length_UTF8()` и `calc_JSON_escaped_length_UTF8()` для многобайтной последовательности выбираются 12 байт, если `i.next()>0xFFFF`, и 6 байт иначе — так же, как пишет `append_hex_utf16()`. Расчёт совпадает с фактическим размером вывода для валидного и malformed-входа.

**Что не меняет.**

- Валидный UTF-8 и вывод не-UTF-8 charset-ов не меняются; байты вывода `escape_UTF8()`/`escape_JSON_UTF8()` для malformed-входа сохраняются (surrogate pair для значений выше U+FFFF), меняется только размер буфера и исчезает исключение переполнения.
- Проверка continuation-байт и семантика декодирования malformed UTF-8 не меняются.
- Патч не добавляет тестов и документации в дерево Parser3.

**Проверка.**

Патч применяется через `git am` к чистому `artlebedev/parser3` `master` (`71aa96655`):

```sh
git am /path/to/0014-escape-malformed-utf8.patch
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

Минимальное репро (C++):

```cpp
Charset& utf8=pa_charsets.get_direct("UTF-8");
String::C src("\xEF\xFF\xFF", 3);
String::C escaped=Charset::escape(src, utf8);
String::C json=Charset::escape_JSON(src, utf8);
// до патча: Charset::escape buffer overflow / heap-buffer-overflow под ASan;
// после: оба вывода содержат surrogate pair и не выходят за буфер
```

До патча `Charset::escape(src, utf8)` на `\xEF\xFF\xFF` под ASan переполняет буфер в `append_hex_16()`, а в обычной сборке бросает `Charset::escape buffer overflow`; после патча `calc_escaped_length_UTF8()` и `calc_JSON_escaped_length_UTF8()` равны фактической длине вывода, исключения нет.

**Применение.**

```sh
git am /path/to/0014-escape-malformed-utf8.patch
```
