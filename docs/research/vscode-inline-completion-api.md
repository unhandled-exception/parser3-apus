# VS Code: API и UX inline-дополнения (ghost text)

Research для тикета
[#525](https://github.com/unhandled-exception/parser3-apus/issues/525) карты
[#524](https://github.com/unhandled-exception/parser3-apus/issues/524).

Цель — факты для решений о UX и архитектуре ghost-text автодополнения в
`vscode.ext`: стабильный и proposed API `InlineCompletionItemProvider`,
триггеры, команды, клавиши, настройки `editor.inlineSuggest.*`,
взаимодействие с suggest widget и LSP completion, несколько провайдеров,
отмена и streaming, селекторы документов, ограничения по версии движка и
нативный `vscode.lm`.

## Короткий вывод

- Стабильный `InlineCompletionItemProvider` и все связанные типы
  (`InlineCompletionItem`, `InlineCompletionList`, `InlineCompletionContext`,
  `SelectedCompletionInfo`, `InlineCompletionTriggerKind`) появились в
  VS Code 1.68 (май 2022) и с тех пор в `vscode.d.ts` не менялись вплоть до
  1.151.1 (декабрь 2026). Proposed API для базового ghost text не нужен;
  наша цель `engines.vscode ^1.90.0` покрывает весь стабильный контракт
  inline-дополнений.
- Провайдер выполняется в extension host. VS Code вызывает его после паузы в
  наборе (debounce 50 мс), по явной команде, при выборе элемента suggest
  widget, а также при запросе следующего/предыдущего варианта. Результат —
  один Promise; стабильного streaming-обновления ghost text и стабильных
  callbacks «показано / принято / отклонено» нет. `CancellationToken`
  отменяет устаревшие запросы при изменении текста и новом запросе.
- Несколько inline-провайдеров опрашиваются параллельно, их результаты
  объединяются; ошибка одного провайдера не ломает остальные (контракт
  `registerInlineCompletionItemProvider`). Стабильного способа уступить
  другому провайдеру (`yieldTo`) нет — он только в proposed API. В 1.90.0
  ядро ждёт все провайдеры и объединяет результаты, в 1.151.1 при
  автоматическом триггере останавливается на первом видимом результате и
  отменяет остальных (`lostRace`).
- Suggest widget и inline-провайдер — разные механизмы. Если открыт suggest
  widget, провайдер получает `selectedCompletionInfo` и должен дополнить
  выбранный элемент с тем же диапазоном, иначе его подсказка не показывается
  как preview. `Tab` не принимает ghost text, пока виден suggest widget.
  Настройки по умолчанию в 1.90.0 и 1.151.1 различаются: в 1.151.1
  `quickSuggestions.other` по умолчанию `offWhenInlineCompletions`, а
  `editor.wordBasedSuggestions` — `offWithInlineSuggestions` (эксперимент);
  в 1.90.0 — `on` и `matchingDocuments`.
- Нативный `vscode.lm` — это chat API: `selectChatModels`, `sendRequest` со
  streaming-ответом. Ни в стабильном, ни в proposed API 1.151.1 нет FIM-
  эндпоинта или inline-completion-specific метода. `LanguageModelChatProvider`
  (стабилен с 1.104) добавляет только chat-модели. Для ghost text нужен свой
  провайдер `InlineCompletionItemProvider` и собственный клиент к
  OpenAI-совместимому API.
- В реализации 1.151.1 есть два расхождения с документацией, важных для
  решений: `filterText` объявлен в `vscode.d.ts`, но extension host больше
  не передаёт его в ядро; адаптер стороннего провайдера всегда передаёт
  `suppressSuggestions: false`, из-за чего глобальная настройка
  `editor.inlineSuggest.suppressSuggestions` может не срабатывать для
  сторонних inline-подсказок. Оба поведения стоит проверить на живом
  VS Code, если на них опираться.

## Источники и снимки

Все ссылки проверены 2026-12-25. Исследование статическое: исходники
`microsoft/vscode` на закреплённых тегах, `@types/vscode` и официальные
документы; живой запуск VS Code не выполнялся.

- `microsoft/vscode` — закреплённые теги и коммиты:
  - 1.68.0 — коммит `4af164ea3a06f701fe3e89a2bcbb421d2026b68f`, релиз
    2022-06-09: <https://github.com/microsoft/vscode/releases/tag/1.68.0>.
  - 1.90.0 — коммит `89de5a8d4d6205e5b11647eb6a74844ca23d2573`, релиз
    2024-06-05: <https://github.com/microsoft/vscode/releases/tag/1.90.0>.
  - 1.96.0 — коммит `138f619c86f1199955d53b4166bef66ef252935c`, релиз
    2024-12-11: <https://github.com/microsoft/vscode/releases/tag/1.96.0>.
  - 1.105.1 — коммит `7d842fb85a0275a4a8e4d7e040d2625abbf7f084`, релиз
    2025-10-15: <https://github.com/microsoft/vscode/releases/tag/1.105.1>.
  - 1.151.1 — коммит `5333c1dd678257d8b3d71cbd683e0923ad2d3d0d`, релиз
    2026-12-19: <https://github.com/microsoft/vscode/releases/tag/1.151.1>.
  - `@types/vscode` 1.150.0 установлен в нашем `vscode.ext` по
    `vscode.ext/package-lock.json` (коммит `parser3-apus`
    `5bc344a62bd89b62a5385609cfc679efcb85eee0`).
- `microsoft/vscode-docs` — коммит
  `98fd20ed40dfda56a143a4f10fa7f244e70ad07a` (2026-12-20); страницы ниже
  также доступны на `code.visualstudio.com` (проверено 2026-12-25).
  - «Using Proposed API»:
    <https://code.visualstudio.com/api/advanced-topics/using-proposed-api>.
  - «Document Selectors»:
    <https://code.visualstudio.com/api/references/document-selector>.
  - «When Clause Contexts»:
    <https://code.visualstudio.com/api/references/when-clause-contexts>.
  - «Activation Events»:
    <https://code.visualstudio.com/api/references/activation-events>.
  - «Extension Manifest»:
    <https://code.visualstudio.com/api/references/extension-manifest>.
  - «Publishing Extensions» (совместимость `engines.vscode`):
    <https://code.visualstudio.com/api/working-with-extensions/publishing-extension#visual-studio-code-compatibility>.
  - «Inline suggestions from GitHub Copilot in VS Code»:
    <https://code.visualstudio.com/docs/editing/ai-powered-suggestions>.
  - «Language Model API»:
    <https://code.visualstudio.com/api/extension-guides/ai/language-model>.
  - «Language Model Chat Provider API»:
    <https://code.visualstudio.com/api/extension-guides/ai/language-model-chat-provider>.
  - Release notes:
    <https://code.visualstudio.com/updates/v1_68>,
    <https://code.visualstudio.com/updates/v1_90>,
    <https://code.visualstudio.com/updates/v1_91>,
    <https://code.visualstudio.com/updates/v1_102>,
    <https://code.visualstudio.com/updates/v1_104>,
    <https://code.visualstudio.com/updates/v1_122>.
- `microsoft/vscode` 1.151.1, официальный API reference:
  <https://code.visualstudio.com/api/references/vscode-api#InlineCompletionItemProvider>.
- `Kilo-Org/kilocode` — коммит
  `d2870f279cc44498c6aa3b6b8811a8af20decf37` (2026-12-24), файл
  [`packages/kilo-vscode/package.json`](https://github.com/Kilo-Org/kilocode/blob/d2870f279cc44498c6aa3b6b8811a8af20decf37/packages/kilo-vscode/package.json).
- Локальные файлы нашего расширения на коммите `apus-dev`
  `5bc344a62bd89b62a5385609cfc679efcb85eee0`:
  `vscode.ext/package.json`, `vscode.ext/package-lock.json`,
  `vscode.ext/packages/extension/package.json`.

Ссылки на исходники ниже записываются как
`https://github.com/microsoft/vscode/blob/<commit>/<path>#L...` или
`raw.githubusercontent.com/<tag>/...`; тег и коммит указаны в подписи каждой
ссылки.

---

## 1. Стабильный API `InlineCompletionItemProvider`

### 1.1 Контракт и типы

Провайдер регистрируется через
`vscode.languages.registerInlineCompletionItemProvider(selector, provider)`
и возвращает `Disposable` для отмены регистрации
([`vscode.d.ts` 1.151.1, L15142](https://github.com/microsoft/vscode/blob/5333c1dd678257d8b3d71cbd683e0923ad2d3d0d/src/vscode-dts/vscode.d.ts#L15142);
то же в 1.68.0, L12357:
[`vscode.d.ts` 1.68.0](https://github.com/microsoft/vscode/blob/4af164ea3a06f701fe3e89a2bcbb421d2026b68f/src/vscode-dts/vscode.d.ts#L12357)).
Документация метода прямо задаёт контракт нескольких провайдеров:

> Multiple providers can be registered for a language. In that case providers
> are asked in parallel and the results are merged. A failing provider
> (rejected promise or exception) will not cause a failure of the whole
> operation.

([`vscode.d.ts` 1.151.1, L15135–15142](https://github.com/microsoft/vscode/blob/5333c1dd678257d8b3d71cbd683e0923ad2d3d0d/src/vscode-dts/vscode.d.ts#L15135-L15142);
аналогичный текст в 1.90.0, L13878–13888:
[`vscode.d.ts` 1.90.0](https://github.com/microsoft/vscode/blob/89de5a8d4d6205e5b11647eb6a74844ca23d2573/src/vscode-dts/vscode.d.ts#L13878-L13888)).

| Тип | Поля и поведение (стабильный API 1.68–1.151.1) |
|---|---|
| `InlineCompletionItemProvider` | Единственный обязательный метод: `provideInlineCompletionItems(document, position, context, token): ProviderResult<InlineCompletionItem[] \| InlineCompletionList>`. Документация: если inline completions включены, метод вызывается «whenever the user stopped typing», а также при явном вызове и при запросе next/previous; в последнем случае провайдер должен вернуть все доступные варианты ([`vscode.d.ts` 1.151.1, L5233–5249](https://github.com/microsoft/vscode/blob/5333c1dd678257d8b3d71cbd683e0923ad2d3d0d/src/vscode-dts/vscode.d.ts#L5233-L5249)). |
| `InlineCompletionItem` | `insertText: string \| SnippetString` (обязателен); `filterText?: string`; `range?: Range`; `command?: Command` (выполняется после вставки). Конструктор `new InlineCompletionItem(insertText, range?, command?)`. `range` обязан начинаться и заканчиваться на одной строке; документация советует предпочитать замену вставке ([`vscode.d.ts` 1.151.1, L5326–5362](https://github.com/microsoft/vscode/blob/5333c1dd678257d8b3d71cbd683e0923ad2d3d0d/src/vscode-dts/vscode.d.ts#L5326-L5362)). |
| `InlineCompletionList` | В стабильном API только `items: InlineCompletionItem[]` и конструктор `new InlineCompletionList(items)`. Полей `commands` и `enableForwardStability` в стабильном типе нет — они в proposed API ([`vscode.d.ts` 1.151.1, L5255–5265](https://github.com/microsoft/vscode/blob/5333c1dd678257d8b3d71cbd683e0923ad2d3d0d/src/vscode-dts/vscode.d.ts#L5255-L5265)). |
| `InlineCompletionContext` | `readonly triggerKind: InlineCompletionTriggerKind`; `readonly selectedCompletionInfo: SelectedCompletionInfo \| undefined` ([`vscode.d.ts` 1.151.1, L5270–5287](https://github.com/microsoft/vscode/blob/5333c1dd678257d8b3d71cbd683e0923ad2d3d0d/src/vscode-dts/vscode.d.ts#L5270-L5287)). |
| `SelectedCompletionInfo` | `readonly range: Range` — диапазон, который будет заменён при принятии выбранного элемента suggest widget; `readonly text: string` — текст замены ([`vscode.d.ts` 1.151.1, L5292–5302](https://github.com/microsoft/vscode/blob/5333c1dd678257d8b3d71cbd683e0923ad2d3d0d/src/vscode-dts/vscode.d.ts#L5292-L5302)). |
| `InlineCompletionTriggerKind` | `Invoke = 0` — явный пользовательский жест, «return multiple completion items to enable cycling through them»; `Automatic = 1` — автоматический триггер при редактировании, «it is sufficient to return a single completion item» ([`vscode.d.ts` 1.151.1, L5307–5319](https://github.com/microsoft/vscode/blob/5333c1dd678257d8b3d71cbd683e0923ad2d3d0d/src/vscode-dts/vscode.d.ts#L5307-L5319)). |

Эти же поля присутствуют без изменений в `vscode.d.ts` 1.68.0
([L4509–4640](https://github.com/microsoft/vscode/blob/4af164ea3a06f701fe3e89a2bcbb421d2026b68f/src/vscode-dts/vscode.d.ts#L4509-L4640)),
1.90.0
([L5159–5288](https://github.com/microsoft/vscode/blob/89de5a8d4d6205e5b11647eb6a74844ca23d2573/src/vscode-dts/vscode.d.ts#L5159-L5288))
и 1.151.1. Это означает, что для базового провайдера не требуется ни
proposed API, ни повышение `engines.vscode` выше `^1.90.0`.

Финализация API зафиксирована в release notes 1.68:

> We have finalized the Inline Completions API. This allows extensions to
> provide inline completions that are decoupled from the suggestion widget.
> An inline completion is rendered as if it was already accepted, but with a
> gray color. Users can cycle through suggestions and accept them with the
> Tab key.

([Release notes v1.68, «Inline Completions Finalization»](https://code.visualstudio.com/updates/v1_68);
тег `microsoft/vscode` 1.68.0, коммит `4af164ea3a06f701fe3e89a2bcbb421d2026b68f`, 2022-06-09.)

Пример стабильного провайдера (иллюстративный; `requestCompletion` —
собственная функция):

```ts
const provider: vscode.InlineCompletionItemProvider = {
  async provideInlineCompletionItems(document, position, context, token) {
    const controller = new AbortController();
    token.onCancellationRequested(() => controller.abort());

    const text = await requestCompletion(document, position, context, controller.signal);
    if (token.isCancellationRequested || !text) return [];

    return [new vscode.InlineCompletionItem(
      text,
      new vscode.Range(position, position), // явная вставка в позицию курсора
      { command: 'parser3-apus.exampleSuggested', title: '...' } // выполнится после вставки
    )];
  }
};

const registration = vscode.languages.registerInlineCompletionItemProvider(
  { scheme: 'file', language: 'parser3' },
  provider
);
```

### 1.2 Что ядро делает с результатом: `range`, `filterText`, многострочность, `SnippetString`

- **`range` по умолчанию.** Комментарий в `vscode.d.ts` говорит: «If not set,
  the word at the requested position will be used»
  ([`vscode.d.ts` 1.151.1, L5358](https://github.com/microsoft/vscode/blob/5333c1dd678257d8b3d71cbd683e0923ad2d3d0d/src/vscode-dts/vscode.d.ts#L5358)).
  В исходниках и 1.90.0, и 1.151.1 `getDefaultRange` на самом деле выбирает
  диапазон от начала слова до конца текущей строки
  ([1.151.1 `provideInlineCompletions.ts`, L672–680 `getDefaultRange`](https://github.com/microsoft/vscode/blob/5333c1dd678257d8b3d71cbd683e0923ad2d3d0d/src/vs/editor/contrib/inlineCompletions/browser/model/provideInlineCompletions.ts#L672-L680);
  в 1.90.0 —
  [`provideInlineCompletions.ts` L317–325](https://github.com/microsoft/vscode/blob/89de5a8d4d6205e5b11647eb6a74844ca23d2573/src/vs/editor/contrib/inlineCompletions/browser/provideInlineCompletions.ts#L317-L325)).
  Практический вывод: для чистой вставки в курсор нужно всегда передавать
  явный `new vscode.Range(position, position)`, не полагаясь на значение по
  умолчанию.
- **Многострочные подсказки.** Публичный контракт разрешает `range` только
  на одной строке и запрещает диапазон, пересекающий строки
  ([`vscode.d.ts` 1.151.1, L5341–5347](https://github.com/microsoft/vscode/blob/5333c1dd678257d8b3d71cbd683e0923ad2d3d0d/src/vscode-dts/vscode.d.ts#L5341-L5347)).
  Внутренний контракт `InlineCompletion` в ядре уточняет: «If the text
  contains a line break, the range must end at the end of a line. If existing
  text should be replaced, the existing text must be a prefix of the text to
  insert»
  ([`languages.ts` 1.151.1, L836–851](https://github.com/microsoft/vscode/blob/5333c1dd678257d8b3d71cbd683e0923ad2d3d0d/src/vs/editor/common/languages.ts#L836-L851);
  тот же текст в 1.90.0:
  [`languages.ts` 1.90.0, L709–737](https://github.com/microsoft/vscode/blob/89de5a8d4d6205e5b11647eb6a74844ca23d2573/src/vs/editor/common/languages.ts#L709-L737)).
  `computeGhostText` возвращает `undefined`, если после удаления общего
  префикса диапазон всё ещё многострочный, и отклоняет diff с удалением
  существующих символов (`originalLength > 0`), кроме специальной обработки
  отступа
  ([`computeGhostText.ts` 1.151.1, L26–31 и L88–98](https://github.com/microsoft/vscode/blob/5333c1dd678257d8b3d71cbd683e0923ad2d3d0d/src/vs/editor/contrib/inlineCompletions/browser/model/computeGhostText.ts#L26-L98);
  то же в 1.90.0:
  [`singleTextEdit.ts` L37–49 и L110–120](https://github.com/microsoft/vscode/blob/89de5a8d4d6205e5b11647eb6a74844ca23d2573/src/vs/editor/contrib/inlineCompletions/browser/singleTextEdit.ts#L37-L120)).
  Многострочный `insertText` при однострочном `range` поддерживается:
  `GhostTextPart` разбивает текст на строки и рисует их как ghost text
  ([`ghostText.ts` 1.151.1, L78–99](https://github.com/microsoft/vscode/blob/5333c1dd678257d8b3d71cbd683e0923ad2d3d0d/src/vs/editor/contrib/inlineCompletions/browser/model/ghostText.ts#L78-L99)).
  Следствие: LLM-подсказку, которая переписывает уже набранный текст не по
  префиксу, стабильный ghost-text путь может не показать; для вставки после
  курсора безопаснее `range` в точку курсора.
- **`filterText`.** Документация: «An inline completion is shown if the text
  to replace is a prefix of the filter text»; если `filterText` falsy,
  используется `insertText`
  ([`vscode.d.ts` 1.151.1, L5333–5339](https://github.com/microsoft/vscode/blob/5333c1dd678257d8b3d71cbd683e0923ad2d3d0d/src/vscode-dts/vscode.d.ts#L5333-L5339)).
  В 1.90.0 extension host передавал `filterText: item.filterText` в ядро
  ([`extHostLanguageFeatures.ts` 1.90.0, L1377](https://github.com/microsoft/vscode/blob/89de5a8d4d6205e5b11647eb6a74844ca23d2573/src/vs/workbench/api/common/extHostLanguageFeatures.ts#L1377)),
  и проверка видимости использовала именно его
  ([`inlineCompletionsSource.ts` 1.90.0, L276–307](https://github.com/microsoft/vscode/blob/89de5a8d4d6205e5b11647eb6a74844ca23d2573/src/vs/editor/contrib/inlineCompletions/browser/inlineCompletionsSource.ts#L276-L307)).
  В 1.151.1 адаптер extension host больше не передаёт `filterText`
  ([`extHostLanguageFeatures.ts` 1.151.1, L1519–1545](https://github.com/microsoft/vscode/blob/5333c1dd678257d8b3d71cbd683e0923ad2d3d0d/src/vs/workbench/api/common/extHostLanguageFeatures.ts#L1519-L1545)),
  а внутренний интерфейс `InlineCompletion` поля `filterText` уже не имеет
  ([`languages.ts` 1.151.1, L836–905](https://github.com/microsoft/vscode/blob/5333c1dd678257d8b3d71cbd683e0923ad2d3d0d/src/vs/editor/common/languages.ts#L836-L905));
  видимость считается по `insertText`
  ([`inlineCompletionIsVisible.ts` 1.151.1, L13–50](https://github.com/microsoft/vscode/blob/5333c1dd678257d8b3d71cbd683e0923ad2d3d0d/src/vs/editor/contrib/inlineCompletions/browser/model/inlineCompletionIsVisible.ts#L13-L50)).
  Полагаться на `filterText` в 1.151.1 нельзя без проверки на живом
  VS Code.
- **`insertText` как `SnippetString`.** Стабильный тип допускает
  `SnippetString` ([`vscode.d.ts` 1.151.1, L5331](https://github.com/microsoft/vscode/blob/5333c1dd678257d8b3d71cbd683e0923ad2d3d0d/src/vscode-dts/vscode.d.ts#L5331)).
  Внутренний комментарий уточняет: в preview показываются значения
  параметров по умолчанию, при принятии вставляется полный snippet
  ([`languages.ts` 1.151.1, L842–843](https://github.com/microsoft/vscode/blob/5333c1dd678257d8b3d71cbd683e0923ad2d3d0d/src/vs/editor/common/languages.ts#L842-L843)).
  Принятие сниппета идёт через `SnippetController2.insert`
  ([`inlineCompletionsModel.ts` 1.151.1, L957–964](https://github.com/microsoft/vscode/blob/5333c1dd678257d8b3d71cbd683e0923ad2d3d0d/src/vs/editor/contrib/inlineCompletions/browser/model/inlineCompletionsModel.ts#L957-L964)).
  Частичное принятие (word/line) для сниппета не поддерживается — вместо
  этого принимается весь вариант
  ([`inlineCompletionsModel.ts` 1.151.1, L1071–1074](https://github.com/microsoft/vscode/blob/5333c1dd678257d8b3d71cbd683e0923ad2d3d0d/src/vs/editor/contrib/inlineCompletions/browser/model/inlineCompletionsModel.ts#L1071-L1074);
  в 1.90.0 — L416–419:
  [`inlineCompletionsModel.ts` 1.90.0](https://github.com/microsoft/vscode/blob/89de5a8d4d6205e5b11647eb6a74844ca23d2573/src/vs/editor/contrib/inlineCompletions/browser/inlineCompletionsModel.ts#L416-L419)).
- **`command`.** Необязательная команда элемента выполняется после вставки;
  команды уровня списка (`InlineCompletionList.commands`) в стабильном API
  нет, только в proposed
  ([`vscode.d.ts` 1.151.1, L5349–5352](https://github.com/microsoft/vscode/blob/5333c1dd678257d8b3d71cbd683e0923ad2d3d0d/src/vscode-dts/vscode.d.ts#L5349-L5352);
  [`vscode.proposed.inlineCompletionsAdditions.d.ts` 1.151.1, L267–279](https://github.com/microsoft/vscode/blob/5333c1dd678257d8b3d71cbd683e0923ad2d3d0d/src/vscode-dts/vscode.proposed.inlineCompletionsAdditions.d.ts#L267-L279)).

### 1.3 Proposed API: что есть сверх стабильного контракта

Базовому провайдеру proposed API не нужен. Proposed-возможности
`inlineCompletionsAdditions` в 1.151.1
([`vscode.proposed.inlineCompletionsAdditions.d.ts` 1.151.1](https://github.com/microsoft/vscode/blob/5333c1dd678257d8b3d71cbd683e0923ad2d3d0d/src/vscode-dts/vscode.proposed.inlineCompletionsAdditions.d.ts)):

- перегрузка `registerInlineCompletionItemProvider(selector, provider, metadata)` с `InlineCompletionItemProviderMetadata`: `yieldTo?`, `groupId?`, `debounceDelayMs?`, `displayName?`, `excludes?` (L10–108);
- элементы inline-edit: `isInlineEdit?`, `showRange?`, `showInlineEditMenu?`, `uri?`, `action?`, `displayLocation?`, `warning?`, `supportsRename?`, `jumpToPosition?` (L35–73);
- callbacks жизненного цикла: `handleDidShowCompletionItem?`, `handleDidPartiallyAcceptCompletionItem?` (новый вариант с `PartialAcceptInfo`; старый с числом deprecated), `handleEndOfLifetime?`, `handleListEndOfLifetime?`, deprecated `handleDidRejectCompletionItem?` (L110–174);
- событие `onDidChange?: Event<InlineCompletionChangeHint | void>` и `context.changeHint` — провайдер может попросить VS Code перезапросить подсказку (L138–143, L224–250); это ближайший к streaming механизм, но только proposed;
- выбор модели/опций провайдера: `modelInfo`, `onDidChangeModelInfo`, `setCurrentModelId`, `providerOptions`, `onDidChangeProviderOptions`, `setProviderOptionValue` (L145–153, L176–196);
- дополнительные поля контекста `requestUuid`, `requestIssuedDateTime`, `earliestShownDateTime`, `userPrompt?` (L236–250);
- список команд и `enableForwardStability` у `InlineCompletionList` (L267–279);
- временное `inlineCompletionsUnificationState` / `onDidChangeCompletionsUnificationState` (L25–32).

В 1.90.0 proposed-файл был существенно меньше: только metadata
`yieldTo: string[]`, `completeBracketPairs`, `handleDidShowCompletionItem`,
`handleDidPartiallyAcceptCompletionItem`, `InlineCompletionList.commands`,
`enableForwardStability`
([`vscode.proposed.inlineCompletionsAdditions.d.ts` 1.90.0](https://github.com/microsoft/vscode/blob/89de5a8d4d6205e5b11647eb6a74844ca23d2573/src/vscode-dts/vscode.proposed.inlineCompletionsAdditions.d.ts)).
`handleDidPartialAcceptCompletionItem` там объявлен дважды (старая и новая
перегрузки, L55–62).

Официальная политика proposed API: они нестабильны, предназначены для
Insiders и не должны использоваться в опубликованных расширениях; для
локальной разработки нужно `"enabledApiProposals"` в `package.json` и
запуск с `--enable-proposed-api=<extension-id>`
([Using Proposed API](https://code.visualstudio.com/api/advanced-topics/using-proposed-api),
`microsoft/vscode-docs` `98fd20ed`). В нашем расширении
`enabledApiProposals` не задан; у текущего Kilo Code в
`packages/kilo-vscode/package.json` поле тоже отсутствует
([Kilo-Org/kilocode@d2870f2](https://github.com/Kilo-Org/kilocode/blob/d2870f279cc44498c6aa3b6b8811a8af20decf37/packages/kilo-vscode/package.json)).
Следствие: `yieldTo`, streaming-через-`onDidChange`, `debounceDelayMs`,
команды списка, callbacks принятия/отклонения и inline-edits недоступны
обычному опубликованному расширению на Stable.

---

## 2. Триггеры, команды, клавиши и контекстные ключи

### 2.1 Когда вызывается провайдер

- **Автоматически при наборе и вставке.** Контроллер подписан на
  `onDidType` и `onDidPaste`; если `editor.inlineSuggest.enabled` включён,
  он вызывает `model.trigger()` (в 1.151.1 —
  [`inlineCompletionsController.ts` L205–215](https://github.com/microsoft/vscode/blob/5333c1dd678257d8b3d71cbd683e0923ad2d3d0d/src/vs/editor/contrib/inlineCompletions/browser/controller/inlineCompletionsController.ts#L205-L215);
  в 1.90.0 —
  [`inlineCompletionsController.ts` L168–175](https://github.com/microsoft/vscode/blob/89de5a8d4d6205e5b11647eb6a74844ca23d2573/src/vs/editor/contrib/inlineCompletions/browser/inlineCompletionsController.ts#L168-L175)).
  Автоматический запрос дебаунсится на 50 мс: контроллер создаёт
  debounce-профиль `InlineCompletionsDebounce` с `{ min: 50, max: 50 }`
  ([1.151.1 L146–150](https://github.com/microsoft/vscode/blob/5333c1dd678257d8b3d71cbd683e0923ad2d3d0d/src/vs/editor/contrib/inlineCompletions/browser/controller/inlineCompletionsController.ts#L146-L150);
  аналогично в 1.90.0, L84–88:
  [`inlineCompletionsController.ts`](https://github.com/microsoft/vscode/blob/89de5a8d4d6205e5b11647eb6a74844ca23d2573/src/vs/editor/contrib/inlineCompletions/browser/inlineCompletionsController.ts#L84-L88)).
- **При изменении выбранного элемента suggest widget.** Модель запрашивает
  провайдеров с `selectedCompletionInfo`, когда меняется выбранный элемент
  suggest widget
  ([`vscode.d.ts` 1.151.1, L5284](https://github.com/microsoft/vscode/blob/5333c1dd678257d8b3d71cbd683e0923ad2d3d0d/src/vscode-dts/vscode.d.ts#L5284);
  [`inlineCompletionsModel.ts` 1.151.1, L385–392 и L427–435](https://github.com/microsoft/vscode/blob/5333c1dd678257d8b3d71cbd683e0923ad2d3d0d/src/vs/editor/contrib/inlineCompletions/browser/model/inlineCompletionsModel.ts#L385-L435)).
- **Явно.** Команда `editor.action.inlineSuggest.trigger` вызывает
  `triggerExplicitly` (в 1.90.0) или `trigger(..., { explicit: true })` (в
  1.151.1)
  ([`commands.ts` 1.90.0, L65–76](https://github.com/microsoft/vscode/blob/89de5a8d4d6205e5b11647eb6a74844ca23d2573/src/vs/editor/contrib/inlineCompletions/browser/commands.ts#L65-L76);
  [`commands.ts` 1.151.1, L86–136](https://github.com/microsoft/vscode/blob/5333c1dd678257d8b3d71cbd683e0923ad2d3d0d/src/vs/editor/contrib/inlineCompletions/browser/controller/commands.ts#L86-L136)).
  Наведение мыши на ghost text при `showToolbar: onHover` тоже вызывает
  явный триггер, чтобы получить список вариантов и счётчик
  ([`hoverParticipant.ts` 1.151.1, L126–133](https://github.com/microsoft/vscode/blob/5333c1dd678257d8b3d71cbd683e0923ad2d3d0d/src/vs/editor/contrib/inlineCompletions/browser/hintsWidget/hoverParticipant.ts#L126-L133)).
- **Next/Previous.** `showNext` и `showPrevious` сначала вызывают
  `triggerExplicitly()` (то есть провайдер получает `Invoke` и должен
  вернуть все варианты), затем сдвигают выбранный индекс по кругу
  ([`inlineCompletionsModel.ts` 1.151.1, L873–887](https://github.com/microsoft/vscode/blob/5333c1dd678257d8b3d71cbd683e0923ad2d3d0d/src/vs/editor/contrib/inlineCompletions/browser/model/inlineCompletionsModel.ts#L873-L887);
  в 1.90.0 — L292–310:
  [`inlineCompletionsModel.ts` 1.90.0](https://github.com/microsoft/vscode/blob/89de5a8d4d6205e5b11647eb6a74844ca23d2573/src/vs/editor/contrib/inlineCompletions/browser/inlineCompletionsModel.ts#L292-L310)).
- **При смене провайдера/`onDidChange`.** В proposed API есть
  `provider.onDidChange`, по которому модель перезапрашивает конкретного
  провайдера; в стабильном API такого события нет
  ([`extHostLanguageFeatures.ts` 1.151.1, L2707–2711](https://github.com/microsoft/vscode/blob/5333c1dd678257d8b3d71cbd683e0923ad2d3d0d/src/vs/workbench/api/common/extHostLanguageFeatures.ts#L2707-L2711);
  [`inlineCompletionsModel.ts` 1.151.1, L217–245](https://github.com/microsoft/vscode/blob/5333c1dd678257d8b3d71cbd683e0923ad2d3d0d/src/vs/editor/contrib/inlineCompletions/browser/model/inlineCompletionsModel.ts#L217-L245)).

`editor.action.inlineSuggest.trigger` не имеет клавиши по умолчанию в
исходниках 1.90.0 и 1.151.1: в описании действия нет `kbOpts`
([`commands.ts` 1.90.0, L65–76](https://github.com/microsoft/vscode/blob/89de5a8d4d6205e5b11647eb6a74844ca23d2573/src/vs/editor/contrib/inlineCompletions/browser/commands.ts#L65-L76);
[`commands.ts` 1.151.1, L86–101](https://github.com/microsoft/vscode/blob/5333c1dd678257d8b3d71cbd683e0923ad2d3d0d/src/vs/editor/contrib/inlineCompletions/browser/controller/commands.ts#L86-L101)).
Официальная документация предлагает запускать **Trigger Inline
Suggestion** из Command Palette
([Inline suggestions](https://code.visualstudio.com/docs/editing/ai-powered-suggestions)).
В 1.151.1 команда принимает необязательные аргументы `providerId`,
`explicit`, `showNoResultNotification`, `changeHintData` (L79–134); в
1.90.0 аргументов нет — только `triggerExplicitly(tx)`. Расширение может
вызвать `vscode.commands.executeCommand('editor.action.inlineSuggest.trigger')`;
это активирует штатный ghost-text UI и опрашивает зарегистрированные
провайдеры для активного редактора.

Важная деталь: при `editor.inlineSuggest.enabled: false` автоматические
триггеры не срабатывают (проверка в контроллере и модели), но явный
`trigger` устанавливает `_isActive`, поэтому запрос всё равно уходит
([`inlineCompletionsModel.ts` 1.151.1, L375–381](https://github.com/microsoft/vscode/blob/5333c1dd678257d8b3d71cbd683e0923ad2d3d0d/src/vs/editor/contrib/inlineCompletions/browser/model/inlineCompletionsModel.ts#L375-L381);
в 1.90.0 условие `shouldUpdate` то же:
[`inlineCompletionsModel.ts` 1.90.0, L111](https://github.com/microsoft/vscode/blob/89de5a8d4d6205e5b11647eb6a74844ca23d2573/src/vs/editor/contrib/inlineCompletions/browser/inlineCompletionsModel.ts#L111)).
Следствие: ручной вызов команды может показывать подсказку, даже когда
автоматические inline-подсказки выключены настройкой.

### 2.2 Команды и клавиши

Источник идентификаторов и привязок — `commandIds.ts` и `commands.ts` 1.151.1
([`commandIds.ts` L6–16](https://github.com/microsoft/vscode/blob/5333c1dd678257d8b3d71cbd683e0923ad2d3d0d/src/vs/editor/contrib/inlineCompletions/browser/controller/commandIds.ts#L6-L16),
[`commands.ts` L28–397](https://github.com/microsoft/vscode/blob/5333c1dd678257d8b3d71cbd683e0923ad2d3d0d/src/vs/editor/contrib/inlineCompletions/browser/controller/commands.ts#L28-L397));
для 1.90.0 —
[`commands.ts` L23–220](https://github.com/microsoft/vscode/blob/89de5a8d4d6205e5b11647eb6a74844ca23d2573/src/vs/editor/contrib/inlineCompletions/browser/commands.ts#L23-L220).

| Команда | Клавиша по умолчанию (1.151.1) | Условие / наличие |
|---|---|---|
| `editor.action.inlineSuggest.trigger` | нет | В 1.90.0 и 1.151.1 есть; в 1.151.1 принимает аргументы, в 1.90.0 — нет. |
| `editor.action.inlineSuggest.commit` | `Tab` | Только при видимой подсказке и когда `Tab` не уводит фокус, suggest widget не виден, hover не в фокусе, нет выделения, отступ подсказки меньше tab size (L205–238). В 1.90.0 условия проще, но `SuggestContext.Visible.toNegated()` уже есть (L139–160). |
| `editor.action.inlineSuggest.hide` | `Escape` | Precondition — видимая inline-подсказка; в 1.151.1 также `inlineEditIsVisible` (L314–343). |
| `editor.action.inlineSuggest.showNext` | `Alt+]` | Только при видимой подсказке и записываемом редакторе (L28–46). |
| `editor.action.inlineSuggest.showPrevious` | `Alt+[` | То же (L48–66). |
| `editor.action.inlineSuggest.acceptNextWord` | `Ctrl/Cmd+RightArrow` | При видимой подсказке, курсоре перед ghost text и вне accessibility mode (L138–162); в 1.90.0 без двух последних условий (L87–110). Есть кнопка «Accept Word» в toolbar. |
| `editor.action.inlineSuggest.acceptNextLine` | нет | Есть кнопка «Accept Line» в toolbar (L164–186); в документации — «Accept Next Line Of Inline Suggestion» из Command Palette. |
| `editor.action.inlineSuggest.toggleAlwaysShowToolbar` | нет | Переключает `editor.inlineSuggest.showToolbar` между `always` и `onHover` (L371–395); в 1.90.0 тоже есть. |
| `editor.action.inlineSuggest.snooze` / `cancelSnooze` | нет | Глобальный snooze всех inline-подсказок; в исходниках 1.90.0 сервиса `inlineCompletionsService.ts` нет (HTTP 404), в 1.105.1 и 1.151.1 команды зарегистрированы ([`inlineCompletionsService.ts` 1.151.1](https://github.com/microsoft/vscode/blob/5333c1dd678257d8b3d71cbd683e0923ad2d3d0d/src/vs/editor/browser/services/inlineCompletionsService.ts); [contribution 1.105.1](https://github.com/microsoft/vscode/blob/7d842fb85a0275a4a8e4d7e040d2625abbf7f084/src/vs/editor/contrib/inlineCompletions/browser/inlineCompletions.contribution.ts)). |
| `editor.action.inlineSuggest.jump`, `commitAlternativeAction` (`Shift+Tab`), `toggleShowCollapsed` | — | Относятся к inline edits / next edit suggestions; в 1.90.0 их нет в contribution, в 1.105.1/1.151.1 есть ([contribution 1.90.0](https://github.com/microsoft/vscode/blob/89de5a8d4d6205e5b11647eb6a74844ca23d2573/src/vs/editor/contrib/inlineCompletions/browser/inlineCompletions.contribution.ts), [contribution 1.151.1](https://github.com/microsoft/vscode/blob/5333c1dd678257d8b3d71cbd683e0923ad2d3d0d/src/vs/editor/contrib/inlineCompletions/browser/inlineCompletions.contribution.ts)). |

Пользовательские UX-факты из официальной документации: `Tab` принимает
ghost text, `Escape` закрывает; частично принять можно командой
`editor.action.inlineSuggest.acceptNextWord` или **Accept Next Line Of
Inline Suggestion** из Command Palette; при нескольких вариантах hover над
подсказкой показывает toolbar с кнопками next/previous; snooze временно
отключает inline suggestions; на metered-соединении автоматические запросы
не запускает только встроенный Copilot, а не сторонние провайдеры
([Inline suggestions](https://code.visualstudio.com/docs/editing/ai-powered-suggestions),
`microsoft/vscode-docs` `98fd20ed`).

Команды `hide`, `showNext`, `showPrevious`, `acceptNextWord`,
`acceptNextLine` уже имеют собственные preconditions по
`inlineSuggestionVisible` и собственные клавиши в 1.90.0 и 1.151.1. Поэтому
свои keybindings на эти команды нужны только для переопределения клавиш или
добавления прямых привязок к `editor.action.inlineSuggest.trigger`.

### 2.3 Контекстные ключи

Официальный справочник when-clause contexts перечисляет два встроенных
контекстных ключа inline-подсказок:

- `inlineSuggestionVisible` — «True when an inline suggestion (ghost text) is
  visible»;
- `inlineSuggestionHasIndentation` — «True when the inline suggestion starts
  with whitespace indentation».

([When Clause Contexts](https://code.visualstudio.com/api/references/when-clause-contexts),
`microsoft/vscode-docs` `98fd20ed`.)

В исходниках 1.151.1 определены также
`inlineSuggestionHasIndentationLessThanTabSize`,
`inlineSuggestionSuppressSuggestions`, `cursorBeforeGhostText`,
`cursorInIndentation`, `editor.hasSelection`, `cursorAtInlineEdit`,
`inlineEditIsVisible`, `tabShouldJumpToInlineEdit`,
`tabShouldAcceptInlineEdit`, `inlineSuggestionAlternativeActionVisible`,
`inInlineEditsPreviewEditor`
([`inlineCompletionContextKeys.ts` 1.151.1, L10–27](https://github.com/microsoft/vscode/blob/5333c1dd678257d8b3d71cbd683e0923ad2d3d0d/src/vs/editor/contrib/inlineCompletions/browser/controller/inlineCompletionContextKeys.ts#L10-L27));
в 1.90.0 были только первые четыре ключа:
`inlineSuggestionVisible`, `inlineSuggestionHasIndentation`,
`inlineSuggestionHasIndentationLessThanTabSize`,
`inlineSuggestionSuppressSuggestions`
([`inlineCompletionContextKeys.ts` 1.90.0, L15–18](https://github.com/microsoft/vscode/blob/89de5a8d4d6205e5b11647eb6a74844ca23d2573/src/vs/editor/contrib/inlineCompletions/browser/inlineCompletionContextKeys.ts#L15-L18)).
Сервис snooze добавляет ключ `inlineCompletions.snoozed`
([`inlineCompletionsService.ts` 1.151.1, L50](https://github.com/microsoft/vscode/blob/5333c1dd678257d8b3d71cbd683e0923ad2d3d0d/src/vs/editor/browser/services/inlineCompletionsService.ts#L50)).
Ключи вне официальной таблицы — внутренние ключи реализации; на них можно
ссылаться в `when`, но их наличие и имена не гарантированы публичным
контрактом.

Публичного API «прочитать контекстный ключ» у расширения нет. Расширение
может использовать встроенные ключи в `when` для своих команды, меню и
keybindings, а для собственного состояния заводить ключи через
`vscode.commands.executeCommand('setContext', 'myExtension.key', value)`
([When Clause Contexts](https://code.visualstudio.com/api/references/when-clause-contexts));
проверить активные ключи вручную можно командой **Developer: Inspect Context
Keys**. Ключ вроде `...autocomplete.hasSuggestions` из черновика — это
собственный ключ расширения; для проверки видимости ghost text встроенный
`inlineSuggestionVisible` уже существует, а встроенные команды закрытия и
переключения уже имеют этот precondition.

---

## 3. Настройки `editor.inlineSuggest.*`

Настройки объявлены в `InlineEditorSuggest` в
[`editorOptions.ts` 1.151.1, L4738–4892](https://github.com/microsoft/vscode/blob/5333c1dd678257d8b3d71cbd683e0923ad2d3d0d/src/vs/editor/common/config/editorOptions.ts#L4738-L4892).
Таблица ниже перечисляет зарегистрированные настройки 1.151.1 с
умолчаниями и описаниями из исходника; колонка «версии» показывает, что
найдено в тегах.

| Настройка | Умолчание 1.151.1 | Описание в исходнике | Когда есть |
|---|---|---|---|
| `editor.inlineSuggest.enabled` | `true` | Controls whether to automatically show inline suggestions in the editor. | 1.90.0, 1.96.0, 1.105.1, 1.151.1 |
| `editor.inlineSuggest.showToolbar` | `onHover` | Controls when to show the inline suggestion toolbar: `always`, `onHover`, `never`. | 1.90.0+ |
| `editor.inlineSuggest.syntaxHighlightingEnabled` | `true` | Controls whether to show syntax highlighting for inline suggestions. | 1.96.0 (`false` по умолчанию), 1.105.1 (`true`), 1.151.1 |
| `editor.inlineSuggest.suppressSuggestions` | `false` | If enabled, the suggest widget is not shown automatically when inline suggestions are available. | 1.90.0+ |
| `editor.inlineSuggest.suppressInSnippetMode` | `true` | Controls whether inline suggestions are suppressed when in snippet mode. | 1.105.1, 1.151.1 (в 1.90.0/1.96.0 нет) |
| `editor.inlineSuggest.minShowDelay` | `0` (0–10000) | Controls the minimal delay in milliseconds after which inline suggestions are shown after typing. | 1.105.1, 1.151.1 (в 1.90.0/1.96.0 нет) |
| `editor.inlineSuggest.experimental.suppressInlineSuggestions` | `''` | Suppresses inline completions for specified extension IDs -- comma separated. Тег `experimental`. | 1.105.1, 1.151.1 |
| `editor.inlineSuggest.experimental.emptyResponseInformation` | `true` | Controls whether to send request information from the inline suggestion provider. Тег `experimental`. | 1.105.1, 1.151.1 |
| `editor.inlineSuggest.triggerCommandOnProviderChange` | `false` (в 1.105.1 `true`) | Controls whether to trigger a command when the inline suggestion provider changes. Тег `experimental`. | 1.105.1, 1.151.1 |
| `editor.inlineSuggest.experimental.showOnSuggestConflict` | `never` | Controls whether to show inline suggestions when there is a suggest conflict: `always`, `never`, `whenSuggestListIsIncomplete`. Тег `experimental`. | 1.105.1, 1.151.1 (в 1.90.0/1.96.0 нет; в 1.96.0 нет) |
| `editor.inlineSuggest.fontFamily` | `default` | Controls the font family of the inline suggestions. В 1.151.1 `restricted: true`. | 1.90.0+ |
| `editor.inlineSuggest.edits.allowCodeShifting` | `always` | Controls whether showing a suggestion will shift the code to make space for the suggestion inline (`always`/`horizontal`/`never`). Тег `nextEditSuggestions`. | 1.105.1, 1.151.1 |
| `editor.inlineSuggest.edits.showLongDistanceHint` | `true` | Controls whether long distance inline suggestions are shown. Теги `nextEditSuggestions`, `experimental`. | 1.151.1 (в 1.105.1 нет) |
| `editor.inlineSuggest.edits.longDistanceHintContextLineCount` | `0` (0–10) | Controls how many lines of surrounding context are shown above/below target line in long distance preview. Теги `nextEditSuggestions`, `experimental`. | 1.151.1 |
| `editor.inlineSuggest.edits.renderSideBySide` | `auto` | Controls whether larger suggestions can be shown side by side (`auto`/`never`). Тег `nextEditSuggestions`. | 1.105.1, 1.151.1 |
| `editor.inlineSuggest.edits.showCollapsed` | `false` | Controls whether the suggestion will show as collapsed until jumping to it. Тег `nextEditSuggestions`. | 1.105.1, 1.151.1 |

Источники по версиям: [`editorOptions.ts` 1.90.0, L4030–4110](https://github.com/microsoft/vscode/blob/89de5a8d4d6205e5b11647eb6a74844ca23d2573/src/vs/editor/common/config/editorOptions.ts#L4030-L4110)
(в 1.90.0 только `enabled`, `showToolbar`, `suppressSuggestions`,
`fontFamily`),
[`editorOptions.ts` 1.96.0](https://github.com/microsoft/vscode/blob/138f619c86f1199955d53b4166bef66ef252935c/src/vs/editor/common/config/editorOptions.ts#L4219-L4340)
(`syntaxHighlightingEnabled` и экспериментальные `edits.*`),
[`editorOptions.ts` 1.105.1](https://github.com/microsoft/vscode/blob/7d842fb85a0275a4a8e4d7e040d2625abbf7f084/src/vs/editor/common/config/editorOptions.ts#L4432-L4550),
[`editorOptions.ts` 1.151.1](https://github.com/microsoft/vscode/blob/5333c1dd678257d8b3d71cbd683e0923ad2d3d0d/src/vs/editor/common/config/editorOptions.ts#L4740-L4892).

Поведение настроек по исходникам:

- `enabled` управляет автоматическими триггерами (набор, вставка, смена
  выбранного элемента suggest widget), но не блокирует явный
  `editor.action.inlineSuggest.trigger`
  ([`inlineCompletionsModel.ts` 1.151.1, L375–381](https://github.com/microsoft/vscode/blob/5333c1dd678257d8b3d71cbd683e0923ad2d3d0d/src/vs/editor/contrib/inlineCompletions/browser/model/inlineCompletionsModel.ts#L375-L381)).
- `showToolbar` по умолчанию `onHover`: toolbar появляется при наведении на
  ghost text; `always` показывает его постоянно; `never` убирает его.
  Hover при `onHover` вызывает явный запрос и показывает счётчик
  `текущий/всего` и кнопки previous/next
  ([`inlineCompletionsHintsWidget.ts` 1.151.1, L209–279](https://github.com/microsoft/vscode/blob/5333c1dd678257d8b3d71cbd683e0923ad2d3d0d/src/vs/editor/contrib/inlineCompletions/browser/hintsWidget/inlineCompletionsHintsWidget.ts#L209-L279)).
  Счётчик `1/N` определяется только для явного запроса
  ([`inlineCompletionsModel.ts` 1.151.1, L581–587](https://github.com/microsoft/vscode/blob/5333c1dd678257d8b3d71cbd683e0923ad2d3d0d/src/vs/editor/contrib/inlineCompletions/browser/model/inlineCompletionsModel.ts#L581-L587)).
- `minShowDelay` не задерживает сам запрос: модель передаёт
  `earliestShownDateTime = startTime + minShowDelay` (для `Invoke` задержка
  0), а источник ждёт остаток времени перед публикацией результата
  ([`inlineCompletionsModel.ts` 1.151.1, L427–435](https://github.com/microsoft/vscode/blob/5333c1dd678257d8b3d71cbd683e0923ad2d3d0d/src/vs/editor/contrib/inlineCompletions/browser/model/inlineCompletionsModel.ts#L427-L435);
  [`inlineCompletionsSource.ts` 1.151.1, L373–378](https://github.com/microsoft/vscode/blob/5333c1dd678257d8b3d71cbd683e0923ad2d3d0d/src/vs/editor/contrib/inlineCompletions/browser/model/inlineCompletionsSource.ts#L373-L378)).
- `suppressInSnippetMode` скрывает ghost text, пока активен snippet mode
  ([`inlineCompletionsModel.ts` 1.151.1, L639–641](https://github.com/microsoft/vscode/blob/5333c1dd678257d8b3d71cbd683e0923ad2d3d0d/src/vs/editor/contrib/inlineCompletions/browser/model/inlineCompletionsModel.ts#L639-L641)).
- `suppressSuggestions` и его фактическое поведение для сторонних
  провайдеров описаны в разделе 4.
- `edits.*` относятся к next edit suggestions / inline edits; сторонний
  провайдер не может включить этот режим стабильным API (для этого нужно
  proposed-поле `isInlineEdit`).
- Настройки `editor.inlineSuggest.experimental.*` имеют тег `experimental` и
  `experiment: { mode: 'auto' }`; это не стабильный публичный контракт.

---

## 4. Взаимодействие с suggest widget и LSP completion

Inline-провайдер и провайдеры обычных completion (включая LSP через
`CompletionItemProvider`) — разные реестры `ILanguageFeaturesService`:
`inlineCompletionsProvider` для ghost text и `completionProvider` для
suggest widget. Inline-модель берёт провайдеров из
`inlineCompletionsProvider.all(textModel)`
([`inlineCompletionsModel.ts` 1.151.1, L454–460](https://github.com/microsoft/vscode/blob/5333c1dd678257d8b3d71cbd683e0923ad2d3d0d/src/vs/editor/contrib/inlineCompletions/browser/model/inlineCompletionsModel.ts#L454-L460));
suggest-модель отдельно проверяет `completionProvider.has(model)`
([`suggestModel.ts` 1.151.1, L517–519](https://github.com/microsoft/vscode/blob/5333c1dd678257d8b3d71cbd683e0923ad2d3d0d/src/vs/editor/contrib/suggest/browser/suggestModel.ts#L517-L519)).
Поэтому `editor.wordBasedSuggestions: "off"` отключает только word-based
completions, но не вызывает и не запрещает inline-провайдера. В нашем
`vscode.ext/packages/extension/package.json` уже есть
`configurationDefaults["[parser3]"]` с
`"editor.wordBasedSuggestions": "off"` и `"editor.suggest.showWords": false`
(локальный файл на коммите `5bc344a62`).

Когда suggest widget виден и в нём выбран элемент, VS Code передаёт его в
inline-провайдер:

- `context.selectedCompletionInfo.range` — диапазон замены, `.text` — текст
  замены
  ([`vscode.d.ts` 1.151.1, L5276–5302](https://github.com/microsoft/vscode/blob/5333c1dd678257d8b3d71cbd683e0923ad2d3d0d/src/vscode-dts/vscode.d.ts#L5276-L5302)).
- Документация требует: «provided inline completions must extend the text of
  the selected item and use the same range, otherwise they are not shown as
  preview»; провайдеры опрашиваются заново при каждой смене выбранного
  элемента (L5279–5284).
- В коде проверка мягче по диапазону, но требует, чтобы текст inline-
  подсказки начинался с текста выбранного элемента и диапазон его
  расширял: `singleTextEditAugments` проверяет `edit.text.startsWith(base.text)`
  и `rangeExtends`
  ([`singleTextEditHelpers.ts` 1.151.1, L26–34](https://github.com/microsoft/vscode/blob/5333c1dd678257d8b3d71cbd683e0923ad2d3d0d/src/vs/editor/contrib/inlineCompletions/browser/model/singleTextEditHelpers.ts#L26-L34);
  в 1.90.0 — `singleTextEditAugments` в `singleTextEdit.ts`, L28–31).
  Если дополнения нет, в состоянии остаётся обычный suggest preview
  (`editor.suggest.preview`), а не подсказка inline-провайдера
  ([`inlineCompletionsModel.ts` 1.151.1, L662–682](https://github.com/microsoft/vscode/blob/5333c1dd678257d8b3d71cbd683e0923ad2d3d0d/src/vs/editor/contrib/inlineCompletions/browser/model/inlineCompletionsModel.ts#L662-L682);
  в 1.90.0 — L220–256:
  [`inlineCompletionsModel.ts` 1.90.0](https://github.com/microsoft/vscode/blob/89de5a8d4d6205e5b11647eb6a74844ca23d2573/src/vs/editor/contrib/inlineCompletions/browser/inlineCompletionsModel.ts#L220-L256)).
- `editor.inlineSuggest.experimental.showOnSuggestConflict` (`never` по
  умолчанию, в 1.105.1+) меняет это поведение: при `always` или
  `whenSuggestListIsIncomplete` (когда список suggest неполный) inline-
  подсказка может показываться при конфликте с suggest widget
  ([`inlineCompletionsModel.ts` 1.151.1, L591–607](https://github.com/microsoft/vscode/blob/5333c1dd678257d8b3d71cbd683e0923ad2d3d0d/src/vs/editor/contrib/inlineCompletions/browser/model/inlineCompletionsModel.ts#L591-L607)).
  Ключа/настройки `showOnSuggestConflict` без префикса
  `experimental.` в 1.105.1 и 1.151.1 нет — это именно
  `editor.inlineSuggest.experimental.showOnSuggestConflict`
  ([`editorOptions.ts` 1.151.1, L4834–4843](https://github.com/microsoft/vscode/blob/5333c1dd678257d8b3d71cbd683e0923ad2d3d0d/src/vs/editor/common/config/editorOptions.ts#L4834-L4843)).
- `Tab` не принимает ghost text, пока виден suggest widget: в условия
  `editor.action.inlineSuggest.commit` входит `SuggestContext.Visible.toNegated()`
  ([`commands.ts` 1.151.1, L205–238](https://github.com/microsoft/vscode/blob/5333c1dd678257d8b3d71cbd683e0923ad2d3d0d/src/vs/editor/contrib/inlineCompletions/browser/controller/commands.ts#L205-L238)).
  Там же действует проверка `tabMovesFocus` и `hoverFocused`.

**Настройка `editor.inlineSuggest.suppressSuggestions` и расхождение в
исходниках.** Официальное описание: если включено, suggest widget не
показывается автоматически, когда доступны inline suggestions
([`editorOptions.ts` 1.151.1, L4790–4794](https://github.com/microsoft/vscode/blob/5333c1dd678257d8b3d71cbd683e0923ad2d3d0d/src/vs/editor/common/config/editorOptions.ts#L4790-L4794)).
В коде `suggestModel.ts` сначала читает контекстный ключ
`inlineSuggestionSuppressSuggestions`; только если он `undefined`,
использует настройку редактора
([`suggestModel.ts` 1.151.1, L110–132](https://github.com/microsoft/vscode/blob/5333c1dd678257d8b3d71cbd683e0923ad2d3d0d/src/vs/editor/contrib/suggest/browser/suggestModel.ts#L110-L132);
то же в 1.90.0 — L108–130:
[`suggestModel.ts` 1.90.0](https://github.com/microsoft/vscode/blob/89de5a8d4d6205e5b11647eb6a74844ca23d2573/src/vs/editor/contrib/suggest/browser/suggestModel.ts#L108-L130)).
Контроллер выставляет этот ключ из внутреннего поля списка подсказок
([`inlineCompletionsController.ts` 1.151.1, L388–392](https://github.com/microsoft/vscode/blob/5333c1dd678257d8b3d71cbd683e0923ad2d3d0d/src/vs/editor/contrib/inlineCompletions/browser/controller/inlineCompletionsController.ts#L388-L392)),
а адаптер extension host для любого стороннего провайдера возвращает
`suppressSuggestions: false`
([`extHostLanguageFeatures.ts` 1.151.1, L1553](https://github.com/microsoft/vscode/blob/5333c1dd678257d8b3d71cbd683e0923ad2d3d0d/src/vs/workbench/api/common/extHostLanguageFeatures.ts#L1553);
в 1.90.0 — L1390:
[`extHostLanguageFeatures.ts` 1.90.0](https://github.com/microsoft/vscode/blob/89de5a8d4d6205e5b11647eb6a74844ca23d2573/src/vs/workbench/api/common/extHostLanguageFeatures.ts#L1390)).
Публичного поля `suppressSuggestions` у `InlineCompletionList` нет ни в
`vscode.d.ts`, ни в proposed-файле 1.151.1. Из этого следует, что для
стороннего провайдера ключ определён как `false`, и глобальная настройка
`editor.inlineSuggest.suppressSuggestions: true` в этих версиях
переопределяется значением `false`; это поведение реализации, а не
документированный контракт, и требует проверки на живом VS Code.

**Умолчания suggest-виджета и word-based suggestions в 1.90.0 и 1.151.1.**
В 1.90.0 `editor.quickSuggestions` по умолчанию `{ other: 'on', comments:
'off', strings: 'off' }`, а `editor.wordBasedSuggestions` — `matchingDocuments`
([`editorOptions.ts` 1.90.0, L3369–3378](https://github.com/microsoft/vscode/blob/89de5a8d4d6205e5b11647eb6a74844ca23d2573/src/vs/editor/common/config/editorOptions.ts#L3369-L3378);
[`editorConfigurationSchema.ts` 1.90.0](https://github.com/microsoft/vscode/blob/89de5a8d4d6205e5b11647eb6a74844ca23d2573/src/vs/editor/common/config/editorConfigurationSchema.ts)).
В 1.151.1 умолчание `editor.quickSuggestions.other` —
`offWhenInlineCompletions`, а `editor.wordBasedSuggestions` —
`offWithInlineSuggestions` (экспериментальный тег)
([`editorOptions.ts` 1.151.1, L3940–3981](https://github.com/microsoft/vscode/blob/5333c1dd678257d8b3d71cbd683e0923ad2d3d0d/src/vs/editor/common/config/editorOptions.ts#L3940-L3981);
[`editorConfigurationSchema.ts` 1.151.1, L67–79](https://github.com/microsoft/vscode/blob/5333c1dd678257d8b3d71cbd683e0923ad2d3d0d/src/vs/editor/common/config/editorConfigurationSchema.ts#L67-L79)).
`offWhenInlineCompletions` заставляет suggest-модель ждать разрешения inline-
провайдера и не показывать quick suggest, если inline-подсказка появилась
([`suggestModel.ts` 1.151.1, L500–547](https://github.com/microsoft/vscode/blob/5333c1dd678257d8b3d71cbd683e0923ad2d3d0d/src/vs/editor/contrib/suggest/browser/suggestModel.ts#L500-L547));
`offWithInlineSuggestions` отключает word-based completion, если для модели
зарегистрирован inline-провайдер
([`editorWorkerService.ts` 1.151.1, L313–319](https://github.com/microsoft/vscode/blob/5333c1dd678257d8b3d71cbd683e0923ad2d3d0d/src/vs/editor/browser/services/editorWorkerService.ts#L313-L319)).
Следствие для нашего расширения на `^1.90.0`: у пользователя 1.90.0
suggest widget и word-based suggestions по умолчанию активны одновременно с
ghost text; поведение «не показывать suggest, пока есть inline» появилось
позже и опирается на настройки, которых в 1.90.0 нет.

---

## 5. Несколько inline-провайдеров, отмена, streaming, multi-line

### 5.1 Несколько провайдеров

Стабильный контракт: провайдеры опрашиваются параллельно, результаты
объединяются, ошибка одного не ломает остальные
([`vscode.d.ts` 1.151.1, L15135–15142](https://github.com/microsoft/vscode/blob/5333c1dd678257d8b3d71cbd683e0923ad2d3d0d/src/vscode-dts/vscode.d.ts#L15135-L15142)).
Детали реализации различаются между версиями:

- **1.90.0:** `provideInlineCompletions` вызывает `Promise.all` по всем
  провайдерам, затем объединяет все элементы в `Map` по хэшу
  `insertText + range` (дубликаты перезаписываются, порядок — порядок
  реестра провайдеров)
  ([`provideInlineCompletions.ts` 1.90.0, L114–142](https://github.com/microsoft/vscode/blob/89de5a8d4d6205e5b11647eb6a74844ca23d2573/src/vs/editor/contrib/inlineCompletions/browser/provideInlineCompletions.ts#L114-L142)).
  В `Automatic` и `Invoke` запрос ждёт всех провайдеров; отбора «первого
  видимого» на этапе сбора нет.
- **1.151.1:** провайдеры запускаются параллельно, но результаты выдаются в
  порядке завершения (`fromPromisesResolveOrder`)
  ([`provideInlineCompletions.ts` 1.151.1, L134](https://github.com/microsoft/vscode/blob/5333c1dd678257d8b3d71cbd683e0923ad2d3d0d/src/vs/editor/contrib/inlineCompletions/browser/model/provideInlineCompletions.ts#L134)).
  При `Automatic` источник останавливается после первого списка провайдера,
  в котором есть видимый элемент (`shouldStopEarly`), и отменяет остальных с
  причиной `lostRace`
  ([`inlineCompletionsSource.ts` 1.151.1, L237–307](https://github.com/microsoft/vscode/blob/5333c1dd678257d8b3d71cbd683e0923ad2d3d0d/src/vs/editor/contrib/inlineCompletions/browser/model/inlineCompletionsSource.ts#L237-L307)).
  При `Invoke` он собирает результаты всех провайдеров; затем выбранный
  индекс циклически перебирает `_inlineCompletionItems`
  ([`inlineCompletionsModel.ts` 1.151.1, L873–887](https://github.com/microsoft/vscode/blob/5333c1dd678257d8b3d71cbd683e0923ad2d3d0d/src/vs/editor/contrib/inlineCompletions/browser/model/inlineCompletionsModel.ts#L873-L887)).
- **Нет стабильного приоритета/уступки.** `yieldTo`/`groupId`/`excludes` и
  `debounceDelayMs` есть только в proposed metadata
  ([`vscode.proposed.inlineCompletionsAdditions.d.ts` 1.151.1, L92–108](https://github.com/microsoft/vscode/blob/5333c1dd678257d8b3d71cbd683e0923ad2d3d0d/src/vscode-dts/vscode.proposed.inlineCompletionsAdditions.d.ts#L92-L108)).
  Встроенный Copilot использует их: ghost-text провайдер
  регистрируется с `groupId: 'completions'`, `debounceDelayMs: 0`,
  `excludes: ['github.copilot']`
  ([`completionsCoreContribution.ts` 1.151.1, L44–52](https://github.com/microsoft/vscode/blob/5333c1dd678257d8b3d71cbd683e0923ad2d3d0d/extensions/copilot/src/extension/completions/vscode-node/completionsCoreContribution.ts#L44-L52)),
  а NES — с `groupId: 'nes'`, `yieldTo`, `displayName`
  ([`inlineEditProviderFeature.ts` 1.151.1, L164–170](https://github.com/microsoft/vscode/blob/5333c1dd678257d8b3d71cbd683e0923ad2d3d0d/extensions/copilot/src/extension/inlineEdits/vscode-node/inlineEditProviderFeature.ts#L164-L170)).
  Обычное расширение без proposed API не может ни уступить Copilot, ни
  запретить ему участвовать; оно просто попадает в общий реестр и
  конкурирует по правилам версии ядра.

UX при нескольких вариантах: после явного запроса (trigger или hover)
toolbar показывает счётчик `1/N` и кнопки previous/next; при
`Automatic` счётчик не показывается, потому что `inlineCompletionsCount`
возвращает значение только для `Explicit`
([`inlineCompletionsModel.ts` 1.151.1, L581–587](https://github.com/microsoft/vscode/blob/5333c1dd678257d8b3d71cbd683e0923ad2d3d0d/src/vs/editor/contrib/inlineCompletions/browser/model/inlineCompletionsModel.ts#L581-L587);
[`inlineCompletionsHintsWidget.ts` 1.151.1, L266–279](https://github.com/microsoft/vscode/blob/5333c1dd678257d8b3d71cbd683e0923ad2d3d0d/src/vs/editor/contrib/inlineCompletions/browser/hintsWidget/inlineCompletionsHintsWidget.ts#L266-L279)).
В ghost-text UI нет стабильного способа показать пользователю имя
провайдера-автора: `displayName` из proposed metadata используется в
gutter indicator для next edit suggestions, а не в обычном ghost text
([`gutterIndicatorView.ts` 1.151.1, L63](https://github.com/microsoft/vscode/blob/5333c1dd678257d8b3d71cbd683e0923ad2d3d0d/src/vs/editor/contrib/inlineCompletions/browser/view/inlineEdits/components/gutterIndicatorView.ts#L63)).

### 5.2 Отмена и streaming

- `provideInlineCompletionItems` получает `token: CancellationToken`.
  В 1.90.0 источник отменяет текущую операцию при изменении содержимого
  документа (`textModel.onDidChangeContent`)
  ([`inlineCompletionsSource.ts` 1.90.0, L37–39](https://github.com/microsoft/vscode/blob/89de5a8d4d6205e5b11647eb6a74844ca23d2573/src/vs/editor/contrib/inlineCompletions/browser/inlineCompletionsSource.ts#L37-L39)),
  при новом `fetch` старый `UpdateOperation.dispose()` отменяет
  `CancellationTokenSource`
  ([L161–170](https://github.com/microsoft/vscode/blob/89de5a8d4d6205e5b11647eb6a74844ca23d2573/src/vs/editor/contrib/inlineCompletions/browser/inlineCompletionsSource.ts#L161-L170)).
  В 1.151.1 изменение версии модели очищает `_updateOperation`
  (`clearOperationOnTextModelChange`)
  ([`inlineCompletionsSource.ts` 1.151.1, L137–143](https://github.com/microsoft/vscode/blob/5333c1dd678257d8b3d71cbd683e0923ad2d3d0d/src/vs/editor/contrib/inlineCompletions/browser/model/inlineCompletionsSource.ts#L137-L143)),
  отмена также приходит при `lostRace` (см. 5.1). Токен передаётся через
  RPC extension host → ядро (`$provideInlineCompletions(..., token)`) и
  дальше в метод провайдера
  ([`extHostLanguageFeatures.ts` 1.151.1, L1462–1479](https://github.com/microsoft/vscode/blob/5333c1dd678257d8b3d71cbd683e0923ad2d3d0d/src/vs/workbench/api/common/extHostLanguageFeatures.ts#L1462-L1479)).
  Расширение обязано само проверять `token.isCancellationRequested` и
  отменять HTTP-запрос (например, через `AbortController`); иначе запрос
  продолжает жить в extension host после того, как VS Code его уже
  проигнорировал.
- **Streaming в стабильном API нет.** Провайдер возвращает один Promise;
  ghost text появляется после его разрешения (или после `minShowDelay`).
  В proposed API есть `onDidChange` и `InlineCompletionChangeHint`, по
  которому можно попросить перезапросить конкретного провайдера; в
  стабильном API такого события нет
  ([`vscode.proposed.inlineCompletionsAdditions.d.ts` 1.151.1, L138–143 и L224–250](https://github.com/microsoft/vscode/blob/5333c1dd678257d8b3d71cbd683e0923ad2d3d0d/src/vscode-dts/vscode.proposed.inlineCompletionsAdditions.d.ts#L138-L143);
  [`extHostLanguageFeatures.ts` 1.151.1, L2707–2711](https://github.com/microsoft/vscode/blob/5333c1dd678257d8b3d71cbd683e0923ad2d3d0d/src/vs/workbench/api/common/extHostLanguageFeatures.ts#L2707-L2711)).
  Это значит, что при медленной LLM-генерации стабильный провайдер
  показывает ghost text только по готовности полного ответа (или сам
  решает вернуть короткий фрагмент, если уверен в нём).
- **Нет стабильных callbacks жизненного цикла.** Стабильный API не
  сообщает провайдеру, что подсказка показана, частично/полностью принята
  или отклонена. Единственный стабильный крючок после полного принятия —
  `InlineCompletionItem.command`, который выполняется после вставки
  ([`vscode.d.ts` 1.151.1, L5349–5352](https://github.com/microsoft/vscode/blob/5333c1dd678257d8b3d71cbd683e0923ad2d3d0d/src/vscode-dts/vscode.d.ts#L5349-L5352)).
  Частичное принятие через `command` не отличить от полного; callbacks
  `handleDidShowCompletionItem`, `handleDidPartiallyAcceptCompletionItem`,
  `handleEndOfLifetime` — только proposed
  ([`vscode.proposed.inlineCompletionsAdditions.d.ts` 1.151.1, L110–174](https://github.com/microsoft/vscode/blob/5333c1dd678257d8b3d71cbd683e0923ad2d3d0d/src/vscode-dts/vscode.proposed.inlineCompletionsAdditions.d.ts#L110-L174)).

### 5.3 Multi-line и ограничения отображения

- `range` обязан быть на одной строке (публичная документация,
  [`vscode.d.ts` 1.151.1, L5341–5347](https://github.com/microsoft/vscode/blob/5333c1dd678257d8b3d71cbd683e0923ad2d3d0d/src/vscode-dts/vscode.d.ts#L5341-L5347)).
  При этом `insertText` может содержать `\n`, и ghost text рисуется в
  несколько строк; вложенный комментарий ядра добавляет требование, что
  при наличии переноса строки диапазон должен заканчиваться в конце строки
  ([`languages.ts` 1.151.1, L836–851](https://github.com/microsoft/vscode/blob/5333c1dd678257d8b3d71cbd683e0923ad2d3d0d/src/vs/editor/common/languages.ts#L836-L851)).
- После удаления общего префикса `computeGhostText` отклоняет
  многострочный диапазон и любые изменения с удалением существующего
  текста; поэтому подсказка, дописывающая текст после курсора
  (`range = pos..pos`), проходит, а переписывание уже набранного текста
  через стабильный ghost-text путь может быть отброшено
  ([`computeGhostText.ts` 1.151.1, L26–31, L96–98](https://github.com/microsoft/vscode/blob/5333c1dd678257d8b3d71cbd683e0923ad2d3d0d/src/vs/editor/contrib/inlineCompletions/browser/model/computeGhostText.ts#L26-L98)).
- При `SnippetString` отображается preview с параметрами по умолчанию, а
  частичное принятие переключается на полное принятие (см. 1.2).

---

## 6. Документы, селекторы, extension host и версии

### 6.1 Селекторы документов

`registerInlineCompletionItemProvider` принимает `DocumentSelector`:
строку языка, `DocumentFilter` или массив фильтров
([`vscode.d.ts` 1.151.1, L2375–2418](https://github.com/microsoft/vscode/blob/5333c1dd678257d8b3d71cbd683e0923ad2d3d0d/src/vscode-dts/vscode.d.ts#L2375-L2418)).
`DocumentFilter` поддерживает `language`, `scheme`, `pattern` и
`notebookType`; при указании `notebookType` `scheme` и `pattern`
интерпретируются относительно URI ноутбука, а не ячейки
(L2382–2392). В `vscode.d.ts` прямо сказано: селектор из одного языка
выбирает все документы языка, даже несохранённые на диск; для файлов на
диске нужен явный `scheme: 'file'`
([`vscode.d.ts` 1.151.1, L2406–2418](https://github.com/microsoft/vscode/blob/5333c1dd678257d8b3d71cbd683e0923ad2d3d0d/src/vscode-dts/vscode.d.ts#L2406-L2418)).
Официальная документация: селектор по умолчанию применяется ко всем типам
документов; `untitled` — схема новых несохранённых документов; для файлов
на диске нужен `{ scheme: 'file', language: '...' }`
([Document Selectors](https://code.visualstudio.com/api/references/document-selector)).

Для ячеек ноутбуков ядро использует схему `vscode-notebook-cell`
([`network.ts` 1.151.1, L67](https://github.com/microsoft/vscode/blob/5333c1dd678257d8b3d71cbd683e0923ad2d3d0d/src/vs/base/common/network.ts#L67)).
Практические следствия селектора для нашего `.p`/`.pt`:

- `{ scheme: 'file', language: 'parser3' }` отсекает `untitled` и ячейки
  ноутбуков, а также документы других схем (`git`, diff и т. п.);
- `{ language: 'parser3' }` покрывает все документы этого языка, включая
  `untitled` и ячейки ноутбуков, если там будет язык `parser3`;
- для ячеек ноутбуков можно использовать `vscode-notebook-cell` или
  `notebookType`, но для файлового сценария достаточно `scheme: 'file'`;
- регистрация языка в `contributes.languages` автоматически активирует
  расширение при открытии документа этого языка с VS Code 1.74
  ([Activation Events](https://code.visualstudio.com/api/references/activation-events),
  `microsoft/vscode-docs` `98fd20ed`); `activationEvents: null` в нашем
  `package.json` этому соответствует.

### 6.2 Extension host и бандл

- Провайдер живёт в extension host: `languages.registerInlineCompletionItemProvider`
  создаёт адаптер `InlineCompletionAdapter` в
  `extHostLanguageFeatures.ts` и регистрирует его через main-thread proxy;
  вызов ядра `$provideInlineCompletions` приходит в extension host, где
  уже вызывается JavaScript-метод провайдера
  ([`extHostLanguageFeatures.ts` 1.151.1, L1384–1557 и L2702–2745](https://github.com/microsoft/vscode/blob/5333c1dd678257d8b3d71cbd683e0923ad2d3d0d/src/vs/workbench/api/common/extHostLanguageFeatures.ts#L1384-L2745);
  main thread — [`mainThreadLanguageFeatures.ts` L1328–1410](https://github.com/microsoft/vscode/blob/5333c1dd678257d8b3d71cbd683e0923ad2d3d0d/src/vs/workbench/api/browser/mainThreadLanguageFeatures.ts#L1328-L1410)).
  Никаких специальных требований к бандлу у API inline completions нет:
  это обычный TypeScript/JavaScript-код расширения, а `vscode` остаётся
  внешним модулем. Важны только ограничения окружения extension host:
  не блокировать event loop, уважать `CancellationToken`, не делать
  синхронных сетевых/дисковых операций на каждый запрос.
- В 1.151.1 payload из extension host в ядро передаётся как
  `IdentifiableInlineCompletions`: `insertText` (строка или `{ snippet }`),
  `range`, `command`, `additionalTextEdits` (proposed) и т. д.
  ([`extHostLanguageFeatures.ts` 1.151.1, L1519–1555](https://github.com/microsoft/vscode/blob/5333c1dd678257d8b3d71cbd683e0923ad2d3d0d/src/vs/workbench/api/common/extHostLanguageFeatures.ts#L1519-L1555));
  каждый запрос — это RPC-вызов, поэтому тяжёлую работу лучше начинать
  после debounce 50 мс и отменять при новом вводе.

### 6.3 Версия движка и сравнение с Kilo Code

- Наше расширение: `engines.vscode: "^1.90.0"`
  (`vscode.ext/packages/extension/package.json`, коммит `5bc344a62`).
  В корневом `vscode.ext/package.json` указано
  `"@types/vscode": "^1.96.0"`, а в `vscode.ext/package-lock.json`
  фактически установлен `@types/vscode` **1.150.0**. Это означает, что
  TypeScript-сборка видит API вплоть до 1.150, а пользователь на 1.90.0
  может их не иметь. Для стабильного inline API разницы нет (типы
  одинаковы с 1.68), но при использовании любых возможностей новее 1.90.0
  (например, `editor.inlineSuggest.experimental.showOnSuggestConflict`,
  `minShowDelay`, `suppressInSnippetMode`, `syntaxHighlightingEnabled`,
  snooze-команд или аргументов `editor.action.inlineSuggest.trigger`)
  нужно либо поднимать `engines.vscode`, либо проверять версию/делать
  feature detection.
- Kilo Code (текущий `Kilo-Org/kilocode@d2870f2`,
  `packages/kilo-vscode/package.json`, версия 7.11.3) требует
  `engines.vscode: "^1.105.1"` и не включает `enabledApiProposals`
  (поле отсутствует). Его подходы к inline completion ориентированы на
  более новый движок; перед переносом кода стоит проверять, какие
  настройки/команды/поведение появились только после 1.90.0.
- `engines.vscode` — механизм совместимости: расширение получает только
  клиентов с подходящей версией API
  ([Publishing Extensions, «Visual Studio Code compatibility»](https://code.visualstudio.com/api/working-with-extensions/publishing-extension#visual-studio-code-compatibility),
  `microsoft/vscode-docs` `98fd20ed`).

---

## 7. Нативный `vscode.lm` и FIM

- **`vscode.lm` — chat API, не FIM.** В `vscode.d.ts` 1.151.1 пространство
  `lm` содержит `onDidChangeChatModels`, `selectChatModels`, `registerTool`,
  `tools`, `invokeTool`, `registerMcpServerDefinitionProvider`,
  `registerLanguageModelChatProvider`
  ([`vscode.d.ts` 1.151.1, L21017–21132](https://github.com/microsoft/vscode/blob/5333c1dd678257d8b3d71cbd683e0923ad2d3d0d/src/vscode-dts/vscode.d.ts#L21017-L21132)).
  `LanguageModelChat.sendRequest(messages, options, token)` принимает
  `LanguageModelChatMessage[]` и возвращает `LanguageModelChatResponse` со
  streaming-полями `stream` и `text`; в `LanguageModelChatRequestOptions`
  нет полей prefix/suffix/cursor/FIM
  ([`vscode.d.ts` 1.151.1, L20473–20666](https://github.com/microsoft/vscode/blob/5333c1dd678257d8b3d71cbd683e0923ad2d3d0d/src/vscode-dts/vscode.d.ts#L20473-L20666)).
  В стабильном `vscode.d.ts` и во всех proposed-файлах 1.151.1 нет
  идентификаторов `fim`/`fill-in-the-middle` и нет inline-completion-метода
  у `lm`; `inlineCompletionsAdditions` не ссылается на `LanguageModel`.
  Проверка `rg -i 'fill-in-the-middle|\bfim\b'` по `vscode-1.151.1.d.ts` и
  `vscode-1.90.0.d.ts` ничего не находит.
- **Когда появился `vscode.lm`.** Chat и Language Model API финализированы в
  1.90 (2024-06-05), но в release notes 1.90 указано, что они доступны
  только в Insiders; в 1.91 (2024-07-03) — «now fully available in VS Code
  Stable»
  ([v1.90](https://code.visualstudio.com/updates/v1_90),
  [v1.91](https://code.visualstudio.com/updates/v1_91)).
  В `vscode.d.ts` 1.90.0 уже есть `LanguageModelChat` и `selectChatModels`
  ([`vscode.d.ts` 1.90.0, L19030–19222](https://github.com/microsoft/vscode/blob/89de5a8d4d6205e5b11647eb6a74844ca23d2573/src/vscode-dts/vscode.d.ts#L19030-L19222)),
  но `registerLanguageModelChatProvider` там ещё нет (проверено сравнением
  `vscode.d.ts` 1.90.0 и 1.151.1).
- **Провайдер chat-моделей.** `LanguageModelChatProvider` и
  `lm.registerLanguageModelChatProvider` стабильны с 1.104 (2025-09-11;
  release notes: «This iteration, we finalized the
  LanguageModelChatProviders API»)
  ([v1.104](https://code.visualstudio.com/updates/v1_104),
  [`vscode.d.ts` 1.151.1, L20966–21004 и L21130](https://github.com/microsoft/vscode/blob/5333c1dd678257d8b3d71cbd683e0923ad2d3d0d/src/vscode-dts/vscode.d.ts#L20966-L21130)).
  Его методы — `provideLanguageModelChatInformation`,
  `provideLanguageModelChatResponse`, `provideTokenCount`; интерфейс
  предназначен для chat view и выдачи `LanguageModelChat` другим
  расширениям, FIM-методов в нём нет
  ([Language Model Chat Provider API](https://code.visualstudio.com/api/extension-guides/ai/language-model-chat-provider),
  `microsoft/vscode-docs` `98fd20ed`).
  Proposed-файлы `chatProvider.d.ts`, `languageModelCapabilities.d.ts`,
  `languageModelRateLimit.d.ts`, `languageModelProxy.d.ts`,
  `languageModelThinkingPart.d.ts` и др. в 1.151.1 добавляют только
  chat-метаданные, лимиты, thinking и proxy; FIM там тоже нет
  ([каталог `src/vscode-dts` 1.151.1](https://github.com/microsoft/vscode/tree/5333c1dd678257d8b3d71cbd683e0923ad2d3d0d/src/vscode-dts)).
- **Согласие и доступ.** `LanguageModelChat.sendRequest` может потребовать
  согласие пользователя: первый вызов показывает consent dialog, поэтому
  его нельзя вызывать из фонового автоматического inline-запроса без
  пользовательского действия; для проверки сохранённого согласия есть
  `ExtensionContext.languageModelAccessInformation.canSendRequest(chat)`
  ([`vscode.d.ts` 1.151.1, L20559–20570 и L21136–21153](https://github.com/microsoft/vscode/blob/5333c1dd678257d8b3d71cbd683e0923ad2d3d0d/src/vscode-dts/vscode.d.ts#L20559-L21153);
  [Language Model API](https://code.visualstudio.com/api/extension-guides/ai/language-model)).
  Ошибки — `LanguageModelError.NoPermissions`, `Blocked`, `NotFound`
  ([`vscode.d.ts` 1.151.1, L20633–20659](https://github.com/microsoft/vscode/blob/5333c1dd678257d8b3d71cbd683e0923ad2d3d0d/src/vscode-dts/vscode.d.ts#L20633-L20659)).
  Это ещё одна причина, почему `vscode.lm` плохо совместим с моделью
  «автоматический ghost text на каждом наборе»: доступ к Copilot-моделям
  требует согласия и, по документации 1.122, inline suggestions/NES всё
  равно требуют входа в GitHub
  ([v1.122](https://code.visualstudio.com/updates/v1_122)).
- **Встроенный Copilot не даёт публичного хука.** Copilot сам
  регистрируется как inline-провайдер через тот же
  `registerInlineCompletionItemProvider` с proposed metadata (см. 5.1), а
  его поведение настраивается настройками `github.copilot.*` и UI
  ([Inline suggestions](https://code.visualstudio.com/docs/editing/ai-powered-suggestions)).
  Публичного API «подключиться к Copilot inline completions», изменить его
  модель/провайдера или перехватить его запросы нет; `editor.inlineSuggest.*`
  — общие настройки редактора для всех провайдеров, а `github.copilot.*` —
  настройки встроенного расширения Copilot.

Следствие для карты #524: сделанное до карты решение «`vscode.lm` вне
границ, свой клиент к OpenAI-совместимому API» подтверждается API: ghost
text всё равно реализуется через `registerInlineCompletionItemProvider`, а
`vscode.lm` не даёт FIM-эндпоинта и требует отдельного consent-flow
Copilot.

---

## 8. UX-факты и официальные рекомендации

- **Показ.** Ghost text рисуется серым текстом «как будто уже принят»; в
  VS Code 1.68 API позиционировался как decoupled от suggestion widget
  ([release notes v1.68](https://code.visualstudio.com/updates/v1_68)).
  В 1.151.1 поддерживаются многострочный текст, отступы, `SnippetString`,
  синтаксическая подсветка (`syntaxHighlightingEnabled`, с 1.96) и
  настраиваемый шрифт (`fontFamily`).
- **Принятие/отклонение.** `Tab` — принять, `Escape` — скрыть; частично —
  `editor.action.inlineSuggest.acceptNextWord` (`Ctrl/Cmd+RightArrow`) или
  «Accept Next Line Of Inline Suggestion» из Command Palette
  ([Inline suggestions](https://code.visualstudio.com/docs/editing/ai-powered-suggestions)).
  `Tab` не принимает ghost text, если открыт suggest widget или `Tab`
  используется для перемещения фокуса; при отступе подсказки не меньше
  tab size `Tab` тоже не принимает (условие
  `inlineSuggestionHasIndentationLessThanTabSize`
  — [`commands.ts` 1.151.1, L205–238](https://github.com/microsoft/vscode/blob/5333c1dd678257d8b3d71cbd683e0923ad2d3d0d/src/vs/editor/contrib/inlineCompletions/browser/controller/commands.ts#L205-L238)).
- **Альтернативы.** Hover над подсказкой при `showToolbar: onHover`
  запускает явный запрос, показывает toolbar с previous/next и счётчиком
  `1/N`, если вариантов больше одного
  ([`inlineCompletionsHintsWidget.ts` 1.151.1, L209–279](https://github.com/microsoft/vscode/blob/5333c1dd678257d8b3d71cbd683e0923ad2d3d0d/src/vs/editor/contrib/inlineCompletions/browser/hintsWidget/inlineCompletionsHintsWidget.ts#L209-L279));
  `Alt+]`/`Alt+[` переключают варианты с клавиатуры
  ([`commands.ts` 1.151.1, L28–66](https://github.com/microsoft/vscode/blob/5333c1dd678257d8b3d71cbd683e0923ad2d3d0d/src/vs/editor/contrib/inlineCompletions/browser/controller/commands.ts#L28-L66)).
  Пользователи видят варианты всех inline-провайдеров в общем списке без
  стабильного указания автора; при автоматическом триггере в 1.151.1
  показывается первый видимый результат, а остальные провайдеры
  отменяются.
- **Snooze.** Команды **Snooze Inline Suggestions** / **Cancel Snooze Inline
  Suggestions** отключают inline-подсказки глобально на время; в
  исходниках 1.151.1 snooze действует на все провайдеры, кроме явного
  запроса (`!isSnoozing() || Explicit`)
  ([`inlineCompletionsModel.ts` 1.151.1, L375–377](https://github.com/microsoft/vscode/blob/5333c1dd678257d8b3d71cbd683e0923ad2d3d0d/src/vs/editor/contrib/inlineCompletions/browser/model/inlineCompletionsModel.ts#L375-L377);
  [`inlineCompletionsService.ts` 1.151.1, L85–130](https://github.com/microsoft/vscode/blob/5333c1dd678257d8b3d71cbd683e0923ad2d3d0d/src/vs/editor/browser/services/inlineCompletionsService.ts#L85-L130)).
  В 1.90.0 этого сервиса нет.
- **Metered-соединение.** Официальная документация: на metered-соединении
  Copilot не запускает новые автоматические запросы ghost text и NES; это
  поведение «applies only to the built-in Copilot provider. It does not
  change how local-only or third-party completion providers behave»
  ([Inline suggestions](https://code.visualstudio.com/docs/editing/ai-powered-suggestions)).
- **Next edit suggestions** (NES) — отдельный сценарий в том же подсистеме
  inline completions: настройки `editor.inlineSuggest.edits.*`, gutter
  indicator, `github.copilot.nextEditSuggestions.*`; в стабильном API
  сторонний провайдер не может запросить NES (нужно proposed-поле
  `isInlineEdit`). Документация: NES появляются из gutter arrow, `Tab`
  переходит к правке, ещё один `Tab` принимает, `Escape` отклоняет
  ([Inline suggestions](https://code.visualstudio.com/docs/editing/ai-powered-suggestions)).
- **Официальные рекомендации по контексту** для ghost text: описывать
  намерение в именах/комментариях, держать релевантные импорты и примеры
  рядом, проверять результат перед принятием
  ([Inline suggestions](https://code.visualstudio.com/docs/editing/ai-powered-suggestions)).

---

## 9. Следствия для `parser3-apus-code` и открытые вопросы

Ниже — фактические следствия из источников, без выбора решения.

1. **Архитектура провайдера.** Стабильного `registerInlineCompletionItemProvider`
   достаточно; proposed API не требуется и на Marketplace/public
   Stable недоступен. Провайдер должен:
   - проверять `context.triggerKind` и возвращать один быстрый кандидат на
     `Automatic`, несколько — на `Invoke` (для cycling и счётчика `1/N`);
   - передавать явный `range = new Range(position, position)` для вставки
     после курсора и учитывать, что range обязан быть однострочным, а
     существующий текст при замене должен быть префиксом `insertText`;
   - уважать `CancellationToken` и отменять HTTP-запрос через
     `AbortController`; учитывать debounce 50 мс и RPC extension host;
   - не рассчитывать на `filterText` в 1.151.1 (проверено в исходниках:
     адаптер его не передаёт) и не полагаться на per-item
     `suppressSuggestions` в стабильном API.
2. **Вызов и UX запуска.** Штатная команда
   `editor.action.inlineSuggest.trigger` есть в 1.90.0 и 1.151.1, не
   имеет клавиши по умолчанию, доступна из Command Palette и через
   `vscode.commands.executeCommand`. В 1.90.0 она вызывает
   `triggerExplicitly` без аргументов; в 1.151.1 появились аргументы
   `providerId`/`explicit`/`showNoResultNotification`/`changeHintData`.
   Она активирует штатный ghost text с `Tab`/`Escape`/cycling, тогда как
   прямая вставка через `editor.edit` (как в черновике про GigaCode) не
   даёт ghost-text UX и отмены. При
   `editor.inlineSuggest.enabled: false` автоматические запросы
   отключаются, но явный trigger по исходникам всё равно выполняется.
   Нужно решить, нужна ли своя команда/клавиша поверх штатной и как
   обрабатывать конфликт с `Tab`/suggest widget.
3. **Сосуществование с LSP suggest widget.** У нас уже есть LSP
   completion; inline-провайдер должен корректно обрабатывать
   `context.selectedCompletionInfo`, если мы хотим preview поверх
   выбранного LSP-элемента (иначе VS Code покажет suggest preview, а не
   нашу подсказку). `Tab` не примет ghost text, пока виден suggest widget.
   На `^1.90.0` умолчания `quickSuggestions: on` и
   `wordBasedSuggestions: matchingDocuments` создают конкуренцию; в
   `[parser3]` у нас уже отключены word-based suggestions и слова suggest
   (`editor.wordBasedSuggestions: off`, `editor.suggest.showWords: false`),
   но LSP completion остаётся. Настройки
   `editor.inlineSuggest.suppressSuggestions` и
   `editor.inlineSuggest.experimental.showOnSuggestConflict` появились/
   работают по-разному: второй нет в 1.90.0, а первый в исходниках
   1.90.0/1.151.1 может переопределяться значением `false` от адаптера
   стороннего провайдера — это нужно проверить интеграционным тестом,
   прежде чем строить на нём UX.
4. **Несколько провайдеров.** В VS Code может быть одновременно Copilot,
   наш провайдер и другие. Стабильного `yieldTo` нет; в 1.90.0 все
   результаты объединяются после ожидания всех провайдеров, в 1.151.1
   автоматический режим останавливается на первом видимом результате и
   отменяет остальных. Нужно учитывать, что при медленном ответе LLM наш
   ghost text может не появиться, если Copilot успел раньше, и что
   пользователь увидит варианты без имени провайдера; для явного вызова
   нужно вернуть все варианты, чтобы работал счётчик `1/N` и
   next/previous.
5. **Streaming и задержка.** Стабильный API не умеет обновлять ghost text
   по мере генерации токенов: один Promise — один показ (с учётом
   `minShowDelay`, который в 1.105+ откладывает показ, но не запрос).
   Для локального Qwen/DeepSeek с заметной задержкой это означает выбор
   между ожиданием полного ответа, ранним возвратом короткого фрагмента
   или (недоступными на Stable) proposed-механизмами `onDidChange`.
   Таймаут провайдера и ограничение размера ответа в стабильном API не
   заданы — это ответственность расширения.
6. **Принятие и метрики.** В стабильном API нет callback принятия,
   частичного принятия и отклонения; `InlineCompletionItem.command`
   выполняется только после полной вставки. Если для квот/диагностики
   нужно различать показ/принятие/отклонение, без proposed API придётся
   либо ограничиться `command` на полное принятие, либо проектировать
   учёт иначе; proposed-callbacks в публичной сборке недоступны.
7. **Настройки и версия.** На `^1.90.0` доступны только `enabled`,
   `showToolbar`, `suppressSuggestions`, `fontFamily`; остальные
   `editor.inlineSuggest.*` (синтаксическая подсветка, `minShowDelay`,
   `suppressInSnippetMode`, экспериментальные conflict/suppress,
   `edits.*`) появились в 1.96/1.105+ и на 1.90.0 не действуют. При этом
   в lockfile установлен `@types/vscode` 1.150.0 — TypeScript не поймает
   использование API новее 1.90.0. Открытый вопрос: сохранять ли
   `^1.90.0` и ограничиваться стабильным API 1.68–1.90, или поднимать
   нижнюю границу версии (например, до уровня Kilo `^1.105.1`) ради
   более новых настроек/поведения и согласовать `@types/vscode`.
8. **Селектор и документы.** Для `.p`/`.pt` нужно решить, входят ли в
   область `untitled` и ячейки ноутбуков: `{ scheme: 'file', language:
   'parser3' }` их исключает, `{ language: 'parser3' }` включает.
9. **Нативный LM.** `vscode.lm` — chat API без FIM; `LanguageModelChatProvider`
   (с 1.104) — тоже только chat-модели. Для ghost text остаётся свой
   клиент к OpenAI-совместимому API (как и зафиксировано в карте #524);
   интеграция с `vscode.lm` возможна лишь как отдельный будущий сценарий
   с согласием пользователя и без FIM-эндпоинта.
10. **Что стоит проверить на живом VS Code перед решениями:**
    - фактическое поведение `suppressSuggestions` со сторонним
      провайдером в 1.90.0/1.96.0 и в актуальной версии;
    - отображение многострочного ответа и сниппетов в нашей конфигурации
      (`Tab`/Enter/отступы);
    - поведение при одновременном LSP suggest widget и ghost text на
      1.90.0 (где `quickSuggestions` по умолчанию `on`);
    - работу `editor.action.inlineSuggest.trigger` из нашей собственной
      команды/клавиши при `editor.inlineSuggest.enabled: false`;
    - влияние конкурирующего Copilot-провайдера в 1.105.1+ (ранний
      `lostRace`) и отсутствие `yieldTo` у обычного расширения.
