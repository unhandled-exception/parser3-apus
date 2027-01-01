# Замена невалидного UTF-8 на U+FFFD в untaint JS/JSON

**Проблема.** В `src/main/untaint.C` функция `cstr_to_string_body_block()` в ветках `L_JS` и `L_JSON` не проверяла корректность UTF-8 входного фрагмента. При UTF-8 source/client байт `0xFF` в JS превращался в `\` + сырой `0xFF`, а JSON пропускал невалидные байты и последовательности сырыми, поэтому вывод JS/JSON мог быть невалидным UTF-8 и JSON по RFC 8259. Валидный UTF-8, HTML/XML и путь JSON с не-UTF-8 client charset при этом не меняются.

**Что меняет патч.**

- `src/main/untaint.C`: добавлены строгий декодер `utf8_next_sequence()` и обход `escape_fragment_utf8()`; в ветках `L_JS` и `L_JSON` при UTF-8 source/client каждая невалидная последовательность (overlong, surrogate, `>U+10FFFF`, лишний continuation-байт, обрезанный хвост) заменяется на `U+FFFD` (`EF BF BD`), валидный UTF-8 выводится байт-в-байт, а `U+2028`/`U+2029` по-прежнему экранируются как `\u20XX`.
- `tests/results/339.processed`, `tests/results/343.processed`: ожидаемые результаты `json:string` обновлены под замену невалидных CP1251-байт в UTF-8 JSON на `U+FFFD`.

**Что не меняет.**

- Валидный UTF-8, вывод HTML/XML и путь JSON с не-UTF-8 client charset не меняются; NUL в JS/JSON сохраняет существующее представление (`\x00`/`\u0000`).
- Семантика `Charset::escape`/`escape_JSON` и обработка невалидного UTF-8 вне untaint не меняются.
- Патч не добавляет новых тестов и документации в дерево Parser3.

**Ориентиры.**

- RFC 3629, UTF-8: <https://www.rfc-editor.org/rfc/rfc3629>
- RFC 8259, JSON (UTF-8): <https://www.rfc-editor.org/rfc/rfc8259>
- Unicode Standard 15.0.0, Chapter 3 (Maximal Subpart of an Ill-Formed Subsequence): <https://www.unicode.org/versions/Unicode15.0.0/ch03.pdf>

**Проверка.**

Патч применяется через `git am` к чистому `artlebedev/parser3` `master` (`71aa96655`):

```sh
git am /path/to/0017-untaint-utf8.patch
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
Request_charsets charsets(utf8, utf8, utf8);
String s(String::C("A\xFF" "B", 3), String::L_TAINTED);
String::Body js=s.cstr_to_string_body_untaint(String::L_JS, 0, &charsets);
String::Body json=s.cstr_to_string_body_untaint(String::L_JSON, 0, &charsets);
// до патча: js == "A\\(0xFF)B", json == "A(0xFF)B"; после: оба "A\xEF\xBF\xBDB"
```

До патча `js` содержит `A` + `\` + сырой `0xFF` + `B`, а `json` — сырой `0xFF`; после патча оба результата содержат `A` + `EF BF BD` + `B` и являются валидным UTF-8.

**Применение.**

```sh
git am /path/to/0017-untaint-utf8.patch
```
