# Нулевой лимит в CORD_fill_proc и CORD_batched_fill_proc

**Проблема.** В `src/lib/cord/cordxtra.c` функция `CORD_batched_fill_proc(const char* s, void* client_data)` входит в цикл `while((buf[count] = *t++) != '\0')` до проверки лимита: при `d->len == 0` она пишет первый символ в `buf[0]`, увеличивает `count` до 1 и только потом проверяет `count >= max`; для пустой строки она пишет `'\0'` в `buf[0]` и возвращает 0. Та же ошибка в `CORD_fill_proc(char c, void* client_data)`: она пишет `(d->buf)[count] = c` до проверки `count >= d->len`, поэтому при `len == 0` или уже исчерпанном `count` пишет в `buf[count]`, увеличивает `count` и возвращает 1. `CORD_fill_buf()` передаёт оба callback-а в `CORD_iter5()`, поэтому нулевой лимит через него также приводит к записи вне разрешённого объёма.

**Что меняет патч.**

- `src/lib/cord/cordxtra.c`: оба callback-а при `count >= len` сразу возвращают 1, не обращаясь к `s` и `buf` и не меняя `count`. При ненулевом лимите `CORD_batched_fill_proc()` пишет не больше `len` байт, возвращает 1 при исчерпании лимита (включая строку длины ровно `len`) и 0 только если конец строки достигнут раньше лимита; `CORD_fill_proc()` сохраняет возврат 1 при достижении лимита.

**Что не меняет.**

- Формат CORD, `CORD_iter5()` и `CORD_fill_buf()` не меняются; поведение на ненулевых лимитах и содержимое буфера при корректном лимите сохраняются.
- Патч не добавляет тестов и документации в дерево Parser3.

**Проверка.**

Патч применяется через `git am` к чистому `artlebedev/parser3` `master` (`71aa96655`):

```sh
git am /path/to/0016-cord-fill-limit.patch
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
char buffer[1]={'?'};
struct { size_t len; size_t count; char* buf; } d={0, 0, buffer};
int result=CORD_batched_fill_proc("abcdef", &d);
// до патча: result=1, d.count=1, buffer[0]='a'
// после: result=1, d.count=0, buffer[0]='?'
struct { size_t len; size_t count; char* buf; } f={0, 0, buffer};
result=CORD_fill_proc('a', &f);
// до патча: result=1, f.count=1, buffer[0]='a'
// после: result=1, f.count=0, buffer[0]='?'
```

До патча при нулевом лимите оба callback-а пишут в `buffer[0]` и меняют `count`; после патча `result` равен 1, `count` остаётся 0, а `buffer[0]` сохраняет `'?'`.

**Применение.**

```sh
git am /path/to/0016-cord-fill-limit.patch
```
