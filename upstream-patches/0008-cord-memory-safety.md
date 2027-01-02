# Безопасность границ CORD и плоских строк

**Проблема.** В библиотеке CORD и граничном коде Parser3 есть несколько ошибок работы с памятью и представлением строк. `cord_chars_cache` объявлен как `char* cord_chars_cache[256][15]`, но `CORD_chars(c, i)` при `i>0 && i<16` индексирует второй массив до `i==15` включительно: чтение и запись выходят за границы кэша, это undefined behavior и порча соседней памяти. `CORD_batched_fill_proc()` и `CORD_fill_proc()` пишут байт в буфер до проверки лимита, поэтому при нулевом или исчерпанном лимите запись выходит за разрешённый объём. `CORD_concatenation_protect()` проверяет только `IS_RW_CONCATENATION(x)`, не отличая плоскую CORD-строку с байтом `0x01` во второй позиции от узла конкатенации: такая строка портится заменой байта на `CONCAT_HDR_RO`, а `CORD_EMPTY` разыменовывается. Наконец, в `untaint` макрос `to_string(s)` приводит пустой результат `Charset::escape()`/`escape_JSON()` (указатель на `"\0"` при нулевой длине) напрямую к `CORD`, и `CORD_ec_append_cord()` читает заголовок за границей однобайтового буфера.

**Что меняет патч.**

- `src/lib/cord/cordxtra.c`: размер кэша `cord_chars_cache` увеличен до `[256][16]`, чтобы кэшируемые длины `1..15` индексировались в пределах массива. `CORD_fill_proc()` и `CORD_batched_fill_proc()` при `count >= len` сразу возвращают 1, не обращаясь к `s` и `buf` и не меняя `count`; при ненулевом лимите записывается не больше `len` байт, а возврат 1 означает исчерпание лимита.
- `src/lib/cord/cordbscs.c`: `CORD_concatenation_protect()` проверяет `x && !CORD_IS_STRING(x) && IS_RW_CONCATENATION(x)`: плоские строки не изменяются, `CORD_EMPTY` безопасен, настоящие RW-узлы конкатенации по-прежнему переводятся в read-only.
- `src/main/untaint.C`: добавлена `string_to_cord()`, возвращающая `AS_CORD(s)`, то есть `CORD_EMPTY` для пустой или нулевой C-строки; `to_string()` использует её вместо прямого приведения типа.

**Что не меняет.**

- Формат CORD, `CORD_iter5()`, `CORD_fill_buf()`, публичный API и результаты на корректных входах не меняются; содержимое настоящих узлов конкатенации сохраняется.
- Экранирование untaint на непустых результатах и поведение на обрезанном хвосте не меняются: пустой результат `escape`/`escape_JSON` добавляется как `CORD_EMPTY`.
- Патч не добавляет тестов и документации в дерево Parser3.

**Почему так и отклонённые варианты.**

- Размер кэша увеличен на одну ячейку вместо ограничения индекса в `CORD_chars()`: кэшируемая длина 15 уже используется `String::Languages::appendHelper()`, и сохранение прежнего поведения требует именно 16 элементов.
- В fill-callback-ах проверка лимита перенесена перед записью: вариант «записать и потом вернуть ошибку» всё равно портит память, поэтому отклонён.
- В `CORD_concatenation_protect()` достаточно проверить `!CORD_IS_STRING(x)` и `x`: это сохраняет дешёвую проверку заголовка для настоящих узлов и исключает плоские строки и `CORD_EMPTY`.
- Для пустого результата `escape` выбран `AS_CORD()`: указатель на `"\0"` нельзя передавать в `CORD_ec_append_cord()` как узел, а `CORD_EMPTY` безопасно добавляется в накопитель и не требует отдельного пустого узла.

**Ориентиры.** Внешние источники не применимы: патч исправляет внутренние инварианты CORD и граничный код Parser3 и не заимствует семантику из внешних стандартов или других runtime.

**Проверка.**

Патч применяется через `git am` к чистому `artlebedev/parser3` `master` (`71aa96655`):

```sh
git am /path/to/0008-cord-memory-safety.patch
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

Минимальные репро:

```cpp
char buffer[1]={'?'};
struct { size_t len; size_t count; char* buf; } d={0, 0, buffer};
int result=CORD_batched_fill_proc("abcdef", &d);
// после: result=1, d.count=0, buffer[0]='?'

static const char flat[]={'x', 0x01, 'y', 0};
CORD x=CORD_from_char_star(flat);
CORD_concatenation_protect(x);
// после: "x\x01y", CORD_concatenation_protect(CORD_EMPTY) безопасен
```

```p
@main[]
$response:charset[windows-1251]
$bad[^#D0]
$json[^apply-taint[json;^taint[$bad]]]
json: len=^json.length[] b64=^json.base64[]
```

После патча `json: len=0 b64=`; при нулевом лимите fill-callback-и не пишут в буфер, а `CORD_chars(c, 15)` не выходит за границы кэша.

**Применение.**

```sh
git am /path/to/0008-cord-memory-safety.patch
```
