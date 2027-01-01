# Выход за границы кэша CORD_chars при длине 15

**Проблема.** В `src/lib/cord/cordxtra.c` кэш объявлен как `char* cord_chars_cache[256][15]`, но `CORD_chars(c, i)` при `i>0 && i<16` индексирует `cord_chars_cache[(unsigned char)c][i]`. При `i==15` индекс выходит за границы второго измерения `[15]` (допустимы `0..14`): чтение и запись идут за пределы массива кэша, UBSan сообщает `index 15 out of bounds for type 'char *[15]'` в строках 444, 445 и 452. Это undefined behavior, порча соседней памяти и возможный неверный кэшированный указатель; в release без санитайзера ошибка не диагностируется. `CORD_chars(c,15)` вызывается из `String::Languages::appendHelper` при добавлении строки с длиной тела 15 байт, поэтому дефект достижим из обычного Parser3-скрипта.

**Что меняет патч.**

- `src/lib/cord/cordxtra.c`: размер кэша `cord_chars_cache` увеличен с `[256][15]` до `[256][16]`, чтобы кэшируемые длины `1..15` индексировались в пределах массива.
- Представление и результаты не меняются: `CORD_chars(c,15)` по-прежнему возвращает плоскую кэшированную C-строку и тот же указатель при повторном вызове; для длин больше 15 сохраняется путь через `CORD_from_fn`.

**Что не меняет.**

- Публичный API, содержимое CORD и выбор представления для всех `c` и `i` не меняются.
- Политика кэширования и `CORD_CHARS_CACHE` остаются прежними.
- Патч не добавляет тестов и документации в дерево Parser3.

**Проверка.**

Патч применяется через `git am` к чистому `artlebedev/parser3` `master` (`71aa96655`):

```sh
git am /path/to/0010-cord-chars-cache-bounds.patch
```

Сборка и upstream-тесты на macOS (Apple clang 21):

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

Результат: 482 выхода, 15 отличий от эталонов; набор отличий до и после патча одинаковый (например, `490` и `493` собираются без mailreceive).

Минимальное репро на скрипте Parser3:

```p
@main[]
$u[abc]
f09f98 upper: ^u.base64[]
```

До патча ASan+UBSan сообщает `index 15 out of bounds for type 'char *[15]'` в `CORD_chars`. После патча ошибок нет, вывод не изменился: `f09f98 upper: YWJj`.

**Применение.**

```sh
git am /path/to/0010-cord-chars-cache-bounds.patch
```
