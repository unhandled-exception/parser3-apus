# Сборка Parser3 с hardening-флагами и LTO в buildall

**Проблема.** `buildall` собирает Parser3 со стандартными `-g -O2`: нет защиты от переполнений буферов и подмены GOT, а межмодульной оптимизации можно добиться только ручной настройкой `CFLAGS`/`CXXFLAGS`/`LDFLAGS`. Включать hardening и LTO вручную неудобно, а `buildall` — штатный способ собрать Parser3 вместе с вендорными библиотеками.

**Что меняет патч.**

- `buildall`, Linux, без отдельного флага: `-D_FORTIFY_SOURCE=3` (с пробником компилятора и откатом `=3 → =2 → без FORTIFY` с предупреждением), `-fstack-protector-strong` в `CFLAGS` и `CXXFLAGS`, `-Wl,-z,relro,-z,now` в `LDFLAGS`.
- `buildall`, macOS: только `-fstack-protector-strong` в `CFLAGS` и `CXXFLAGS` (SDK и libc++ уже включают FORTIFY, а `ld64` не принимает `-z`).
- Остальные ОС: набор флагов не меняется.
- `buildall --lto`: явный флаг, по умолчанию выключен. GCC получает `-flto=auto -fno-fat-lto-objects` в `CXXFLAGS` и `-flto=auto` в `LDFLAGS`; Clang — `-flto` в `CXXFLAGS` и `LDFLAGS`. Компилятор определяется по `CXX` или первому найденному из `g++`, `c++`, `clang++`; перед сборкой выполняется пробник компиляции, линковки и запуска. Если LTO недоступно, `buildall` завершается с явной ошибкой. Справка `--help` перечисляет `--lto`.
- Флаги добавляются в окружение `CFLAGS`, `CXXFLAGS`, `LDFLAGS` только перед `./configure` Parser3: существующие значения пользователя дополняются, пустые `CFLAGS`/`CXXFLAGS` получают `-g -O2` по умолчанию; итоговый набор печатается в выводе сборки.
- Hardening применяется только к исходникам Parser3: вендорные библиотеки собираются раньше со своими `CFLAGS`, кэш `lib/` не меняется. LTO, как и hardening, применяется только к C++-коду Parser3.
- `--lto` не меняет `CFLAGS`: C-исходники Parser3 собираются без LTO, флаги LTO добавляются в `CXXFLAGS` и на итоговую линковку.

**Обоснование флагов.**

- `_FORTIFY_SOURCE` подставляет проверки размеров буферов в вызовы glibc (`*_chk`) и ловит переполнения ещё до записи за границу. Уровень 3 использует динамический размер объекта (`__builtin_dynamic_object_size`) и покрывает больше случаев, чем уровень 2; пробник откатывается на 2 или отключает FORTIFY, если компилятор или glibc не поддерживают уровень при текущих флагах оптимизации.
- `-fstack-protector-strong` добавляет канарейку в функции со стековыми массивами и адресом локальных переменных и ловит переполнение стекового буфера при возврате.
- `-Wl,-z,relro,-z,now` включает полный RELRO: GOT и другие секции становятся read-only после загрузки, а `BIND_NOW` разрешает все символы заранее и не даёт подменить GOT в рантайме.
- LTO (`-flto=auto`, `-flto`) даёт межмодульный инлайнинг, удаление мёртвого кода и меньший размер бинарника. По умолчанию выключено: нужен LTO-плагин линкера, растёт время сборки и усложняется отладка.

**Ориентиры.**

- GCC: [Instrumentation Options](https://gcc.gnu.org/onlinedocs/gcc/Instrumentation-Options.html) (`-fstack-protector-strong`, `-D_FORTIFY_SOURCE`), [Optimize Options](https://gcc.gnu.org/onlinedocs/gcc/Optimize-Options.html) (`-flto`).
- Clang: [Clang command line reference](https://clang.llvm.org/docs/ClangCommandLineReference.html) (`-fstack-protector-strong`, `-flto`).
- glibc: [Source Fortification](https://sourceware.org/glibc/manual/latest/html_node/Source-Fortification.html) (`FORTIFY_SOURCE`).
- GNU ld: [Options](https://sourceware.org/binutils/docs/ld/Options.html) (`relro`, `now` для `PT_GNU_RELRO` и `BIND_NOW`).

**Что не меняет.**

- `configure.ac` и сгенерированный `configure` не меняются; самостоятельный `./configure --with-build-warnings` остаётся прежним.
- Конфликт с `buildall --with-build-warnings`: `configure.ac` добавляет `-D_FORTIFY_SOURCE=2` к `CXXFLAGS` после `-D_FORTIFY_SOURCE=3` из `buildall`; компилятор предупреждает о переопределении макроса, фактически остаётся уровень 2. Патч не исправляет поведение `configure.ac`.
- Публичный API Parser3, классы, формат данных и вендорные библиотеки не меняются.

**Проверка.**

- Патч применяется через `git am` к чистому `artlebedev/parser3` `master` (`1f79c9d94`): команда `git am /path/to/0005-buildall-hardening-lto.patch`.
- На Debian bookworm (GCC 12.2.0, glibc 2.36, контейнер linux/arm64) `./buildall` без новых флагов собирает Parser3 с `CFLAGS=-g -O2 -D_FORTIFY_SOURCE=3 -fstack-protector-strong`, `CXXFLAGS` с теми же флагами и `LDFLAGS=-Wl,-z,relro,-z,now`. `readelf -lW src/targets/cgi/parser3` показывает `GNU_RELRO`, `readelf -d` — `FLAGS BIND_NOW`, `nm -D` — `__memcpy_chk`, `__snprintf_chk`, `__vsnprintf_chk` и `__stack_chk_fail`.
- При отказе пробника `-D_FORTIFY_SOURCE=3` (обёртка `CC`, отклоняющая этот флаг) сборка печатает предупреждение, выбирает `-D_FORTIFY_SOURCE=2` и завершается успешно; при отказе обоих уровней печатает предупреждение об отключении FORTIFY, сохраняет `-fstack-protector-strong` и `-Wl,-z,relro,-z,now` и собирается.
- Пользовательские флаги дополняются: при `CFLAGS='-O3 -g' CXXFLAGS='-O1' LDFLAGS='-Wl,--as-needed'` в выводе `-O3 -g -fstack-protector-strong`, `-O1 -fstack-protector-strong` и `-Wl,--as-needed -Wl,-z,relro,-z,now`; при пустых `CFLAGS`/`CXXFLAGS` используется `-g -O2`.
- `./buildall --lto` с GCC 12 собирает с `-flto=auto -fno-fat-lto-objects` в `CXXFLAGS` и `-flto=auto` в `LDFLAGS`; `CC=clang CXX=clang++ ./buildall --lto` с clang 14.0.6 — с `-flto` в обоих; golden-тесты проходят с теми же 11 отличиями окружения.
- Подставной `CXX`, сообщающий макросы GCC и падающий на линковке, завершает `./buildall --lto` с кодом 1 и сообщением `buildall: --lto: cannot compile and link ...; check the LTO linker plugin or remove --lto`.
- `./buildall --with-build-warnings` собирается с предупреждением `"_FORTIFY_SOURCE" redefined` (остаётся уровень 2); `./buildall --help` перечисляет `--lto`.

**Тесты и замеры.**

Тесты выполнялись на Debian bookworm (GCC 12.2.0, glibc 2.36, контейнер linux/arm64): `./buildall` с патчем и без него, затем `make -C tests tests`. Во всех вариантах получено 482 выхода; 11 отличий от эталонов совпадают с отличиями сборки без патча (019, 022, 216, 305, 373, 379, 389, 419, 461, 490, 493), новых расхождений нет.

- Без патча (`-g -O2`): бинарник `src/targets/cgi/parser3` — 18 908 952 байт.
- С патчем по умолчанию (`-g -O2` + hardening): 19 081 816 байт, прирост 172 864 байт (+0,9%); golden-тесты без изменений.
- `--lto` с GCC 12 (`-g -O2` + hardening): 15 936 784 байт, меньше на 3 145 032 байт (16,5%); golden-тесты без изменений.
- `CC=clang CXX=clang++ --lto` с Clang 14.0.6 (`-g -O2` + hardening): 9 856 560 байт (без LTO — 11 429 864 байт); golden-тесты без изменений.
- `-g -O3` с GCC 12 (+ hardening): 20 282 688 байт, больше на 1 200 872 байт (+6,3%) относительно сборки с патчем по умолчанию; golden-тесты без изменений.
- `-g -O3 --lto` с GCC 12 (+ hardening): 16 297 912 байт; golden-тесты без изменений.

- Замеры скорости на тех же фикстурах (медиана 5 повторов после 1 прогревочного; пары — время компиляции и выполнения, мс): GCC 12 `-g -O2` — без LTO 8,749 и 42,881, с LTO 8,243 и 42,531; Clang 14 `-g -O2` — без LTO 8,159 и 42,135, с LTO 7,919 и 39,936; GCC 12 `-g -O3` — без LTO 8,781 и 43,308, с LTO 8,376 и 44,047.
- На macOS (Apple Silicon, Apple clang 21.0.0) LTO снизил медиану выполнения на 6,9% для `-O2` и на 4,7% для `-O3`, компиляции — на 5,5% и на 1,2%; `-O3` без LTO не дал различимого выигрыша по времени и увеличил бинарник на 79 536 байт.

По результатам тестов по умолчанию включены только hardening-флаги при штатных `-g -O2`: они дают защиту при небольшом приросте размера и не меняют golden-тесты. LTO вынесено в явный `--lto`: оно уменьшает бинарник и ускоряет компиляцию и выполнение в части замеров, но требует LTO-плагина линкера, отдельного пробника и увеличивает время сборки. `-O3` по умолчанию не включается: с `-g` оно заметно увеличивает бинарник без различимого выигрыша по времени.

**Применение.**

```sh
git am /path/to/0005-buildall-hardening-lto.patch
```
