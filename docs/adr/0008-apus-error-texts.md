# Error texts of Apus classes

**Статус:** accepted

**Дата:** 2026-12-11

## Контекст

T37 переименовал публичный класс в `apus/crypto` и ввёл namespace `apus/`. Тексты ошибок остались неровными: часть сообщений адаптера начиналась с `apus/crypto:`, часть — нет (`mode must be gcm or cbc`, `only base64 format is supported`, `called with invalid option`), а два сообщения `requires data and secret` были недостижимы: arity проверяет framework до обработчика.

В Parser3 `Exception` — это тип + source + комментарий; arity-ошибки централизованы в `Method::check_actual_numbered_params()` (`parser3/src/types/pa_value.C`), а код классов обычно не повторяет имя класса. Нужно правило для `apus/crypto` и всех будущих fork-классов.

## Решение

- Публичный класс — `apus/<class>` (`apus/crypto`, `apus/jwt`, …), один уровень.
- Все комментарии ошибок, которые класс выдаёт, включая переведённые ошибки core-библиотеки, начинаются с `apus/<class>: `. Сырые `Error.message` ядра префикса не содержат — его добавляет адаптер (`apus_crypto_fail`).
- Тип исключения чужих ошибок сохраняем; собственные ошибки получают типы по разделу [«Типы исключений»](#типы-исключений). `source` — кроме случаев, когда фреймворк кладёт в него значение данных. Чужие ошибки Parser3 сохраняют тип и базовый текст: `base64.format` дополняется контекстом (`... in apus/crypto envelope`), `unknown charset` сохраняет базовый текст, получает тип `apus.crypto.charset.unknown`, а имя charset в `source` не передаётся.
- Arity-ошибки framework (`native method of '<class>' accepts ...`, `Source: <method>`) не оборачиваем и не дублируем ручными проверками `params.count() < min`: единственный источник границ — `add_native_method`.
- Общую константу `CALLED_WITH_INVALID_OPTION` в своём классе заменяем локальной prefixed-версией.
- Политика обязательна для всех будущих `apus/<class>`.

**Дополнение 2026-12-11 (T51).** Значения данных и опций не попадают в `source` ошибок apus-классов. `number.format` для `$.bits` и длин `aes-genkey`/`genpassword` заменён статическими `apus/crypto:`-сообщениями; `unknown charset` сохраняет базовый текст и получает тип `apus.crypto.charset.unknown`, имя charset в `source` не передаётся. Остальные чужие ошибки (`base64.format`) не меняются: они содержат только позицию.

**Дополнение 2026-12-16 (#173).** Классы на Parser3 из `lab/` (например, `apusArgparse`) в бинарник не входят и вне области этой политики: их тексты ошибок Python-совместимые, без префикса `apus/<class>: `; namespace-исключение — ADR 0007.

## Типы исключений

**Дополнение 2026-12-27 (#589).**

- Собственные ошибки класса получают тип `apus.<class>.<область>.<вид>`: имя класса без `/`, сегменты в нижнем регистре через точку (`apus/crypto` → `apus.crypto.*`, `apus/legacy` → `apus.legacy.*`).
- Свои ошибки не используют `parser.runtime`: он остаётся только у ошибок фреймворка (arity, вызов класса или метода).
- В каждом тикете на новый `apus/*`-класс есть раздел «Типы исключений» со ссылкой на ADR 0008 и словарём типов класса; таблицы `docs/<class>.md` перечисляют те же типы.
- Чужие ошибки сохраняют тип: `base64.format` получает контекст в комментарии, `parser.interrupted` и ошибки фреймворка не переименовываются.
- `unknown charset` класс бросает сам: комментарий остаётся `unknown charset`, тип становится `apus.crypto.charset.unknown`, имя charset в `source` не попадает.
- Словарь `apus/crypto`: `apus.crypto.argument.invalid`, `apus.crypto.p3c.invalid`, `apus.crypto.p3c.authentication`, `apus.crypto.argon2id.invalid`, `apus.crypto.charset.unknown`, `apus.crypto.backend.failed`, `apus.crypto.backend.unavailable`.
- Словарь `apus/legacy`: `apus.legacy.argument.invalid`, `apus.legacy.authentication`, `apus.legacy.backend.failed`.
- Тексты комментариев и `source` при смене типа не меняются; временных алиасов старых `parser.runtime` нет.

## Рассмотренные варианты

- Оставить upstream-стиль без префикса: отклонено — namespaced-класс теряет контекст, а тексты расходятся между методами.
- Оборачивать чужие ошибки префиксом: отклонено — заменяет тип и текст Parser3 и расходится с другими классами.
- Оставить мёртвые `requires` как defensive: отклонено — инвариант уже в `add_native_method`, дублирование вводит в заблуждение и не покрывается тестами.
- Линтер на мёртвые ветки: отклонено — это semantic dead code, статические анализаторы его не видят; достаточно удалить дубль и закрепить arity golden-тестом.

## Последствия

- Публичные тексты `apus/crypto` меняются; golden `apus-001/002/003/006/007/008` и `docs/crypto.md` обновлены.
- Чужие ошибки остаются без префикса, но однозначны по типу и source; значения опций и аргументов в source не попадают.
- Для будущих классов правило проверяется на code review; автоматического линтера нет.
- Ручные arity-проверки запрещены: границы задаются только при регистрации метода.
