# Замена невалидного UTF-8 на U+FFFD в untaint JS/JSON

**Проблема.** В `src/main/untaint.C` функция `cstr_to_string_body_block()` в ветках `L_JS` и `L_JSON` не проверяла корректность UTF-8 входного фрагмента. При UTF-8 source байт `0xFF` в JS превращался в `\` + сырой `0xFF`, а JSON пропускал невалидные байты и последовательности сырыми, поэтому вывод JS/JSON мог быть невалидным UTF-8 и JSON по RFC 8259; путь с не-UTF-8 client charset обрывался на невалидной последовательности. Валидный UTF-8 и HTML/XML при этом не менялись.

**Что меняет патч.**

- `src/main/untaint.C`: добавлены строгий декодер `utf8_next_sequence()`, обход `escape_fragment_utf8()` и `sanitize_utf8_fragment()`; в ветках `L_JS` и `L_JSON` при UTF-8 source каждая невалидная последовательность (overlong, surrogate, `>U+10FFFF`, лишний continuation-байт, обрезанный хвост) заменяется на `U+FFFD` с сохранением хвоста. При UTF-8 client вывод остаётся `EF BF BD`; при не-UTF-8 client JS выводит `\uFFFD`, JSON валидирует фрагмент до `Charset::escape_JSON` и выводит не-ASCII как `\uXXXX` и невалидное как `\uFFFD`. Валидный UTF-8 не заменяется: при UTF-8 client он выводится байт-в-байт, а в JSON при не-UTF-8 client не-ASCII экранируется как `\uXXXX`; `U+2028`/`U+2029` экранируются как `\u20XX`.
- `tests/results/339.processed`, `tests/results/343.processed`: ожидаемые результаты `json:string` обновлены под замену невалидных CP1251-байт в UTF-8 JSON на `U+FFFD`.

**Что не меняет.**

- Валидный UTF-8, вывод HTML/XML и не-UTF-8 source не меняются; NUL в JS/JSON сохраняет существующее представление (`\x00`/`\u0000`, в JSON при не-UTF-8 client — `?`).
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
Charset& win1251=pa_charsets.get_direct("WINDOWS-1251");
Request_charsets charsets(utf8, utf8, utf8);
Request_charsets charsets1251(utf8, win1251, utf8);
String s(String::C("A\xFF" "B", 3), String::L_TAINTED);
String::Body js=s.cstr_to_string_body_untaint(String::L_JS, 0, &charsets);
String::Body json=s.cstr_to_string_body_untaint(String::L_JSON, 0, &charsets);
String::Body js1251=s.cstr_to_string_body_untaint(String::L_JS, 0, &charsets1251);
String::Body json1251=s.cstr_to_string_body_untaint(String::L_JSON, 0, &charsets1251);
// до патча: js == "A\\(0xFF)B", json == "A(0xFF)B", js1251 содержит \ + сырой 0xFF + B, json1251 обрывается на 0xFF и выводит A;
// после: js/json == "A\xEF\xBF\xBDB", js1251/json1251 == "A\uFFFDB"
```

До патча `js` содержит `A` + `\` + сырой `0xFF` + `B`, `json` — сырой `0xFF`; `js1251` содержит `\` + сырой `0xFF` + `B`, а `json1251` обрывается на `0xFF` и выводит `A`; после патча `js`/`json` содержат `A` + `EF BF BD` + `B`, а `js1251`/`json1251` — `A` + `\uFFFD` + `B`, все результаты валидны как UTF-8 в source charset.

**Применение.**

```sh
git am /path/to/0017-untaint-utf8.patch
```
