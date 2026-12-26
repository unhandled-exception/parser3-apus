# Подключения LLM и OpenAI-совместимые провайдеры

**Статус:** accepted

**Дата:** 2026-12-26

**Дополняет:** [ADR 0022](0022-llm-layer.md)

**Связанные решения:** issue [#524](https://github.com/unhandled-exception/parser3-apus/issues/524), [#559](https://github.com/unhandled-exception/parser3-apus/issues/559)

## Контекст

[ADR 0022](0022-llm-layer.md) описал политику LLM-слоя до реализации провайдерского ядра и контракта. В нём тип провайдера совпадал с вендором (`deepseek`, `ollama`, `lmStudio`, `llamaCpp`, `custom`), настройки задавали один endpoint и одну модель, ключ привязывался к паре «провайдер + service base», а согласие на endpoint хранилось одной записью на весь хост.

После реализации [ADR 0022](0022-llm-layer.md) и LSP-контракта v1 ([#541](https://github.com/unhandled-exception/parser3-apus/issues/541)) выяснилось, что разные провайдеры используют один и тот же протокол OpenAI Chat Completions, а `custom` повторяет универсальный OpenAI-совместимый endpoint. Пользователю нужны несколько сохранённых подключений, в том числе к одной модели через разные endpoint’ы; согласие должно быть привязано к workspace и подключению, чтобы переключение профиля не отзывало согласия остальных.

## Решение

### Термины

- **Тип провайдера / протокол** — протокол обмена (wire protocol), то есть формат HTTP-запросов и ответов, общий для нескольких провайдеров. В первой версии это `openaiCompatible` с полем `protocol: 'openaiChatCompletions'`; при необходимости позже добавится `openaiResponses`.
- **Подключение** (`connection`) — именованный профиль в пользовательских настройках: идентификатор, подпись, протокол, необязательный пресет, base URL, модель и переопределения возможностей.
- **Пресет** (`preset`) — необязательный набор дефолтов для подключения: base URL, probe и capabilities. Пресет не меняет протокол и не создаёт отдельный адаптер.
- **Активное подключение** — ровно одно подключение, выбранное в настройке `llm.activeConnection`; его используют все LLM-функции.

### Модель провайдеров и подключений

- Тип провайдера — протокол, а не вендор. `ProviderId` содержит только значение `openaiCompatible`; конкретный вендор задаётся необязательным пресетом.
- В первой версии поддерживаются пресеты `deepseek`, `cloudRuEvolution`, `lmStudio`, `llamaCpp` и `ollama`. `cloud.ru Evolution` работает через универсальный профиль `openaiCompatible` без отдельного адаптера; отдельных типов-вендоров и нативного протокола Ollama нет. Значение `custom` удалено из модели провайдеров и `ProviderId`.
- Локальное подключение отличается от внешнего только разрешённым HTTP для literal loopback и необязательным ключом. Loopback-подключение требует обычного согласия на endpoint; без него остаётся только discovery-проба из `probe set v1` со своим согласием.
- Профиль подключения (`ConnectionProfile`) содержит поля `connectionId` (неизменяемый идентификатор до 64 символов, `[A-Za-z0-9_-]`, первый символ — буква или цифра), `label` (1–64 символа без управляющих символов), `protocol`, необязательный `preset`, `baseUrl` (до 2048 символов; пустой допустим только с пресетом), `model` (до 128 символов; пустая строка допустима до выбора модели и блокирует модельные операции), необязательные `capabilities` и `fimMode`. Контракт проверяет закрытую схему профиля: лишние поля, неизвестные протоколы и пресеты, неверные типы и значения отклоняются.
- Подключений может быть несколько, в том числе одного протокола и пресета. Профили и `llm.activeConnection` хранятся только в пользовательских настройках (application scope); workspace-настройки не могут задать endpoint, модель или ключ.
- Model ID — строка до 128 символов; ручной ввод идентификатора всегда допустим. `/models` и test connection выполняются только по явному действию пользователя. Capabilities не выводятся из имени модели: их задают дефолты пресета и протокола, явные переопределения профиля.
- Миграция отдельных настроек `llm.provider`, `llm.baseUrl` и `llm.model` не нужна: LLM-слой ещё не выпускался.

### Согласия и ключи

- Ключ опционален, передаётся только как `Authorization: Bearer`, без произвольных заголовков. `SecretStorage` хранит ключ по `hostKey + connectionId + protocol + serviceBase`. Смена base URL или протокола меняет key-id и требует нового ключа; смена ключа сбрасывает согласие этого подключения. Старый ключ при смене endpoint внутри профиля остаётся orphan’ом до ручного `Remove`.
- Согласие на endpoint хранится отдельно для каждого workspace и подключения: ключ записи включает `hostKey`, идентификатор workspace, `connectionId`, `protocol` и `serviceBase`. Записей может быть несколько, лимит — 20 (`MAX_ENDPOINT_CONSENTS`). Удаление профиля или смена endpoint’а удаляет его запись. Возврат к неизменному профилю в том же workspace нового согласия не требует.
- `Revoke LLM Consent` отзывает все согласия `endpoint` и `inlineAuto` текущего workspace; согласия других workspace и ключи сохраняются.
- Удаление профиля после подтверждения удаляет его ключ из `SecretStorage` и запись несекретного индекса.
- Остальные правила ADR 0022 действуют без изменений: HTTPS вне literal loopback, запрет редиректов и userinfo, строгая канонизация URL, категории данных и операции, лимиты, egress-фильтр, secret-scan, Last Prompt и логи.

### UI и мастер

- Управление подключениями (добавить, изменить, удалить, переключить) живёт в мастере `Configure LLM` ([#543](https://github.com/unhandled-exception/parser3-apus/issues/543)); в статус-меню и палитре команд добавляется `Switch LLM Connection…`.
- Согласие на endpoint привязано к workspace и подключению; экран согласия показывает подключение и workspace. Переключение активного подключения не отзывает согласия других подключений; правка base URL, протокола или ключа инвалидирует согласие этого подключения.

### Контракт v2

- `LLM_CONTRACT_VERSION` повышается до 2.
- В `packages/llm-contract` добавляются `openaiCompatible`, `ProviderProtocol`, `ProviderPreset`, `ConnectionProfile`, `ConnectionCapabilities`, проверки `isProviderId`, `isProviderProtocol`, `isProviderPreset`, `isConnectionId` и `isConnectionProfile`, лимиты `MAX_ENDPOINT_CONSENTS = 20`, `MAX_CONNECTION_ID_LENGTH = 64` и `MAX_CONNECTION_LABEL_LENGTH = 64`; значение `custom` удаляется.
- Сервер и встроенный клиент проверяют версию контракта по `LLM_CONTRACT_VERSION`; запрос с `contractVersion` v1 отклоняется кодом `-32010` без deprecated-алиаса `custom`. Ответы и capabilities возвращают версию 2.
- Контракт остаётся единственным источником общих типов, лимитов и allowlist’ов; изменение состава пресетов, протоколов или схемы подключения требует новой версии контракта.

## Что замещается в ADR 0022

ADR 0022 не переписывается. Ниже перечислены пункты, которые ADR 0023 заменяет; в остальном действует ADR 0022.

- **Тип провайдера и настройки:** закрытый список `ProviderId = 'deepseek' | 'ollama' | 'lmStudio' | 'llamaCpp' | 'custom'` и настройки `llm.provider`, `llm.baseUrl`, `llm.model` заменены протоколом `openaiCompatible`, пресетами, профилями подключений и `llm.activeConnection`. Значение `custom` удалено; Ollama на другой машине подключается универсальным профилем `openaiCompatible`.
- **Id ключа:** формула `parser3-apus.llm.key.v1.` + `SHA-256(JSON.stringify(["key-v1", hostKey, provider, canonicalServiceBase]))` заменена привязкой к `hostKey + connectionId + protocol + serviceBase`; смена ключа теперь сбрасывает согласие подключения (в ADR 0022 матрица событий сохраняла согласие).
- **Запись согласия на endpoint:** одна актуальная запись `endpoint` на текущий канонический endpoint заменена записями для workspace и подключения (до 20 записей) с ключами `hostKey`, workspace, `connectionId`, `protocol` и `serviceBase`; добавляется `connectionId`, отсутствие поля в старой схеме равно отказу.
- **Правило `A→B→A`:** возврат к неизменному профилю в том же workspace больше не требует нового согласия; согласие удаляется при удалении профиля или смене его endpoint’а.
- **Область `Revoke LLM Consent`:** вместо всех записей `endpoint` и `inlineAuto` текущего `hostKey` команда отзывает их только для текущего workspace; согласия других workspace и ключи сохраняются.
- **UI управления доступом:** к командам `Manage API Key` добавляются мастер `Configure LLM` и `Switch LLM Connection…`; экран согласия показывает подключение и workspace.

## Последствия

- Задачи [#539](https://github.com/unhandled-exception/parser3-apus/issues/539)–[#548](https://github.com/unhandled-exception/parser3-apus/issues/548) реализуют провайдерское ядро, gateway, мастер и функции поверх контракта v2 и профилей подключений; [#559](https://github.com/unhandled-exception/parser3-apus/issues/559) блокирует [#539](https://github.com/unhandled-exception/parser3-apus/issues/539) до слияния.
- После слияния обновляются дизайн-комментарии downstream-задач и зонтичного issue [#524](https://github.com/unhandled-exception/parser3-apus/issues/524).
- Совместимость с контрактом v1 не поддерживается: клиент и сервер одной версии расширения.
- Остаточные риски ADR 0022 сохраняются; к ним добавляется orphan-ключ от прежнего endpoint’а одного профиля, который удаляется только вручную через `Manage API Key`. Уникальность `connectionId` среди профилей проверяет валидация настроек ([#540](https://github.com/unhandled-exception/parser3-apus/issues/540)); схема контракта проверяет только формат одного профиля.
