# Гонка ленивой инициализации таблицы имён taint-языков при параллельных запросах

**Проблема.** В `src/main/untaint.C` функция `Name2lang_hash::instance()` создаёт статическую таблицу имён taint-языков лениво и без синхронизации: `if(!singleton) singleton=new Name2lang_hash;`. Parser3 обслуживает запросы параллельно в потоках одного процесса (встроенный httpd в режиме `threaded`, `connection_thread`), а `String::name2lang()` вызывается во время обработки запроса: из `^taint[...]`, `^apply-taint[...]`, `^json` с taint, `reflection` и `$response`. Если два потока впервые вызывают `instance()` одновременно, оба могут увидеть `singleton==NULL`, дважды построить таблицу и одновременно писать указатель и поля таблицы. По стандарту C++ это гонка данных и undefined behavior. Таблица после инициализации только читается, гонка идёт на первом построении таблицы: поток может увидеть частично заполненную таблицу, получить `invalid taint language` на допустимом имени или обратиться по неинициализированному указателю; две построенные таблицы дают утечку. Похожие ленивые кэши в Parser3 уже используют `SYNCHRONIZED` (например, `pa_vregex.C` и `pa_vmail.C`).

**Что меняет патч.**

- `src/main/untaint.C`: подключён `pa_threads.h`.
- В `Name2lang_hash::instance()` добавлен `SYNCHRONIZED`: инициализация таблицы выполняется под `global_mutex`, остальные вызовы после инициализации только проверяют указатель под тем же мьютексом.
- `String::name2lang()` по-прежнему бросает `invalid taint language` после возврата из `instance()`, вне захваченного мьютекса: правило `pa_threads.h` о `THROW` под мьютексом не нарушено.
- Других изменений нет: только `src/main/untaint.C` (две добавленные строки).

**Что не меняет.**

- Публичный API, состав и имена taint-языков, результаты операций, типы и тексты ошибок не меняются.
- `Name2lang_hash` по-прежнему не освобождается до завершения процесса.
- Патч не добавляет тестов и документации в дерево Parser3.

**Проверка.**

Патч применяется через `git am` к чистому `artlebedev/parser3` `master` (`71aa96655`):

```sh
git am /path/to/0007-name2lang-race.patch
```

Сборка и upstream-тесты на macOS (Apple clang 21):

```sh
LIB=/path/to/libs
PREFIX=/path/to/install
CXXFLAGS='-g -O2 -std=c++17 -Wno-narrowing' ./configure \
  --prefix="$PREFIX" --sysconfdir="$PREFIX/bin" --datadir="$PREFIX/bin" \
  --datarootdir='$confdir' --libdir='$confdir/lib' \
  --with-sendmail='/usr/sbin/sendmail -i -t -f postmaster' \
  --with-included-ltdl --with-pic --disable-shared \
  --with-gc="$LIB/gc/lib" --with-pcre="$LIB/pcre2" --with-xml="$LIB/xml"
make -j16
make -C tests tests
```

Результат: 482 выхода, 15 отличий от эталонов; набор отличий до и после патча одинаковый (например, `490` и `493` собираются без mailreceive).

Минимальное репро: несколько потоков после общего барьера одновременно вызывают:

```cpp
String name("html");
String::name2lang(name);
```

Ту же сборку можно выполнить с `-fsanitize=thread`: `CXXFLAGS` и `CFLAGS` дополняются `-O1 -g -fsanitize=thread -fno-omit-frame-pointer`, `LDFLAGS` — `-fsanitize=thread`; тест линкуется с собранными статическими библиотеками Parser3. До патча ThreadSanitizer сообщает о гонке в `Name2lang_hash::instance()` и `HashString<String::Language>::put()` (16 потоков, по 1000 вызовов), после патча сообщений нет.

**Применение.**

```sh
git am /path/to/0007-name2lang-race.patch
```
