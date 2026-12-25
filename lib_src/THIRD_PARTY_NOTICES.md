# Уведомления о сторонних компонентах в `lib_src/`

Архивы в `lib_src/` распространяются под лицензиями поставщиков. Полные
тексты лицензий лежат внутри соответствующих архивов.

| Компонент | Версия | Источник | Лицензия |
|---|---|---|---|
| OpenSSL | 3.5.10 | <https://github.com/openssl/openssl/releases/download/openssl-3.5.10/openssl-3.5.10.tar.gz> | Apache-2.0 |
| gost-engine | 3.0.5 | <https://github.com/gost-engine/engine/archive/refs/tags/v3.0.5.tar.gz> | Apache-2.0 |
| libprov | `d5d381f71c90fe0c91f861784b715b189554f1f2` | <https://github.com/provider-corner/libprov/archive/d5d381f71c90fe0c91f861784b715b189554f1f2.tar.gz> | CC0-1.0 |

OpenSSL и `gost-engine` распространяются под Apache License 2.0 (файлы
`LICENSE.txt` и `LICENSE` в архивах), `libprov` — под CC0 1.0 Universal
(`LICENSE` в архиве). Исходники не патчатся; Apus собирает их из вендорных
архивов и поставляет `libcrypto` и `gostprov` как отдельные динамические
библиотеки.

Границы лицензий проекта и решения о вендоринге закреплены в
[ADR 0016](../docs/adr/0016-mixed-licensing.md) и
[ADR 0021](../docs/adr/0021-vendored-openssl-gost.md).
