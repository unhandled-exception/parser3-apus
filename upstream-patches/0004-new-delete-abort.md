# Сборка с `_GLIBCXX_ASSERTIONS` без ошибок линковки

**Проблема.** В `src/include/pa_memory.h` глобальные `operator new`/`operator new[]` вызывают `new_disabled()`, а `operator delete`/`operator delete[]` — `delete_disabled()`. Эти функции объявлены, но не определены: неопределённая ссылка на них намеренно ломает линковку при случайном использовании обычного `new` или `delete` в коде Parser3. Сборка с `-D_GLIBCXX_ASSERTIONS` перестаёт линковаться: заголовки libstdc++ начинают обращаться к глобальному `operator new` (например, в путях сообщений об ошибках утверждений), и ловушка срабатывает на корректном коде.

**Что меняет патч.**

- `src/main/pa_memory.C`: определяет `new_disabled()` и `delete_disabled()`; обе функции вызывают `abort()`. Возврат `0` в `new_disabled()` нужен только для типа возврата, оператор `return 0` недостижим.
- Определяются только эти две функции. `calloc_disabled()`, `malloc_disabled()`, `realloc_disabled()`, `free_disabled()` и `strdup_disabled()` из `pa_memory.h` не определяются: `_GLIBCXX_ASSERTIONS` их не требует, а определения с `abort()` ослабили бы линковочные ловушки C-аллокаторов и скрыли бы случайные обходы GC до рантайма.
- Компромисс: глобальные `operator new`/`operator delete` перестают ломать линковку и дают немедленный `abort()` в рантайме вместо неопределённой ссылки. Классовый `PA_Allocated::operator new` и размещающий `new(PointerFreeGC)` не меняются.

**Что не меняет.**

- `src/include/pa_memory.h` не меняется; на платформах с `PA_CHECK_REGULAR_ALLOC_UNAVAILABLE` поведение остаётся прежним.
- Публичный API Parser3, классы, опции и формат данных не меняются.

**Проверка.**

- Патч применяется через `git am` к чистому `upstream/master` (`1f79c9d94`): команда `git am /path/to/0004-new-delete-abort.patch`.
- На Debian bookworm (GCC 12, glibc 2.36) с установленными `libgc-dev`, `libpcre2-dev`, `libxml2-dev`, `libxslt1-dev` дерево собирается с `./configure CXXFLAGS='-std=c++03 -g -O2 -D_GLIBCXX_ASSERTIONS'` и `make -j4`; линковка проходит.
- `nm -u src/targets/cgi/parser3 | grep -E '_disabled$'` не находит неопределённых ссылок на `*_disabled`.
- Golden-тесты `make -C tests tests` проходят без расхождений.
- На macOS arm64 сборка с теми же `CXXFLAGS` также проходит: `PA_CHECK_REGULAR_ALLOC_UNAVAILABLE` отключает там ловушку, поэтому `new_disabled()` и `delete_disabled()` там не вызываются; golden-тесты `001`, `185`, `477` и `478` совпадают с эталонами.

**Применение.**

```sh
git am /path/to/0004-new-delete-abort.patch
```
