# Changelog

Все заметные изменения форка `parser3-crypto`. Формат — Keep a Changelog,
версии — SemVer.

## [Не выпущено]

### Добавлено

- Инфраструктура репозитория: Docker-стенд `linux/arm64`, CI `linux/amd64`,
  baseline, known-failures и контроль размера бинарника.
- `GLOSSARY.md` и ADR по P3C charset, отказу от пользовательского AAD,
  secret/HKDF и дефолтам Argon2id.
- Production profile: `buildall --strip --with-amqp --with-redis`
  (по умолчанию в локальном и CI-стенде).
- Локальная fork-версия: `3.5.2b-crypto-dev` при `PARSER_VERSION_FORK=1`.
- Python/Go reference implementations AES-пути и независимые JSON-фикстуры.
- AES-GCM 128/192/256: `^crypto:aes-encrypt` / `^crypto:aes-decrypt`, P3C,
  HKDF-SHA256, charset, taint и golden-тесты.
- AES-CBC 128/192/256 с PKCS#7 и HMAC-SHA256 encrypt-then-MAC, те же
  P3C/charset/taint-правила.
- `^crypto:aes-genkey` — clean base64url-секрет 128/192/256 бит (22/32/43
  символа) через `random_secure()`.

### Изменено

- Каждый PR обязан проходить `code-review` до LGTM.
- Заголовок каждого коммита заканчивается на `(#<number>)`.

[Не выпущено]: https://github.com/unhandled-exception/parser3-crypto/compare/master...devel
