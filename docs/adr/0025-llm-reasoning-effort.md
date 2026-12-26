# Управление reasoning в профиле LLM-подключения

**Статус:** accepted

**Дата:** 2026-12-26

**Дополняет:** [ADR 0023](0023-llm-connections-and-openai-compatible-providers.md)

**Связанные решения:** [ADR 0022](0022-llm-layer.md), issue [#524](https://github.com/unhandled-exception/parser3-apus/issues/524), [#568](https://github.com/unhandled-exception/parser3-apus/issues/568)

## Контекст

Исследование локальных моделей для [issue #569](https://github.com/unhandled-exception/parser3-apus/issues/569) показало, что thinking-модели Ollama (`qwen4:35b-a3b`, `qwen3.8:27b`, `qwen3.8-flash-next:q2_0`) без явного отключения reasoning возвращают пустой `content` при `finish_reason: "length"` или непустое поле `message.reasoning`. Строгий контракт чата из [ADR 0022](0022-llm-layer.md) отклонял `reasoning_content`, но не проверял `reasoning`, `thinking`, тег `<think>` и `content` из одних пробельных символов.

Одновременно профиль подключения [ADR 0023](0023-llm-connections-and-openai-compatible-providers.md) не содержал способа передать провайдеру параметр `reasoning_effort`. DeepSeek отключает thinking через `thinking: { type: "disabled" }`, а для OpenAI-совместимого пути Ollama нужен `reasoning_effort: "none"`, чтобы non-thinking ответ оставался единственным содержимым `content`.

## Решение

### Строгий чат-контракт

- Ответ чата отклоняется с `invalidResponse/unexpectedField`, если в `message` непустые `reasoning`, `thinking` или `reasoning_content`, а также если `message.content` содержит подстроку `<think>`.
- `message.content` из одних пробельных символов считается пустым и отклоняется с `invalidResponse/empty`, если вызывающий код явно не разрешил пустой ответ (`allowEmptyContent`).
- `finish_reason` по-прежнему обязан быть `stop`; остальные поля ответа не расширяются. Отдельный парсер FIM-ответов это правило не меняет.

### Поле `reasoningEffort`

- В `ConnectionProfile` добавляется необязательное поле `reasoningEffort` с закрытым набором значений `none`, `low`, `medium`, `high` (`ReasoningEffort`, `REASONING_EFFORTS`, `isReasoningEffort`).
- Для профиля с пресетом `ollama` значение по умолчанию — `none`: если поле не задано, ядро считает его равным `none`. Для остальных пресетов и универсального профиля `reasoning_effort` отправляется только при явном задании поля.
- В chat-запрос и post-chat test connection значение передаётся как `reasoning_effort`. DeepSeek по-прежнему получает `thinking: { type: "disabled" }` и не получает `reasoning_effort`, даже если поле задано в профиле.
- FIM-запросы поле `reasoningEffort` не используют: их формат остаётся прежним.
- Gateway передаёт `reasoningEffort` активного профиля через дескриптор подключения и не переопределяет его. Профили без поля продолжают работать как раньше: для не-Ollama пресетов тело запроса не меняется, для Ollama появляется `reasoning_effort: "none"`.
- Мастер `Configure LLM` ([#543](https://github.com/unhandled-exception/parser3-apus/issues/543)) должен показывать и менять `reasoningEffort`, для Ollama подставляя `none` по умолчанию. Дизайн #543 дополнен этим требованием, реализация мастера остаётся в #543. Статус, лог и Last Prompt не считают поле секретом и не хардкодят модели.

### Контракт v3

- `LLM_CONTRACT_VERSION` повышается до `3`.
- `isConnectionProfile` проверяет поле `reasoningEffort` по закрытому набору значений и отклоняет неизвестные значения и лишние поля, как и раньше.
- Manifest-схема `parser3-apus.llm.connections.items` получает свойство `reasoningEffort` с тем же enum.
- Сервер и встроенный клиент проверяют версию по `LLM_CONTRACT_VERSION`; запрос с версией v2 отклоняется кодом `-32010` без deprecated-алиаса. Ответы и capabilities возвращают версию 3.

## Что замещается в ADR 0022 и ADR 0023

ADR 0022 и ADR 0023 не переписываются. Ниже перечислены пункты, которые заменяет ADR 0025; в остальном действуют ADR 0022 и ADR 0023.

- **Ответ и строгий парсер:** пункт ADR 0022 о том, что `reasoning_content`, `tool_calls` и refusals «игнорируются или отклоняются», уточнён: непустые `reasoning`, `thinking` и `reasoning_content`, тег `<think>` и `content` из одних пробельных символов отклоняются; пустые значения этих полей допустимы.
- **Схема профиля:** перечень полей `ConnectionProfile` из ADR 0023 дополняется необязательным `reasoningEffort`; значения по умолчанию зависят от пресета (`ollama` — `none`).
- **Версия контракта:** вместо v2 из ADR 0023 действует v3; запрос с v2 отклоняется кодом `-32010`.

## Последствия

- Thinking-модели Ollama можно использовать через OpenAI-совместимый путь с `reasoning_effort: "none"`; non-thinking модели других пресетов и DeepSeek сохраняют прежнее тело запроса, а профили Ollama без явного поля получают `reasoning_effort: "none"`.
- Модели, которые не поддерживают `reasoning_effort` или игнорируют его, возвращают thinking-ответ; строгий контракт отклоняет такой ответ, и thinking-содержимое не попадает в пользовательский результат.
- Живую проверку моделей проводят только вручную вне CI; методика, пороги и повторный прогон описаны в [#569](https://github.com/unhandled-exception/parser3-apus/issues/569).
- Метаданные FIM allowlist (digest и квант) остаются предметом [#570](https://github.com/unhandled-exception/parser3-apus/issues/570).
