# NUL в Charset::transcode: длина, предрасчёт и границы буфера

**Проблема.** В `src/main/pa_charset.C` `readUTF8Char()` и `readChar()` начинаются с проверки `!*srcPtr` и считают байт `0x00` концом строки. Поэтому `Charset::transcode()` теряет хвост после NUL в обоих направлениях: предрасчёт `transcodeToUTF8()` через `readChar()` и предрасчёт `transcodeFromUTF8()` через `UTF8_string_iterator`/`readUTF8Char()` обрываются на первом NUL, а `Charset::escape()`/`escape_JSON()` также останавливаются на нём. Кроме того, в `transcodeToUTF8()` ветка `!curVal` пишет replacement `?` без проверки лимита: для `A\0B` (windows-1251 → UTF-8) предрасчёт равен 1, а запись `?` идёт сверх лимита; в debug-сборке срабатывает `assert(dest_length<=saved_dest_length)`, в release `dest_body[dest_length]=0` пишет за границу выделенного буфера.

**Что меняет патч.**

- `src/main/pa_charset.C`: `readUTF8Char()` и `readChar()` проверяют только указатель и `srcEnd`, поэтому NUL читается как обычный байт длины 1 (`firstByte=0`).
- `transcodeToUTF8()` проверяет `outPtr>=outEnd` перед записью replacement в обеих ветках и возвращает `-1`, если весь вход не поместился; предрасчёт длины теперь включает NUL и даёт длину не меньше фактической записи.
- `transcodeFromUTF8()` и `escape`/`escape_JSON` обрабатывают все байты по длине: NUL в UTF-8 → однобайтный charset остаётся байтом `0` (ASCII passthrough), в однобайтном charset → UTF-8 используется существующая таблица charset (replacement `?`), в `escape`/`escape_JSON` NUL заменяется существующим replacement `?` с сохранением хвоста. Расчётные длины `calc_escaped_length`/`calc_JSON_escaped_length` не меньше фактической записи.

**Что не меняет.**

- Валидный UTF-8, не-UTF-8 и вывод существующих charset-ов на входах без NUL не меняются.
- Семантика replacement `?` для NUL сохраняется; согласование точных `calc_*` для JSON с NUL в патч не входит.
- Патч не добавляет тестов и документации в дерево Parser3.

**Проверка.**

Патч применяется через `git am` к чистому `artlebedev/parser3` `master` (`71aa96655`):

```sh
git am /path/to/0012-transcode-nul.patch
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
std::string input("A\0B", 3);
Charset& win=pa_charsets.get_direct("WINDOWS-1251");
Charset& utf8=pa_charsets.get_direct("UTF-8");
String::C src(input.data(), input.size());
String::C to_utf8=Charset::transcode(src, win, utf8);
String::C from_utf8=Charset::transcode(src, utf8, win);
// до патча: assert/OOB или потеря хвоста; после: to_utf8 == "A?B", from_utf8 == "A\0B"
```

До патча `Charset::transcode(src, win, utf8)` на `A\0B` в debug-сборке падает на `assert(dest_length<=saved_dest_length)`, а `Charset::transcode(src, utf8, win)` теряет `B`; после патча оба результата имеют длину 3, NUL в UTF-8→windows-1251 остаётся байтом `0`, в windows-1251→UTF-8 заменяется на `?`.

**Применение.**

```sh
git am /path/to/0012-transcode-nul.patch
```
