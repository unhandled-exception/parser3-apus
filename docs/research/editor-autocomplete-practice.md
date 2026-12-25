# Практика LLM-автодополнения в редакторах

Research по тикету
[#527](https://github.com/unhandled-exception/parser3-apus/issues/527) для карты
[#524](https://github.com/unhandled-exception/parser3-apus/issues/524)
«Карта: LLM-автодополнение и документация кода».

Цель — зафиксировать, как устроены известные реализации inline-дополнения
(открытые Continue, Twinny, llama.vscode, а также Kilo Code/GigaCode и
публично описанные Copilot/Cursor), какие практики и числа стоит взять для
расширения Parser3/PF2, а какие — сознательно не брать.

Контекст нашей карты: Parser3/PF2-расширение уже имеет собственный парсер,
LSP-семантическую модель и каталог; целевой провайдер — прямой
OpenAI-совместимый API (DeepSeek, локальный Qwen); возможность публичная,
выключена по умолчанию, без телеметрии, ключи — в `SecretStorage`, промпты
опираются на семантическую модель и каталог, а не на `vscode.lm`.

## Источники и снимки

Все утверждения о реализации проверены по исходникам в зафиксированных
коммитах, документации и локально установленному расширению:

- **Kilo Code (MIT)**: `Kilo-Org/kilocode` @
  `31dbe8680505c44810332d7a0ca03c3dd7dc1437` (2026-12-03), родительский коммит
  удаления `9fc5c19de62c34b0ae17d1c932e674c5211e09cb` «feat: remove autocomplete
  (#16698)» ([PR #16698][kilo-remove-pr], [коммит][kilo-remove-commit]).
  Модуль: `packages/kilo-vscode/src/services/autocomplete/` и вендоренный
  `continuedev/core/autocomplete` (Apache 2.0).
  В текущем upstream `main` модуля уже нет: PR удалил inline- и
  chat-автодополнение, `/kilo/fim`, вендоренный Continue и пять зависимостей.
  Причина удаления — Mistral объявил об отзыве Codestral 31 декабря 2026 года,
  а Codestral был единственной моделью автодополнения Kilo.
- **GigaCode 26.11.92**: локально установленное расширение
  `gigacode.gigacode-vscode-26.11.92`
  (`~/.vscode/extensions/gigacode.gigacode-vscode-26.11.92/`): документация
  `docs/features/autocomplete-implementation-ru.md`, бандл `dist/extension.js`,
  манифест `package.json`. Снимок не является git-репозиторием, поэтому ссылки
  на него даны путями; поведение сверено с бандлом и документацией.
- **Continue**: `continuedev/continue` @
  `5522c6f44ca0ac3528b37244818fbfa39b5af470` (2026-07-20):
  `core/autocomplete/`, `extensions/vscode/src/autocomplete/`,
  `core/util/parameters.ts`.
- **Twinny**: `twinnydotdev/twinny` @
  `7345b0b20732e4088a30dbc28ef372006d595c6c`:
  `src/extension/completion/`, `src/extension/inference/`,
  `src/common/constants/`, `package.json`.
- **llama.vscode**: `ggml-org/llama.vscode` @
  `b00f583430f9dfe5ef5e917937b9b0c9c9c5c222`: `src/completion.ts`,
  `src/llama-server.ts`, `src/configuration.ts`, `src/extra-context.ts`,
  `src/architect.ts`, `src/statusbar.ts`, `package.json`.
- **Публичные первичные источники**:
  [GitHub Copilot: code suggestions][copilot-docs],
  [VS Code: inline suggestions][vs-ghost],
  [GitHub Blog о FIM и контексте Copilot (2023)][gh-blog-fim],
  [Continue docs: autocomplete][continue-docs],
  [DeepSeek FIM guide][deepseek-fim-guide] и
  [DeepSeek FIM API][deepseek-fim-api],
  [Qwen3-Coder README, Fill in the middle][qwen-fim],
  [llama.cpp server README, `/infill`][llama-server-readme],
  [VS Code API][vscode-api].
- **Недоступно / не проверено первичным источником**:
  официальная документация Cursor (`docs.cursor.com`, `cursor.com/docs`)
  отдаёт Cloudflare-заглушку «This service is not available in your region»
  (HTTP 403), поэтому поведение Cursor в отчёте не описывается; внутренние
  детали Copilot закрыты — по нему использованы только официальные docs и
  инженерный блог GitHub; самостоятельных публичных исходников GigaCode вне
  установленного расширения и обзора тикета не найдено.

### Сверка черновика комментария к #527

Черновик в основном подтверждается, но часть формулировок требует уточнения:

- Команды `next`/`previous` и метод `snooze(seconds)` есть в бандле GigaCode
  26.11.92 (`dist/extension.js`), но в upstream Kilo @ `31dbe86` их уже нет:
  там только `isSnoozed()`/`unsnooze()` и чтение настройки `snoozeUntil`.
- В upstream Kilo модель автодополнения только Codestral (`kilo`/`mistral`),
  шаблон — только `codestralTemplate` ([`autocomplete.ts`][kilo-gateway-autocomplete],
  [`AutocompleteTemplate.ts`][kilo-template]). В GigaCode список моделей
  приходит из конфигурации gateway (`bG.completion.models`), а документация
  называет моделью по умолчанию `mistralai/codestral-2508`.
- «Удаление перекрытия с prefix/suffix» в редакторском пути Kilo не
  вызывается: `removePrefixOverlap` подключён только в
  `ChatTextAreaAutocomplete` ([`ChatTextAreaAutocomplete.ts`][kilo-chat],
  [`removePrefixOverlap.ts`][kilo-remove-overlap]). В редакторе Kilo
  проверяет дубликаты по точному совпадению краёв и повторяющимся фразам
  ([`uselessSuggestionFilter.ts`][kilo-filter]).
- «Почти-дубликаты по Левенштейну» — это не сравнение всего ответа с
  суффиксом, а `lineIsRepeated` с порогом расстояния Левенштейна < 10% длины
  строки ([`lineStream.ts` в Continue][continue-line]); в Kilo он используется
  в `rewritesLineAbove` ([`postprocessing/index.ts`][kilo-postproc]).
- Jaccard-ранжирование сниппетов упомянуто в документации GigaCode, но в
  upstream Kilo @ `31dbe86` его нет: `filtering.ts` выдаёт сниппеты по
  приоритетам без Jaccard, а `ranking/index.ts` содержит только
  `getSymbolsForSnippet`. Diff-сниппеты в текущем коде Kilo не собираются
  (`getAllSnippetsWithoutRace` их не возвращает), хотя в старой Continue-ветке
  они были и принудительно отключены ([`getAllSnippets.ts`][continue-snippets]).
- «Правки отступов» в postprocessing Kilo — это только точечные исправления
  пробела/перевода строки для Codestral и вставка перевода строки перед
  отступом для Mercury; общего выравнивания отступов нет.
- Вендоренный Continue в Kilo содержит и `removePrefixOverlap.ts`, и
  `postprocessing/index.ts`; при переносе практик нужно различать эти два
  слоя и то, что реально вызывается из редакторского провайдера.

---

## Короткий вывод

1. **Контекст — жёстко бюджетированный и дешёвый.** Рабочий минимум — prefix
   и suffix текущего файла в долях токенов (~30% / 20% от 1–2 тыс. токенов) и
   небольшой набор сниппетов по приоритету; всё остальное (недавние файлы,
   диапазоны, символы через LSP/tree-sitter, последние правки) добавляется с
   таймаутами 50–150 мс на источник и отбрасывается при нехватке бюджета.
2. **FIM-диалект — часть контракта модели.** Один шаблон не универсален:
   Codestral (`[SUFFIX]…[PREFIX]…`), Qwen (`<|fim_prefix|>…`), DeepSeek
   (`<｜fim▁begin｜>…` или hosted `prompt` + `suffix`), CodeLlama
   (`<PRE>…<SUF>…<MID>`), StarCoder (`<fim_prefix>…`). Стоп-последовательности
   должны включать служебные маркеры шаблона; для hosted DeepSeek API нужен
   beta-эндпоинт `/completions` с `base_url=/beta`, `temperature` по умолчанию
   там равна 1 (нужно явно ставить ~0.2) и лимит FIM — 4K токенов.
3. **Дебаунс — trailing ~300 мс** (Continue 350, Kilo адаптивный 300 → 150–1000
   по среднему последних 10 задержек, Twinny 300, llama.vscode по умолчанию 0).
   Ручной вызов должен обходить дебаунс и запрет автозапуска. Отмена
   in-flight — через `AbortController`, плюс проверка токена/версии документа
   после каждого `await`.
4. **Кэш — небольшой LRU в памяти** (Kilo 20, Twinny 50, llama.vscode 250,
   Continue 1000 в SQLite). Полезны три режима сопоставления Kilo: `exact`,
   `partial_typing` (пользователь допечатал начало подсказки) и
   `backward_deletion`. Персистентный кэш Continue по одному префиксу — плохой
   пример для приватности и свежести: суффикс в ключ не входит.
5. **Постобработка обязательна и многослойна:** срез по стоп-токенам и
   началу суффикса, снятие markdown-фенсов, удаление эха префикса и дублей
   строк/фраз, отсечение лишних закрывающих скобок, ограничение длины и
   отступов, отказ от показа в середине слова и в конце оператора/строки (у
   нас — по AST Parser3, а не по списку `;}`).
6. **Ошибки:** 401/403 — фатальные (блокировать до смены ключа), 402/429/5xx —
   временные (экспоненциальный backoff 2 с → 2 мин, после 5 подряд ошибок
   circuit breaker с cooldown 5 мин у Kilo). Один запрос в полёте, никаких
   модальных диалогов на каждое нажатие; фатальное уведомление — один раз.
7. **UX:** off-by-default и opt-in (наше решение, хотя у всех аналогов
   автодополнение включено по умолчанию), ручной триггер, Esc/отмена, приём
   слова/строки средствами VS Code, статус-бар/индикатор, снуз, per-language
   настройки. Конфликт с suggest widget LSP решается через
   `selectedCompletionInfo`: VS Code показывает inline-подсказку только если
   она продолжает выбранный пункт и использует его диапазон.
8. **Skills/rules в FIM не участвуют.** Ни Kilo/GigaCode, ни Continue, ни
   Twinny не подмешивают правила/скиллы в автодополнение. У GigaCode skills и
   rules — отдельные agent/chat-настройки. Для нас это значит: в FIM идут
   компактные факты из семантической модели/каталога, а не текст скиллов;
   генерация `##`-документации — отдельная agent/chat-функция.

---

## 1. Контекст вокруг курсора

### 1.1. Бюджеты prefix/suffix и токенизация

| Реализация | Бюджет | Доли | Как режется | Особенности |
|---|---|---|---|---|
| Kilo/Continue core | `maxPromptTokens=2048` (Kilo), `1024` (Continue) | prefix 0.3, suffix 0.2, snippets 0.6 | по строкам: `pruneLinesFromTop` / `pruneLinesFromBottom`, токенайзер по имени модели | В Continue после сборки промпта есть второй проход: если промпт больше `contextLength − maxTokens − safetyBuffer`, prefix/suffix урезаются пропорционально ([`parameters.ts`][kilo-params], [`HelperVars.ts`][continue-helper], [`templating/index.ts`][continue-templating]) |
| Twinny | 100 строк контекста (`contextLength`), 12000 символов prefix, 3000 символов suffix | 85% / 15% строк, с перераспределением у границ файла | по границе строки; окно prefix сдвигается шагами `max(1, floor(lines/4))` | Стабильное начало prefix сохраняет prompt-cache на сервере ([`utils.ts`][twinny-utils], [`misc.ts`][twinny-constants]) |
| llama.vscode | `n_prefix=256` строк, `n_suffix=64` строки, `n_predict=128` | — | по строкам; отдельно `nindent` (отступ текущей строки) | Автотриггер отключается, если справа от курсора больше `max_line_suffix=8` символов ([`configuration.ts`][llama-config], [`completion.ts`][llama-completion]) |
| Kilo/Continue старт | — | — | — | `constructInitialPrefixSuffix` умеет подставлять `selectedCompletionInfo.text` в prefix и учитывать `injectDetails` комментарием ([`constructPrefixSuffix.ts`][continue-construct]) |

Вывод: бюджет в 1–2 тыс. токенов достаточен для FIM; важнее не «сколько
контекста», а стабильность начала промпта и отсечение хвоста по строкам.
Наш парсер позволяет резать по границам AST-узлов, а не только строк, но
сохранять стабильный префикс для кэша всё равно нужно.

### 1.2. Источники сниппетов и приоритеты

**Continue и вендоренный в Kilo Continue** ([`getAllSnippets.ts`][kilo-snippets],
[`getAllSnippets.ts`][continue-snippets], [`filtering.ts`][continue-filtering],
[`ContextRetrievalService.ts`][kilo-context]):

- Приоритет по умолчанию: clipboard (экспериментально, по умолчанию выключен),
  недавно открытые файлы (LRU 20 файлов, чтение с таймаутом 80 мс), недавно
  посещённые диапазоны, недавно изменённые диапазоны, git diff (в текущем
  Continue вызов отключён, в Kilo не собирается), затем базовые сниппеты
  (root-path + import definitions + static context), перемешанные
  Fisher–Yates.
- Недавно открытые файлы: рассматриваются 10, используются 5, минимум 125
  токенов на файл; оценка `0.6 * recency + 0.4 * size`, где recency —
  экспоненциальное затухание, size — лог-нормированный размер; при нехватке
  бюджета сниппеты обрезаются адаптивно
  ([`formatOpenedFilesContext.ts`][kilo-opened]).
- Недавно посещённые диапазоны: 3 последних файла × 3 сниппета × ±20 строк
  вокруг курсора, исключая текущий файл
  ([`RecentlyVisitedRangesService.ts`][continue-vsc-visited],
  [`RecentlyVisitedRangesService.ts` в Kilo][kilo-visited]).
- Недавно изменённые диапазоны: 3 диапазона, живут 2 минуты, объединяются при
  пересечении ([`recentlyEdited.ts`][kilo-recent-edited]). В текущем Continue
  слушатель `onDidChangeTextDocument` закомментирован
  ([`recentlyEdited.ts`][continue-vsc-edited]), в вендоренной копии Kilo —
  активен.
- AST/LSP: `RootPathContextService` поднимается по tree-sitter-пути от курсора
  (функции/классы), для идентификаторов вызывает `gotoDefinition` (в VS Code —
  `vscode.executeDefinitionProvider`) и кэширует LRU 100
  ([`RootPathContextService.ts`][kilo-root]); определения через
  `vscode.executeDefinitionProvider` с кэшем 500 и обрезкой функций > 15 строк
  до сигнатуры есть и в Continue
  ([`lsp.ts`][continue-vsc-lsp]); `ImportDefinitionsService`
  разбирает импорты tree-sitter-запросом, резолвит определения, кэширует
  LRU 10 файлов и сопоставляет символы ±5 строк до и +3 строки после курсора
  ([`ImportDefinitionsService.ts`][kilo-imports]). Static contextualization —
  экспериментальная и выключена по умолчанию.
- Каждый сниппет фильтруется `FileIgnoreController`: сначала
  `.kilocodeignore` (если есть, используется только он), иначе `.gitignore` +
  жёсткие шаблоны `.env`, `.env.*`; файлы вне workspace запрещены; при
  таймауте инициализации игнора (50/100 мс) сниппеты с путями отбрасываются
  ([`FileIgnoreController.ts`][kilo-ignore],
  [`getProcessedSnippets.ts`][kilo-pipeline]). GigaCode в документации
  описывает `.gigacodeignore`/`.gitignore`.

**Twinny** ([`provider.ts`][twinny-provider], [`recent-edits.ts`][twinny-recent],
[`lsp-context.ts`][twinny-lspctx], [`definitions.ts`][twinny-defs],
[`file-interaction.ts`][twinny-files]):

- Соседние файлы (опция `fileContextEnabled`, по умолчанию `false`) или
  repository-level режим: сначала импорты текущего файла, затем файлы из
  LRU-кэша взаимодействий (20 файлов) с оценкой по весам: нажатия ×2, открыт
  ×10, свежесть ×2.1, длительность сессии ×1, визиты ×0.5; окно ±50 строк
  (всего 100), не более 3 файлов и 6000 символов.
- Недавние правки: до 6 хунков (diff «удалено/добавлено»), до 30 строк на
  сторону с обрезкой середины, 2500 символов на весь блок, возраст до 10 минут;
  live-хунк текущего файла, содержащий курсор, исключается.
- LSP-контекст: `vscode.executeCompletionItemProvider` +
  `executeSignatureHelpProvider`, таймаут 150 мс, до 20 символов, 2000
  символов, без snippet/text-элементов; берётся сигнатура вызова и текущий
  параметр.
- Определения: до 4 идентификаторов в 3 строках над курсором, tree-sitter
  окружающий диапазон или первые строки, 1000 символов на определение, 2500
  всего, общий таймаут 250 мс, кэш TTL 30 с на 200 записей; файлы больше 4000
  строк не парсятся.
- Порядок контекста стабилизируется (`StableOrder`/`HeldDefinitions`), чтобы
  сервер перечитывал только хвост промпта; LSP-контекст ставится последним.

**llama.vscode** ([`extra-context.ts`][llama-extra]): фоновый кольцевой буфер
из 16 чанков по 64 строки, обновление раз в 1 с; новые чанки берутся около
курсора при перемещении более чем на 32 строки, при сохранении файла (через
1 с) или из выделения; дубликаты и почти-дубликаты (Jaccard > 0.9)
вытесняются, очередь — до 16 чанков. Это дешёвый «локальный RAG без
эмбеддингов»: полезен для локальной модели, но не заменяет семантический
контекст.

**Copilot** ([официальный блог][gh-blog-fim], [VS Code docs][vs-ghost]):
«neighboring tabs» — сопоставление кода курсора с открытыми вкладками; по
A/B-тестам GitHub даже слабое совпадение лучше, чем ничего (+5% к принятию), а
FIM (prefix + suffix) дал +10% относительного прироста принятия. VS Code docs
говорят, что Copilot смотрит на текущие и открытые файлы; конкретные
алгоритмы закрыты. Публичного кода проверки на совпадение с публичным кодом
(около 150 символов окружения) касается только лицензионного аудита.

**GigaCode/Kilo chat-textarea** — отдельная ветка, не FIM: она захватывает
видимые диапазоны всех видимых редакторов (`VisibleCodeTracker`), не
`selectedCompletionInfo`-контекст, и строит prefix `// Code visible in editor:`
+ `// User's message:` ([`ChatTextAreaAutocomplete.ts`][kilo-chat],
[`chat-autocomplete-utils.ts`][kilo-chat-utils]). Для inline-редактора не
используется.

### 1.3. Ранжирование и дедупликация

- Continue/Kilo: сниппеты с тем же `filepath` после первого не дублируются,
  сниппеты, уже входящие в `prunedPrefix + prunedSuffix`, отбрасываются,
  базовые сниппеты перемешиваются, на сниппет добавляется буфер 10 токенов
  ([`filtering.ts`][kilo-filtering]).
- Kilo: `ImportDefinitionsService` сопоставляет символы вокруг курсора с
  импортами, `RootPathContextService` кэширует определения по хешу
  родитель+узел.
- Twinny: релевантность файла — взвешенная сумма активности, а не только
  свежесть; определения и контекстные файлы ограничены таймаутами и
  характерами, чтобы не блокировать ввод.
- Ключевой приём для latency: **не ждать медленные источники дольше
  фиксированного таймаута** (80–150 мс на открытые файлы/импорты, 250 мс на
  определения Twinny) и не пересчитывать тяжёлое на каждое нажатие —
  кэшировать по файлу/символу/узлу.

---

## 2. FIM-шаблоны, стоп-последовательности и формат контекста

### 2.1. Шаблоны и стоп-токены

| Модель/диалект | Prompt | Stop | Контекст других файлов |
|---|---|---|---|
| Codestral (Kilo, Continue, Twinny) | `[SUFFIX]{suffix}[PREFIX]{prefix}` | `[PREFIX]`, `[SUFFIX]`, `\n+++++ ` (Twinny ещё `</s>`) | `+++++ <path>\n<content>`, файлы разделяются пустой строкой ([`AutocompleteTemplate.ts`][kilo-template], [`fim-templates.ts`][twinny-templates], [`models.ts`][twinny-models]) |
| Qwen2.5-Coder/3-Coder (Continue, Twinny) | `<|fim_prefix|>{prefix}<|fim_suffix|>{suffix}<|fim_middle|>` | `<|endoftext|>`, `<|fim_*|>`, `<|repo_name|>`, `<|file_sep|>`, `<|im_start|>`, `<|im_end|>` | репозиторный формат `<|repo_name|>…<|file_sep|>path\n…` ([`AutocompleteTemplate.ts`][continue-template]); Qwen3-Coder в Twinny — как chat-turn с `<|im_start|>…` ([`fim-templates.ts`][twinny-templates]) |
| DeepSeek (локальный) | `<｜fim▁begin｜>{prefix}<｜fim▁hole｜>{suffix}<｜fim▁end｜>` | маркеры + `//` + `<｜end▁of▁sentence｜>` ([`AutocompleteTemplate.ts`][continue-template]) | для hosted DeepSeek API — отдельные поля `prompt` и `suffix` |
| CodeLlama | `<PRE> {prefix} <SUF> {suffix} <MID>` | `<PRE>`, `<SUF>`, `<MID>`, `<EOT>` | комментарии `// File: …` (Twinny) |
| StarCoder/StableCode/Granite/CodeGeex | `<fim_prefix>{prefix}<fim_suffix>{suffix}<fim_middle>` или `<|fim_prefix|>…` | соответствующие маркеры + `<file_sep>` | `<repo_name>` + `<file_sep>` (Twinny), `<file_sep>` (Qwen/CodeGemma); StableCode также `<fim_prefix>{{{prefix}}}…` |
| CodeGemma | `<|fim_prefix|>…<|fim_suffix|>…<|fim_middle|>` | маркеры + `<|file_separator|>` | `<|file_separator|>` |
| GPT/Claude/Granite3 (fallback) | hole-filler prompt | `</COMPLETION>` | — |
| Общие стопы Continue | — | `/src/`, `#- coding: utf-8`, ```` ``` ```` + шаблонные + артефакты StarCoder2 `t.`, `\nt`, `<file_sep>` ([`getStopTokens.ts`][continue-stop]) | — |

- Kilo принудительно оставляет только Codestral: комментарий в
  `AutocompleteTemplate.ts` прямо говорит, что остальные шаблоны upstream
  недостижимы; модель — `mistralai/codestral-2508` или
  `codestral-2508` через Mistral BYOK
  ([`autocomplete.ts`][kilo-gateway-autocomplete],
  [`FillInTheMiddle.ts`][kilo-fim-builder]).
- Twinny выбирает диалект по подстроке имени модели (`codellama`, `deepseek`,
  `codestral`, `qwen3-coder`, `qwen`, `codegemma`, `starcoder`, `granite`,
  `llama`), умеет ручной выбор и custom-template; для модели без суффикса
  (конец файла) многие шаблоны откатываются к обычному продолжению prefix,
  чтобы base-модели не остановились сразу
  ([`fim-templates.ts`][twinny-templates]).
- Twinny различает wire-форматы: Ollama (`raw: true` при FIM-маркерах,
  `options.num_predict`), OpenAI-compatible (`max_tokens`), DeepSeek/Mistral
  (отдельный `suffix`, не более 4 stop-последовательностей для hosted),
  llama.cpp (`cache_prompt: true`), Ollama `keep_alive`
  ([`fim-dialects.ts`][twinny-dialects], [`native-fim.ts`][twinny-native]).
- **DeepSeek hosted FIM** ([guide][deepseek-fim-guide], [API][deepseek-fim-api]):
  `POST /completions` на `base_url=https://api.deepseek.com/beta`, поля
  `model` (`deepseek-flash`/`deepseek-v4-pro` в документации 2026),
  `prompt`, `suffix`, `max_tokens`, `stream`, `stop` (до 16 строк, до 512
  байт), `temperature` по умолчанию **1** (нужно ставить ~0.2), `echo` нельзя
  вместе с `suffix`; лимит FIM — 4K токенов; ответ содержит `usage`, включая
  `prompt_cache_hit_tokens`/`miss`. Это важное отличие от локального
  DeepSeek-диалекта: hosted API сам вставляет FIM-маркеры, а локальному нужны
  текстовые токены.
- **Qwen3-Coder** ([README][qwen-fim]): официальный формат
  `<|fim_prefix|>prefix<|fim_suffix|>suffix<|fim_middle|>`; Qwen3-Coder в
  Twinny требует chat-обёртки для instruct-версии (системное сообщение «You
  are a code completion assistant.», user-turn с FIM-промптом).
- **llama.cpp `/infill`** ([README][llama-server-readme]): принимает
  `input_prefix`, `input_suffix`, `input_extra` (массив
  `{filename, text}`) и `prompt` (добавляется после `FIM_MID`); если у модели
  есть `FIM_REPO`/`FIM_FILE_SEP`, применяется repo-level формат
  `<FIM_REP>project<FIM_SEP>file…<FIM_PRE>prefix<FIM_SUF>suffix<FIM_MID>`,
  иначе `input_extra` просто ставится перед FIM-префиксом; флаг
  `--spm-infill` меняет порядок на Suffix/Prefix/Middle.
- **Copilot**: FIM-парадигма официально описана в блоге GitHub: модели
  передаются prefix и suffix; конкретные токены/шаблоны не публикуются
  ([gh-blog-fim]).

### 2.2. Как форматируется контекст

- Continue без `compilePrefixSuffix` добавляет сниппеты комментариями
  `// Path: <relative path>` (`formatSnippets`), объединяя их через перевод
  строки перед текущим файлом ([`formatting.ts`][continue-formatting]).
  Шаблоны с `compilePrefixSuffix` (Codestral multi-file, Qwen multi-file)
  форматируют файлы сами (`+++++ path`, `<|file_sep|>`).
- Twinny добавляет заголовок `// Language: <name> (<id>)` и
  `// Path: <relative>` и контекст `// File: <relative>` для моделей без
  repo-токенов; для Qwen — `<|file_sep|>`, для StarCoder — `<repo_name>`.
  Модели с chat-FIM получают сообщение с требованием начать ответ с
  незаконченного слова (`wordFragment`), а само слово из промпта убирается.

### 2.3. Skills/rules в FIM

Ни один из проверенных FIM-конвейеров не подмешивает skills/rules:

- В исходниках автодополнения Kilo нет импортов/чтения rules или skills;
  единственное упоминание `.kilocodeignore` — это игнор-контроллер
  ([каталог `services/autocomplete`][kilo-autocomplete-dir]).
- Установленный GigaCode держит `docs/non-agent-features/skills-system.md` и
  `rules-and-workflows.md` отдельно от
  `docs/features/autocomplete-implementation-ru.md`; в них описаны настройки
  agent/chat (причём в документации остались незавершённые пункты вроде
  runtime-интеграции skills).
- Continue и Twinny в FIM-промпт кладут только файлы/фрагменты/определения/
  LSP-контекст; правила (`rules`) в Continue относятся к chat/agent-конфигу,
  а не к `AutocompleteTemplate`.

Следствие для нас: не тратить токены FIM на текст скиллов и не смешивать
генерацию `##`-документации с автодополнением; факты о проекте брать из
семантической модели/каталога в компактном виде (сигнатуры, типы, поля,
короткие комментарии `##`), а генерацию документации оставить agent/chat.

### 2.4. Параметры генерации

| Реализация | max tokens | temperature | Прочее |
|---|---|---|---|
| Kilo | 256 (`FIM_MAX_TOKENS`) | 0.2 (из модели) | SSE, `sseMaxRetryAttempts: 1`, захват SSE-ошибки через `onSseError` ([`fim.ts`][kilo-fim]) |
| Continue | из `completionOptions` | 0.01, если не задана ([`CompletionProvider.ts`][continue-provider]) | если модель умеет FIM — `streamFim`, иначе `streamComplete(raw: true)` с шаблоном |
| Twinny | 512 (`numPredictFim`) | 0.2 | stop-слова по диалекту; hosted — не более 4 stop |
| llama.vscode | 128 (`n_predict`) | из настроек сервера/конфигурации | `n_cmpl=3` (несколько вариантов), `n_indent`, `cache_prompt`, `t_max_prompt_ms=500`, `t_max_predict_ms=2500` ([`llama-server.ts`][llama-server]) |

Continue docs отдельно предупреждают: thinking-модели для автодополнения не
рекомендуются (или нужно выключать thinking), а модели вроде GPT-5/Claude без
FIM-обучения дают плохие результаты, даже будучи большими
([continue-docs]). Для локального Qwen это значит: использовать
инструкцию/режим без thinking и FIM-диалект, а не обычный chat-ответ.

---

## 3. Жизненный цикл запроса

### 3.1. Debounce, leading edge и отмена

| Реализация | Дебаунс | Leading edge | Отмена/устаревание |
|---|---|---|---|
| Kilo | адаптивный: старт 300 мс, минимум 150, максимум 1000; после 10 замеров — среднее последних задержек | первый вызов выполняется сразу; дальше trailing | `AbortController` на область (файл/notebook); новый запрос отменяет предыдущий в той же области; при отмене не считается ошибкой ([`AutocompleteInlineCompletionProvider.ts`][kilo-provider]) |
| Continue | 350 мс (`debounceDelay`) | нет, всегда trailing; `force` обходит | `AutocompleteDebouncer` отменяет таймер нового запроса; `AbortController` связан с `CancellationToken`; после стрима проверяется `token.aborted` ([`AutocompleteDebouncer.ts`][continue-debouncer], [`completionProvider.ts`][continue-vsc]) |
| Twinny | 300 мс (`debounceWait`), manual Invoke обходит | нет | `abortCompletion()` на каждый вызов увеличивает `_requestId` и отменяет текущий run; проверки `isStale` (id / токен / версия документа) после каждого `await` ([`provider.ts`][twinny-provider]) |
| llama.vscode | `debounce_ms=0` по умолчанию (опция), для Automatic | нет | проверка `token.isCancellationRequested` после задержки и перед запросом; запросы сериализуются через `isRequestInProgress` с ожиданием 150 мс; `n_cmpl=3` ([`completion.ts`][llama-completion]) |

Kilo дополнительно переиспользует уже идущий pending-запрос, если совпадают
`scope` и `suffix`, а текущий `prefix` начинается с prefix запроса
(`findCoveringPendingRequest`); это дешевле, чем запускать новый FIM
([`inline-utils.ts`][kilo-utils]). Continue переиспользует *стрим*: если
пользователь допечатал символы, совпадающие с началом уже сгенерированного
ответа, `GeneratorReuseManager` продолжает чтение того же генератора, срезая
уже набранное ([`GeneratorReuseManager.ts`][continue-reuse]).

Практический вывод: trailing-дебаунс 300 мс — разумный старт; leading edge
(Kilo) ускоряет первый показ, но увеличивает число запросов на серию быстрых
нажатий и требует аккуратной отмены. Для нас проще и предсказуемее trailing +
ручной вызов без задержки; адаптивный дебаунс можно добавить после появления
статистики задержек.

### 3.2. Кэширование

- **Kilo**: 20 последних записей `{scope, prefix, suffix, text}`; поиск с
  конца; три типа совпадения: `exact`, `partial_typing` (текущий prefix
  расширяет сохранённый, и остаток подсказки начинается с допечатанного) и
  `backward_deletion` (пользователь удалил часть prefix) — при совпадении
  возвращается остаток/дополнение ([`inline-utils.ts`][kilo-utils]). Кэш
  проверяется *до* пропуска по контексту, то есть срабатывает и в середине
  слова.
- **Continue**: `AutocompleteLruCache` на SQLite, 1000 записей, сброс раз в
  30 с; ключ — `prunedPrefix` (без suffix!), поиск самого длинного
  кэшированного префикса, от которого текущий является продолжением, и
  проверка, что сохранённый ответ начинается с остатка; кэш не пишется при
  попадании ([`AutocompleteLruCache.ts`][continue-cache]). Хранение кода на
  диске и отсутствие суффикса в ключе — минусы для наших требований
  приватности/свежести.
- **Twinny**: LRU 50 в памяти, ключ `JSON.stringify([scope, prefix, suffix])`,
  где `scope` включает URI документа, язык, провайдера/модель/эндпоинт,
  шаблон и настройки; по умолчанию кэш выключен
  (`completionCacheEnabled=false`). Плюс «продолжение последней подсказки»:
  если пользователь допечатал начало показанной подсказки и совпала привязка
  к prefix (последние 500 символов, минимум 30) и suffix (первые 500),
  возвращается остаток без запроса ([`cache.ts`][twinny-cache]).
- **llama.vscode**: LRU 250 (`max_cache_keys`) по SHA-256 от
  `inputPrefix|inputSuffix|prompt`; `getCachedCompletion` умеет откатываться по
  префиксу prompt: если сохранён ответ для более короткого prompt, он
  используется, когда `promptCut` является началом сохранённого ответа
  ([`lru-cache.ts`][llama-lru], [`completion.ts`][llama-completion]). После
  ответа llama.vscode делает **два спекулятивных FIM-запроса** — на следующую
  строку/принятие строки — и кладёт их в кэш; для платного API это лишние
  деньги, поэтому нужна отдельная команда «без кэша» (`Ctrl+Shift+L`).
- **Twinny prefetch**: пока подсказка на экране, заранее запрашивается
  следующая строка — но только для локальных серверов (Ollama, LM Studio,
  llama.cpp, loopback OpenAI-compatible), не для hosted API и командных
  gateway; та же политика у прогрева модели (warm-up раз в 4 минуты, пустой
  prompt с `max_tokens=1`, таймаут 120 с)
  ([`provider.ts`][twinny-provider], [`warm-up.ts`][twinny-warmup]).

Для нас: in-memory LRU на 20–50 записей с ключом `scope + prefix + suffix`,
режимы Kilo и продолжение последней подсказки — хороший минимум. Персистентный
кэш на диске не нужен; спекулятивные запросы к DeepSeek API запрещены
(стоимость/латентность), prefetch допустим только для локального Qwen и
опционально.

### 3.3. Многострочность и однострочный режим

- **Continue** ([`shouldCompleteMultiline.ts`][continue-multiline]): опция
  `multilineCompletions: "always" | "never" | "auto"` (по умолчанию `auto`).
  В `auto`: всегда одна строка, если открыт suggest widget
  (`selectedCompletionInfo`), если курсор в однострочном комментарии, а также
  если язык вернул `useMultiline=false` (например, Markdown для списков,
  заголовков, цитат и fenced-блоков). Стрим-генератор в режиме без multiline
  обрывается на первом `\n`, а `processSingleLineCompletion` умеет заменить
  повторённый моделью хвост строки диапазоном до конца строки
  ([`GeneratorReuseManager.ts`][continue-reuse],
  [`processSingleLineCompletion.ts`][continue-singleline],
  [`AutocompleteLanguageInfo.ts`][continue-lang]).
- **Kilo** ([`inline-utils.ts`][kilo-utils]): `applyFirstLineOnly` — чисто
  отображаемая эвристика на готовом ответе: если подсказка не начинается с
  перевода строки, а в prefix текущей строки есть непустой текст с `\w`-словом,
  показывается только первая строка; если подсказка начинается с `\n` или
  текущая строка пустая/из отступов — можно многострочно; если в текущей
  строке нет `\w`-символов, условие вообще не срабатывает. Дополнительно
  `contextualSkip` не запускает новый запрос в середине слова (слово в конце
  prefix длиннее 2 символов или suffix начинается с `[A-Za-z0-9_]`) и в конце
  оператора (`;`, `}`, `)`, `end`, `fi`, `done`, `esac` по языку)
  ([`contextualSkip.ts`][kilo-skip]). Настройка `multilineCompletions` из
  Continue в провайдере Kilo не используется.
- **Twinny**: `multilineCompletionsEnabled=true`, `maxLines=40`; решение
  `getShouldUseMultiline` ([`utils.ts`][twinny-utils]) — многострочно только
  если справа на строке нет текста, узел tree-sitter не string/comment/template
  и либо строка пуста, либо prefix заканчивается открывающим токеном
  `{ ( [ : => = ,`. Стрим (`CompletionStream`) обрывает многострочный ответ
  на пустой строке вне открытой скобки, деденте, достижении первой непустой
  строки суффикса, закрытии скобки/блока или лимите строк; для явных команд
  есть `twinny.suggestLine` и `twinny.suggestLines`
  ([`stream.ts`][twinny-stream], [`package.json`][twinny-package]).
- **llama.vscode**: отдельного режима multi/single-line нет; модель отдаёт до
  `n_cmpl=3` вариантов, а постобработка отбрасывает/обрезает ответы, если
  суффикс строки не пуст: однострочный дубль суффикса отбрасывается, а
  многострочный ответ обрезается до первой строки, если её хвост совпал с
  суффиксом ([`completion.ts`][llama-completion]).

Для Parser3 разумно по умолчанию односрочное дополнение до конца строки;
многострочное — только на пустой строке или после `{`, `(`, `[`, `=>`,
переноса строки, с жёстким лимитом строк (например, 10–20) и обрезкой по
незакрытым конструкциям средствами парсера.

---

## 4. Постобработка и фильтры

### 4.1. Kilo

Редакторский путь после получения полного SSE-ответа вызывает
`postprocessAutocompleteSuggestion` ([`uselessSuggestionFilter.ts`][kilo-filter]):

1. `postprocessCompletion` из вендоренного Continue
   ([`postprocessing/index.ts`][kilo-postproc]): отбросить пустое/пробельное;
   отбросить, если первая непустая строка повторяет строку выше
   (`rewritesLineAbove`, Левенштейн < 10%); отбросить экстремальные повторы
   (≥ 6 строк, LCS-проверка с частотой 1–2, если совпадений > 8 или > 80%);
   для Codestral убрать лишний пробел/перевод строки; для Qwen3 вырезать
   `<think>…</think>` и обрезать крайние `\n`; для Granite убрать эхо начала
   строки; для Mercury при необходимости добавить `\n` перед отступом; для
   Gemini/Gemma убрать `<|file_separator|>`; убрать двойной пробел; снять
   markdown-фенсы (первая строка ```` ``` ````, последняя только из бэктиков).
2. Языковой фильтр: в Kilo зарегистрирован только `markdownFilter`
   ([`markdown.ts`][kilo-md]) — внутри fenced-блока убирает лишние пустые
   строки перед закрывающим ```` ``` ````.
3. Проверка дубликатов ([`uselessSuggestionFilter.ts`][kilo-filter]): точное
   совпадение с концом prefix или началом suffix; совпадение первой строки
   подсказки с последней строкой prefix или последней строки с первой строкой
   suffix для многострочных ответов; повтор одной и той же 30-символьной
   фразы ≥ 3 раз; нормализация частичной строки до полной строки и повторная
   проверка.
4. `contextualSkip` — эвристический пропуск до запроса; `applyFirstLineOnly`
   — обрезка отображения до первой строки.

Чего в редакторском пути Kilo **нет**: удаления перекрытия с suffix на уровне
символов (он не режет стрим по суффиксу), переформатирования отступов и
универсального среза по незакрытым скобкам. `removePrefixOverlap` есть только
в chat-автодополнении. При этом вендоренный Continue-пакет содержит
`BracketMatchingService`, но Kilo использует его лишь косвенно (через
языковые `charFilters` Continue, если они подключены; в Kilo редакторский путь
его не вызывает).

### 4.2. Continue

Стрим-конвейер ([`StreamTransformPipeline.ts`][continue-pipeline]):

1. `stopAtStopTokens` — обрыв по стоп-словам шаблона, `/src/`,
   `#- coding: utf-8`, ```` ``` ````, `diff --git`, плюс артефакты
   StarCoder2.
2. `stopAtStartOf` — обрыв, когда начало ответа (20 символов, эвристика
   `1.5×` — 30 символов) совпадает с началом `trimStart()`-суффикса; это
   защита от повторения текста после курсора (для короткого суффикса < 20
   символов не применяется).
3. Языковые `charFilters`: для JSON — `BracketMatchingService` останавливает
   поток на несовпадающей закрывающей скобке с учётом уже открытых в
   prefix/suffix скобок и кавычек
   ([`BracketMatchingService.ts`][continue-bracket],
   [`charStream.ts`][continue-char]).
4. Построчные фильтры ([`lineStream.ts`][continue-line]): стоп на маркерах
   `# End of file.`, `<STOP EDITING HERE`, `<|/updated_code|>`,
   ```` ``` ```` и на точном совпадении строки под курсором; стоп после 3
   подряд одинаковых строк; удаление пустых комментариев и строки
   `// Path: …`; снятие первого `<COMPLETION>`; запрет двойного перевода
   строки; YAML-фильтр (один элемент списка, без повторного ключа); стоп по
   похожести на строку под курсором (`Levenshtein < 10%`, строки > 4
   символов); `showWhateverWeHaveAtXMs` — через 150 мс после первой непустой
   строки перестать отдавать новые строки; внешний таймаут
   `modelTimeout * 2.5 = 375 мс` полностью останавливает генератор
   ([`CompletionStreamer.ts`][continue-streamer]).
5. `postprocessCompletion` после стрима
   ([`postprocessing/index.ts`][continue-postproc]): пустые/пробельные,
   повтор строки выше, экстремальные повторы, правки
   Codestral/Qwen3/Granite/Mercury/Gemini, двойной пробел, markdown-фенсы.
6. В VS Code [`completionProvider.ts`][continue-vsc] дополнительно:
   `completeBracketPairs = true`; в однострочном режиме
   `processSingleLineCompletion` через `diffWords` решает, вставлять ли текст,
   заменять ли диапазон до конца строки; в многострочном — диапазон
   расширяется до конца строки; при `selectedCompletionInfo` ответ
   предваряется выбранным текстом и получает его диапазон.
7. `shouldPrefilter` ([`prefiltering/index.ts`][continue-prefilter]): отключает
   файл по `disable`, `config.json`, `disableInFiles`, `.continueignore`
   (глобальный и workspace), `*.prompt`, а также файл без имени и содержимого.
   `errorsShown` дедуплицирует показ ошибок, `ERRORS_TO_IGNORE` скрывает
   ожидаемые обрывы Ollama.

### 4.3. Twinny

Стрим ([`stream.ts`][twinny-stream]) и форматтер
([`formatter.ts`][twinny-formatter]) дают наиболее полный открытый набор
практик:

- Стрим режет по стоп-словам, снимает открывающий markdown-фенс и
  останавливается на закрывающем (для chat-FIM Qwen3), отбрасывает
  пробельный ответ длиннее 250 символов (`FIM_MAX_EMPTY_COMPLETION_CHARS`),
  проверяет `wordFragment` (ответ обязан начинаться с него, иначе
  отбрасывается), считает глубину скобок с игнором строк и `//`-комментариев,
  останавливается на пустой строке вне открытой скобки, деденте, строке
  суффикса, закрытии блока или `maxLines`, в однострочном режиме — на первом
  переводе строки.
- Форматтер: срезает эхо prefix (`const x = foo(` → `const x = foo(a)`),
  обрезает на первой лишней закрывающей скобке (с учётом кавычек), убирает
  эхо заголовков промпта (`// File:`, `// Language:`), отбрасывает точный дубль
  одной из 1–3 следующих строк, лишние кавычки и кавычки в середине слова,
  запрещает перевод строки в середине строки (если справа есть текст), удаляет
  самое длинное перекрытие конца ответа с началом `textAfterCursor` (с
  сохранением закрывающей скобки, если ответ сам открыл пару), отбрасывает
  ответ, если он начинается как суффикс и совпадает с ним по ≥ 3 непустым
  символам (переписывание суффикса), отбрасывает ответ в середине слова,
  отбрасывает ответ с похожестью > 0.6 на текст справа от курсора, снимает
  ведущий отступ, если редактор уже поставил отступ, и убирает пустой ответ.

### 4.4. llama.vscode

Постобработка в [`completion.ts`][llama-completion]: удаляет хвостовые пустые
строки; отбрасывает пустой ответ и однострочный дубль суффикса строки; если
суффикс строки не пуст, обрезает многострочный ответ до первой строки;
отбрасывает ответ, если он повторяет следующие строки документа (полностью
или построчно); при совпадении первой строки ответа с первой непустой
строкой ниже курсора — отбрасывает/обрезает; для ведущих пробелов/табов
вычисляет `spacesToRemove`, чтобы не дублировать отступ; отдаёт несколько
вариантов (`n_cmpl`) для переключения. Языковые настройки — только
включение/выключение языка, без сложных фильтров.

### 4.5. Что важно для Parser3

- Регэкспы `contextualSkip` Kilo (`;`, `}`, `)`, `end`) и английские
  line-фильтры Continue заточены под другие языки; для Parser3 их нужно
  заменить проверками по нашему AST: не предлагать внутри комментария/строки
  без явной команды, не дублировать уже закрытую конструкцию, учитывать
  `^`-вызовы, `$`-переменные, `{...}`-блоки и `@`-директивы.
- Безопасный общий минимум: срез по стоп-токенам и началу суффикса, снятие
  code fences, удаление точных дублей соседних строк и повторов, срез лишних
  закрывающих скобок, ограничение пустого ответа (250 символов), запрет
  середины слова (либо явный ручной триггер), снятие эха префикса, удаление
  перекрытия с суффиксом (Twinny-подход), ограничение `maxLines` и хвостовых
  пробелов.
- Отступы: ни один из конвейеров не делает полноценный reindent; Twinny лишь
  снимает ведущий отступ, если редактор уже его поставил, а Kilo/Continue
  правят точечные артефакты моделей. Для Parser3 лучше нормализовать первую
  строку под текущий отступ и не пытаться переписывать отступы внутри
  сгенерированного блока без парсера.

---

## 5. Ошибки, деградация, стоимость и телеметрия

### 5.1. Kilo/GigaCode

`ErrorBackoff` ([`ErrorBackoff.ts`][kilo-backoff]):

- `401`, `402`, `403` — **fatal**: все запросы блокируются до явного сброса
  (смена ключа/вход/выход/смена организации/подключение backend); пользователю
  показывается одно уведомление за эпизод; для `402` раз в 5 минут делается
  лёгкая проверка баланса через `profile()`, и при положительном балансе
  backoff сбрасывается ([`AutocompleteInlineCompletionProvider.ts`][kilo-provider]).
- `429`, `5xx` — **retriable**: экспоненциальная задержка
  `2s * 2^(failures-1)` с потолком 120 с; после 5 подряд ошибок открывается
  circuit breaker на 5 минут, затем допускается одна проба.
- Прочие/сетевые/abort — **transient**: состояние не меняется; abort
  ожидаем и не считается ошибкой.
- Успешный запрос сбрасывает всё состояние; SSE-ошибки перехватываются
  `onSseError` (SDK иначе молча завершает поток), `sseMaxRetryAttempts: 1`.

GigaCode в документации описывает ту же схему: временные 429/5xx с
экспоненциальной задержкой и джиттером, фатальные 402/401/403 с блокировкой и
разовым уведомлением, восстановление при смене auth, подключении, пополнении
баланса или успешном запросе (локальный снимок:
`docs/features/autocomplete-implementation-ru.md`). В бандле GigaCode
присутствуют класс backoff и разовое уведомление о фатальной ошибке (имена
минифицированы). Kilo также раз в сессию считает стоимость и число подсказок
для статус-бара и отправляет телеметрию.

### 5.2. Continue

- Нет circuit breaker и повторов на уровне автодополнения: ошибки ловятся в
  `CompletionProvider`, ожидаемые обрывы (`unexpected server status`,
  `operation was aborted`) игнорируются, остальные один раз показываются через
  `_onError` (дедупликация по тексту ошибки) ([`CompletionProvider.ts`][continue-provider]).
- Отмена запроса — не ошибка; после стрима проверяется `token.aborted`.
- В VS Code статус-бар показывает `Enabled` / `Disabled` / `Paused`, ошибку
  конфигурации (`$(alert) Continue (config error)`), есть опция
  `pauseTabAutocompleteOnBattery` ([`statusBar.ts`][continue-vsc-status]).
- Continue собирает анонимную телеметрию по умолчанию (настройка
  `continue.telemetryEnabled` в `package.json`), а `AutocompleteLoggingService`
  пишет dev-данные об исходах (accepted/rejected через 10 с, время, модель,
  cacheHit, размеры) ([`AutocompleteLoggingService.ts`][continue-logging]).

### 5.3. Twinny

- Таймаут стрима 30 с: при таймауте **сохраняется уже полученный частичный
  ответ** (`stream.finish()`), а отмена редактором возвращает пустой ответ;
  освобождение GPU/соединения через `abort()` ([`provider.ts`][twinny-provider]).
- Ошибки провайдеров классифицируются и переводятся в понятные сообщения
  (нет соединения, 401, нет модели, rate limit, таймаут, слишком длинный
  контекст) ([`errors.ts`][twinny-errors]); предупреждение о конфликте
  fetch/ReadableStream с другими AI-расширениями показывается через
  `notifyKnownErrors` ([`utils.ts`][twinny-utils]).
- Нет circuit breaker/backoff в автодополнении; статус-бар показывает
  спиннер при активной генерации и провайдера/модель в покое; стоп-клавиша
  относится к chat/edit, а не к completion ([`status-bar.ts`][twinny-status],
  [`generations.ts`][twinny-gen]).
- Экономия зашита в политику: warm-up и prefetch только для локальных
  серверов/loopback; для hosted stop-последовательности режутся до 4 (лимит
  OpenAI completions API) ([`fim-dialects.ts`][twinny-dialects],
  [`warm-up.ts`][twinny-warmup]).

### 5.4. llama.vscode

- Ошибки запроса показываются диалогом (`showInformationMessage`), при
  отсутствии эндпоинта предлагается выбрать модель или выключить
  дополнения; статус-бар выводит «thinking…», число токенов/кэша и тайминги
  (`prompt_ms`, `predicted_ms`) ([`statusbar.ts`][llama-status],
  [`llama-server.ts`][llama-server]).
- Отдельный health-check есть в настройках (`health_check_interval_s=30`,
  по умолчанию выключен), но в пути автодополнения нет backoff/повторов.
- Стоимость не отслеживается (предполагается локальный сервер), но
  спекулятивные запросы и `n_cmpl=3` увеличивают нагрузку.

### 5.5. Copilot и VS Code

- VS Code docs: при «metered connection» встроенный Copilot не запускает новые
  автоматические запросы ghost text/next edit, но уже начатые продолжаются;
  ручной триггер работает. Это поведение **только встроенного провайдера** и
  не меняет поведение локальных/сторонних провайдеров
  ([vs-ghost]). Для нашего расширения это значит: если хотим уважать
  metered-режим, проверку нужно делать самим (или не обещать её).
- `editor.inlineSuggest.minShowDelay` по умолчанию 0; snooze в Copilot
  увеличивает паузу на 5 минут за нажатие; есть `github.copilot.enable` по
  языкам ([vs-ghost], [copilot-docs]).
- Телеметрия Kilo: события `completion.requested` (отключено из-за >50%
  объёма событий PostHog), `completion.suggestion.filtered`,
  `completion.cache.hit`, `completion.llm.request.completed/failed`,
  `completion.accept`, `completion.unique_suggestion.shown` (только если
  подсказка видна ≥ 300 мс) ([`AutocompleteTelemetry.ts`][kilo-telemetry]).
  Для нашей карты телеметрия запрещена; полезная часть — локальный учёт
  показов/принятий/задержек без отправки, если понадобится для отладки.

---

## 6. UX, команды и конфликты с LSP/другими провайдерами

### 6.1. Команды, клавиши, настройки

| Расширение | Включение по умолчанию | Автотриггер | Ручной запуск | Отмена/переключение | Приём | Настройки/статус |
|---|---|---|---|---|---|---|
| Kilo @31dbe86 | `enableAutoTrigger=true`, `enableSmartInlineTaskKeybinding=false`, `enableChatAutocomplete=false` | провайдер регистрируется только при `enableAutoTrigger && !snoozed` ([`AutocompleteServiceManager.ts`][kilo-manager]) | команда `autocomplete.generateSuggestions`; `Ctrl/Cmd+L` при smart keybinding | `Esc` → `editor.action.inlineSuggest.hide`, контекст `hasSuggestions=false`; `next/previous` в upstream нет | `Tab` (VS Code) | статус-бар: модель, провайдер, стоимость сессии, число подсказок, `(snoozed)`; code action «Generate Suggested Edits»; `snoozeUntil` читается, но `snooze()` в upstream нет ([`AutocompleteStatusBar.ts`][kilo-status], [`package.json`][kilo-package]) |
| GigaCode 26.11.92 | те же 3 настройки, `enableAutoTrigger=true` | то же, селектор `{scheme:"file"}` | `gigacode.new.autocomplete.generateSuggestions` | `Esc`; `gigacode.new.autocomplete.next/previous` → `editor.action.inlineSuggest.showNext/showPrevious`; `snooze(seconds)` | `Tab` | статус-бар со snooze; модель берётся из gateway-конфигурации (`bG.completion.models`) (локальный снимок: `package.json`, `dist/extension.js`) |
| Continue | `continue.enableTabAutocomplete=true` | по настройке VS Code `editor.inlineSuggest.enabled`; `continue.pauseTabAutocompleteOnBattery=false` | `continue.forceAutocomplete` (`Cmd/Ctrl+Alt+Space`) обходит дебаунс | статус-бар `Enabled→Disabled→Paused`; `continue.toggleTabAutocompleteEnabled` (`Cmd/Ctrl+K, Cmd/Ctrl+A`) | `Tab`; `acceptNextLine` — встроенная команда VS Code | статус-бар кликабельный → меню конфигурации; ошибки конфигурации в статус-баре ([`package.json`][continue-vsc-package], [`statusBar.ts`][continue-vsc-status]) |
| Twinny | `twinny.enabled=true`, `autoSuggestEnabled=true`, `multilineCompletionsEnabled=true`, `maxLines=40`, `contextLength=100`, `debounceWait=300`, `fileContextEnabled=false`, `recentEditsEnabled=true`, `lspContextEnabled=true`, `completionCacheEnabled=false`, `numPredictFim=512` | да, если `autoSuggestEnabled` | `Alt+\` → `editor.action.inlineSuggest.trigger`; команды `twinny.suggestLine/suggestLines`; язык включается `enabledLanguages` (`*` по умолчанию) | каждый вызов провайдера отменяет предыдущий; `stopGeneration` — только chat/edit | `Tab`; вручную задаются клавиши для `suggestLine/suggestLines` | статус-бар: спиннер/модель/провайдер/«Auto-suggest off»; клик — меню ([`package.json`][twinny-package], [`status-bar.ts`][twinny-status]) |
| llama.vscode | `auto=true`, `debounce_ms=0`, `n_prefix=256`, `n_suffix=64`, `n_predict=128`, `max_line_suffix=8`, `max_cache_keys=250`, `max_parallel_completions=3`, `show_info=true` | да, кроме длинного суффикса строки | `Ctrl+L` (`extension.triggerInlineCompletion`); `Ctrl+Shift+L` — без кэша | запросы сериализуются; `extension.selectNextSuggestion/Previous` на `Alt+]`/`Alt+[` | `Tab` commit; `Shift+Tab` — первая строка; `Ctrl+Right` — первое слово | статус-бар с `c:` токенами, `p:`/`g:` таймингами, `t:` задержкой, кэшем; меню `Ctrl+Shift+M` ([`package.json`][llama-package], [`architect.ts`][llama-architect]) |
| Copilot / VS Code | `github.copilot.enable` по языкам | да, если включено; metered-сеть блокирует только авто-запросы | команда Trigger Inline Suggestion (в VS Code можно назначить клавишу) | hover-кнопки next/prev или `Alt+]`/`Alt+[`; `Esc` — отклонить; snooze +5 мин | `Tab`; принять слово (`Cmd/Ctrl+→`) или строку (`editor.action.inlineSuggest.acceptNextLine`) | `editor.inlineSuggest.showToolbar`, `fontFamily`, `syntaxHighlightingEnabled`, `minShowDelay` ([copilot-docs], [vs-ghost]) |

### 6.2. Suggest widget LSP и другие inline-провайдеры

- VS Code при открытом меню IntelliSense передаёт
  `context.selectedCompletionInfo`. Если поле задано, inline-подсказка
  **обязана** начинаться с выбранного текста и использовать тот же диапазон,
  иначе не показывается; провайдер вызывается заново при смене выбранного
  пункта (это дословно цитирует VS Code API комментарий в
  [`completionProvider.ts`][continue-vsc]).
- Continue при открытом `selectedCompletionInfo`: требует, чтобы пользователь
  ввёл ≥ 4 символов и `text.startsWith(typedText)`, затем возвращает
  `selectedCompletionInfo.text + completion` с диапазоном
  `selectedCompletionInfo.range` ([`completionProvider.ts`][continue-vsc]).
- Twinny делает то же, но без порога в 4 символа: пересчитывает
  prefix/suffix так, будто выбранный пункт уже введён, и возвращает
  `InlineCompletionItem(selected.text + text, selected.range)`; в комментарии
  прямо указано, что иначе VS Code скрывает подсказку
  ([`provider.ts`][twinny-provider]).
- Kilo и llama.vscode `selectedCompletionInfo` игнорируют (Kilo принимает
  `_context`, llama.vscode — `context` только для `triggerKind`): их
  ghost-text, вероятно, не конкурирует с открытым suggest widget, но мы не
  проверяли это эмпирически — это потенциальная зона для нашего UX-теста.
- Continue docs прямо советуют отключать другие completion-провайдеры
  (например, Copilot), так как они могут мешать ([continue-docs]).
- Kilo пошёл дальше: при `github.copilot.completions.enabled` на `Ctrl+L`
  вместо запуска показывает диалог несовместимости с кнопками «отключить
  Copilot» (`github.copilot.completions.disable`) или «отключить
  автодополнение Kilo» ([`AutocompleteServiceManager.ts`][kilo-manager],
  [`index.ts`][kilo-index]). Это работает, но навязчиво и завязано на
  конкретный ID расширения; для нас лучше документация + настройка
  «не показывать, пока открыт suggest widget»/аккуратная обработка
  `selectedCompletionInfo`, чем автоматическое отключение чужого расширения.

Для нашего расширения с собственным LSP меню подсказок — ключевой сценарий:
нужно либо корректно продолжать выбранный пункт (как Continue/Twinny), либо
явно не показывать ghost text при открытом `selectedCompletionInfo`, чтобы не
спорить с существующим LSP-автодополнением. Детали API и ограничений VS Code
собраны в тикете [#525](https://github.com/unhandled-exception/parser3-apus/issues/525).

---

## 7. Что берём и что не берём для parser3-apus

### 7.1. Берём

1. **Контекст как бюджет, а не «весь проект».** Стартовый бюджет 1024–2048
   токенов, доли prefix ~30%, suffix ~20%, остальное — сниппеты; резать по
   строкам/AST и добавлять токен-буфер (~10). Для Parser3/PF2 наполнять
   сниппеты из семантической модели и каталога: сигнатуры методов/классов
   вокруг курсора, определения используемых имён, поля/константы, ближайшие
   `##`-комментарии, недавние правки (diff-хунки), открытые/импортируемые
   файлы проекта. Игнор-правила и запрет файлов вне workspace — fail-closed;
   таймауты на источники 50–150 мс.
2. **FIM-диалекты для целевых провайдеров.** DeepSeek hosted: beta
   `/completions` с `prompt` + `suffix`, явная `temperature ~0.2`, `stop` из
   своих маркеров/фенсов, поток SSE. Локальный Qwen: `<|fim_prefix|>…` или
   llama.cpp `/infill` с `input_prefix`/`input_suffix`/`input_extra`;
   автоопределение диалекта по имени модели + ручной override. Не смешивать
   chat-only модели с FIM-шаблоном без явной chat-обёртки.
3. **Trailing debounce 300 мс + ручной вызов без задержки.** Отмена
   предыдущего запроса через `AbortController`, проверка
   `CancellationToken`/версии документа/идентификатора запроса после каждого
   `await`; один активный запрос на документ; адаптивный дебаунс (150–1000 мс
   по среднему 10 задержек, как Kilo) — опционально после накопления
   статистики, не в первой версии.
4. **In-memory LRU 20–50** с ключом `scope + prefix + suffix` (scope: URI,
   язык, модель, эндпоинт, настройки) и тремя режимами Kilo (`exact`,
   `partial_typing`, `backward_deletion`); дополнительно — продолжение
   последней подсказки, если пользователь допечатал её начало (Twinny-якорь
   500/30). Кэш выключен по умолчанию не обязателен, но только память, без
   SQLite.
5. **Постобработка:** срез по стоп-токенам и началу суффикса, снятие
   markdown-фенсов, удаление эха префикса, перекрытия с суффиксом (Twinny),
   точных дублей соседних строк и повторов (Levenshtein < 10%, 3 повтора
   подряд/30-символьная фраза), обрезка на лишней закрывающей скобке (с
   учётом строк), отказ при пустом/пробельном ответе > 250 символов,
   ограничение `maxLines`, нормализация первой строки под отступ, отказ
   показывать в середине слова; для Parser3 — контекстный skip и проверки
   закрытия конструкций по AST, а не по regex из JS/Python.
6. **Многострочность по умолчанию выключена/ограничена:** одна строка, кроме
   пустой строки или позиции после `{`, `(`, `[`, `=>`, `:` с пустым хвостом
   строки; лимит 10–20 строк; в `selectedCompletionInfo` — только одна строка
   и продолжение выбранного пункта.
7. **Ошибки:** классификация 401/403 (fatal, блок до смены ключа),
   402/429/5xx (временные: экспоненциальный backoff 2 с → 2 мин с джиттером,
   circuit breaker после 5 подряд ошибок и cooldown 5 мин), один in-flight;
   таймаут запроса (например, 5 с для hosted, 15–30 с для локальной холодной
   модели) с сохранением валидного частичного ответа по возможности; одно
   уведомление на фатальную ошибку, статус-бар/пункт меню для состояния
   «ошибка/офлайн»; никаких модальных диалогов на каждый ввод. Без
   телеметрии и без сетевых проверок баланса; локальный счётчик подсказок/
   токенов (если провайдер вернул usage) — максимум в tooltip статус-бара.
8. **UX:** выключено по умолчанию (`parser3.autocomplete.enabled=false`),
   публичный opt-in; настройки: endpoint/модель/ключ (SecretStorage), язык
   (per-language map), debounce, maxTokens, temperature, multiline/maxLines,
   статус-бар с состоянием и снузом (5/15/30 мин), ручная команда без
   дебаунса, отмена `Esc`, приём слова/строки стандартными командами VS Code,
   code action/контекстное меню для ручного запуска. С own LSP suggest widget:
   обрабатывать `selectedCompletionInfo` по контракту VS Code или не
   показывать ghost text, пока меню открыто; не отключать чужие расширения
   автоматически, только документация/настройка.

### 7.2. Не берём

- **Провайдер-шлюз и CLI-backend** Kilo/GigaCode (`/kilo/fim`, аккаунт,
  баланс, организации, телеметрия, статус-бар со стоимостью) — у нас прямой
  OpenAI-совместимый endpoint и ключ в `SecretStorage`; никаких проверок
  баланса.
- **Вендоринг Continue целиком** (tree-sitter-грамматики десятков языков,
  Apache 2.0, сотни файлов, SQLite-кэш) — у нас уже есть свой парсер и LSP;
  переносить нужно идеи, а не код.
- **Включение по умолчанию** (у Kilo/GigaCode/Continue/Twinny автотриггер
  включён по умолчанию) — противоречит решению карты: публичная возможность
  выключена по умолчанию.
- **Телеметрия и PostHog-события** Kilo/GigaCode, включая отключённые
  «из-за объёма» события запросов; нам разрешён только локальный учёт без
  отправки.
- **Персистентный кэш промптов/ответов** на диске (Continue SQLite,
  ключ только по prefix) — приватность и риск устаревшего суффикса.
- **Спекулятивные FIM-запросы** (llama.vscode — два запроса на будущие
  строки; Twinny prefetch) для DeepSeek API; для локального Qwen prefetch и
  warm-up можно добавить позже отдельной опцией, только для loopback/локальных
  серверов.
- **Копирование эвристик под другие языки** (`;}`-терминаторы,
  `topLevelKeywords`, английские line-фильтры, `// Path`) без адаптации под
  Parser3/PF2.
- **Автоматическое отключение Copilot** и popup-конфликты (Kilo) — вместо
  этого корректное поведение с `selectedCompletionInfo` и предупреждение в
  документации.
- **Skills/rules в FIM-промпте** и попытка «встроить документацию» в
  автодополнение: это удлиняет промпт и не влияет на качество FIM; генерация
  `##`-документации остаётся в agent/chat-контуре.

### 7.3. Подводные камни (сводно)

1. **Зависимость от одной модели/диалекта.** Kilo удалил всю функцию, когда
   Mistral отозвал Codestral ([PR #16698][kilo-remove-pr]); нужен
   конфигурируемый диалект и тесты минимум на DeepSeek и Qwen.
2. **SSE-клиент может молча проглотить HTTP-ошибку.** Kilo пришлось явно
   ловить `onSseError` и бросать ошибку, иначе `ErrorBackoff` не срабатывал
   ([`fim.ts`][kilo-fim]).
3. **Сбор контекста на каждое нажатие.** Без таймаутов и LRU-кэшей чтение
   файлов/LSP/tree-sitter добавляет задержку; Kilo отбрасывает файловые
   сниппеты при таймауте игнора, Continue/Twinny ограничивают каждый источник.
4. **Нестабильное начало промпта.** Сдвиг окна prefix на строку при каждом
   вводе ломает prompt-cache; Twinny использует шаговое окно и стабильный
   порядок блоков, Continue — фиксированные приоритеты и буфер токенов.
5. **Конфликт с suggest widget.** Без обработки `selectedCompletionInfo`
   ghost text скрывается или спорит с LSP; Continue тратит на это отдельную
   проверку ≥ 4 символов, Twinny пересчитывает prefix под выбранный пункт.
6. **Перекрытие с суффиксом и повторы.** Модель часто повторяет текст после
   курсора, зацикливается на фразах или переписывает суффикс; нужны
   `stopAtStartOf`, `removeDuplicateText`, `skipRewrittenSuffix`, лимиты
   повторов и отсечение пустых ответов.
7. **Стоимость и приватность кэша/контекста.** Персистентный кэш Continue
   хранит код на диске; спекулятивные запросы llama.vscode и prefetch Twinny
   для hosted API увеличивают счёт; clipboard/git diff/открытые файлы нужно
   явно включать и фильтровать по ignore-правилам.
8. **Холодный старт локальной модели.** Twinny прогревает локальные модели
   раз в 4 минуты и таймаутит через 30 с; для локального Qwen стоит
   предусмотреть отдельный таймаут и индикатор загрузки, не показывая
   ошибку при первом запросе.

---

## 8. Сводная таблица чисел

| Параметр | Kilo/GigaCode | Continue | Twinny | llama.vscode |
|---|---|---|---|---|
| Debounce | 300 → 150–1000 адаптивно (10 задержек) | 350 мс | 300 мс | 0 по умолчанию (опция) |
| Контекст | 2048 токенов (30/20/60) | 1024 токена (30/20/60) + финальный лимит | 100 строк (85/15), 12000/3000 симв. | 256/64 строки |
| Сниппеты | 20 открытых файлов (читать 10 / использовать 5), visited 3×3×20 строк, edited 3×2 мин, imports LRU 10 | те же + diff-код выключен | 3 файла/6000 симв., 6 хунков/2500 симв./10 мин, LSP 20/2000/150 мс, defs 4/2500/250 мс | кольцо 16×64 строки, Jaccard 0.9, очередь 16 |
| Кэш | 20 записей, 3 режима | SQLite LRU 1000, flush 30 с | LRU 50 (выкл. по умолч.) + continuation | LRU 250, SHA-256 |
| Ответ | max 256, temp 0.2 | temp 0.01 по умолч. | max 512, temp 0.2 | n_predict 128, n_cmpl 3 |
| Таймауты | — (backoff 2 с→2 мин; CB 5 ошибок/5 мин) | стрим 150/375 мс | стрим 30 с | `t_max_prompt_ms=500`, `t_max_predict_ms=2500` |
| Многострочность | обрезка 1-й строкой по эвристике | auto/always/never + язык/IntelliSense | tree-sitter + maxLines 40 | постобработка по суффиксу строки |
| Стоимость/телеметрия | стоимость в статус-баре, PostHog | анонимная телеметрия + dev-лог | без телеметрии в completion, локальные проверки | тайминги в статус-баре |

---

## 9. Открытые вопросы и ограничения

1. **DeepSeek hosted FIM**: official docs показывают beta `/completions` с
   `model` `deepseek-flash`/`deepseek-v4-pro`, но нужно проверить на нашем
   аккаунте/эндпоинте, доступны ли эти модели на FIM и поддерживают ли они
   `stop`/`stream` в нужной комбинации; отдельно проверить, не выгоднее ли
   локальный Qwen через llama.cpp `/infill`.
2. **Qwen local**: выбрать транспорт — `/infill` (llama.cpp, `input_extra`,
   `cache_prompt`) или OpenAI-совместимый `/v1/completions` с FIM-токенами;
   поведение `--spm-infill` и chat-режима Qwen3-Coder проверить на реальном
   сервере.
3. **Собственный LSP suggest widget**: нужно решить, продолжать выбранный
   пункт (`selectedCompletionInfo`) или подавлять ghost text при открытом
   меню; эмпирически проверить оба варианта в VS Code с нашим LSP.
4. **Cursor**: официальные docs недоступны из региона (403), поэтому
   практики Cursor в отчёте не описаны; если нужен разбор Cursor Tab, нужен
   доступный первичный источник (docs/репозиторий) или отдельное решение не
   использовать его.
5. **Метрики качества**: ни один источник, кроме GitHub блога (A/B по FIM
   +10% и neighboring tabs +5%), не публикует воспроизводимых метрик
   принятия; для нас нужны детерминированные счётчики (показы/принятия/
   отмены/ошибки/латентность) без телеметрии и без порогов времени в CI —
   в соответствии с `docs/agents/performance.md`.

---

[референсы ниже]

[kilo-provider]: https://github.com/Kilo-Org/kilocode/blob/31dbe8680505c44810332d7a0ca03c3dd7dc1437/packages/kilo-vscode/src/services/autocomplete/classic-auto-complete/AutocompleteInlineCompletionProvider.ts
[kilo-utils]: https://github.com/Kilo-Org/kilocode/blob/31dbe8680505c44810332d7a0ca03c3dd7dc1437/packages/kilo-vscode/src/services/autocomplete/classic-auto-complete/inline-utils.ts
[kilo-fim]: https://github.com/Kilo-Org/kilocode/blob/31dbe8680505c44810332d7a0ca03c3dd7dc1437/packages/kilo-vscode/src/services/autocomplete/fim.ts
[kilo-template]: https://github.com/Kilo-Org/kilocode/blob/31dbe8680505c44810332d7a0ca03c3dd7dc1437/packages/kilo-vscode/src/services/autocomplete/continuedev/core/autocomplete/templating/AutocompleteTemplate.ts
[kilo-params]: https://github.com/Kilo-Org/kilocode/blob/31dbe8680505c44810332d7a0ca03c3dd7dc1437/packages/kilo-vscode/src/services/autocomplete/continuedev/core/util/parameters.ts
[kilo-backoff]: https://github.com/Kilo-Org/kilocode/blob/31dbe8680505c44810332d7a0ca03c3dd7dc1437/packages/kilo-vscode/src/services/autocomplete/classic-auto-complete/ErrorBackoff.ts
[kilo-skip]: https://github.com/Kilo-Org/kilocode/blob/31dbe8680505c44810332d7a0ca03c3dd7dc1437/packages/kilo-vscode/src/services/autocomplete/classic-auto-complete/contextualSkip.ts
[kilo-filter]: https://github.com/Kilo-Org/kilocode/blob/31dbe8680505c44810332d7a0ca03c3dd7dc1437/packages/kilo-vscode/src/services/autocomplete/classic-auto-complete/uselessSuggestionFilter.ts
[kilo-postproc]: https://github.com/Kilo-Org/kilocode/blob/31dbe8680505c44810332d7a0ca03c3dd7dc1437/packages/kilo-vscode/src/services/autocomplete/continuedev/core/autocomplete/postprocessing/index.ts
[kilo-remove-overlap]: https://github.com/Kilo-Org/kilocode/blob/31dbe8680505c44810332d7a0ca03c3dd7dc1437/packages/kilo-vscode/src/services/autocomplete/continuedev/core/autocomplete/postprocessing/removePrefixOverlap.ts
[kilo-md]: https://github.com/Kilo-Org/kilocode/blob/31dbe8680505c44810332d7a0ca03c3dd7dc1437/packages/kilo-vscode/src/services/autocomplete/classic-auto-complete/language-filters/markdown.ts
[kilo-filtering]: https://github.com/Kilo-Org/kilocode/blob/31dbe8680505c44810332d7a0ca03c3dd7dc1437/packages/kilo-vscode/src/services/autocomplete/continuedev/core/autocomplete/templating/filtering.ts
[kilo-snippets]: https://github.com/Kilo-Org/kilocode/blob/31dbe8680505c44810332d7a0ca03c3dd7dc1437/packages/kilo-vscode/src/services/autocomplete/continuedev/core/autocomplete/snippets/getAllSnippets.ts
[kilo-opened]: https://github.com/Kilo-Org/kilocode/blob/31dbe8680505c44810332d7a0ca03c3dd7dc1437/packages/kilo-vscode/src/services/autocomplete/continuedev/core/autocomplete/templating/formatOpenedFilesContext.ts
[kilo-pipeline]: https://github.com/Kilo-Org/kilocode/blob/31dbe8680505c44810332d7a0ca03c3dd7dc1437/packages/kilo-vscode/src/services/autocomplete/classic-auto-complete/getProcessedSnippets.ts
[kilo-context]: https://github.com/Kilo-Org/kilocode/blob/31dbe8680505c44810332d7a0ca03c3dd7dc1437/packages/kilo-vscode/src/services/autocomplete/continuedev/core/autocomplete/context/ContextRetrievalService.ts
[kilo-root]: https://github.com/Kilo-Org/kilocode/blob/31dbe8680505c44810332d7a0ca03c3dd7dc1437/packages/kilo-vscode/src/services/autocomplete/continuedev/core/autocomplete/context/root-path-context/RootPathContextService.ts
[kilo-imports]: https://github.com/Kilo-Org/kilocode/blob/31dbe8680505c44810332d7a0ca03c3dd7dc1437/packages/kilo-vscode/src/services/autocomplete/continuedev/core/autocomplete/context/ImportDefinitionsService.ts
[kilo-recent-edited]: https://github.com/Kilo-Org/kilocode/blob/31dbe8680505c44810332d7a0ca03c3dd7dc1437/packages/kilo-vscode/src/services/autocomplete/continuedev/core/vscode-test-harness/src/autocomplete/recentlyEdited.ts
[kilo-visited]: https://github.com/Kilo-Org/kilocode/blob/31dbe8680505c44810332d7a0ca03c3dd7dc1437/packages/kilo-vscode/src/services/autocomplete/continuedev/core/vscode-test-harness/src/autocomplete/RecentlyVisitedRangesService.ts
[kilo-telemetry]: https://github.com/Kilo-Org/kilocode/blob/31dbe8680505c44810332d7a0ca03c3dd7dc1437/packages/kilo-vscode/src/services/autocomplete/classic-auto-complete/AutocompleteTelemetry.ts
[kilo-manager]: https://github.com/Kilo-Org/kilocode/blob/31dbe8680505c44810332d7a0ca03c3dd7dc1437/packages/kilo-vscode/src/services/autocomplete/AutocompleteServiceManager.ts
[kilo-index]: https://github.com/Kilo-Org/kilocode/blob/31dbe8680505c44810332d7a0ca03c3dd7dc1437/packages/kilo-vscode/src/services/autocomplete/index.ts
[kilo-status]: https://github.com/Kilo-Org/kilocode/blob/31dbe8680505c44810332d7a0ca03c3dd7dc1437/packages/kilo-vscode/src/services/autocomplete/AutocompleteStatusBar.ts
[kilo-package]: https://github.com/Kilo-Org/kilocode/blob/31dbe8680505c44810332d7a0ca03c3dd7dc1437/packages/kilo-vscode/package.json
[kilo-gateway-autocomplete]: https://github.com/Kilo-Org/kilocode/blob/31dbe8680505c44810332d7a0ca03c3dd7dc1437/packages/kilo-gateway/src/autocomplete.ts
[kilo-ignore]: https://github.com/Kilo-Org/kilocode/blob/31dbe8680505c44810332d7a0ca03c3dd7dc1437/packages/kilo-vscode/src/services/autocomplete/shims/FileIgnoreController.ts
[kilo-chat]: https://github.com/Kilo-Org/kilocode/blob/31dbe8680505c44810332d7a0ca03c3dd7dc1437/packages/kilo-vscode/src/services/autocomplete/chat-autocomplete/ChatTextAreaAutocomplete.ts
[kilo-chat-utils]: https://github.com/Kilo-Org/kilocode/blob/31dbe8680505c44810332d7a0ca03c3dd7dc1437/packages/kilo-vscode/src/services/autocomplete/chat-autocomplete/chat-autocomplete-utils.ts
[kilo-remove-pr]: https://github.com/Kilo-Org/kilocode/pull/16698
[kilo-remove-commit]: https://github.com/Kilo-Org/kilocode/commit/9fc5c19de62c34b0ae17d1c932e674c5211e09cb
[kilo-fim-builder]: https://github.com/Kilo-Org/kilocode/blob/31dbe8680505c44810332d7a0ca03c3dd7dc1437/packages/kilo-vscode/src/services/autocomplete/classic-auto-complete/FillInTheMiddle.ts

[continue-provider]: https://github.com/continuedev/continue/blob/5522c6f44ca0ac3528b37244818fbfa39b5af470/core/autocomplete/CompletionProvider.ts
[continue-params]: https://github.com/continuedev/continue/blob/5522c6f44ca0ac3528b37244818fbfa39b5af470/core/util/parameters.ts
[continue-debouncer]: https://github.com/continuedev/continue/blob/5522c6f44ca0ac3528b37244818fbfa39b5af470/core/autocomplete/util/AutocompleteDebouncer.ts
[continue-cache]: https://github.com/continuedev/continue/blob/5522c6f44ca0ac3528b37244818fbfa39b5af470/core/autocomplete/util/AutocompleteLruCache.ts
[continue-template]: https://github.com/continuedev/continue/blob/5522c6f44ca0ac3528b37244818fbfa39b5af470/core/autocomplete/templating/AutocompleteTemplate.ts
[continue-stop]: https://github.com/continuedev/continue/blob/5522c6f44ca0ac3528b37244818fbfa39b5af470/core/autocomplete/templating/getStopTokens.ts
[continue-templating]: https://github.com/continuedev/continue/blob/5522c6f44ca0ac3528b37244818fbfa39b5af470/core/autocomplete/templating/index.ts
[continue-formatting]: https://github.com/continuedev/continue/blob/5522c6f44ca0ac3528b37244818fbfa39b5af470/core/autocomplete/templating/formatting.ts
[continue-filtering]: https://github.com/continuedev/continue/blob/5522c6f44ca0ac3528b37244818fbfa39b5af470/core/autocomplete/templating/filtering.ts
[continue-helper]: https://github.com/continuedev/continue/blob/5522c6f44ca0ac3528b37244818fbfa39b5af470/core/autocomplete/util/HelperVars.ts
[continue-snippets]: https://github.com/continuedev/continue/blob/5522c6f44ca0ac3528b37244818fbfa39b5af470/core/autocomplete/snippets/getAllSnippets.ts
[continue-streamer]: https://github.com/continuedev/continue/blob/5522c6f44ca0ac3528b37244818fbfa39b5af470/core/autocomplete/generation/CompletionStreamer.ts
[continue-reuse]: https://github.com/continuedev/continue/blob/5522c6f44ca0ac3528b37244818fbfa39b5af470/core/autocomplete/generation/GeneratorReuseManager.ts
[continue-pipeline]: https://github.com/continuedev/continue/blob/5522c6f44ca0ac3528b37244818fbfa39b5af470/core/autocomplete/filtering/streamTransforms/StreamTransformPipeline.ts
[continue-line]: https://github.com/continuedev/continue/blob/5522c6f44ca0ac3528b37244818fbfa39b5af470/core/autocomplete/filtering/streamTransforms/lineStream.ts
[continue-char]: https://github.com/continuedev/continue/blob/5522c6f44ca0ac3528b37244818fbfa39b5af470/core/autocomplete/filtering/streamTransforms/charStream.ts
[continue-postproc]: https://github.com/continuedev/continue/blob/5522c6f44ca0ac3528b37244818fbfa39b5af470/core/autocomplete/postprocessing/index.ts
[continue-singleline]: https://github.com/continuedev/continue/blob/5522c6f44ca0ac3528b37244818fbfa39b5af470/core/autocomplete/util/processSingleLineCompletion.ts
[continue-multiline]: https://github.com/continuedev/continue/blob/5522c6f44ca0ac3528b37244818fbfa39b5af470/core/autocomplete/classification/shouldCompleteMultiline.ts
[continue-bracket]: https://github.com/continuedev/continue/blob/5522c6f44ca0ac3528b37244818fbfa39b5af470/core/autocomplete/filtering/BracketMatchingService.ts
[continue-prefilter]: https://github.com/continuedev/continue/blob/5522c6f44ca0ac3528b37244818fbfa39b5af470/core/autocomplete/prefiltering/index.ts
[continue-lang]: https://github.com/continuedev/continue/blob/5522c6f44ca0ac3528b37244818fbfa39b5af470/core/autocomplete/constants/AutocompleteLanguageInfo.ts
[continue-vsc]: https://github.com/continuedev/continue/blob/5522c6f44ca0ac3528b37244818fbfa39b5af470/extensions/vscode/src/autocomplete/completionProvider.ts
[continue-vsc-lsp]: https://github.com/continuedev/continue/blob/5522c6f44ca0ac3528b37244818fbfa39b5af470/extensions/vscode/src/autocomplete/lsp.ts
[continue-vsc-status]: https://github.com/continuedev/continue/blob/5522c6f44ca0ac3528b37244818fbfa39b5af470/extensions/vscode/src/autocomplete/statusBar.ts
[continue-vsc-visited]: https://github.com/continuedev/continue/blob/5522c6f44ca0ac3528b37244818fbfa39b5af470/extensions/vscode/src/autocomplete/RecentlyVisitedRangesService.ts
[continue-vsc-edited]: https://github.com/continuedev/continue/blob/5522c6f44ca0ac3528b37244818fbfa39b5af470/extensions/vscode/src/autocomplete/recentlyEdited.ts
[continue-vsc-package]: https://github.com/continuedev/continue/blob/5522c6f44ca0ac3528b37244818fbfa39b5af470/extensions/vscode/package.json
[continue-construct]: https://github.com/continuedev/continue/blob/5522c6f44ca0ac3528b37244818fbfa39b5af470/core/autocomplete/templating/constructPrefixSuffix.ts
[continue-logging]: https://github.com/continuedev/continue/blob/5522c6f44ca0ac3528b37244818fbfa39b5af470/core/autocomplete/util/AutocompleteLoggingService.ts
[continue-docs]: https://docs.continue.dev/customize/deep-dives/autocomplete

[twinny-provider]: https://github.com/twinnydotdev/twinny/blob/7345b0b20732e4088a30dbc28ef372006d595c6c/src/extension/completion/provider.ts
[twinny-templates]: https://github.com/twinnydotdev/twinny/blob/7345b0b20732e4088a30dbc28ef372006d595c6c/src/extension/completion/fim-templates.ts
[twinny-formatter]: https://github.com/twinnydotdev/twinny/blob/7345b0b20732e4088a30dbc28ef372006d595c6c/src/extension/completion/formatter.ts
[twinny-stream]: https://github.com/twinnydotdev/twinny/blob/7345b0b20732e4088a30dbc28ef372006d595c6c/src/extension/completion/stream.ts
[twinny-cache]: https://github.com/twinnydotdev/twinny/blob/7345b0b20732e4088a30dbc28ef372006d595c6c/src/extension/completion/cache.ts
[twinny-recent]: https://github.com/twinnydotdev/twinny/blob/7345b0b20732e4088a30dbc28ef372006d595c6c/src/extension/completion/recent-edits.ts
[twinny-lspctx]: https://github.com/twinnydotdev/twinny/blob/7345b0b20732e4088a30dbc28ef372006d595c6c/src/extension/completion/lsp-context.ts
[twinny-defs]: https://github.com/twinnydotdev/twinny/blob/7345b0b20732e4088a30dbc28ef372006d595c6c/src/extension/completion/definitions.ts
[twinny-files]: https://github.com/twinnydotdev/twinny/blob/7345b0b20732e4088a30dbc28ef372006d595c6c/src/extension/completion/file-interaction.ts
[twinny-warmup]: https://github.com/twinnydotdev/twinny/blob/7345b0b20732e4088a30dbc28ef372006d595c6c/src/extension/completion/warm-up.ts
[twinny-utils]: https://github.com/twinnydotdev/twinny/blob/7345b0b20732e4088a30dbc28ef372006d595c6c/src/extension/utils.ts
[twinny-constants]: https://github.com/twinnydotdev/twinny/blob/7345b0b20732e4088a30dbc28ef372006d595c6c/src/common/constants/misc.ts
[twinny-models]: https://github.com/twinnydotdev/twinny/blob/7345b0b20732e4088a30dbc28ef372006d595c6c/src/common/constants/models.ts
[twinny-errors]: https://github.com/twinnydotdev/twinny/blob/7345b0b20732e4088a30dbc28ef372006d595c6c/src/extension/providers/errors.ts
[twinny-dialects]: https://github.com/twinnydotdev/twinny/blob/7345b0b20732e4088a30dbc28ef372006d595c6c/src/extension/inference/adapters/fim-dialects.ts
[twinny-native]: https://github.com/twinnydotdev/twinny/blob/7345b0b20732e4088a30dbc28ef372006d595c6c/src/extension/inference/adapters/native-fim.ts
[twinny-status]: https://github.com/twinnydotdev/twinny/blob/7345b0b20732e4088a30dbc28ef372006d595c6c/src/extension/status-bar.ts
[twinny-gen]: https://github.com/twinnydotdev/twinny/blob/7345b0b20732e4088a30dbc28ef372006d595c6c/src/extension/generations.ts
[twinny-package]: https://github.com/twinnydotdev/twinny/blob/7345b0b20732e4088a30dbc28ef372006d595c6c/package.json

[llama-completion]: https://github.com/ggml-org/llama.vscode/blob/b00f583430f9dfe5ef5e917937b9b0c9c9c5c222/src/completion.ts
[llama-config]: https://github.com/ggml-org/llama.vscode/blob/b00f583430f9dfe5ef5e917937b9b0c9c9c5c222/src/configuration.ts
[llama-extra]: https://github.com/ggml-org/llama.vscode/blob/b00f583430f9dfe5ef5e917937b9b0c9c9c5c222/src/extra-context.ts
[llama-server]: https://github.com/ggml-org/llama.vscode/blob/b00f583430f9dfe5ef5e917937b9b0c9c9c5c222/src/llama-server.ts
[llama-architect]: https://github.com/ggml-org/llama.vscode/blob/b00f583430f9dfe5ef5e917937b9b0c9c9c5c222/src/architect.ts
[llama-status]: https://github.com/ggml-org/llama.vscode/blob/b00f583430f9dfe5ef5e917937b9b0c9c9c5c222/src/statusbar.ts
[llama-lru]: https://github.com/ggml-org/llama.vscode/blob/b00f583430f9dfe5ef5e917937b9b0c9c9c5c222/src/lru-cache.ts
[llama-package]: https://github.com/ggml-org/llama.vscode/blob/b00f583430f9dfe5ef5e917937b9b0c9c9c5c222/package.json

[kilo-autocomplete-dir]: https://github.com/Kilo-Org/kilocode/tree/31dbe8680505c44810332d7a0ca03c3dd7dc1437/packages/kilo-vscode/src/services/autocomplete

[copilot-docs]: https://docs.github.com/en/copilot/how-tos/copilot-in-your-ide/copilot-for-common-tasks/get-ide-code-suggestions
[vs-ghost]: https://code.visualstudio.com/docs/editing/ai-powered-suggestions
[vscode-api]: https://code.visualstudio.com/api/references/vscode-api
[gh-blog-fim]: https://github.blog/ai-and-ml/github-copilot/how-github-copilot-is-getting-better-at-understanding-your-code/
[deepseek-fim-guide]: https://api-docs.deepseek.com/guides/fim_completion
[deepseek-fim-api]: https://api-docs.deepseek.com/api/create-completion
[qwen-fim]: https://github.com/QwenLM/Qwen3-Coder#fill-in-the-middle-with-qwen3-coder
[llama-server-readme]: https://github.com/ggml-org/llama.cpp/blob/master/tools/server/README.md
