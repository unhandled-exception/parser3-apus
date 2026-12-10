# cifra patches

MSVC/Windows compatibility patches, tracked in T11.

## aes.c: `cf_aes` positional initializer

MSVC in C mode does not support designated initializers. The struct is
initialized positionally in the same field order.

## sha256.c: `cf_sha224`/`cf_sha256` positional initializers

Same reason: MSVC C mode does not support designated initializers.

