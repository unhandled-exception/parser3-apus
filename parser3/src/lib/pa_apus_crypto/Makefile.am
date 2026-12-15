noinst_LTLIBRARIES = libpa_apus_crypto.la
noinst_HEADERS = pa_apus_crypto.h pa_apus_crypto_backend.h
if WITH_OPENSSL
libpa_apus_crypto_la_SOURCES = pa_apus_crypto.C pa_apus_crypto_openssl.C
libpa_apus_crypto_la_LIBADD = @OPENSSL_LIBS@
AM_CPPFLAGS = @OPENSSL_INCLUDES@
else
libpa_apus_crypto_la_SOURCES = pa_apus_crypto.C pa_apus_crypto_cifra.C
AM_CPPFLAGS = -I../cifra
endif
