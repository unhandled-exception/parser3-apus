# Standalone upstream patches

Патчи в этой папке не входят в Apus-патч и предназначены для отправки в
`artlebedev/parser3`.

- `0001-sha2-strict-aliasing.patch` — исправление strict aliasing и
  unaligned access в `src/lib/md5/pa_sha2.c`; применяется к `upstream/master`.
  Проверка: `^math:digest[sha256;123]` и HMAC-SHA-256 из `tests/141.html`.
