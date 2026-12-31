# camelCase в публичных именах `apus/*`

**Статус:** accepted

**Дата:** 2026-12-23

**Изменено 2026-12-25 (T8c, #520):** значение `decryptMethod` для `algo=3` — `gostDecrypt` (было `kuzDecrypt` в первой редакции ADR): ГОСТ реализован в `apus/crypto`, отдельного `apus/gost` нет.

**Изменено 2026-12-25 (#551):** методы `apus/crypto` переименованы в `genKey` (было `aesGenKey`), `tokenInfo` (было `p3cInfo`), `argonCrypt` (было `argon2idCrypt`), `argonVerify` (было `argon2idVerify`); методы `opensslVersion`, `versions` и `gostAvailable` удалены, версии и доступность провайдера отдаёт статическое поле `${apus/crypto:versions}` с полями `openssl`, `gostEngine` и `gostAvailable`. Старые имена удалены без алиасов.

**Изменено 2026-12-31 (#707):** ключи `tokenInfo` `ivlen`, `taglen`, `bodylen` переименованы в `ivLen`, `tagLen`, `bodyLen`; старые имена удалены без алиасов.

## Контекст

Публичные имена, которые создают классы `apus/*`, исторически писались через
дефис или подчёркивание (`aes-encrypt`, `p3c-info`, `algo_id`), а PF2 и новые
классы форка уже используют lowerCamelCase. Разнобой затрудняет запоминание API и переносит
старый стиль в новые классы вроде `apus/gost`, `apus/jwt` и `apus/cli`.
Правило нужно зафиксировать до появления этих классов.

## Решение

- Публичные имена, создаваемые классом `apus/*` (методы, ключи
  хешей-опций, поля объектов и ключи возвращаемых хешей), пишутся в
  lowerCamelCase.
- Первая часть имени — в нижнем регистре, даже если это аббревиатура:
  `aesEncrypt`, `tokenInfo`, `urlAutolinks`. Внутренние аббревиатуры — целиком
  прописными: `pgAESEncrypt`, `accountID`, `userUUID`, `algoID`.
- Строковые значения, которые не являются именами кода (`cbc-no-iv`,
  `kuznyechik-mgm`, `base64url`, `streebog-256`, `bright-*`), не меняются.
- Унаследованные upstream-имена не переименовываются.
- Классы-замены upstream-классов сохраняют стиль имён заменяемого класса:
  `apus/zfile` (drop-in замена `file`) оставляет `compressed-size` и следует
  стилю `file`.
- Код на Parser3 в `lab/` следует стилю PF2 (camelCase); отдельных
  переименований там не требуется.

### `apus/crypto`

| Было | Стало |
|---|---|
| `aes-encrypt` | `aesEncrypt` |
| `aes-decrypt` | `aesDecrypt` |
| `aes-genkey` | `genKey` |
| `genpassword` | `genPassword` |
| `argon2id-crypt` | `argonCrypt` |
| `argon2id-verify` | `argonVerify` |
| `p3c-info` | `tokenInfo` |

Старые kebab-имена удаляются сразу, без алиасов. Методы `opensslVersion` и
`gostAvailable`, а также метод `versions` удалены в #551: версии и доступность
провайдера отдаёт статическое поле `${apus/crypto:versions}`.

Ключи возвращаемого хеша `tokenInfo`:

| Было | Стало |
|---|---|
| `algo_id` | `algoID` |
| `kdf_id` | `kdfID` |
| `decrypt_method` | `decryptMethod` |
| `ivlen` | `ivLen` |
| `taglen` | `tagLen` |
| `bodylen` | `bodyLen` |

Значения `decryptMethod`: `aesDecrypt`, `gostDecrypt`, `none` (было
`aes-decrypt`, `kuz-decrypt`, `none`).

### `apus/legacy`

- Канонические методы: `pgAESEncrypt`, `pgAESDecrypt`.
- Старые `pg-aes-encrypt` и `pg-aes-decrypt` остаются молчаливыми алиасами до
  окончания миграции прода. В коде алиасы помечены комментарием о временности;
  тикет на их удаление заводит владелец после миграции прода.
- В текстах ошибок всегда новые канонические имена
  (`apus/legacy: pgAESDecrypt failed: ...`), независимо от того, каким именем
  вызван метод.

## Документация и референсы

- Обновлены `docs/crypto.md`, `README.md`, `docs/apus_operators.txt`/`.ru.txt`,
  пример `bin/aes.p`, скилл `skills/parser3-apus/SKILL.md` и запись
  `skills/CHANGELOG.md`.
- Исторические документы (старые ADR, старые записи `CHANGELOG.md`,
  `docs/plan/parser3-apus.md`, `docs/research/parser3-syntax.md`) не
  переписываются.
- В `ref/python/apus/crypto.py` и `ref/go/apus/*.go` публичные методы с прямым
  аналогом помечены строкой `Parser3: ^apus/crypto:...`; в `ref/README.md`
  сводная таблица соответствий методов референсов и `apus/*`.

## Рассмотренные варианты

- **Оставить kebab-case.** Отклонено: расходится с PF2 и новыми классами
  форка, правило пришлось бы вводить позже поверх большего API.
- **Сохранить старые kebab-имена как алиасы `apus/crypto`.** Отклонено: API
  класса ещё не закреплён в проде, алиасы раздували бы каталог LSP и скрывали
  бы опечатки; исключение сделано только для временного `apus/legacy`, который
  уже используется для миграции данных.

## Последствия

- Ломающее изменение для `apus/crypto`: старые kebab-имена удалены сразу,
  ключи `tokenInfo` и значения `decryptMethod` переименованы. Изменение
  отражено в корневом `CHANGELOG.md`.
- Вызовы `apus/legacy` со старыми именами продолжают работать через
  временные алиасы; ошибки всегда называют канонический `pgAESDecrypt`.
- Каталог встроенных классов VS Code генерируется из `add_native_method` и
  после переименования обновляется командой `npm run catalog:generate`;
  у `apus/legacy` в каталоге четыре метода (канонические и алиасы).
- При изменении публичного API `apus/*` в том же PR обновляются комментарии
  `Parser3: ...` в `ref/` и таблица в `ref/README.md`; правило закреплено в
  `AGENTS.md`.
- Будущие классы `apus/*` сразу рождаются в camelCase; `apus/zfile` —
  drop-in замена `file` и исключение из правила.
