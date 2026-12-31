# lab/net — apusNet: regexp-разбор URL на Parser3

`apusNet` разбирает URL на чистом Parser3 без
внешних зависимостей. Regexp-подход сохранён, но разбор строже и полнее, чем у
`pfString:parseURL`: legacy-полей (`netloc`, `options`, `nameless`) нет.

Класс лежит в `net.p`, статический (`@OPTIONS locals static`), подключается
через `@USE` и в бинарник не входит. `lab/*` живёт вне namespace `apus/` и вне
политики префикса ошибок `apus/<class>: `: собственные исключения lab-классов
получают типы по политике типов из ADR 0008, а тексты ошибок остаются
Python-совместимыми. `apusNet` собственных исключений не бросает.

## Запуск тестов

```
bin/parser3 lab/run_tests.p -v 'TestApusNet'
```

Тесты лежат в `tests/net_test.p` и покрывают функциональные и security-кейсы
(см. ниже).

## Публичный интерфейс

```
@USE
lab/net/net.p

$url[^apusNet:parseURL[$aURL;$aOptions]]
```

`^apusNet:parseURL[$aURL;$aOptions]` возвращает хеш или `[]` для
пустого/void/невалидного URL (исключений не бросает).

| Поле | Смысл |
|---|---|
| `scheme` | схема в нижнем регистре |
| `user`, `password` | из userinfo; пусто, если не заданы |
| `host` | домен, валидный IPv4 или IPv6 в квадратных скобках (zone id не поддерживается); для relative/opaque пусто |
| `port` | строка, валидированная `1..65535`; иначе пусто |
| `path`, `query`, `fragment` | сырые компоненты без ведущих `?`/`#` |
| `url` | исходный URL |
| `params` | таблица с колонками `name;value;hasEquals` |
| `kind` | `authority` \| `relative` \| `opaque` |

### Опции

| Опция | По умолчанию | Смысл |
|---|---|---|
| `decode` | `false` | декодировать `%XX` и `+` в `params.name`/`params.value`; `query` остаётся сырым; taint сохраняется |

## Примеры

```
$r[^apusNet:parseURL[https://user:pass@example.com:8080/a/b?x=1&flag#frag]]
# kind=authority, scheme=https, user=user, password=pass,
# host=example.com, port=8080, path=/a/b, query=x=1&flag, fragment=frag
# params: x=1 (hasEquals=true), flag= (hasEquals=false)

$r[^apusNet:parseURL[//host/path]]
# kind=authority, scheme=, host=host, path=/path

$r[^apusNet:parseURL[mailto:user@example.com]]
# kind=opaque, scheme=mailto, host=, port=, path=user@example.com

$r[^apusNet:parseURL[/path?a=1#h]]
# kind=relative, path=/path, query=a=1, fragment=h

$r[^apusNet:parseURL[example.com:8080/path]]
# kind=authority, scheme=, host=example.com, port=8080, path=/path

$r[^apusNet:parseURL[https://example.com/?em=user%2Btag%40example.com][$.decode(true)]]
# params.name=em, params.value=user+tag@example.com
```

## Поведение

- `scheme://...` и protocol-relative `//host/...` — `kind=authority`.
- `scheme:rest` без `//` (`mailto:`, `tel:`, `urn:`) — `kind=opaque`,
  `host`/`port` пустые, остальное разбирается в `path`/`query`/`fragment`.
- `/path`, `foo/bar`, `?q=1`, `#hash` — `kind=relative`.
- Schemeless `example.com:8080/path`: если после `:` идут цифры — эвристика
  host:port (`kind=authority`) независимо от их длины, иначе `scheme:rest`
  (`kind=opaque`).
- `params`: одна строка на параметр в порядке появления; дубликаты имён
  сохраняются; разделители `&` и `;`; пустые куски пропускаются; `?flag` →
  `hasEquals=false`, `?flag=` → `hasEquals=true`.
- Хеш `_urlRegexes` создаётся в `@auto[]`, а regexp компилируются лениво в
  `parseURL` и кешируются в нём (ключи `authority`/`relative`/`opaque`);
  повторные вызовы не компилируют regex заново.

## Инварианты результата

- Успешный результат — хеш фиксированной формы (11 полей); невалидный, пустой или
  void-вход даёт `[]`, исключений метод не бросает.
- `url` всегда равен исходному `$aURL`; `scheme` — в нижнем регистре; пуст у
  `relative` и у `authority` без явной схемы (protocol-relative или schemeless
  `host:port`).
- `kind` — ровно одно из `authority`, `relative`, `opaque`.
- `host` и `port` непусты только у `authority`; у `relative`/`opaque` они пусты.
- IP-литералы валидируются fail-closed: IPv4 — 4 октета `0..255` без ведущих нулей; IPv6 — compressed/full/IPv4-mapped формы, не больше одного `::`, 1–8 групп hex, IPv4-хвост только последним.
- `user`/`password` заполняются только из userinfo `authority`; без `:` в
  userinfo `password` пуст.
- `port` — либо пустая строка, либо каноническая строка числа `1..65535`;
  разбор принимает любое число цифр и снимает ведущие нули, а порт вне
  диапазона (включая `:000000` и `:100000`) даёт пустой `port` при
  разобранном authority.
- `path`, `query`, `fragment` — сырые компоненты без ведущих `?`/`#`, без
  пробелов и control chars.
- `params` — таблица с колонками `name;value;hasEquals`; строки идут в порядке
  появления, дубликаты имён сохраняются, пустые куски query пропускаются;
  `hasEquals` — строка `true`/`false`.
- `$.decode(true)` меняет только `params.name`/`params.value`, `query` остаётся
  сырым; taint исходного URL сохраняется во всех строковых полях и ячейках
  `params`.
- После первого успешного вызова в `$self._urlRegexes` есть ключи
  `authority`/`relative`/`opaque`; повторные вызовы не компилируют regex заново.

## Ошибки и ограничения

- Пустой/void/невалидный URL (пробелы/control chars, битый authority,
  несколько `@`, backslash в authority) даёт `[]`, а не исключение.
- Порт вне `1..65535` даёт пустой `port` при разобранном authority.
- Некорректные IP-литералы (`999.1.1.1`, `[::::]`, `[gg::1]`, `[123]`) дают `[]`.
- `^apusNet:parseURL` не заменяет канонизацию host для CSRF, allowlist и
  SSRF-проверок. Для security-решений нормализуйте и проверяйте host/scheme
  отдельно.
- Если исходный `$aURL` помечен taint, результат тоже помечен taint.
  Декодирование taint не снимает и не использует `^taint[as-is]`/`untaint`.

## Лицензии

`lab/net` распространяется под MIT (см. [`../LICENSE.md`](../LICENSE.md));
сторонние компоненты и атрибуция — в
[`../THIRD_PARTY_NOTICES.md`](../THIRD_PARTY_NOTICES.md).
