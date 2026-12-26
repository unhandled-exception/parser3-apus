# Политика LLM-слоя расширения VS Code

**Статус:** accepted

**Дата:** 2026-12-26

**Связанные решения:** [ADR 0013](0013-secret-hygiene.md) (не применяется к JS-коду LLM-слоя), [ADR 0020](0020-apus-method-camelcase.md)

## Контекст

Расширение Parser3 APUS для VS Code добавляет LLM-помощника для программиста, который пишет код вручную: генерацию и регенерацию `##`-документации, inline ghost-text дополнение и точечное исправление диагностик (`Fix with AI`). LLM-слой работает поверх парсера, индекса проекта, модели PF2 и опций, каталога и диагностик; это не чат и не мини-IDE.

Недоверенным считается всё, что приходит из workspace: код, комментарии, `##`-доки, каталог проекта, ответы провайдера и вывод модели. Модель не песочница: без явного действия пользователя она не может менять файлы или запускать код. Нужна единая политика, которая задаёт границы ответственности, правила согласия, хранение ключей, транспорт, egress-фильтр, журналирование и обязательные тестовые векторы для всех подзадач LLM-помощника.

## Решение

### Роли и границы

- **Extension host** — единственный владелец сети, настроек, `SecretStorage`, согласий, egress-фильтра, журналов, Last Prompt и предпросмотра правок. Наружу extension host отдаёт только gated-операции; сырой HTTP-клиент не экспортируется.
- **LSP-сервер** — единственный владелец семантики Parser3/PF2 и read-only валидаторов. Сервер возвращает provenance-контекст и не отвечает за сеть, согласия и ключи.
- **Провайдерское ядро** — единственное место знаний об endpoint’ах, wire-format, discovery и capabilities. Ядро не знает о VS Code UI и согласиях и получает разрешённый запрос через gateway.
- Кроме разрешённых запросов к endpoint’ам и loopback-зондирования discovery, LLM-слой не делает сетевых вызовов: нет телеметрии, проверок обновлений и фоновых health-check.
- ADR 0013 относится только к C++ и не редактируется. Затирание JS-строк (`ScopedWipe`) в LLM-слое неприменимо и входит в остаточные риски.

### Host identity и ключи

- **Host identity (только стабильный API VS Code 1.90):** `vscode.env.remoteAuthority` — proposed API и в стабильном API недоступен, использовать его нельзя. `hostKey = "local"`, если `vscode.env.remoteName === undefined`; иначе `hostKey = "remote:" + remoteName + ":" + hostId`, где `hostId = SHA-256("parser3-apus.remote-host.v1\0" + remoteName + "\0" + os.hostname() + "\0" + os.userInfo().username + "\0" + (process.env.WSL_DISTRO_NAME ?? ""))` (64 hex). При исключении `os.hostname()`/`os.userInfo()` используется детерминированный `'unknown'`. Значения только хэшируются: сырые hostname и имя пользователя не показываются и не логируются. `hostLocation` для UI: `{kind:'local'} | {kind:'remote', remoteName, hostIdShort}` (первые 12 hex `hostId`).
- В remote extension host (`extensionKind: ["workspace"]`) файлы workspace видны как `file:`, поэтому egress работает по remote-путям. Переименование хоста или пересоздание контейнера меняет `hostKey`: старые согласия и ключи остаются под прежним `hostKey`, не используются и не отображаются в `listKnownKeys` и `Manage API Key` текущего `hostKey`. Удалить их через UI нельзя — они остаются в OS keychain/globalState до ручной очистки, а согласие требуется заново. Два разных remote с одинаковыми `remoteName`, hostname, пользователем и `WSL_DISTRO_NAME` получат одинаковый `hostKey` — это остаточный риск коллизии `hostKey`.
- **Id ключа:** `parser3-apus.llm.key.v1.` + `SHA-256(JSON.stringify(["key-v1", hostKey, provider, canonicalServiceBase]))`; без секрета и без `policyVersion`. Ключ хранится только в `SecretStorage` под этим id. Несекретный индекс созданных key-id (id, host, provider и отображаемый endpoint без секретов) хранится в `globalState`, чтобы `Manage API Key` мог перечислить и удалить ключи других endpoint’ов на минимальном VS Code 1.90, где нет `SecretStorage.keys()`. При смене host, provider или serviceBase ищется другой id; старый ключ на новый endpoint не отправляется. Старые ключи остаются в keychain под своими id до явного удаления; `Manage API Key` показывает известные ключи других endpoint’ов по несекретному индексу и позволяет их удалить. Автоматического удаления при смене endpoint или deactivate нет.
- `SecretStorage` недоступен или ошибка записи — fail-closed, без fallback в настройки или файл. Gateway читает ключ непосредственно перед запросом и не хранит его в долгоживущем кэше. Подписка на `SecretStorage.onDidChange` отменяет in-flight запросы и сбрасывает состояние при изменении секрета. Ключ не попадает в `globalState`, настройки, логи, ошибки, Last Prompt, тесты и benchmark; тестовые значения — только непохожие на секреты placeholder’ы.
- Команды `Manage API Key` выполняют Set/Change/Remove с password-input, без показа и копирования. Для локальных runtime ключ опционален (LM Studio 0.4+ и llama.cpp с `--api-key`).

### Согласия и категории данных

Согласия хранятся только в `globalState`. Gateway читает записи как недоверенные данные: неверная схема, лишние или неизвестные поля, неверные типы, отсутствие обязательного поля или несовпадение версии равны отсутствию согласия (fail-closed). `policyVersion` и `probeSetVersion` — целые положительные константы. `policyVersion` увеличивается при изменении состава операций, функций, категорий или правил, `probeSetVersion` — при изменении списка probe-endpoint’ов.

Формат записей:

```ts
type OperationGrant = {
  operation: 'chat' | 'fim' | 'models' | 'testConnection'
  method: 'GET' | 'POST'
  pathname: string
}

interface EndpointConsent {
  kind: 'endpoint'
  policyVersion: number
  hostKey: string
  provider: ProviderId
  serviceBase: string
  allowedOperations: OperationGrant[]
  allowedFeatures: Array<'docs' | 'inline_manual' | 'inline_auto' | 'fix'>
  allowedCategories: DataCategory[]
  createdAt: string
}

interface InlineAutoConsent {
  kind: 'inlineAuto'
  policyVersion: number
  hostKey: string
  provider: ProviderId
  serviceBase: string
  allowedOperations: OperationGrant[]   // только chat/fim
  allowedCategories: DataCategory[]     // только current_code/semantic_context/file_paths
  createdAt: string
}

interface LocalDiscoveryConsent {
  kind: 'localDiscovery'
  policyVersion: number
  hostKey: string
  probeSetVersion: number
  createdAt: string
}
```

- Хранится не более одной актуальной записи `endpoint` и одной записи `inlineAuto` для текущего канонического endpoint’а. Хост сверяет записи с текущими настройками при старте окна и при каждом изменении; при расхождении старые записи `endpoint`/`inlineAuto` удаляются. Возврат `A→B→A` требует нового согласия. `Revoke LLM Consent` удаляет все записи `endpoint` и `inlineAuto` текущего `hostKey`; очистка устаревших записей при несовпадении или изменении версии удаляет записи, а не только игнорирует. Записи другого `hostKey` (local или remote) не затрагиваются и управляются в окне своего хоста. Отдельные команды и пункты меню: `Revoke Auto Consent` (удаляет `inlineAuto`), `Revoke Local Discovery Consent` (удаляет `localDiscovery`).
- **Хранение записей:** под ключом `parser3-apus.llm.consents.v1.<hostHash>`, где `hostHash = sha256('parser3-apus.llm.consent.v1\0' + hostKey)` (64 hex), хранится один объект `{schemaVersion:1, endpoint?, inlineAuto?, localDiscovery?}`. Каждый вложенный объект сохраняет поле `kind` (`'endpoint' | 'inlineAuto' | 'localDiscovery'`) и валидируется по своей схеме; запись и очистка выполняются одним `globalState.update` (атомарно). Чужие ключи и prefix не сканируются и не удаляются. `allowedOperations` уникальны по `(operation, method, pathname)`; `testConnection` — не более одного выбранного режима на согласие (`GET modelsPath` предпочтителен, иначе `POST chatPath`), режим отображается на consent-экране.
- **FIM и chat:** в FIM-режиме (verified allowlist T1) промпт содержит только prefix и suffix, без prose-preamble и семантических items, чтобы не ломать raw-FIM формат T1. Семантический контекст T3 отправляется в chat-fallback. Это не ослабляет согласие: категория `semantic_context` обязательна в consent для inline-функций.
- **Категории данных:** `current_code` (код текущего документа: prefix/suffix, цель и тело, фрагменты вокруг диагностики), `semantic_context` (сигнатуры, `##`-доки, модель опций, факты каталога, типы PF2), `file_paths` (относительный путь, имя, язык), `diagnostics` (код правила, сообщение, диапазон), `local_probe` (только факт GET в local discovery).
- **Таблица функций:**

| Функция | Обязательные операции (endpoint) | Обязательные категории | Допустимые категории |
| --- | --- | --- | --- |
| `docs` | `chat` (`POST chatPath`) | `current_code`, `semantic_context` | `file_paths` |
| `inline_manual`, `inline_auto` | `fim` или `chat` (по capability) | `current_code`, `semantic_context` | `file_paths` |
| `fix` | `chat` | `current_code`, `semantic_context`, `diagnostics` | `file_paths` |
| `testConnection` | отдельная операция `testConnection` в `allowedOperations` (`GET modelsPath` или `POST chatPath` с фиксированным телом без пользовательских данных) | нет пользовательских данных | — |
| `models` | `models` (`GET modelsPath`) | нет пользовательских данных | — |
| local discovery | только `localDiscovery` consent и probe set | `local_probe` | — |

- Категория не разрешена — элемент отбрасывается. Отсутствует обязательная категория, операция или элемент — запрос не отправляется и возвращается статическая ошибка без сети. `testConnection` отправляет только `GET /models` или фиксированный минимальный запрос без пользовательского кода; режим выбирается по возможностям endpoint’а и отображается в согласии. `local_probe` не входит в endpoint-согласия и не применяется к T3-элементам.
- **Auto:** auto-запрос требует двух валидных записей: (1) `endpoint`-согласия с `allowedFeatures`, включающими `inline_auto`, операцией `fim`/`chat` и обязательными категориями `current_code`/`semantic_context` (допустима `file_paths`); (2) `inlineAuto`-записи с теми же `policyVersion`, `hostKey`, `provider`, `serviceBase`, операциями только `chat`/`fim` и категориями только `current_code`, `semantic_context`, `file_paths`. Запись `inlineAuto` с иными features, категориями или операциями невалидна (fail-closed); endpoint-согласие без `inline_auto` не разрешает auto. Выдача `inlineAuto`-согласия возможна только при наличии endpoint-согласия с `inline_auto`. UI пишет endpoint и `inlineAuto` отдельными атомарными `globalState.update`: сначала endpoint с `inline_auto`, затем `inlineAuto` после отдельного подтверждения; auto активен только при обеих записях. При отсутствии endpoint-согласия auto остаётся `manual` или `off`. `inline.mode=auto` без обеих записей не активен; эффективный режим — `manual` при валидном endpoint-согласии с `inline_manual`, иначе `off`. Перевод `auto → manual/off`, `Revoke Auto Consent` или несовпадение настроек удаляют `inlineAuto`; повторное включение требует нового подтверждения.
- **Local discovery:** точный probe set версии 1 — только `GET` без `Authorization`, ключа и кода (даже если ключ сохранён): `http://127.0.0.1:11434/api/tags`, `http://127.0.0.1:1234/v1/models`, `http://127.0.0.1:9931/v1/models`. Согласие local discovery не разрешает `/models`, test connection, chat и FIM; endpoint-согласие не разрешает зондирование других loopback-endpoint’ов. Редактируемые порт и URL в probe set не входят и требуют endpoint-согласия.
- **Epoch и гонки:** у gateway есть монотонный `stateEpoch`, который увеличивается при любом изменении настроек, ключа, согласия, trust, exclude или языка. Каждый запрос фиксирует epoch и конфиг на старте и перепроверяет согласие, trust, ключ и epoch непосредственно перед отправкой HTTP-запроса и перед выдачей любого результата (кэш, показ inline, preview, apply, Last Prompt). Отзыв, disable, потеря trust, смена ключа, endpoint’а или модели отменяют in-flight запросы, ожидающие валидации и retry, закрывают и инвалидируют открытые preview и ожидающие правки. Проверка `document.version` перед `applyEdit` выполняется синхронно без `await`; атомарность за пределами этого ограничения фиксируется в остаточных рисках.
- В согласии UI показывает ASCII-хост (punycode), полные канонические финальные URL, категории по функциям, host/remoteName/hostIdShort простым текстом. Согласие не выводится из клика по статусу.

### Порядок проверки перед сетевым вызовом

1. Прочитать настройки только из user/application scope (`inspect`: `globalValue` и default; `workspaceValue`, `workspaceFolderValue`, `workspaceLanguageValue` игнорировать), проверить типы и диапазоны; `llm.enabled === true` и `workspace.isTrusted === true` (строгое равенство, иначе fail-closed).
2. Определить `hostKey`, операцию и функцию; проверить согласие (discovery, endpoint+operation или inlineAuto) и соответствие финального URL разрешённым `{method, pathname}`.
3. Проверить наличие ключа (если он нужен), не логируя его.
4. Собрать запрос только из разрешённых provenance-элементов, проверить категории и обязательные элементы, применить лимиты, выполнить secret-scan элементов и склеенного отрендеренного промпта до усечения, включая system prompt и JSON-экранированную форму.
5. Только после успешного scan сохранить payload в Last Prompt (память) и выполнить HTTP-запрос с `AbortSignal` и таймаутом. При событии отзыва, disable, потери trust, смены endpoint’а, ключа, модели или epoch запрос отменяется, результат инвалидируется.
6. Ответ проверить по лимитам и схеме; в лог пишутся только origin, метаданные и класс ошибки.

### Настройки

- `parser3-apus.llm.enabled` (boolean, default `false`), `llm.provider` (`deepseek|ollama|lmStudio|llamaCpp|custom`, default `deepseek`), `llm.baseUrl` (string, default `""` — пресет; для custom обязателен), `llm.model` (string, default `""`), `llm.language` (`ru|en`, default `ru`), `llm.exclude` (массив строк-глобов, default `[]`), `parser3-apus.inline.mode` (`off|manual|auto`, default `off`). Все настройки имеют `scope: application`.
- Безопасные значения: невалидный `llm.provider`/`llm.baseUrl`/`llm.model` (или `baseUrl` для custom, не прошедший канонизацию) — блокирующая ошибка конфигурации со статическим статусом, без silent default и без запросов. `llm.enabled` не boolean → `false`; `inline.mode` невалиден → `off`; `llm.language` невалиден → `ru`; `llm.exclude` не массив строк → ошибка конфигурации и заблокированные запросы.
- `llm.exclude` только сужает выборку. Ведущий `!` — ошибка конфигурации (блокирует LLM-запросы, показывается в статусе и документации), `!` не переоткрывает источники и не снимает sensitive-блокировку. Лимит — 200 записей по 512 символов. Профилей и сохранённых конфигураций провайдеров в v1 нет.

### URL, транспорт, ошибки и лимиты

**Канонизация до `new URL`.** Проверить сырую строку: схема `https` или `http` (регистр затем нормализуется); нет ASCII controls, пробелов, табов, переводов строк, обратного слэша, userinfo (`@` запрещён как разделитель authority), query и fragment; нет пустого host, порта 0, zone-id (`%` в IPv6), trailing dot в host, сегментов `.`/`..` и `%2e`-вариантов, `%2f`/`%5c`, двойных `//` в пути. IPv4: только канонические четыре десятичных октета без leading zeros; `127.1`, decimal- и hex-формы IPv4 отклоняются. Затем строка разбирается как WHATWG URL, после чего канонический host и path проверяются повторно (в том числе Unicode-точка `。` не должна дать trailing dot). IP классифицируется по разобранным байтам: loopback: `127.0.0.0/8`, `::1`, `::ffff:127.0.0.0/104`; `0.0.0.0`, `::` и DNS-имена (включая `localhost`) для HTTP запрещены. IDN нормализуется в punycode-ASCII и в таком виде показывается в согласии. HTTP разрешён только для literal loopback, всё остальное — HTTPS.

**Сборка URL.** `canonicalServiceBase = origin + basePath`, где `basePath` начинается и заканчивается `/`. Относительный endpoint начинается без `/`; join выполняется только конкатенацией `basePath + relativeEndpoint` (без `new URL(relative, base)`), после чего финальный pathname проверяется против сохранённого `{method, pathname}` согласия (`pathname` — полный путь вместе с base path). Для DeepSeek один service base `https://api.deepseek.com`, финальные пути `/chat/completions`, `/models`, `/beta/completions`.

**Транспорт.** Node `https`/`http` с явным `rejectUnauthorized: true` для HTTPS и fail-closed guard перед каждым запросом: если `NODE_TLS_REJECT_UNAUTHORIZED` задан значением, отключающим проверку (`0` или false-подобным), запрос блокируется. `NODE_EXTRA_CA_CERTS`, корпоративный MITM и прокси вне модели угроз и входят в остаточные риски. Редиректы не выполняются: любой 3xx — ошибка (ручная проверка статуса без опции `redirect`). TLS-ошибка фатальна, обхода сертификатов нет. Обязателен `Content-Type: application/json` (допустим charset); HTML и иной тип отклоняются до парсинга, особенно в discovery и `/models`. Только Bearer, без произвольных заголовков. Для локальных HTTP-loopback Bearer виден локальным процессам — остаточный риск.

**Ответ.** Читать потоково и обрывать чтение при превышении лимита (не `res.text()`). Используется только первая choice и только строковый `content`/`text`; `reasoning_content`, `tool_calls` и refusals игнорируются или отклоняются. `finish_reason` `length`, `content_filter`, `insufficient_system_resource` и `aborted` означают incomplete. `usage` — ограниченные неотрицательные целые, только метаданные без денег. Для `/models` и discovery действуют лимиты количества и длины id, выполняется санитайз; base URL и порт из ответа никогда не берутся. Discovery-пробы не отправляют `Authorization` даже при сохранённом ключе.

**Лимиты (константы, не отключаются настройками).** Таймауты: auto-inline 5 с, manual-inline 20 с, docs/fix 60 с, cold-start локальной chat-модели 120 с. Лимит тела ответа: 1 MiB с потоковым abort. `max_tokens`: inline 256, docs 512, fix 1024 (жёсткий потолок 2048). Общий лимит промпта: 32 000 UTF-16 code units, на элемент T3: 8 000, элементов не более 64. Вывод docs ограничен валидатором: метод не более 40 строк и 4 000 символов, класс не более 3 строк и 600 символов; вывод fix не более 16 000 символов. Идентификатор модели: не более 128 UTF-16 code units; список внешних моделей: не более 200; локальный discovery: не более 50 моделей на endpoint. Обязательные элементы не усекаются: при нехватке запрос отклоняется; опциональные отбрасываются с флагом.

**Ошибки.** Классы: `auth` (401/403), `payment` (402), `rateLimit` (429), `server` (5xx), `http4xx` (3xx, 400, 404 и прочие), `network` (DNS/connect), `tls`, `timeout`, `aborted`, `invalidResponse`, `incomplete`, `modelNotFound`. Только статические сообщения, без `error.message`, request init, headers и тела провайдера: провайдер может вернуть ключ в тексте. В логах только origin (без полного path, query и userinfo — в custom path может быть токен), без fingerprint и ключа. Блокировка после 401 снимается при смене ключа, конфига, согласия или endpoint’а. Cooldown и backoff-таймеры живут только в памяти и очищаются при disable, revoke и deactivate. Значение `Retry-After` не используется как есть: оно ограничивается сверху. Авторетраев в ядре нет; один retry невалидного вывода выполняется в конвейере правок.

### Egress-фильтр, provenance и secret-scan

- LSP-сервер отдаёт `ContextItem` с `source`, `uri`, `range`, `text`, `category` и нормативным `label` (enum, не свободный текст). Host проверяет фактический URI и путь каждого элемента, а не только тег `source`: точное совпадение текущего документа (`uri` и версия) и текущего `untitled` URI; `catalogBuiltin` — фиксированный файл и хэш расширения (origin `apus` отображается в `catalogBuiltin`); `catalogProject` — файл каталога внутри workspace после realpath, не ignored и не sensitive; `catalogUser` отбрасывается. Метки и текст от LSP недоверенные: длина ограничивается, свободные метки в промпт не передаются, метаданные не содержат абсолютных путей.
- `ContextItem.uri`: `file:` URI со строго пустым authority без query, fragment и userinfo; для текущего `untitled`-буфера: ровно его `untitled:` URI из запроса (без path и query); для `catalogBuiltin`: виртуальный URI `parser3-apus-catalog://builtin` с обязательным `assetHash`, равным хэшу SHA-256 встроенного `dist/builtin.json` (проверяет host). Другие схемы, authority и чужие `untitled` отклоняются. В remote extension host workspace-файлы приходят как `file:`, поэтому принимаются только `file:` (строго пустой authority, без query, fragment и userinfo), точный текущий `untitled:` URI и `catalogBuiltin`; `vscode-remote:` и прочие схемы и authority отклоняются fail-closed. Ошибка `realpath` блокирует элемент. Отсутствие абсолютных путей в произвольном `text` не гарантируется: host проверяет метаданные и не пересылает сырые пути и метки.
- **Обязательные элементы.** Нормативный `FEATURE_CONTEXT_CONTRACT[feature]` живёт в `packages/llm-contract` и разделяет `requiredConsentCategories` (категории, которые обязаны быть в consent-записи; для inline: `current_code` и `semantic_context`) и `requiredItems`/условные метки (обязательные элементы, которые T3 обязан выдать: для inline: `prefix`, `suffix` и `scope` при eligible, причём `scope` выдаётся всегда и может быть пустым; для docs/fix: `target_signature`/`class_header`/`option_model` по наличию). Семантические items inline (`callee`, `option`, `catalog`) опциональны: их отсутствие не отказ, если T3 их не выдал. Gateway объединяет контракт с условными флагами и не позволяет feature ослабить список. FIM-запрос отправляет только prefix и suffix; chat fallback: семантические items. `file_path` (категория `file_paths`) опционален для всех функций, включая docs, fix и inline: он добавляется при наличии бюджета и согласия на `file_paths`, его отсутствие не делает запрос невалидным.
- **Разрешённые источники.** Текущий workspace-файл (лексический путь и `realpath` внутри одного из workspace-root, не external, не ignored, не sensitive, не symlink наружу или на sensitive); текущий `untitled` (только URI из запроса). Callee — только workspace-файлы после realpath, не ignored и не sensitive; для callee передаются только сигнатуры, `##`-доки и модель опций без body excerpts. Каталог — builtin и project-слой за тем же файловым фильтром; `catalogUser` запрещён. Если все факты каталога отброшены, функция работает без них либо отказывает по контракту обязательных элементов.
- **Ignore/exclude.** Итоговый блок: OR независимых источников, внутри каждого действуют свои правила; условия проверяются как AND между группами. Проверяются containment по лексическому пути и realpath; цепочка `.gitignore` от корня workspace до каталога файла (граница v1: корень workspace; `.gitignore` выше workspace и глобальные git-excludes не читаются); `.git/info/exclude`: поиск git-каталога вверх от каталога файла внутри workspace root. `.git` как файл `gitdir:` допустим, только если gitdir после realpath внутри workspace root, иначе `.git` или gitdir невалиден и egress блокируется; `ENOENT` для `.git/info/exclude` означает отсутствие правил. Project `include`/`exclude` из `.parser3-apus/catalog.json`: недоверенный контент, который может только сужать выборку: `useGitignore:false` и `include:**` не отключают проверку хоста, `classPathRoots` на egress не влияют. `llm.exclude` задаёт глобы относительно workspace root с регистром по правилам платформы; `!` ничего не переоткрывает. Sensitive-паттерны применяются всегда. Внутри цепочки `.gitignore` действует обычная git-семантика с `!`-отрицаниями, но отрицание не ослабляет другой источник и никогда не снимает sensitive. `project.useGitignore=false` игнорируется хостом. При чтении `ENOENT` или `ENOTDIR` правил нет; прочие ошибки чтения, разбора или stat блокируют egress. Разобранные правила можно кэшировать с проверкой stat, mtime и размера на каждый запрос; allow-решения для `.git/info/exclude` не кэшируются без stat. На горячем пути проверяются только файлы элементов промпта, без сканов workspace.
- **Sensitive-паттерны** (высокоточные, case-insensitive после нормализации NFC/NFD): `.env`, `.env.*`, `*.pem`, `*.key`, `*.p12`, `*.pfx`, `*.crt`, `*.cer`, `*.jks`, `*.keystore`, `*.secret`, `*.secrets`, `*.ppk`, `*.gpg`, `*.pgp`, `id_rsa`, `id_rsa.*`, `id_dsa`, `id_ecdsa`, `id_ed25519`, `id_ed25519.*`, `*.token` (только расширение), `.netrc`, `.npmrc`, `.git-credentials`, `.htpasswd`, `auth.json`, `credentials`, `credentials.*`, `secrets`, `secrets.*`, каталоги `.ssh/`, `.gnupg/`, `.aws/`, `.kube/`, `.secrets/`, `secrets/`. Не блокируются `token*`, `credentials*`, `keys/`, `private/`, `certs/`; контрольные примеры — `tokenizer.p`, `credentials_helper.p`, `private_methods.p`, `keys.p`. Override нет; подсказка пользователю — переименовать файл или добавить `llm.exclude`; `!` не снимает sensitive.
- **Глобальные git-excludes в v1 не читаются.** Экран согласия и README сообщают: читаются только `.gitignore`, `.git/info/exclude`, project-правила и `llm.exclude`; риск снижается только явными правилами пользователя в `llm.exclude`.
- Ручные `docs`, `fix` и `inline_manual` для файла вне workspace, external, ignored или sensitive отказывают с сообщением; auto-inline для всех этих случаев молча пропускает.
- **Один общий модуль** path-identity, ignore и sensitive используется host и server без дублирующих парсеров, с parity-тестами; тесты покрывают NFD/NFC, регистр на macOS/Windows/Linux, `root` против `root-evil`, symlink в обе стороны (`.env` → обычный файл и обычный файл → `.env`), Windows 8.3, ADS и trailing dots.
- **Secret-scan.** Gateway сканирует каждый T3-элемент и склеенный отрендеренный промпт до усечения, включая system prompt и JSON-экранированные формы, чтобы секрет не проскочил между `prompt`, `suffix` и элементами. Паттерны: PEM private key (RSA/EC/OpenSSH/OpenPGP), AWS access key, GitHub/GitLab/Slack/Google tokens, ключи вида `sk-...` (DeepSeek/OpenAI-подобные), `Authorization: Bearer <token>`, JWT с длинной подписью, DSN и URL с паролем в userinfo. При совпадении возвращается статическое предупреждение без значения, запрос не отправляется, промпт не попадает в Last Prompt, лог или кэш. Runtime-исключений по префиксу `sk-test-...` нет: тестовые placeholder’ы не должны совпадать с паттернами, системные промпты не содержат строк, похожих на секреты. Ложные срабатывания описаны ниже, обхода блокировки нет.
- **Ложные срабатывания secret-scan.** Строки, похожие на секреты, в обычных комментариях и документации (примеры PEM-ключей, DSN, JWT, `sk-...` или `Authorization: Bearer ...`) блокируют запрос так же, как настоящие секреты. Обхода блокировки и runtime-исключений нет: пользователь удаляет или обезличивает пример; тестовые placeholder’ы должны быть непохожи на секреты.
- **Hover и Markdown.** Все `##`-доки в hover (существующие и сгенерированные — они неотличимы) рендерятся как plain text или fenced text с экранированием Markdown и HTML, с поведением `isTrusted=false`, без загрузки изображений, перехода по ссылкам и выполнения команд. Валидатор T3 дополнительно отклоняет в сгенерированных доках markdown-фенсы, ссылки, изображения, HTML, `command:`, `data:`, autolinks, bare `http(s)://`, bidi-, zero-width- и control-символы, не ломая Parser3-нотацию `[all|not_found]`, `[$.ok $.n]`, `aOptions.x(false)`, `{SQL}`, `[shape]`, `{code}`; `<hash>` и `<exception>` допустимы только как точный токен `<identifier>` или `<identifier.identifier>` без пробелов и атрибутов, а `<exception onmouseover=...>` запрещается.

### Логи, Last Prompt и документация

- Отдельный `Output`-канал `Parser3 APUS: LLM` создаётся лениво и не пишет в существующий `outputLog`/`getOutputText`. В канал попадают только метаданные: host/provider/origin (без path и query), операция или функция, класс ошибки или статус, длительность, счётчики токенов, факт retry и валидации; без кода, промптов, ключей, сырых тел и диагностик.
- `Show Last Prompt` показывает только payload запроса (`model`, messages/`prompt`/`suffix`, параметры), без HTTP-заголовков и ключа. Запись обновляется только после успешного secret-scan непосредственно перед отправкой HTTP-запроса, поэтому заблокированный промпт не сохраняется. Показ идёт в отдельной read-only virtual-схеме (не `untitled`, не редактируется и не сохраняется, не попадает в hot-exit backup, workspaceState, globalState, диск и sync), в виде plaintext, а не Markdown. Запись закрывается и очищается при отзыве, disable, deactivate, смене endpoint’а, провайдера, модели, ключа, trust или epoch. При отсутствии истории выводится статическое сообщение. Автокопирования нет.
- Уведомления — plain-text статические шаблоны без `error.message`, тела провайдера, ключей и путей.

### Матрица событий

| Событие | in-flight/timers | preview/ожидающие правки | кэш подсказок | Last Prompt | согласие | ключ |
| --- | --- | --- | --- | --- | --- | --- |
| `llm.enabled=false` | отменить; сбросить cooldown и 401-блок | инвалидировать | очистить | очистить | сохранить | сохранить |
| `Revoke LLM Consent` | отменить | инвалидировать | очистить | очистить | удалить все `endpoint` и `inlineAuto` | сохранить |
| `Revoke Auto Consent` или auto→manual/off | отменить inline | инвалидировать auto preview и pending | очистить | очистить | удалить `inlineAuto` | сохранить |
| `Revoke Local Discovery Consent` | отменить discovery | — | — | — | удалить `localDiscovery` | сохранить |
| provider/baseUrl/serviceBase change | отменить | инвалидировать | очистить | очистить | все `endpoint`/`inlineAuto` недействительны и удаляются | другой id, старый не отправлять |
| model change (тот же endpoint) | отменить | инвалидировать | очистить | очистить | сохранить | сохранить |
| key Set/Change/Remove | отменить; снять 401-блок | инвалидировать | очистить | очистить | сохранить | изменить или удалить явно |
| `llm.exclude` change | отменить | инвалидировать | очистить | очистить | сохранить | сохранить |
| `llm.language` change | отменить | инвалидировать | очистить | очистить | сохранить | сохранить |
| `workspace.isTrusted=false` или Restricted | отменить; сбросить cooldown | инвалидировать | очистить | очистить | запись сохранить, запросы блокировать | сохранить |
| Изменение `policyVersion`/`probeSetVersion` | отменить | инвалидировать | очистить | очистить | записи `endpoint`/`inlineAuto` при изменении `policyVersion` и `localDiscovery` при изменении `probeSetVersion` текущего `hostKey` удаляются | сохранить до Remove |
| workspace folders change | отменить | инвалидировать | очистить | очистить | сохранить | сохранить |
| deactivate | отменить | закрыть и инвалидировать | очистить | очистить | сохранить | не удалять |

### Остаточные риски

- JS-строки не затираются; `SecretStorage` — ОС keychain; uninstall и Remove оставляют или удаляют ключ по правилам ОС; гонки `globalState` и секретов между окнами; JS-исключения не содержат request init, но память процесса может содержать ключ. Проверка `document.version` перед `applyEdit` синхронна; гонка между чтением состояния и применением правки за пределами этого синхронного окна не закрывается.
- Host identity: стабильный API VS Code не предоставляет `remoteAuthority`, поэтому `hostKey` строится из `remoteName` и хэша hostname, пользователя и WSL distro. Переименование хоста или пересоздание контейнера меняет `hostKey` (нужны новое согласие и повторный ввод ключа); совпадение `remoteName`, hostname и пользователя у разных remote — остаточный риск коллизии; при исключении `os.hostname()`/`os.userInfo()` все такие remote получают детерминированный `'unknown'`, что повышает риск коллизии `hostKey`. Старые записи и ключи под прежним `hostKey` остаются в хранилищах до ручного удаления, если доступны.
- TLS и прокси: `NODE_EXTRA_CA_CERTS`, корпоративный MITM и прокси вне модели угроз; Node-транспорт не учитывает `http.proxy` VS Code. Глобальные git-excludes и `.gitignore`/`.git/info/exclude` выше корня workspace не читаются. TOCTOU между проверкой `realpath`/stat и чтением файла T3 не закрывается полностью и уменьшается повторной проверкой при отправке. Локальный HTTP-loopback Bearer виден локальным процессам.
- Парсер, диагностики и тесты не песочница. Риск prompt injection из кода и каталога снижается фильтром, валидацией и ручным применением, но не устраняется. В VS Code в режиме Accessibility нет события потери trust, поэтому gateway перечитывает `workspace.isTrusted` перед каждым вызовом и показом.
- `NODE_TLS_REJECT_UNAUTHORIZED`, заданный приложением или другим расширением, блокирует LLM-запросы, а не отключает проверку TLS.

### Обязательные тестовые векторы

- **URL и host:** `127.1`, decimal- и hex-формы IPv4, Unicode-точка в host (`api.deepseek.com。`), `%2e%2e`, обратный слэш, controls, `[::ffff:127.0.0.1]`, `[::ffff:7f00:1]`, `0.0.0.0`, `::`, zone-id, trailing dot, `http://localhost`, custom base `/openai/v1` с `/chat/completions` — ожидаемый результат каждого случая определён правилами канонизации и сборки URL.
- **TLS:** `NODE_TLS_REJECT_UNAUTHORIZED=0` блокирует запросы; HTTPS с валидным сертификатом работает; self-signed, истёкший сертификат и redirect 307/308 дают ошибку, тело и ключ не уходят.
- **Host identity:** local, remote, `remoteName` и `hostId` детерминированы и не зависят от `vscode.env.remoteAuthority`; смена hostname, пользователя или `WSL_DISTRO_NAME` меняет `hostKey`; UI показывает `hostLocation` без сырых hostname и пользователя; URI `vscode-remote:` отклоняется fail-closed.
- **Consent:** битая, частичная или чужая запись равна отказу; подменённая `inlineAuto` с чужими features или категориями отклоняется; endpoint-согласие без `inline_auto` вместе с `inlineAuto` не активирует auto; изменение `policyVersion` удаляет `endpoint`/`inlineAuto`, изменение `probeSetVersion` — `localDiscovery` текущего `hostKey`; возврат `A→B→A` требует нового согласия; `/models` до endpoint-согласия делает 0 запросов; probe не отправляет `Authorization` при сохранённом ключе; отсутствие обязательной категории или операции даёт отказ; auto не активируется при `inline.mode=auto` без записи; `Revoke Auto Consent` и `Revoke Local Discovery Consent` удаляют свои записи.
- **Egress (ожидаемый результат: запрещённый источник блокируется или отбрасывается, разрешённый проходит):** symlink наружу и в `.env`, symlink в обе стороны, `@USE` на ignored и sensitive, внешние roots, project/user catalog, `ENOENT` против ошибки чтения, отрицания в `.gitignore`, `useGitignore:false`, `include:**`, `root-evil`, Unicode-пути, `.git`-файл с gitdir вне workspace, `.gitignore` выше workspace; Content-Type HTML или не-JSON отклоняется; метаданные не содержат абсолютных путей; `catalogUser` отброшен; project catalog отдаёт provenance фактического слоя; другой `untitled` отклоняется; multi-root.
- **Секреты, логи и Last Prompt:** PEM, DSN, JWT, AWS, GitHub, GitLab, Google, `sk-...`, `Bearer`, секрет между элементами, до усечения и в JSON-экранировании блокируются без значения; Slack-токены также блокируются; placeholder’ы в тестах не совпадают с паттернами; заблокированный промпт не попадает в Last Prompt; Last Prompt доступен только для чтения, использует virtual-схему и закрывается или очищается по событиям матрицы; ключ не попадает в логи, ошибки и `globalState`; ответ 401 с ключом в теле не утекает; ответ больше 1 MiB обрывается потоково; `tool_calls` и `reasoning_content` отклоняются; `finish_reason` incomplete не применяется.
- **Hover:** `![](https://…)`, `<img>`, `[x](command:…)`, `data:`, raw URL и существующие доки с такими конструкциями не исполняются и не загружаются; hover показывает доки как plain или fenced text.
- **Гонки:** отзыв между отправкой запроса и любым из последующих шагов: preview, apply, запись кэша, выдача; disable, потеря trust, смена ключа, модели или endpoint’а; изменение `document.version` перед apply.
- **Отзыв, disable и deactivate:** ожидающие retry, валидации и preview инвалидируются; cooldown и 401-блок сбрасываются по правилам матрицы.

## Последствия

- Все подзадачи LLM-помощника реализуют эту политику через общий пакет `packages/llm-contract` и не дублируют перечисления, лимиты и allowlist’ы.
- Тексты согласий, статусов, ошибок и Last Prompt строятся по этим границам; пользовательская документация ссылается на экран согласия как на источник полного списка отправляемых данных.
- Изменение состава операций, функций, категорий, probe set или правил требует увеличения `policyVersion` для операций, функций, категорий и правил или `probeSetVersion` для probe set и пересмотра тестовых векторов.
