# Пустой результат экранирования в untaint превращался в невалидный CORD

**Проблема.** В `src/main/untaint.C` макрос `to_string(s)` приводит C-строку к `CORD` прямым приведением типа: `CORD_ec_append_cord(info->result, (CORD)(s))`. При этом `Charset::escape()` и `Charset::escape_JSON()` возвращают `String::C` с нулевой длиной и ненулевым указателем на `"\0"`, если фрагмент не даёт вывода. Так бывает на обрезанной UTF-8-последовательности в конце фрагмента: например, при экранировании JSON-фрагмента с клиентской кодировкой, отличной от UTF-8, если в конце остаётся одиночный `0xD0` или обрезанные `0xE2 0x80` и `0xF0 0x9F 0x98`; та же ветка срабатывает для значения cookie (`L_HTTP_COOKIE`). Указатель на `"\0"` не является допустимым CORD: `CORD_IS_STRING` считает его узлом, `CORD_ec_append_cord()` читает заголовок за границей выделенного однобайтового буфера и собирает невалидный CORD. В debug-сборке срабатывает assert в конструкторе `String::Body(CORD)`, в release — чтение за границей, мусорная длина или содержимое и падение.

**Что меняет патч.**

- `src/main/untaint.C`: добавлена `static inline CORD string_to_cord(const char* s)`, которая возвращает `AS_CORD(s)`, то есть `0` для пустой или нулевой C-строки; макрос `to_string(s)` вызывает её вместо прямого приведения типа.
- Аргумент `to_string` вычисляется один раз, как и раньше.
- Пустые результаты `escape`/`escape_JSON` теперь добавляются как `CORD_EMPTY`; непустые строки обрабатываются как прежде.

**Что не меняет.**

- Публичный API, результаты на валидных входах, JSON-, URI-, HTML- и cookie-экранирование, типы и тексты ошибок не меняются.
- Поведение при обрезанном хвосте сохраняется: экранируется префикс до невалидной последовательности, за `srcEnd` ничего не читается.
- Полная валидация UTF-8 и другие правки строкового ядра в патч не входят.

**Проверка.**

Патч применяется через `git am` к чистому `artlebedev/parser3` `master` (`71aa96655`):

```sh
git am /path/to/0008-untaint-empty-cord.patch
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
$response:charset[windows-1251]
$bad[^#D0]
$json[^apply-taint[json;^taint[$bad]]]
json: len=^json.length[] b64=^json.base64[]
$cookie:name[$.value[$bad] $.expires[^date::create(2000;01;01)]]
```

До патча результат зависит от содержимого памяти за выделенным буфером: длина мусорная, заголовок `Set-Cookie` может потерять значение, а процесс — упасть. После патча `json: len=0 b64=`, заголовок `Set-Cookie: name=; expires=Fri, 31 Dec 1999 21:00:00 GMT; path=/`.

**Применение.**

```sh
git am /path/to/0008-untaint-empty-cord.patch
```
