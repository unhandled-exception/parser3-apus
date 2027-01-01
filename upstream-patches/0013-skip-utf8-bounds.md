# Границы skipUTF8Char и lengthUTF8 на обрезанном UTF-8

**Проблема.** В `src/main/pa_charset.C` `skipUTF8Char()` сначала разыменовывает `*srcPtr` и только потом проверяет `srcPtr>=srcEnd`, поэтому на конце буфера читается байт за его границей. Для обрезанной UTF-8 последовательности функция к тому же сдвигает `srcPtr` за `srcEnd`: проверки, что оставшихся байт хватает на всю последовательность, нет. Следующая итерация в `lengthUTF8()`, `getUTF8BytePos()` и `getUTF8CharPos()` читает `*srcPtr` уже за концом буфера (heap-buffer-overflow под ASan). Затрагиваются `String::length(utf8)`, `String::mid(utf8, ...)`, `String::right(utf8, ...)`, `String::pos(utf8, ...)` и `String::rpos(utf8, ...)`. Кроме того, проверка `!*srcPtr` считала NUL концом строки, хотя это обычный символ U+0000.

**Что меняет патч.**

- `src/main/pa_charset.C`: `skipUTF8Char()` проверяет `srcPtr` и `srcPtr>=srcEnd` до разыменования, вычисляет полную длину последовательности `gUTFBytes[*srcPtr]+1` и возвращает 0 без сдвига, если она больше `srcEnd-srcPtr`; NUL обрабатывается как обычный однобайтный символ.
- `src/main/pa_string.C`: `String::right()` ограничивает возвращаемый суффикс и конец среза полным префиксом до обрезанного хвоста, поэтому при нехватке полных символов не возвращает обрезанный хвост. `String::pos()`/`rpos()` при совпадении только внутри обрезанного хвоста возвращают `STRING_NOT_FOUND`.
- Обрезанная в конце последовательность не считается символом: `lengthUTF8()` считает только целые символы до неё (для `\xD0` это 0), `mid()`/`right()` возвращают префикс до неё, `getUTF8BytePos()` ограничивает позицию этим префиксом, а `getUTF8CharPos()` сохраняет исключение `Error conversion byte pos to char pos`.
- `tests/185.html` и `tests/results/185.processed`: ожидаемые результаты `length`, `mid` и `right` для обрезанного хвоста обновлены под новое поведение.

**Что не меняет.**

- Валидный UTF-8 и вывод строк без обрезанного хвоста не меняются.
- Исключение `getUTF8CharPos()` и семантика `Charset::escape()`/`Charset::transcode()` не меняются.
- Патч не добавляет новых тестов и документации в дерево Parser3.

**Проверка.**

Патч применяется через `git am` к чистому `artlebedev/parser3` `master` (`71aa96655`):

```sh
git am --keep-cr /path/to/0013-skip-utf8-bounds.patch
```

Флаг `--keep-cr` нужен, потому что заголовки в `tests/results/185.processed` записаны с CRLF.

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
String s(String::Body(CORD_from_char_star("\xD0")), String::L_CLEAN);
size_t n=s.length(utf8); // до патча ASan: heap-buffer-overflow в lengthUTF8; после: 0
String t(String::Body(CORD_from_char_star("A\xD0")), String::L_CLEAN);
// после: t.mid(utf8, 0, 1) == "A", t.right(utf8, 1) == "A"
```

До патча `s.length(utf8)` под ASan падает на чтении за концом буфера, а `t.right(utf8, 1)` возвращает строку с обрезанным хвостом; после патча `s.length(utf8)` равно 0, `t.length(utf8)` равно 1, `t.mid(utf8, 0, 1)` и `t.right(utf8, 1)` дают `A`.

**Применение.**

```sh
git am --keep-cr /path/to/0013-skip-utf8-bounds.patch
```
