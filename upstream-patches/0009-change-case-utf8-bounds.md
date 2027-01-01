# Выход за границы буфера в change_case_UTF8 на обрезанном UTF-8

**Проблема.** В `src/main/pa_charset.C` функция `change_case_UTF8()` разбирает многобайтную последовательность без проверки доступных входных байт и пишет результат без проверки места в выходном буфере. `String::change_case()` в `src/main/pa_string.C` получает `new_cstr=cstrm()`, передаёт `length()` одновременно как длину входа и выхода (не включая слот терминатора) и пишет in-place, после чего создаёт `String::Body(new_cstr)`, полагаясь на NUL. На одиночном `0xD0` читается NUL за `srcEnd` и в буфер `length+1=2` пишутся 2 байта без терминатора; `0xE2 0x80` пишет 3 байта в буфер размером 3 байта, `0xF0 0x9F` читает за `srcEnd`. Затем `Body::cstr()` → `length()` → `strlen` читает за границей буфера. Отдельно `0x80`: `gUTFBytes[0x80]=0`, байт перекодируется в 2 байта и затем бросается `change_case_UTF8 error: end pointers do not match` — это исключение, а не выход за границы буфера (OOB). `CORD_to_char_star` только выделяет буфер, а `Body::cstr` обнаруживает проблему; причина в `change_case_UTF8` и `String::change_case`. Затронуты публичные `^string.upper[]`/`^string.lower[]` и внутренние вызовы `String::change_case`: возможны падение и порча памяти.

**Что меняет патч.**

- `src/main/pa_charset.C`: перед разбором и записью проверяются доступные входные байты (`srcEnd-srcPtr`) и место в выходном буфере (`outEnd-outPtr`).
- Обрезанные последовательности, в которых меньше `trailingBytes`+1 байт (включая `0xD0`, `0xE2 0x80`, `0xF0 0x9F`, `0xF0 0x9F 0x98`), и не-ASCII байты с `trailingBytes==0` (`0x80`–`0xBF`, включая `0x80`) копируются байт-в-байт без чтения за `srcEnd` и без исключения.
- Валидные ASCII и BMP преобразуются по таблице; astral (символы > U+FFFF) и legacy 5–6-байтные последовательности копируются исходными байтами, как раньше. Полные последовательности, для которых преобразование даёт результат другой длины, по-прежнему завершаются ошибкой `end pointers do not match` без записи за `outEnd`.
- Валидные символы BMP, для которых таблица отключила замену с другой длиной (`U+00B5`, `U+0130`, `U+0131`, `U+017F`, `U+2126`, `U+212A`, `U+212B`), остаются без изменений.
- `String::change_case` не менялся: результат остаётся NUL-терминирован по индексу `length()` (в буфере `length()+1`), слот терминатора не перезаписывается.
- Проверка в конце сравнивает число прочитанных и записанных байт, поэтому не зависит от совпадения указателей входа и выхода.

**Что не меняет.**

- Публичный API, тексты ошибок и результаты на валидных входах не меняются.
- Исключение на `0x80` и других невалидных входах больше не бросается; полная валидация UTF-8 (continuation-байты, overlong) в патч не входит.
- Патч не добавляет тестов и документации в дерево Parser3.

**Проверка.**

Патч применяется через `git am` к чистому `artlebedev/parser3` `master` (`71aa96655`):

```sh
git am /path/to/0009-change-case-utf8-bounds.patch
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
$bad[^#D0]
$u[^bad.upper[]]
upper: ^u.base64[]
$bad80[^#80]
$u[^bad80.upper[]]
80 upper: ^u.base64[]
```

До патча `0xD0` перезаписывает слот терминатора и читается за границей буфера, а `0x80` бросает `change_case_UTF8 error: end pointers do not match`. После патча вывод содержит `upper: 0A==` и `80 upper: gA==`.

**Применение.**

```sh
git am /path/to/0009-change-case-utf8-bounds.patch
```
