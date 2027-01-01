# Плоские CORD-строки в CORD_concatenation_protect

**Проблема.** В `src/lib/cord/cordbscs.c` функция `CORD_concatenation_protect(CORD x)` проверяет только `IS_RW_CONCATENATION(x)`, то есть второй байт представления (`generic.header`), и не отличает плоскую CORD-строку от узла конкатенации. Плоская строка с ненулевым первым байтом и байтом `0x01` во второй позиции (например, `{'x', 0x01, 'y', 0}`) воспринимается как RW-узел, после чего байт `0x01` заменяется на `CONCAT_HDR_RO` (`0x03`) и содержимое строки портится. `CORD_cat_optimized()` вызывает `CORD_concatenation_protect(y)` при `x == CORD_EMPTY`, поэтому в сборке Parser3, где `CORD_cat` — макрос на `CORD_cat_optimized`, плоская строка в `CORD_cat(CORD_EMPTY, строка)` тоже портится, а вызов с `CORD_EMPTY` разыменовывает нулевой указатель.

**Что меняет патч.**

- `src/lib/cord/cordbscs.c`: `CORD_concatenation_protect()` проверяет `x && !CORD_IS_STRING(x) && IS_RW_CONCATENATION(x)`: плоские CORD-строки независимо от содержимого (включая `0x01`/`0x03` в начале и в середине) не изменяются, `CORD_EMPTY` безопасен, а настоящие RW-узлы конкатенации по-прежнему переводятся в read-only без изменения содержимого.

**Что не меняет.**

- Формат CORD, `SHORT_LIMIT`, инварианты библиотеки и другие функции не меняются.
- Содержимое настоящих узлов конкатенации и результат `CORD_cat()` для непустых аргументов не меняются.
- Патч не добавляет тестов и документации в дерево Parser3.

**Проверка.**

Патч применяется через `git am` к чистому `artlebedev/parser3` `master` (`71aa96655`):

```sh
git am /path/to/0015-cord-concatenation-protect.patch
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
static const char flat[]={'x', 0x01, 'y', 0};
CORD x=CORD_from_char_star(flat);
CORD_concatenation_protect(x);
// до патча: "x\x03y" вместо "x\x01y"
CORD_concatenation_protect(CORD_EMPTY);
// до патча: разыменование нулевого указателя; после: безопасно
```

До патча `CORD_concatenation_protect(x)` меняет второй байт строки на `0x03`, а вызов с `CORD_EMPTY` падает; после патча содержимое `x` остаётся `x\x01y`, `CORD_EMPTY` безопасен, а `CORD_cat_optimized(CORD_EMPTY, x)` не меняет строку.

**Применение.**

```sh
git am /path/to/0015-cord-concatenation-protect.patch
```
