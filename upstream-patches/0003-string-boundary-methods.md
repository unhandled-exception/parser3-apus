# Проверка и удаление префикса и суффикса строки

**Проблема.** В классе `string` нет методов для проверки и удаления начала и конца строки. Проверка или удаление префикса/суффикса через `^string.pos`/`^string.rpos` требует сравнивать позицию с нулём или длиной строки и вручную строить срез, а регулярное выражение избыточно и медленнее. Особенно неудобно проверять префикс типа исключения в `$exception.type`, например `com.example.`.

**Что меняет патч.**

- `src/classes/string.C`: добавляет динамические методы `startswith`, `endswith`, `removeprefix` и `removesuffix` класса `string` (арность 1..1); первые два возвращают `bool`, вторые — строку.
- Сравнение точное, регистрозависимое, побайтовое, в source-кодировке; длина учитывается корректно, без обрезания по NUL. Кириллица сравнивается как последовательность байт source-кодировки, а не как кодовые точки.
- `startswith`/`endswith`: аргумент — строка, значение со строковым представлением или массив таких значений; для массива совпадение засчитывается, если подходит хотя бы один элемент. Элементы массива проверяются лениво, по порядку, как tuple в CPython: после первого совпадения оставшиеся элементы не проверяются. Пустой префикс/суффикс и пустой элемент массива всегда дают `true`; пустой массив даёт `false`. Junction-код запрещён; хеш или значение без строкового представления до совпадения — ошибка. Неопределённая переменная без STRICT-VARS ведёт себя как пустая строка; при STRICT-VARS — стандартная ошибка Parser3. Необязательных аргументов `start`/`end` нет.
- `removeprefix`/`removesuffix`: семантика Python; принимают только одну строку (не массив — при массиве неоднозначно, какой элемент удалять; в коде и документации это поясняется). Удаляется одно вхождение; при отсутствии совпадения или пустом аргументе возвращается исходная строка без копирования; совпадение со всей строкой даёт пустую строку.
- `removeprefix`/`removesuffix` используют существующий `String::mid()`/`CORD_substr()`: новый view-тип в `String`/`CORD` не добавляется.
- `operators.txt` и `operators.ru.txt`: описывают новые методы (`^string...` в английском, `^строка...` в русском).
- Реализация в стиле, совместимом с C++03, без C++11-возможностей и STL-контейнеров.
- Тесты: `tests/900.html`/`results/900.processed` — `startswith`/`endswith`; `tests/901.html`/`results/901.processed` — `removeprefix`/`removesuffix`. Номера `900` и `901` заведомо большие, чтобы не перетереть текущую работу мейнтейнера: рекомендуем перед коммитом переименовать `tests/900.html`/`tests/results/900.processed` и `tests/901.html`/`tests/results/901.processed` в следующие свободные номера; `tests/Makefile` подхватывает файлы через `$(wildcard ???.html)`.

**Документация.**

Методы описаны в `operators.txt` и `operators.ru.txt`. Для сайта документации Parser3 нужны четыре отдельные страницы по образцу [`stringpos.htm`](https://www.parser.ru/docs/lang/stringpos.htm).

`stringstartswith.htm` — «startswith. Проверка начала строки»:

```text
^строка.startswith[prefix] [3.5.2]
```

Метод возвращает `bool` — `true`, если строка начинается с `prefix`, иначе `false`. Сравнение точное, регистрозависимое, побайтовое, в source-кодировке. `prefix` — строка, значение со строковым представлением или массив таких значений; элементы массива проверяются по порядку до первого совпадения. Пустой префикс и пустой элемент массива дают `true`, пустой массив — `false`. Junction-код запрещён; хеш или значение без строкового представления до совпадения — ошибка.

Примеры:

```text
$str[полигон]
^str.startswith[поли]
Вернет: true

$str[полигон]
^str.startswith[гон]
Вернет: false

$prefixes[^A[поли;тест]]
^str.startswith[$prefixes]
Вернет: true
```

`stringendswith.htm` — «endswith. Проверка конца строки»:

```text
^строка.endswith[suffix] [3.5.2]
```

Метод возвращает `bool` — `true`, если строка заканчивается на `suffix`, иначе `false`. Сравнение и правила аргумента те же, что у `startswith`; массив суффиксов проверяется по порядку до первого совпадения.

Примеры:

```text
$str[полигон]
^str.endswith[гон]
Вернет: true

$str[полигон]
^str.endswith[поли]
Вернет: false

$suffixes[^A[тест;гон]]
^str.endswith[$suffixes]
Вернет: true
```

`stringremoveprefix.htm` — «removeprefix. Удаление префикса строки»:

```text
^строка.removeprefix[prefix] [3.5.2]
```

Метод возвращает строку: если строка начинается с `prefix`, удаляет одно вхождение в начале; если `prefix` не найден или пуст, возвращает исходную строку. Сравнение точное, регистрозависимое, побайтовое, в source-кодировке. Принимает только одну строку, не массив: при удалении неоднозначно, какой элемент выбирать, поэтому сохранена семантика Python. Совпадение со всей строкой даёт пустую строку.

Примеры:

```text
$str[полигон]
^str.removeprefix[поли]
Вернет: гон

$str[полигон]
^str.removeprefix[тест]
Вернет: полигон
```

`stringremovesuffix.htm` — «removesuffix. Удаление суффикса строки»:

```text
^строка.removesuffix[suffix] [3.5.2]
```

Метод возвращает строку: если строка заканчивается на `suffix`, удаляет одно вхождение в конце; если `suffix` не найден или пуст, возвращает исходную строку. Сравнение и правила аргумента те же, что у `removeprefix`. Совпадение со всей строкой даёт пустую строку.

Примеры:

```text
$str[полигон]
^str.removesuffix[гон]
Вернет: поли

$str[полигон]
^str.removesuffix[тест]
Вернет: полигон
```

**Ориентиры.**

- [PEP 616](https://peps.python.org/pep-0616/) — спецификация `removeprefix` и `removesuffix` в Python; отдельного PEP для `startswith`/`endswith` нет.
- Документация Python 3: [`str.startswith`](https://docs.python.org/3/library/stdtypes.html#str.startswith), [`str.endswith`](https://docs.python.org/3/library/stdtypes.html#str.endswith), [`str.removeprefix`](https://docs.python.org/3/library/stdtypes.html#str.removeprefix), [`str.removesuffix`](https://docs.python.org/3/library/stdtypes.html#str.removesuffix).
- Реализация в CPython `v3.13.0`, файл `Objects/unicodeobject.c`: [`unicode_startswith`](https://github.com/python/cpython/blob/v3.13.0/Objects/unicodeobject.c#L13128), [`unicode_endswith`](https://github.com/python/cpython/blob/v3.13.0/Objects/unicodeobject.c#L13184), [`unicode_removeprefix`](https://github.com/python/cpython/blob/v3.13.0/Objects/unicodeobject.c#L12367), [`unicode_removesuffix`](https://github.com/python/cpython/blob/v3.13.0/Objects/unicodeobject.c#L12395).

**Что не меняет.**

- Существующий API `string` и поведение его методов не меняются.
- Другие классы, опции методов и публичные имена не добавляются; алиасов нет.

**Проверка.**

- Патч применяется через `git am` к чистому `upstream/master` (`1f79c9d94`): команда `git am /path/to/0003-string-boundary-methods.patch`.
- На macOS arm64 upstream собирается с `CXXFLAGS='-std=c++03 -g -O2'` командами `./configure CXXFLAGS='-std=c++03 -g -O2'` и `make -j8`; сборка проходит.
- Golden-тесты `tests/900.html` и `tests/901.html` совпадают с эталонами после `make -C tests results/900.processed results/901.processed`; сборка и тесты проходят без ошибок.

**Применение.**

```sh
git am /path/to/0003-string-boundary-methods.patch
```
