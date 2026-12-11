# Error texts of Apus classes

**Статус:** accepted

**Дата:** 2026-12-11

## Контекст

T37 переименовал публичный класс в `apus/crypto` и ввёл namespace `apus/`. Тексты ошибок остались неровными: часть сообщений адаптера начиналась с `apus/crypto:`, часть — нет (`mode must be gcm or cbc`, `only base64 format is supported`, `called with invalid option`), а два сообщения `requires data and secret` были недостижимы: arity проверяет framework до обработчика.

В Parser3 `Exception` — это тип + source + комментарий; arity-ошибки централизованы в `Method::check_actual_numbered_params()` (`parser3/src/types/pa_value.C`), а код классов обычно не повторяет имя класса. Нужно правило для `apus/crypto` и всех будущих fork-классов.

## Решение

- Публичный класс — `apus/<class>` (`apus/crypto`, `apus/jwt`, …), один уровень.
- Все комментарии ошибок, которые формирует адаптер или его core-библиотека, начинаются с `apus/<class>: `.
- Тип и source исключения сохраняем. Чужие ошибки Parser3 (`number.format`, `unknown charset`, `base64.format`) не оборачиваем и не переписываем; `base64.format` дополняем контекстом (`... in apus/crypto envelope`).
- Arity-ошибки framework (`native method of '<class>' accepts ...`, `Source: <method>`) не оборачиваем и не дублируем ручными проверками `params.count() < min`: единственный источник границ — `add_native_method`.
- Общую константу `CALLED_WITH_INVALID_OPTION` в своём классе заменяем локальной prefixed-версией.
- Политика обязательна для всех будущих `apus/<class>`.

## Рассмотренные варианты

- Оставить upstream-стиль без префикса: отклонено — namespaced-класс теряет контекст, а тексты расходятся между методами.
- Оборачивать чужие ошибки префиксом: отклонено — заменяет тип и текст Parser3 и расходится с другими классами.
- Оставить мёртвые `requires` как defensive: отклонено — инвариант уже в `add_native_method`, дублирование вводит в заблуждение и не покрывается тестами.
- Линтер на мёртвые ветки: отклонено — это semantic dead code, статические анализаторы его не видят; достаточно удалить дубль и закрепить arity golden-тестом.

## Последствия

- Публичные тексты `apus/crypto` меняются (проект до релиза); golden `apus-001/002/003/006` и `docs/crypto.md` обновлены.
- Чужие ошибки остаются без префикса, но однозначны по типу и source (`number.format` + source `zz`).
- Для будущих классов правило проверяется на code review; автоматического линтера нет.
- Ручные arity-проверки запрещены: границы задаются только при регистрации метода.
