# DeepSeek и локальный Qwen: API, FIM и форматы промптов — исследование (#526)

**Дата среза:** 2026-12-25
**Ветка:** `research/llm-fim-providers` (от `origin/apus-dev`, `5bc344a62`)
**Тикет:** [#526](https://github.com/unhandled-exception/parser3-apus/issues/526)
**Карта:** [#524](https://github.com/unhandled-exception/parser3-apus/issues/524)
**Вопрос:** какие API, параметры, FIM-соглашения и ограничения дают DeepSeek и локальные Qwen через Ollama, LM Studio и llama.cpp для (а) inline fill-in-the-middle и (б) chat-генерации `##`-документации Parser3.

**Методика.** Прочитаны только первичные источники: официальная документация DeepSeek API, README и `tokenizer_config.json`/`config.json` моделей Qwen на Hugging Face, README и исходники `llama.cpp`, документация и исходники Ollama, документация LM Studio. Все URL, версии и коммиты перечислены в разделе «Источники и снимки», дата обращения — 2026-12-25. Живые вызовы DeepSeek API и запуск локальных моделей не выполнялись; всё, что не подтверждено источником или не проверено запуском, помечено как **непроверено**.

## Краткий вывод

- **DeepSeek FIM работает, но остаётся Beta:** `base_url=https://api.deepseek.com/beta`, `POST /completions` с `prompt` и `suffix`; модели `deepseek-flash` и `deepseek-v4-pro`; только non-thinking режим; в guide заявлен лимит **4K токенов** на FIM-ответ [DS-FIM-GUIDE][DS-FIM-API][DS-PRICING].
- **DeepSeek chat для документации:** `POST /chat/completions` на `https://api.deepseek.com`; thinking по умолчанию включён, поэтому для генерации `##`-комментариев его стоит явно отключать (`thinking: {"type":"disabled"}` или `reasoning_effort: "none"`) [DS-API][DS-THINKING].
- **Qwen2.5-Coder и Qwen3-Coder используют один набор FIM-токенов:** `<|fim_prefix|>` 151659, `<|fim_suffix|>` 151661, `<|fim_middle|>` 151660, плюс `<|fim_pad|>` 151662, `<|repo_name|>` 151663, `<|file_sep|>` 151664; EOS — `<|im_end|>` 151645, PAD/EOT — `<|endoftext|>` 151643 [Q25-TOK][Q3-TOK][Q3N-TOK].
- **Официальный промпт FIM:** `<|fim_prefix|>{prefix}<|fim_suffix|>{suffix}<|fim_middle|>`; Qwen2.5-Coder показывает raw-completion на base-модели и repo/file-контекст через `<|repo_name|>` и `<|file_sep|>`, Qwen3-Coder показывает тот же FIM-промпт, обёрнутый в ChatML-сообщения [Q25-README][Q3-README].
- **Официальный набор стоп-токенов Qwen FIM (IDs):** `[151659, 151661, 151662, 151663, 151664, 151643, 151645]`, то есть `<|fim_prefix|>`, `<|fim_suffix|>`, `<|fim_pad|>`, `<|repo_name|>`, `<|file_sep|>`, `<|endoftext|>`, `<|im_end|>`; `<|fim_middle|>` в стоп-набор не входит [Q25-README][Q3-README].
- **Ollama** — самый удобный локальный runtime для FIM: `/api/generate` умеет `raw` и `suffix`, `/v1/completions` поддерживает `suffix`; официальный шаблон `qwen2.5-coder:7b` содержит ветку `<|fim_prefix|>{{ .Prompt }}<|fim_suffix|>{{ .Suffix }}<|fim_middle|>`. Но у `qwen3-coder:30b` нет Go-шаблона (только renderer), поэтому `suffix` там, по чтению исходников v0.40.26, не подставится — нужен raw-промпт или chat [OL-SRC-ROUTES][OL-Q25-MANIFEST][OL-Q3-MANIFEST].
- **llama.cpp** предоставляет `/infill` с автоформатированием FIM по токенам модели (включая repo/file-разделители Qwen) и публичный `/health`, но его OpenAI-совместимый `/v1/completions` **отвергает `suffix`** ошибкой `Unsupported param: suffix` — в едином клиенте нельзя слепо отправлять `suffix` во все runtime [LL-COMMON][LL-CONTEXT][LL-README].
- **LM Studio** отдаёт `/v1/chat/completions` и legacy `/v1/completions` (шаблон не применяется, предпочтительны base-модели). Поддержка `suffix`, `echo`, стриминга и специальных FIM-токенов в `/v1/completions` в документации не описана — это **непроверено** и требует локальной проверки [LM-COMPL][LM-CHAT].
- **Для расширения нужны два FIM-адаптера:** (1) suffix-API для DeepSeek Beta и для Ollama-моделей с FIM-шаблоном; (2) явный FIM-промпт по токенам Qwen для raw-completion (Ollama `raw:true`, LM Studio `/v1/completions`, llama.cpp `/v1/completions` без `suffix` или `/infill`). Chat-fallback обязателен для генерации `##`-документации, а также для DeepSeek без Beta-URL, LM Studio и chat-only сценариев.

## 1. DeepSeek

### 1.1 Базовые URL, авторизация и модели

| Назначение | URL / параметр | Источник |
|---|---|---|
| OpenAI-совместимый base URL | `https://api.deepseek.com` | [DS-QUICKSTART] |
| FIM Beta base URL | `https://api.deepseek.com/beta` | [DS-FIM-GUIDE][DS-FIM-API] |
| Chat completions | `POST https://api.deepseek.com/chat/completions` | [DS-QUICKSTART][DS-API] |
| FIM completions | `POST https://api.deepseek.com/beta/completions` | [DS-FIM-API] |
| Список моделей | `GET https://api.deepseek.com/models` | [DS-MODELS] |
| Авторизация | `Authorization: Bearer ${DEEPSEEK_API_KEY}` | [DS-QUICKSTART] |

Актуальные модели на 2026-12-25 [DS-QUICKSTART][DS-PRICING]:

| Модель | Версия | Контекст | Макс. вывод (chat) | FIM |
|---|---|---|---|---|
| `deepseek-flash` | DeepSeek-V4.1-Flash-1214 | 1M | 384K | Beta, только non-thinking |
| `deepseek-v4-pro` | DeepSeek-V4-Pro-0813 | 1M | 384K | Beta, только non-thinking |

Старые имена `deepseek-v4-flash` и `deepseek-v4-flash-vision-exp` ещё принимаются, но обслуживаются моделью DeepSeek-V4.1-Flash-1214 и тарифицируются по цене Flash [DS-QUICKSTART][DS-PRICING]. `GET /models` возвращает метаданные моделей: `context_window`, `max_output_tokens`, `input_modalities`, `output_modalities`, уровни `reasoning_effort` и `api_capabilities` [DS-MODELS].

### 1.2 FIM Completion API (Beta)

FIM доступен через `POST /completions` при заданном `base_url="https://api.deepseek.com/beta"`; это отдельный Beta-эндпоинт, не `/chat/completions` [DS-FIM-GUIDE][DS-FIM-API]. В guide прямо указано два ограничения: максимальное число токенов FIM-ответа — **4K**, и для включения Beta нужно задать beta-URL [DS-FIM-GUIDE]. В API reference у `max_tokens` указано только `>= 0` без верхней границы [DS-FIM-API]; расхождение трактуем консервативно: практический лимит — 4K из guide.

Параметры запроса [DS-FIM-API]:

| Параметр | Тип / значения | Примечание |
|---|---|---|
| `model` | `deepseek-flash`, `deepseek-v4-pro` | обязателен |
| `prompt` | string | обязателен |
| `suffix` | string, nullable | текст после точки вставки; по умолчанию `null` |
| `max_tokens` | integer `>= 0`, nullable | в guide лимит FIM 4K |
| `stop` | string или string[] | до 16 непустых последовательностей, каждая до 512 байт UTF-8; стоп-последовательность не попадает в текст |
| `stream` | boolean, default `false` | SSE, data-only, терминатор `data: [DONE]` |
| `stream_options.include_usage` | boolean | требует `stream: true`; `usage` едет в последнем чанке перед `[DONE]`, отдельного usage-only чанка нет |
| `temperature` | number 0..2, default `1` | |
| `top_p` | number > 0..1, default `1` | |
| `echo` | boolean, default `false` | **нельзя** сочетать с `suffix` или `logprobs` |
| `logprobs` | integer 0..20, nullable | максимум 20 |
| `frequency_penalty`, `presence_penalty` | deprecated | больше не поддерживаются и игнорируются |

Ответ имеет `object: "text_completion"`, `choices[].text`, `finish_reason` (`stop`, `length`, `content_filter`, `insufficient_system_resource`, `aborted`) и `usage` с `prompt_tokens`, `completion_tokens`, `total_tokens` и детализацией cache hit/miss; в схеме также предусмотрен `completion_tokens_details` (`reasoning_tokens`, `safety_tokens`) [DS-FIM-API]. Включение FIM в таблице возможностей для обеих моделей помечено «Non-thinking mode only» [DS-PRICING].

Лимиты и поведение соединения [DS-RATE]:

- ограничение по **конкуренции на аккаунт**: 2500 одновременных запросов для `deepseek-flash`, 500 для `deepseek-v4-pro`; при превышении — HTTP 429; лимитов «запросов в минуту» в документе не заявлено;
- при ожидании inference сервер может слать пустые строки (non-streaming) или SSE-комментарии `: keep-alive` (streaming) — парсер обязан их игнорировать;
- если inference не начался за 10 минут, сервер закрывает соединение.

Биллинг: отдельной цены для FIM в документации нет; страница Models & Pricing тарифицирует использование моделей по токенам входа/выхода [DS-PRICING]. Снимок цен за 1M токенов на 2026-12-25 [DS-PRICING]:

| | `deepseek-flash` off-peak / peak | `deepseek-v4-pro` off-peak / peak |
|---|---|---|
| Вход, cache hit | $0.003 / $0.006 | $0.022 / $0.044 |
| Вход, cache miss | $0.15 / $0.30 | $0.66 / $1.32 |
| Выход | $0.60 / $1.20 | $1.98 / $3.96 |

Peak-часы — 01:00–04:00 и 06:00–10:00 UTC по будням, кроме китайских праздников; остальное время — off-peak [DS-PRICING]. FIM-запросы в Beta-URL, судя по общей модели тарификации, идут по токенам выбранной модели; отдельной строки FIM в прайсе нет [DS-PRICING].

### 1.3 Chat Completions для генерации `##`-документации

Эндпоинт `POST /chat/completions` принимает OpenAI-совместимый `messages` (system/user/assistant/tool) [DS-API]. Важные для нас поля и поведение:

- **thinking** по умолчанию включён; отключается через `thinking: {"type":"disabled"}` или `reasoning_effort: "none"`. В OpenAI SDK объект `thinking` передаётся через `extra_body`, в сыром HTTP — обычным полем JSON [DS-API][DS-THINKING].
- `max_tokens`: 1..384K (393216); по умолчанию 8K в non-thinking, 64K в thinking (128K при `reasoning_effort=max`) [DS-API].
- `temperature` 0..2 (default 1), в thinking-режиме не действует; для `deepseek-flash` в non-thinking `top_p` фиксирован в 1.0 и переданное значение игнорируется [DS-API][DS-THINKING].
- `stop` — те же до 16 строк до 512 байт; `stream` — SSE с `data: [DONE]`; `stream_options.include_usage`; `response_format` — `text` или `json_object` (для JSON нужно также попросить JSON в сообщении) [DS-API].
- В ответе non-thinking текст лежит в `choices[0].message.content`; в thinking-режиме рассуждение — отдельно в `reasoning_content` [DS-API][DS-THINKING].

Минимальный запрос для генерации `##`-комментария к фрагменту Parser3 (сырой HTTP; значения `max_tokens`/`temperature` — наши, не из документации):

```http
POST https://api.deepseek.com/chat/completions
Authorization: Bearer $DEEPSEEK_API_KEY
Content-Type: application/json

{
  "model": "deepseek-flash",
  "messages": [
    {
      "role": "system",
      "content": "Ты пишешь краткие комментарии ## для Parser3. Верни только строки комментария, без Markdown-обёртки."
    },
    {
      "role": "user",
      "content": "@CLASS\nDocDemo\n\n@method hello[text]\n\n$result[hello]"
    }
  ],
  "thinking": {"type": "disabled"},
  "temperature": 0.2,
  "max_tokens": 256,
  "stream": false
}
```

Ответ содержит `choices[0].message.content` [DS-API]. Для потокового варианта — `stream: true` и разбор SSE `data:` до `[DONE]`.

## 2. Qwen: модели, FIM-токены и chat-шаблон

### 2.1 Какие модели и какой контекст

| Семейство | Модели | Контекст | FIM | Источник |
|---|---|---|---|---|
| Qwen2.5-Coder | base и instruct, 0.5/1.5/3/7/14/32B | 0.5–3B: 32K; 7/14/32B: 128K по README; в `config.json` по умолчанию 32 768, 128K через YaRN `factor: 4.0` | Документирован в README для FIM; пример — base Qwen2.5-Coder-32B | [Q25-README][Q25-CONFIG][Q25-CARD] |
| Qwen3-Coder | 30B-A3B-Instruct, 480B-A35B-Instruct, Next (и FP8) | 256K нативно (`max_position_embeddings: 262144`); расширяемо до 1M через YaRN; tokenizer `model_max_length: 1048576` | «FIM поддерживается в каждой версии Qwen3-Coder» | [Q3-README][Q3-CONFIG][Q3N-CONFIG][Q3-TOK][Q3N-TOK] |
| Qwen3-Coder-30B card | — | 262 144 нативно; при OOM рекомендуется снизить до 32 768 | — | [Q3-CARD] |

Qwen2.5-Coder: официальный README перечисляет 92 языка, Qwen3-Coder — 358; **Parser3 в этих списках отсутствует** (по снимкам на 2026-12-25) [Q25-README][Q3-README]. Это не запрет, но отдельного обучения/примеров под Parser3 в первичных источниках нет.

Про производительность: в документации есть рекомендации по памяти/контексту (Qwen2.5: статический YaRN может ухудшать короткие тексты [Q25-CARD]; Ollama: больше контекста — больше памяти [OL-CTX]), но **чисел задержки FIM или сравнения FIM vs chat в первичных документах нет**. Локальную задержку нужно мерить на целевом железе; здесь она не измерялась.

### 2.2 FIM-токены и идентификаторы

Токены и ID одинаковы в `tokenizer_config.json` Qwen2.5-Coder-7B-Instruct, Qwen3-Coder-30B-A3B-Instruct и Qwen3-Coder-Next [Q25-TOK][Q3-TOK][Q3N-TOK]:

| Токен | ID | Назначение |
|---|---|---|
| `<\|fim_prefix\|>` | 151659 | начало prefix-части |
| `<\|fim_middle\|>` | 151660 | начало генерации (middle) |
| `<\|fim_suffix\|>` | 151661 | начало suffix-части |
| `<\|fim_pad\|>` | 151662 | FIM pad |
| `<\|repo_name\|>` | 151663 | имя репозитория (repo-level) |
| `<\|file_sep\|>` | 151664 | разделитель файлов (repo-level) |
| `<\|endoftext\|>` | 151643 | EOT / pad |
| `<\|im_start\|>` | 151644 | ChatML |
| `<\|im_end\|>` | 151645 | ChatML / EOS |

Каноническая запись токенов — **с вертикальными чертами** (`<|fim_prefix|>`); в прозе старого README Qwen2.5-Coder встречается запись без них, но в примерах кода и `tokenizer_config.json` — именно с `|` [Q25-README][Q25-TOK].

### 2.3 Формат промпта Qwen2.5-Coder

Официальный FIM-промпт [Q25-README]:

```text
<|fim_prefix|>{prefix}<|fim_suffix|>{suffix}<|fim_middle|>
```

README рекомендует формат из статьи «Efficient Training of Language Models to Fill in the Middle» и показывает пример на **base**-модели `Qwen/Qwen2.5-Coder-32B`: токенайзер применяется к готовой строке напрямую, без chat-шаблона; генерация `do_sample=False`, `max_new_tokens=512`, `eos_token_ids=[151659, 151661, 151662, 151663, 151664, 151643, 151645]` [Q25-README]. Там же для base-моделей говорится, что они предназначены для completion/FIM, а instruct — для чата; chat-пример использует ChatML и `apply_chat_template(add_generation_prompt=True)` [Q25-README][Q25-CARD].

Repo-level контекст Qwen2.5-Coder [Q25-README]:

```text
<|repo_name|>{repo_name}
<|file_sep|>{file_path1}
{file_content1}
<|file_sep|>{file_path2}
{file_content2}
```

В официальном примере несколько файлов идут подряд через `<|file_sep|>{path}\n{content}`, а в конце — ещё один `<|file_sep|>{текущий_файл}` с началом файла, в котором нужно продолжить код; генерация `max_new_tokens=1024`, `do_sample=False` [Q25-README]. Токены `<|repo_name|>`/`<|file_sep|>` присутствуют и в instruct-токенайзере Qwen2.5-Coder [Q25-TOK].

### 2.4 Формат промпта Qwen3-Coder

README Qwen3-Coder заявляет поддержку FIM во всех версиях Qwen3-Coder (пример — `Qwen/Qwen3-Coder-Next`) и задаёт ту же структуру [Q3-README]:

```python
prompt = '<|fim_prefix|>' + prefix_code + '<|fim_suffix|>' + suffix_code + '<|fim_middle|>'
```

Нюанс: в примере Qwen3-Coder этот `input_text` кладётся в `messages` вместе с системным сообщением `"You are a code completion assistant."` как user-content, после чего применяется `tokenizer.apply_chat_template(..., tokenize=False, add_generation_prompt=True)`; генерация `max_new_tokens=512`, `do_sample=False`, `eos_token_ids=[151659, 151661, 151662, 151663, 151664, 151643, 151645]` [Q3-README]. В отличие от Qwen2.5-Coder, где FIM-пример — raw-completion без chat-шаблона, официальный пример Qwen3-Coder — **chat-wrapped FIM**. Будет ли Qwen3-Coder работать так же хорошо с raw-FIM без ChatML, из документации не следует — это **непроверено** и подлежит локальному тесту.

Токены `<|repo_name|>` и `<|file_sep|>` в токенайзере Qwen3-Coder сохранены (151663/151664) [Q3-TOK][Q3N-TOK], но README Qwen3-Coder repo-level формат не описывает; распространяется ли он на Qwen3-Coder так же, как на Qwen2.5-Coder, — **непроверено**.

### 2.5 Стоп-токены и параметры

Официальный список стоп-ID для FIM в обоих README: `[151659, 151661, 151662, 151663, 151664, 151643, 151645]` [Q25-README][Q3-README]. В строковом виде для OpenAI-совместимых `stop` это:

```text
<|fim_prefix|>, <|fim_suffix|>, <|fim_pad|>, <|repo_name|>, <|file_sep|>, <|endoftext|>, <|im_end|>
```

`<|fim_middle|>` (151660) в официальный стоп-набор не входит [Q25-README][Q3-README]. Для FIM официальные примеры используют greedy (`do_sample=False`) и `max_new_tokens=512` (repo-пример — 1024) [Q25-README][Q3-README]. Для чата Qwen3-Coder-30B карточка рекомендует `temperature=0.7`, `top_p=0.8`, `top_k=20`, `repetition_penalty=1.05` и запас вывода до 65 536 токенов [Q3-CARD]; в vLLM-примере Qwen2.5-Coder — `temperature=0.7`, `top_p=0.8`, `repetition_penalty=1.05`, `max_tokens=1024` [Q25-README]. `top_k` и `repetition_penalty` — расширения вне стандартного OpenAI API; их поддержка зависит от runtime (см. раздел 3).

### 2.6 Chat-шаблон для `##`-документации

Оба семейства используют ChatML: `<|im_start|>role\n...<|im_end|>\n`, генерация начинается с `<|im_start|>assistant\n` [Q25-README][Q3-README][Q25-TOK][Q3-TOK]. В `tokenizer_config.json` Qwen2.5-Coder при отсутствии system-сообщения подставляет `"You are Qwen, created by Alibaba Cloud. You are a helpful assistant."`; у Qwen3-Coder системное сообщение добавляется, только если оно задано первым (или есть tools) [Q25-TOK][Q3-TOK]. Qwen3-Coder — instruct-модель, поддерживает только non-thinking режим и не генерирует `<think>` [Q3-README][Q3-CARD]. Для генерации `##`-документации нужен instruct-чекпоинт (Qwen2.5-Coder-*-Instruct или Qwen3-Coder-*-Instruct) через `/v1/chat/completions`; локальный runtime сам применит chat-шаблон [LM-CHAT][OL-OAI][LL-README].

## 3. Локальные runtime: Ollama, LM Studio, llama.cpp

### 3.1 Ollama

Снимок: документация 2026-12-25, последний релиз на дату — `v0.40.26` (2026-12-24) [OL-REL].

**URL и API.** Локальный сервер по умолчанию — `http://localhost:11434`, нативный API — `/api/*`, OpenAI-совместимый — `http://localhost:11434/v1` [OL-INTRO]. Нативные эндпоинты: `/api/generate`, `/api/chat`, `/api/tags`, `/api/ps`, `/api/version`, `/api/show` [OL-TAGS][OL-PS][OL-VER][OL-GEN]. Локальная авторизация не требуется; OpenAI-клиенту нужен любой непустой `api_key` (например, `ollama`), он игнорируется; для облака `ollama.com` — `Authorization: Bearer $OLLAMA_API_KEY` [OL-AUTH][OL-OAI].

**FIM и raw completion.**

- `/api/generate` принимает `prompt`, `suffix` («текст после пользовательского prompt и до ответа модели» для FIM-моделей), `raw` (отключить шаблонизацию), `stream`, `options` (`num_ctx`, `num_predict`, `stop`, `temperature`, `top_p`, `top_k`, `min_p`, `seed`), `keep_alive`, `think` [OL-GEN].
- В исходниках v0.40.26: `raw: true` отключает шаблонизацию и несовместим с `template`/`system`/`context`; при непустом `suffix` запрос идёт в шаблон с переменными `.Prompt` и `.Suffix`; без `suffix` — в chat-ветку шаблона [OL-SRC-ROUTES]. Шаблон по умолчанию — `{{ .Prompt }}` [OL-SRC-TEMPLATE].
- Официальный манифест `qwen2.5-coder:7b` содержит template-слой с явной FIM-веткой [OL-Q25-MANIFEST]:

```gotemplate
{{- if .Suffix }}<|fim_prefix|>{{ .Prompt }}<|fim_suffix|>{{ .Suffix }}<|fim_middle|>
{{- else if .Messages }}...
```

  Поэтому для `qwen2.5-coder:*` в Ollama `suffix` (и через `/api/generate`, и через `/v1/completions`, который маппит `suffix` в `GenerateRequest.Suffix` [OL-SRC-OPENAI]) реально вставляет FIM-токены.
- У `qwen3-coder:30b` (manifest `latest`/`30b`) слоя `template` нет; в config указаны `"renderer": "qwen3-coder"`, `"parser": "qwen3-coder"` [OL-Q3-MANIFEST]. При `suffix != ""` сервер берёт `m.Template`, а это `template.DefaultTemplate` (`{{ .Prompt }}`), потому что Go-шаблон не задан [OL-SRC-ROUTES][OL-SRC-TEMPLATE]. **Вывод по исходникам:** `suffix` для `qwen3-coder:30b` в Ollama v0.40.26, скорее всего, будет потерян; это не проверялось запуском. Надёжный путь для Qwen3-Coder — `raw: true` с готовым `<|fim_prefix|>...` prompt или chat с официальной ChatML-обёрткой.
- `/v1/completions` в OpenAI compatibility принимает `model`, `prompt` (только строка), `suffix`, `max_tokens`, `stop`, `stream`, `stream_options.include_usage`, `seed`, `temperature`, `top_p`, `frequency_penalty`, `presence_penalty`; **`echo` не поддерживается** и не перечислен [OL-OAI][OL-COMPL]. В OpenAPI-схеме эндпоинта также объявлен `logprobs` («where supported»), но в таблице возможностей `/v1/completions` логирование вероятностей помечено неподдерживаемым [OL-OAI][OL-COMPL]. Без `suffix` этот эндпоинт для шаблонных моделей проходит через template/chat-ветку, а не является «сырым» completion [OL-SRC-ROUTES].
- `/v1/chat/completions` поддерживает `stream`, `stream_options.include_usage`, `stop`, `temperature`, `top_p`, `max_tokens`, `max_completion_tokens`, `response_format`, `tools`, `reasoning_effort`; не поддерживает `logprobs`, `tool_choice`, `logit_bias`, `user`, `n` [OL-OAI].

**Модели, здоровье, контекст, стриминг, таймауты.**

- `GET /api/tags` — установленные модели и их детали; `GET /api/ps` — загруженные в память модели с `context_length`, `size_vram`, `expires_at`; `GET /api/version` — версия сервера; `GET /v1/models` — OpenAI-совместимый список [OL-TAGS][OL-PS][OL-VER][OL-OAI]. Отдельного документированного `/health` нет; для health-check подходят `/api/version` или `/api/tags`/`/v1/models`.
- Контекст по умолчанию зависит от VRAM: <24 GiB — 4k, 24–48 GiB — 32k, ≥48 GiB — 256k; задаётся `OLLAMA_CONTEXT_LENGTH`, `PARAMETER num_ctx` в Modelfile или `options.num_ctx` в нативном API [OL-CTX][OL-GEN]. В OpenAI-совместимом API поля размера контекста нет: документация советует менять `num_ctx` через Modelfile и отдельное имя модели [OL-OAI].
- Стриминг: нативные `/api/*` по умолчанию отдают NDJSON (`application/x-ndjson`, `stream: true` по умолчанию у `/api/generate`), `stream: false` — один JSON; OpenAI-совместимые `/v1/*` при `stream: true` отдают SSE `data:` с терминатором `data: [DONE]` [OL-STREAM][OL-COMPL]. Это два разных формата потоков, их нельзя смешивать в одном парсере.
- Явного HTTP-таймаута запроса в документации нет; `keep_alive` управляет временем удержания модели в памяти, а `stream: false` на медленном локальном ответе требует собственного увеличенного клиентского таймаута (**непроверено**). Лимит контекста и память — единственные документированные ограничения задержки [OL-CTX].

### 3.2 LM Studio

Снимок: документация 2026-12-25; API changelog упоминает 0.4.1, v1 REST API появился в 0.4.0, REST v0 — в 0.3.6 [LM-REST][LM-REST-V0][LM-CHANGELOG].

**URL и API.** Локальный сервер по умолчанию — `http://localhost:1234`; OpenAI-совместимый base URL — `http://localhost:1234/v1`; нативный REST — `/api/v1/*` (0.4.0+) и legacy `/api/v0/*` (0.3.6+) [LM-OAI][LM-REST][LM-REST-V0]. Поддерживаются `/v1/models`, `/v1/chat/completions`, `/v1/completions`, `/v1/responses`, `/v1/embeddings`, `/v1/decisions` [LM-OAI]. Авторизация по умолчанию не требуется; начиная с 0.4.0 можно включить API Tokens в Server Settings, тогда все запросы требуют `Authorization: Bearer $LM_API_TOKEN`; в примерах без токена используется фиктивный `api_key="lm-studio"` [LM-AUTH][LM-CHAT].

**Chat, completions и FIM.**

- `/v1/chat/completions` автоматически применяет chat-шаблон для chat-моделей; документированные параметры: `model`, `top_p`, `top_k`, `messages`, `temperature`, `max_tokens`, `stream`, `stop`, `presence_penalty`, `frequency_penalty`, `logit_bias`, `repeat_penalty`, `seed`; стриминг заявлен в сравнении REST API [LM-CHAT][LM-REST].
- `/v1/completions` — legacy OpenAI-эндпоинт: шаблон промпта **не применяется**, предпочтительны base-модели; при использовании chat-моделей возможны неожиданные токены [LM-COMPL]. Список параметров на странице не приведён (отсылка к OpenAI docs); **поддержка `suffix`, `echo`, `stream` и корректная токенизация `<|fim_*|>` в `/v1/completions` не документирована и не проверена** — это главный блокер для нативного FIM в LM Studio. Практический обходной путь — передать готовый FIM-промпт в `prompt` и проверить токенизацию локально; при неудаче — chat-fallback с ChatML.
- Legacy `/api/v0/completions` принимает `model`, `prompt`, `temperature`, `max_tokens`, `stream`, `stop`; `suffix` в примере и описании отсутствует [LM-REST-V0]. Нативный `/api/v1/chat` — stateful-чат с MCP, не FIM [LM-REST].

**Модели, здоровье, контекст, TTL.**

- `GET /v1/models` возвращает видимые серверу модели (при включённом JIT могут быть все скачанные) [LM-MODELS].
- `GET /api/v1/models` (0.4+) возвращает богатые метаданные: `loaded_instances`, `config.context_length`, `max_context_length`, `capabilities`, `quantization`, `format`; `GET /api/v0/models` (legacy) — `state` (`not-loaded`/loaded), `max_context_length`, `quantization` [LM-REST-LIST][LM-REST-V0].
- Отдельного документированного `/health` нет; health/model-check — `GET /v1/models` или `GET /api/v1/models`.
- JIT-загрузка включена по умолчанию; **Idle TTL** по умолчанию 60 минут, сбрасывается запросами; TTL можно задать полем `ttl` (секунды) в запросе к OpenAI compat/REST API; Auto-Evict по умолчанию выгружает предыдущую JIT-модель перед загрузкой новой (не более одной JIT-модели) [LM-TTL]. Значит, первый запрос к незагруженной модели может включать загрузку и быть медленным.
- Контекст задаётся у загруженного инстанса; в сравнении REST API указано, что `/api/v1/chat` умеет задавать context length в запросе, а `/v1/chat/completions` и `/v1/responses` — нет [LM-REST]. В `/api/v1/models` видно `config.context_length` и `max_context_length` [LM-REST-LIST].
- Документированного HTTP-таймаута запроса нет; есть Idle TTL и загрузка модели. Стриминг `/v1/chat/completions` — SSE [LM-REST][LM-CHAT]; стриминг `/v1/completions` в документации не описан (**непроверено**).

### 3.3 llama.cpp (llama-server)

Снимок: `tools/server/README.md` в `master` на 2026-12-25, HEAD `5090ef2882aa8c665218b633b840ef48afd186c0`; исходники `server-common.cpp`, `server-context.cpp`, `llama-vocab.cpp` из того же снимка [LL-README][LL-COMMON][LL-CONTEXT][LL-VOCAB].

**URL и API.** По умолчанию `--host 127.0.0.1`, `--port 9931` (в README master; в старых сборках встречался другой порт — проверяйте фактический запуск/`--port`) [LL-README]. OpenAI-совместимый base URL — `http://127.0.0.1:9931/v1`; есть `/v1/chat/completions`, `/v1/completions`, `/v1/models`, `/v1/embeddings`, `/v1/responses`, а также нативные `/completion`, `/infill`, `/tokenize`, `/detokenize`, `/apply-template`, `/props`, `/slots`, `/metrics` [LL-README].

**FIM и совместимость OpenAI completions.**

- `/v1/completions` реализует OpenAI-совместимый completions, но в `oaicompat_completion_params_parse` **явно отвергает `best_of` и `suffix`** исключением `Unsupported param: suffix` (HTTP 400), а `echo: true` — `Only no echo is supported` [LL-COMMON]. Следовательно, единый клиент не должен отправлять `suffix` в llama.cpp; для FIM здесь нужен либо готовый FIM-промпт, либо нативный `/infill`.
- Промпт в `/completion` и `/v1/completions` токенизируется с `add_special=true, parse_special=true` [LL-CONTEXT], то есть строки `<|fim_prefix|>`/`<|fim_suffix|>`/`<|fim_middle|>` в `prompt` разбираются как специальные токены. `prompt` в нативном `/completion` может быть строкой, массивом token-id или смешанным массивом [LL-README].
- Нативный `POST /infill` — FIM-эндпоинт: обязательны `input_prefix` и `input_suffix`, опциональны `input_extra` (`[{"filename": string, "text": string}]`) и `prompt` (добавляется после FIM_MID); принимает опции `/completion` [LL-README]. Он проверяет наличие FIM-токенов в словаре модели и возвращает `not_supported`, если их нет [LL-CONTEXT].
- `llama-vocab.cpp` распознаёт как FIM-токены `<|fim_prefix|>`, `<|fim_suffix|>`, `<|fim_middle|>`, `<|fim_pad|>`; как FIM_REP — `<|repo_name|>` (и `<|fim_repo|>`), как FIM_SEP — `<|file_sep|>` [LL-VOCAB]. Если FIM_REP и FIM_SEP найдены, `/infill` строит repo-шаблон:

```text
<FIM_REP>myproject
<FIM_SEP>{filename}
{text}
...
<FIM_SEP>filename
<FIM_PRE>{input_prefix}<FIM_SUF>{input_suffix}<FIM_MID>{prompt}
```

  В текущем `format_prompt_infill` имя проекта `myproject` и текущее имя файла `filename` захардкожены с пометками `TODO`; `input_extra` даёт имена файлов и тексты пользовательских чанков; context обрезается под `n_batch`/`n_ctx` с соотношением prefix:suffix примерно 3:1 [LL-COMMON].
- В `/completion` полезны для FIM: `n_predict` (default `-1` = бесконечно), `stop` (массив строк), `t_max_predict_ms` («time limit ... Useful for FIM applications»), `n_indent`, `cache_prompt` (default `true`), `seed`, `temperature`, `top_k`, `top_p`, `repeat_penalty` (default 1.1), `ignore_eos` [LL-README]. `--spm-infill` меняет порядок Suffix/Prefix/Middle для моделей, которым это нужно (по умолчанию Prefix/Suffix/Middle) [LL-README].
- OpenAI-совместимый `/v1/chat/completions` применяет chat-шаблон модели (по умолчанию ChatML, если шаблон не задан) и поддерживает streaming [LL-README].

**Модели, здоровье, авторизация, стриминг, таймауты, контекст.**

- `GET /health` (и `/v1/health`) — публичный, без API-ключа: 200 `{"status":"ok"}`, если модель загружена, 503 `{"error":{"code":503,"message":"Loading model","type":"unavailable_error"}}` во время загрузки [LL-README].
- `GET /v1/models` в одиночном сервере возвращает один элемент с `architecture`, `meta` (`n_ctx_train`, `n_vocab`, ...); в router-режиме `GET /models` возвращает список с `status`, `context_length`, `architecture`; `GET /v1/models` роутера проксирует метаданные загруженной модели [LL-README].
- Авторизация по умолчанию отсутствует; можно включить `--api-key` (или `LLAMA_API_KEY`) / `--api-key-file`; ошибка — 401 `{"error":{"code":401,"message":"Invalid API Key","type":"authentication_error"}}`; `/health` остаётся публичным [LL-README].
- Стриминг — SSE (`stream: true`) для completions/chat; браузерный `EventSource` не подходит из-за POST; `--sse-ping-interval` по умолчанию 30 секунд (`-1` отключает), запрос может переопределить `sse_ping_interval` [LL-README].
- `--timeout N` — серверный read/write timeout в секундах, по умолчанию **3600** [LL-README]. Это важно для локальных моделей на CPU/при загрузке; отдельный `t_max_predict_ms` ограничивает фазу генерации по запросу.
- `-c/--ctx-size` по умолчанию 0 = значение из модели; слоты делят контекст через `--parallel`; `--kv-unified-per-slot` задаёт контекст на слот; `GET /v1/models`/`GET /models` сообщают `n_ctx_train`/`context_length` [LL-README]. `cache_prompt` переиспользует KV-кэш общего префикса, что полезно для серии FIM-запросов в одном файле [LL-README].
- OpenAI-совместимость не строгая: README прямо говорит «no strong claims of compatibility», а `suffix`/`echo` отвергаются [LL-README][LL-COMMON].

### 3.4 Сводная таблица runtime

| | Ollama | LM Studio | llama.cpp |
|---|---|---|---|
| Локальный base URL | `http://localhost:11434` (native `/api`), `/v1` | `http://localhost:1234/v1` (native `/api/v1`, legacy `/api/v0`) | `http://127.0.0.1:9931/v1` (по README master) |
| Chat | `/v1/chat/completions`, `/api/chat` | `/v1/chat/completions` (шаблон применяется) | `/v1/chat/completions` (шаблон применяется) |
| Raw completion | `/api/generate` (`raw:true`), `/v1/completions` | `/v1/completions` (шаблон не применяется), `/api/v0/completions` | `/completion`, `/v1/completions` |
| FIM | `/api/generate` `raw:true` или `suffix`; `/v1/completions` `suffix`; шаблон qwen2.5-coder поддерживает `.Suffix` | документированного FIM/suffix нет; надёжно — raw prompt, но токенизация специальных токенов **непроверена** | `/infill` (нативный FIM с repo-шаблоном), либо `/v1/completions` с явным FIM-промптом; `suffix` **запрещён** |
| Список моделей | `/api/tags`, `/v1/models` | `/v1/models`, `/api/v1/models` (0.4+) | `/v1/models`, `/models` (router) |
| Health | `/api/version` (нет отдельного `/health` в доках) | `/v1/models` или `/api/v1/models` (нет `/health` в доках) | `/health` и `/v1/health` (публичный) |
| Auth | локально нет; cloud Bearer | по умолчанию нет; 0.4+ Bearer token | по умолчанию нет; опционально `--api-key` |
| Стриминг | native NDJSON; OpenAI `/v1` SSE `[DONE]` | `/v1/chat` SSE; `/v1/completions` стриминг не документирован | SSE, ping 30s |
| Контекст | VRAM-дефолты 4k/32k/256k; `num_ctx`/`OLLAMA_CONTEXT_LENGTH` | `context_length`/`max_context_length` в `/api/v1/models`; ограничение у инстанса | `--ctx-size`/`--parallel`, `n_ctx_train`/`context_length` |
| Таймауты | HTTP-таймаут не документирован; `keep_alive` | Idle TTL 60 мин (настраиваемый), HTTP-таймаут не документирован | `--timeout` 3600s; `t_max_predict_ms` |

## 4. Примеры запросов

Все примеры ниже — иллюстративные: они собраны из полей официальных API/документации и **не выполнялись** против реальных сервисов; значения токенов и текст ответа придуманы только для формы ответа.

### 4.1 DeepSeek FIM (Beta)

Официальный пример на Python из guide [DS-FIM-GUIDE]:

```python
from openai import OpenAI

client = OpenAI(
    api_key="<your api key>",
    base_url="https://api.deepseek.com/beta",
)
response = client.completions.create(
    model="deepseek-flash",
    prompt="def fib(a):",
    suffix="    return fib(a-1) + fib(a-2)",
    max_tokens=128,
)
print(response.choices[0].text)
```

Тот же запрос сырым HTTP (поля из API reference [DS-FIM-API]):

```http
POST https://api.deepseek.com/beta/completions
Authorization: Bearer $DEEPSEEK_API_KEY
Content-Type: application/json

{
  "model": "deepseek-flash",
  "prompt": "def fib(a):",
  "suffix": "    return fib(a-1) + fib(a-2)",
  "max_tokens": 128,
  "stream": false
}
```

Ожидаемая форма ответа (значения условны, схема из API reference [DS-FIM-API]):

```json
{
  "id": "cmpl-example",
  "object": "text_completion",
  "created": 1780000000,
  "model": "deepseek-flash",
  "choices": [
    {
      "index": 0,
      "text": "    if a <= 1:\n        return a",
      "finish_reason": "stop",
      "logprobs": null
    }
  ],
  "usage": {
    "prompt_tokens": 18,
    "completion_tokens": 14,
    "total_tokens": 32
  }
}
```

### 4.2 Локальный Qwen FIM через Ollama (raw-промпт)

Наиболее предсказуемый вариант для Qwen2.5-Coder и Qwen3-Coder в Ollama — отключить шаблон (`raw: true`) и передать FIM-токены явно; стоп-строки взяты из официального списка ID (переведены в строки) [Q25-README][Q3-README][OL-GEN]. **Не выполнялось.**

```http
POST http://localhost:11434/api/generate
Content-Type: application/json

{
  "model": "qwen2.5-coder:7b",
  "prompt": "<|fim_prefix|>def fib(a):\n    if a <= 1:\n        <|fim_suffix|>\n    return fib(a-1) + fib(a-2)<|fim_middle|>",
  "raw": true,
  "stream": false,
  "options": {
    "num_ctx": 8192,
    "temperature": 0,
    "num_predict": 64,
    "stop": [
      "<|fim_prefix|>", "<|fim_suffix|>", "<|fim_pad|>",
      "<|repo_name|>", "<|file_sep|>", "<|endoftext|>", "<|im_end|>"
    ]
  }
}
```

Ответ при `stream: false` — обычный JSON с полем `response` (например, `{"model":"qwen2.5-coder:7b","response":"return a","done":true,"done_reason":"stop"}`); значения условны [OL-GEN].

Вариант для `qwen2.5-coder:*` без `raw` — использовать `suffix` через OpenAI-совместимый `/v1/completions`; официальный шаблон Ollama сам добавит `<|fim_prefix|>/<|fim_suffix|>/<|fim_middle|>` [OL-Q25-MANIFEST][OL-COMPL]:

```json
{
  "model": "qwen2.5-coder:7b",
  "prompt": "def fib(a):\n    if a <= 1:\n        ",
  "suffix": "\n    return fib(a-1) + fib(a-2)",
  "max_tokens": 64,
  "temperature": 0,
  "stream": false,
  "stop": ["<|fim_prefix|>", "<|fim_suffix|>", "<|fim_pad|>", "<|repo_name|>", "<|file_sep|>", "<|endoftext|>", "<|im_end|>"]
}
```

Для `qwen3-coder:30b` этот `suffix`-вариант в Ollama v0.40.26 не рекомендуется без проверки: по исходникам он не попадёт в промпт (нет Go-шаблона, используется `{{ .Prompt }}`) [OL-SRC-ROUTES][OL-Q3-MANIFEST]. Для llama.cpp эквивалент FIM — нативный `POST /infill` с `input_prefix`/`input_suffix` (и опционально `input_extra`), либо `/v1/completions` с явным FIM-промптом, но без поля `suffix` [LL-README][LL-COMMON].

### 4.3 Минимальный chat-запрос для `##`-документации

DeepSeek (thinking отключён; см. раздел 1.3):

```http
POST https://api.deepseek.com/chat/completions
Authorization: Bearer $DEEPSEEK_API_KEY
Content-Type: application/json

{
  "model": "deepseek-flash",
  "messages": [
    {
      "role": "system",
      "content": "Пиши только краткий комментарий ## для Parser3 без Markdown-обёртки."
    },
    {
      "role": "user",
      "content": "@CLASS\nDocDemo\n\n@method hello[text]\n\n$result[hello]"
    }
  ],
  "thinking": {"type": "disabled"},
  "temperature": 0.2,
  "max_tokens": 256,
  "stream": false
}
```

Локальный Qwen (OpenAI-совместимый `/v1/chat/completions`; URL и имя модели подставить под runtime):

```http
POST http://localhost:11434/v1/chat/completions
Content-Type: application/json

{
  "model": "qwen3-coder:30b",
  "messages": [
    {
      "role": "system",
      "content": "Пиши только краткий комментарий ## для Parser3 без Markdown-обёртки."
    },
    {
      "role": "user",
      "content": "@CLASS\nDocDemo\n\n@method hello[text]\n\n$result[hello]"
    }
  ],
  "temperature": 0.7,
  "top_p": 0.8,
  "max_tokens": 256,
  "stream": false
}
```

`temperature=0.7`, `top_p=0.8` — рекомендованные Qwen3-Coder значения [Q3-CARD]; для детерминированной документации можно снизить температуру, но это уже настройка, не из официальных рекомендаций. Qwen3-Coder не поддерживает thinking [Q3-README], а локальные `/v1/chat/completions` сами применяют ChatML-шаблон [LM-CHAT][OL-OAI][LL-README].

## 5. Что это значит для расширения

### 5.1 FIM-адаптеры

Единого поля, которое покрывает все FIM-провайдеры, нет: DeepSeek и Ollama понимают `suffix`, llama.cpp его отвергает, LM Studio не документирует, а Qwen-модели в raw-режиме требуют явных специальных токенов. Минимально нужны два адаптера и один fallback:

1. **Suffix-адаптер (`prompt` + `suffix`):**
   - DeepSeek: `POST https://api.deepseek.com/beta/completions`, `model=deepseek-flash|deepseek-v4-pro`, `max_tokens <= 4096` (по guide), `stop`, `temperature`, `stream`; non-thinking; Bearer; обрабатывать 429, пустые строки и `: keep-alive`, 10-минутный обрыв [DS-FIM-API][DS-FIM-GUIDE][DS-RATE].
   - Ollama: `/api/generate` или `/v1/completions` с `suffix`, но **только** если у модели есть FIM-ветка шаблона (`qwen2.5-coder:*` — да; `qwen3-coder:30b` — нет по исходникам v0.40.26) [OL-Q25-MANIFEST][OL-SRC-ROUTES][OL-Q3-MANIFEST].
2. **Raw-FIM-адаптер по токенам Qwen:**
   - собрать `<|fim_prefix|>{prefix}<|fim_suffix|>{suffix}<|fim_middle|>`; для Qwen2.5-Coder при желании добавить repo/file-контекст через `<|repo_name|>`/`<|file_sep|>` [Q25-README][Q3-README];
   - Ollama: `POST /api/generate` с `raw: true`, `stream: false/true`, `options.num_ctx`, `stop`; не использовать `suffix` для моделей без FIM-шаблона [OL-GEN][OL-SRC-ROUTES];
   - LM Studio: `POST /v1/completions` с готовым prompt (шаблон не применяется); поддержка специальных токенов и `stream` — **непроверена**, проверить локально [LM-COMPL];
   - llama.cpp: `POST /v1/completions` с готовым prompt без `suffix` (промпт токенизируется с `parse_special=true`) или нативный `POST /infill` с `input_prefix`/`input_suffix`/`input_extra`; `suffix` не отправлять — 400 [LL-COMMON][LL-CONTEXT][LL-README].
   - Останов: строковый список из семи официальных FIM/EOS токенов; `max_tokens`/`n_predict` небольшой (официальные FIM-примеры — 512 токенов, для inline можно меньше), `temperature` близко к 0/greedy [Q25-README][Q3-README].
3. **Chat-fallback (обязателен):**
   - генерация `##`-документации всегда идёт через chat completions, а не через FIM;
   - для inline fallback нужен, если DeepSeek настроен без `/beta`, если Beta FIM недоступен/ограничен 4K, если runtime умеет только chat (например, пользователь дал chat-only endpoint), если LM Studio не подтвердит корректную работу FIM-токенов в `/v1/completions`, а также для Qwen3-Coder, где официальный пример FIM сам использует ChatML-обёртку [DS-FIM-GUIDE][Q3-README][LM-COMPL].

### 5.2 Единый OpenAI-совместимый клиент

Клиент может быть общим для chat и `/v1/models`, но ему нужны точечные исключения:

| Что | DeepSeek | Ollama | LM Studio | llama.cpp |
|---|---|---|---|---|
| Chat path | `/chat/completions` | `/v1/chat/completions` | `/v1/chat/completions` | `/v1/chat/completions` |
| FIM path | `/beta/completions` (suffix) | `/api/generate` raw или `/v1/completions` suffix | `/v1/completions` (raw prompt, непроверено) | `/infill` или `/v1/completions` raw prompt |
| `suffix` в теле | да | да, только если шаблон FIM-совместим | не документировано | **нет, 400** |
| `echo` | нельзя с suffix | не поддерживается | не документировано | `true` отвергается |
| API key | обязателен Bearer | локально любой/пустой | локально не нужен (или Bearer 0.4+) | локально не нужен (или `--api-key`) |
| Список моделей | `GET /models` | `GET /v1/models` или `/api/tags` | `GET /v1/models` или `/api/v1/models` | `GET /v1/models`; health `GET /health` |
| Стриминг | SSE `data:`, `[DONE]`, `: keep-alive` | `/v1`: SSE `[DONE]`; native: NDJSON | `/v1/chat`: SSE | SSE, ping 30s |
| Особое | `thinking` по умолчанию on; отключать для документации | `options.num_ctx` только в native; контекст в OpenAI API не задать | JIT/TTL 60 мин; первый запрос может грузить модель | `--timeout` 3600s; `t_max_predict_ms` для FIM |

Практические требования к клиенту:

- нормализовать base URL по провайдеру: DeepSeek FIM — `.../beta`, Ollama — `/v1` для chat и native `/api` для raw/suffix, LM Studio — `/v1`, llama.cpp — `/v1` (и отдельный `/infill`); порт llama.cpp по умолчанию в README master 9931, не хардкодить 8080;
- не отправлять `suffix` в llama.cpp (и, до локальной проверки, в LM Studio); выбирать FIM-адаптер по провайдеру/возможностям runtime, а не по одному флагу;
- для локальных серверов API-ключ делать необязательным (dummy для OpenAI SDK), для DeepSeek — обязательным; поддержать опциональный Bearer для LM Studio 0.4+ и `--api-key` llama.cpp;
- парсер потоков: SSE с `data: [DONE]`, игнорированием пустых строк и комментариев (`: keep-alive` у DeepSeek, ping-комментарии llama.cpp), плюс NDJSON для нативного Ollama; таймауты клиента увеличить, особенно для LM Studio JIT и llama.cpp/CPU;
- health/список моделей: DeepSeek `/models` с метаданными; Ollama `/api/tags`/`/api/ps`/`/api/version` и `/v1/models`; LM Studio `/v1/models`/`/api/v1/models`; llama.cpp `/health` и `/v1/models`;
- модель и контекст: для Qwen проверять фактический `context_length` (`/api/ps` у Ollama, `/api/v1/models` у LM Studio, `/v1/models`/`/models` у llama.cpp), не полагаться на «128K/256K» из карточки, потому что runtime режет контекст по VRAM/настройкам [OL-CTX][OL-PS][LM-REST-LIST][LL-README];
- для документации: единый chat-запрос; DeepSeek — с `thinking.type=disabled`, Qwen — через ChatML-совместимый `/v1/chat/completions`; не отправлять в Qwen поля DeepSeek `thinking`, а в DeepSeek — расширения `top_k`/`repetition_penalty`.

## 6. Непроверенное и открытые вопросы

- **Нет живых прогонов:** DeepSeek API не вызывался (нужен ключ и трафик), локальные Ollama/LM Studio/llama.cpp не запускались. Все примеры запросов/ответов — синтетические иллюстрации по схемам; реальные тексты ответов и задержки не измерены.
- **LM Studio FIM:** не подтверждены поддержка `suffix`, `echo`, `stream` и токенизация специальных Qwen-токенов в `/v1/completions`; в документации этих деталей нет [LM-COMPL]. Нужен локальный тест перед включением LM Studio в raw-FIM.
- **Ollama + Qwen3-Coder:** вывод о потере `suffix` у `qwen3-coder:30b` сделан по исходникам v0.40.26 и манифесту модели, но не проверен запуском; возможны отличия в других тегах/сборках [OL-SRC-ROUTES][OL-Q3-MANIFEST].
- **Qwen3-Coder raw FIM vs ChatML:** официальный пример Qwen3-Coder оборачивает FIM в chat-шаблон с системным сообщением; качество raw-FIM без ChatML на Qwen3-Coder не документировано и не проверялось [Q3-README].
- **Repo/file-контекст Qwen3-Coder:** токены `<|repo_name|>`/`<|file_sep|>` в токенайзере есть, но README Qwen3-Coder repo-формат не описывает; перенос формата Qwen2.5-Coder на Qwen3-Coder — гипотеза [Q25-README][Q3-TOK].
- **Лимит FIM 4K у DeepSeek:** взят из guide; API reference не задаёт верхнюю границу `max_tokens`. Возможны изменения Beta-лимитов; при ошибке/обрыве нужен fallback на chat [DS-FIM-GUIDE][DS-FIM-API].
- **Задержки локальных моделей:** первичные документы не дают цифр FIM-задержек; сравнение «локальный Qwen vs DeepSeek FIM» и выбор модели по скорости требуют замеров на целевом железе. Документированы только ограничения памяти/контекста [Q25-CARD][Q3-CARD][OL-CTX].
- **Parser3 вне списков языков Qwen:** в README Qwen2.5-Coder (92 языка) и Qwen3-Coder (358 языков) Parser3 не указан; качество генерации `##`-комментариев и inline-кода на Parser3 требует отдельной проверки на фикстурах [Q25-README][Q3-README].

## Источники и снимки

Все источники открыты 2026-12-25; для веб-страниц без версии зафиксирована дата обращения. Для GitHub/Hugging Face по возможности указаны коммит/снимок.

### DeepSeek

- [DS-FIM-GUIDE] FIM Completion (Beta). https://api-docs.deepseek.com/guides/fim_completion/ — дата обращения 2026-12-25.
- [DS-FIM-API] FIM Completion API (Beta), `POST /completions`. https://api-docs.deepseek.com/api/create-completion/ — дата обращения 2026-12-25.
- [DS-API] Chat Completions API, `POST /chat/completions`. https://api-docs.deepseek.com/api/create-chat-completion/ — дата обращения 2026-12-25.
- [DS-QUICKSTART] Your First API Call. https://api-docs.deepseek.com/ — дата обращения 2026-12-25.
- [DS-PRICING] Models & Pricing. https://api-docs.deepseek.com/quick_start/pricing/ — дата обращения 2026-12-25.
- [DS-RATE] Rate Limit & Isolation. https://api-docs.deepseek.com/quick_start/rate_limit/ — дата обращения 2026-12-25.
- [DS-MODELS] Lists Models, `GET /models`. https://api-docs.deepseek.com/api/list-models/ — дата обращения 2026-12-25.
- [DS-THINKING] Thinking Mode. https://api-docs.deepseek.com/guides/thinking_mode/ — дата обращения 2026-12-25.

### Qwen

- [Q25-README] Qwen2.5-Coder README, коммит `c656f83171388def2afa04ec8c21a703d259cd2f` (2025-03-22), разделы FIM и Repository-Level Code Completion. https://github.com/QwenLM/Qwen3-Coder/blob/c656f83171388def2afa04ec8c21a703d259cd2f/README.md — примечание: `QwenLM/Qwen2.5-Coder` на 2026-12-25 перенаправляет на `QwenLM/Qwen3-Coder`; старый README доступен по permalink коммита.
- [Q25-TOK] Hugging Face `Qwen/Qwen2.5-Coder-7B-Instruct`, `tokenizer_config.json`, снимок `c03e6d358207e414f1eca0bb1891e29f1db0e242` (2025-01-12). https://huggingface.co/Qwen/Qwen2.5-Coder-7B-Instruct/raw/main/tokenizer_config.json — дата обращения 2026-12-25.
- [Q25-CONFIG] Hugging Face `Qwen/Qwen2.5-Coder-7B-Instruct`, `config.json`, снимок `c03e6d358207e414f1eca0bb1891e29f1db0e242`. https://huggingface.co/Qwen/Qwen2.5-Coder-7B-Instruct/raw/main/config.json — дата обращения 2026-12-25.
- [Q25-CARD] Hugging Face `Qwen/Qwen2.5-Coder-7B-Instruct`, `README.md`, снимок `c03e6d358207e414f1eca0bb1891e29f1db0e242`. https://huggingface.co/Qwen/Qwen2.5-Coder-7B-Instruct/raw/main/README.md — дата обращения 2026-12-25.
- [Q3-README] Qwen3-Coder README, коммит `33bc6aabd7791ad7b32f7e92104f11f2359ba890` (2026-03-24), разделы Basic Information, Chat with Qwen3-Coder, Fill in the middle with Qwen3-Coder. https://github.com/QwenLM/Qwen3-Coder/blob/33bc6aabd7791ad7b32f7e92104f11f2359ba890/README.md — дата обращения 2026-12-25.
- [Q3-TOK] Hugging Face `Qwen/Qwen3-Coder-30B-A3B-Instruct`, `tokenizer_config.json`, снимок `b2cff646eb4bb1d68355c01b18ae02e7cf42d120` (2025-12-03). https://huggingface.co/Qwen/Qwen3-Coder-30B-A3B-Instruct/raw/main/tokenizer_config.json — дата обращения 2026-12-25.
- [Q3-CONFIG] Hugging Face `Qwen/Qwen3-Coder-30B-A3B-Instruct`, `config.json`, снимок `b2cff646eb4bb1d68355c01b18ae02e7cf42d120`. https://huggingface.co/Qwen/Qwen3-Coder-30B-A3B-Instruct/raw/main/config.json — дата обращения 2026-12-25.
- [Q3-CARD] Hugging Face `Qwen/Qwen3-Coder-30B-A3B-Instruct`, `README.md`, снимок `b2cff646eb4bb1d68355c01b18ae02e7cf42d120`. https://huggingface.co/Qwen/Qwen3-Coder-30B-A3B-Instruct/raw/main/README.md — дата обращения 2026-12-25.
- [Q3N-TOK] Hugging Face `Qwen/Qwen3-Coder-Next`, `tokenizer_config.json`, снимок `a7fbcb5c0e12d62a448eaa0e260346bf5dcc0feb` (2026-02-03). https://huggingface.co/Qwen/Qwen3-Coder-Next/raw/main/tokenizer_config.json — дата обращения 2026-12-25.
- [Q3N-CONFIG] Hugging Face `Qwen/Qwen3-Coder-Next`, `config.json`, снимок `a7fbcb5c0e12d62a448eaa0e260346bf5dcc0feb`. https://huggingface.co/Qwen/Qwen3-Coder-Next/raw/main/config.json — дата обращения 2026-12-25.

### Ollama

- [OL-REL] Ollama release `v0.40.26` (2026-12-24). https://github.com/ollama/ollama/releases/tag/v0.40.26
- [OL-INTRO] Ollama API Introduction (base URLs). https://docs.ollama.com/api/introduction — дата обращения 2026-12-25.
- [OL-GEN] Ollama Generate a response, `POST /api/generate`. https://docs.ollama.com/api/generate — дата обращения 2026-12-25.
- [OL-OAI] Ollama OpenAI compatibility. https://docs.ollama.com/api/openai-compatibility — дата обращения 2026-12-25.
- [OL-COMPL] Ollama Create an OpenAI-compatible text completion, `POST /v1/completions`. https://docs.ollama.com/api/openai-completions — дата обращения 2026-12-25.
- [OL-AUTH] Ollama Authentication. https://docs.ollama.com/api/authentication — дата обращения 2026-12-25.
- [OL-TAGS] Ollama List models, `GET /api/tags`. https://docs.ollama.com/api/tags — дата обращения 2026-12-25.
- [OL-PS] Ollama List running models, `GET /api/ps`. https://docs.ollama.com/api/ps — дата обращения 2026-12-25.
- [OL-VER] Ollama Get version, `GET /api/version`. https://docs.ollama.com/api-reference/get-version — дата обращения 2026-12-25.
- [OL-CTX] Ollama Context length. https://docs.ollama.com/context-length — дата обращения 2026-12-25.
- [OL-STREAM] Ollama Streaming. https://docs.ollama.com/api/streaming — дата обращения 2026-12-25.
- [OL-SRC-ROUTES] Ollama `server/routes.go`, тег `v0.40.26` (строки ~499–500, 516–517, 590–672). https://github.com/ollama/ollama/blob/v0.40.26/server/routes.go
- [OL-SRC-TEMPLATE] Ollama `template/template.go`, тег `v0.40.26` (DefaultTemplate ~94, Execute/Values ~190–275). https://github.com/ollama/ollama/blob/v0.40.26/template/template.go
- [OL-SRC-OPENAI] Ollama `openai/openai.go`, тег `v0.40.26` (`FromCompleteRequest` ~913–975). https://github.com/ollama/ollama/blob/v0.40.26/openai/openai.go
- [OL-Q25-MANIFEST] Ollama registry `library/qwen2.5-coder:7b`, манифест и template-слой `sha256:1e65450c30670713aa47fe23e8b9662bdf4065e81cc8e3cbfaa98924fcc0d320`. https://registry.ollama.ai/v2/library/qwen2.5-coder/manifests/7b ; https://registry.ollama.ai/v2/library/qwen2.5-coder/blobs/sha256:1e65450c30670713aa47fe23e8b9662bdf4065e81cc8e3cbfaa98924fcc0d320 — дата обращения 2026-12-25.
- [OL-Q3-MANIFEST] Ollama registry `library/qwen3-coder:30b`/`latest`, манифест и config `sha256:24a94682582c6045f4950846fc7711479dcecb478b86759f0306a2ef8484d318`. https://registry.ollama.ai/v2/library/qwen3-coder/manifests/30b ; https://registry.ollama.ai/v2/library/qwen3-coder/blobs/sha256:24a94682582c6045f4950846fc7711479dcecb478b86759f0306a2ef8484d318 — дата обращения 2026-12-25.

### LM Studio

- [LM-OAI] LM Studio OpenAI Compatibility Endpoints. https://lmstudio.ai/docs/developer/openai-compat — дата обращения 2026-12-25.
- [LM-COMPL] LM Studio Completions (Legacy). https://lmstudio.ai/docs/developer/openai-compat/completions — дата обращения 2026-12-25.
- [LM-CHAT] LM Studio Chat Completions. https://lmstudio.ai/docs/developer/openai-compat/chat-completions — дата обращения 2026-12-25.
- [LM-MODELS] LM Studio List Models, `GET /v1/models`. https://lmstudio.ai/docs/developer/openai-compat/models — дата обращения 2026-12-25.
- [LM-AUTH] LM Studio Authentication (0.4.0+). https://lmstudio.ai/docs/developer/core/authentication — дата обращения 2026-12-25.
- [LM-REST] LM Studio REST API overview (0.4.0+, `/api/v1/*`). https://lmstudio.ai/docs/developer/rest — дата обращения 2026-12-25.
- [LM-REST-V0] LM Studio REST API v0 (0.3.6+). https://lmstudio.ai/docs/developer/rest/endpoints — дата обращения 2026-12-25.
- [LM-REST-LIST] LM Studio List your models, `GET /api/v1/models`. https://lmstudio.ai/docs/developer/rest/list — дата обращения 2026-12-25.
- [LM-TTL] LM Studio Idle TTL and Auto-Evict. https://lmstudio.ai/docs/developer/core/ttl-and-auto-evict — дата обращения 2026-12-25.
- [LM-CHANGELOG] LM Studio API Changelog (упоминает 0.4.1, 0.4.0, 0.3.29). https://lmstudio.ai/docs/developer/api-changelog — дата обращения 2026-12-25.

### llama.cpp

- [LL-README] llama.cpp HTTP Server README, `tools/server/README.md`, `master` на 2026-12-25, HEAD `5090ef2882aa8c665218b633b840ef48afd186c0`. https://github.com/ggml-org/llama.cpp/blob/master/tools/server/README.md
- [LL-COMMON] llama.cpp `tools/server/server-common.cpp` (OAI completions parser: `unsupported_params = { "best_of", "suffix" }`, echo ~1316–1327; `format_prompt_infill` ~2215–2301), `master` на 2026-12-25. https://github.com/ggml-org/llama.cpp/blob/master/tools/server/server-common.cpp
- [LL-CONTEXT] llama.cpp `tools/server/server-context.cpp` (проверка FIM-токенов и `/infill` ~6407–6477; токенизация prompt с `parse_special=true` ~5831), `master` на 2026-12-25. https://github.com/ggml-org/llama.cpp/blob/master/tools/server/server-context.cpp
- [LL-VOCAB] llama.cpp `src/llama-vocab.cpp` (распознавание FIM_PRE/SUF/MID/PAD/REP/SEP ~3420–3565), `master` на 2026-12-25. https://github.com/ggml-org/llama.cpp/blob/master/src/llama-vocab.cpp
