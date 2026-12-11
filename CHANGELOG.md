# Changelog

Все заметные изменения форка `parser3-apus`. Формат — Keep a Changelog,
версии — SemVer. Релизы — source-only: тег в git и страница GitHub Release без
бинарных артефактов (ADR 0012, `docs/agents/release.md`).

## [Не выпущено]

### Исправлено

- `apus build` больше не передаёт `tar -U` при распаковке `parser3/`:
  на Ubuntu 22.04 (ядро 5.15) первый же прогон падал с
  `tar: .: Cannot unlink: Invalid argument`, а на GNU tar ломалась любая
  повторная сборка в тот же `build/parser3`.

## [0.1.0] - 2026-12-11

### Добавлено

- Инфраструктура репозитория: Docker-стенд `linux/arm64`, CI `linux/amd64`,
  baseline, known-failures и контроль размера бинарника.
- `GLOSSARY.md` и ADR по P3C charset, отказу от пользовательского AAD,
  secret/HKDF и дефолтам Argon2id.
- Production profile: `apus build --strip --with-amqp --with-redis`
  (задаётся явно; в CI — через `env:` в workflow).
- Локальная fork-версия: `3.5.2b-apus-0.1.0` при `PARSER_VERSION_FORK=1`.
- Python/Go reference implementations AES-пути и независимые JSON-фикстуры.
- AES-GCM 128/192/256: `^apus/crypto:aes-encrypt` / `^apus/crypto:aes-decrypt`, P3C,
  HKDF-SHA256, charset, taint и golden-тесты.
- AES-CBC 128/192/256 с PKCS#7 и HMAC-SHA256 encrypt-then-MAC, те же
  P3C/charset/taint-правила.
- `^apus/crypto:aes-genkey` — clean base64url-секрет 128/192/256 бит (22/32/43
  символа) через `random_secure()`.
- `^apus/crypto:genpassword` — clean-пароль длиной 8..256 символов (по
  умолчанию 20): гарантированы заглавная, строчная, цифра и спецсимвол,
  первый символ — буква, источник — `random_secure()`.
- `apus build` — герметичная сборка Apus: вендорные источники библиотек в
  `lib_src/` с `SHA256SUMS`, библиотеки в `lib/`, Parser3 в одноразовой копии
  `build/parser3/`, результат в `bin/`; сеть не нужна.
- `apus` — диспетчер команд форка (`build`, `version`), точка расширения.
- Временный класс `apus/legacy` с `pg-aes-encrypt`/`pg-aes-decrypt` для
  миграции данных `cbc-no-iv`/pgcrypto на нативное шифрование (сразу помечен
  устаревшим, см. «Устарело»); не входит в upstream-патч.

### Изменено

- Проект переименован в **Apus**; репозиторий — `parser3-apus`.
- Публичный класс `crypto` переименован в `apus/crypto` (namespace `apus/`);
  `^apus-crypto:*` больше не работает, алиаса нет; внутренние имена —
  `MApusCrypto`, `VApusCrypto`, `pa_apus_crypto` — не менялись.
- Ошибки `apus/crypto` унифицированы: адаптер добавляет префикс `apus/crypto: `
  к своим сообщениям и к ошибкам ядра; мёртвые arity-проверки убраны.
- Golden-тесты форка переименованы в `apus-NNN-crypto-*.html`.
- `PARSER_VERSION_FORK=1` даёт `3.5.2b-apus-0.1.0` и добавляет fork-copyright
  и автора в `-h` через build-time патч одноразовой копии.
- Сборка переведена на `apus build`: `BUILDALL_OPTIONS` заменена на
  `APUS_BUILD_OPTIONS`, Docker/CI собирают тем же скриптом, `tools/build-native.sh`
  удалён. Встроенного профиля нет: production profile задаётся явно, в CI —
  через `env:` в workflow. `--jobs N` применяется ко всем bundled-библиотекам,
  включая `rabbitmq-c`.
- `--with-apache` и `--direct-download` из `buildall` не поддерживаются.
- macOS `response-timeout` через `dispatch_source_t` + `pthread_kill(SIGVTALRM)`; grace period отсчитывается от предыдущего срабатывания.
- Каждый PR обязан проходить `code-review` до LGTM.
- Заголовок каждого коммита заканчивается на `(#<number>)`.

### Устарело

- `apus/legacy:pg-aes-encrypt`/`pg-aes-decrypt` — временный мост, удаляется
  после миграции данных `cbc-no-iv`/pgcrypto; для новых данных используйте
  `apus/crypto:aes-encrypt`.

[Не выпущено]: https://github.com/unhandled-exception/parser3-apus/compare/v0.1.0...devel
[0.1.0]: https://github.com/unhandled-exception/parser3-apus/compare/parser3-base...v0.1.0
