@echo off
setlocal
if not exist build mkdir build

set CIFRA_OBJ=build\aes.obj build\blockwise.obj build\chash.obj build\gcm.obj build\gf128.obj build\hmac.obj build\modes.obj build\sha256.obj
set ARGON2_OBJ=build\argon2.obj build\blake2b.obj build\core.obj build\encoding.obj build\ref.obj build\thread.obj
set CRYPTO_OBJ=build\pa_apus_crypto.obj build\pa_apus_crypto_cifra.obj
set INCLUDES=/Iparser3\src\lib\cifra /Iparser3\src\lib\pa_apus_crypto /Iparser3\src\lib\argon2 /Iparser3\src\include /Iparser3\src\lib\md5 /Iparser3\src\classes /Iunit

cl /nologo /c /TC /O2 /W3 %INCLUDES% /Fo:build\ ^
 parser3\src\lib\cifra\aes.c parser3\src\lib\cifra\blockwise.c parser3\src\lib\cifra\chash.c parser3\src\lib\cifra\gcm.c ^
 parser3\src\lib\cifra\gf128.c parser3\src\lib\cifra\hmac.c parser3\src\lib\cifra\modes.c parser3\src\lib\cifra\sha256.c
if errorlevel 1 exit /b 1

cl /nologo /c /TC /O2 /W3 /DARGON2_NO_THREADS %INCLUDES% /Fo:build\ ^
 parser3\src\lib\argon2\argon2.c parser3\src\lib\argon2\blake2b.c parser3\src\lib\argon2\core.c ^
 parser3\src\lib\argon2\encoding.c parser3\src\lib\argon2\ref.c parser3\src\lib\argon2\thread.c
if errorlevel 1 exit /b 1

cl /nologo /c /TP /EHsc /O2 /W3 %INCLUDES% /Fo:build\pa_apus_crypto.obj parser3\src\lib\pa_apus_crypto\pa_apus_crypto.C
if errorlevel 1 exit /b 1
cl /nologo /c /TP /EHsc /O2 /W3 %INCLUDES% /Fo:build\pa_apus_crypto_cifra.obj parser3\src\lib\pa_apus_crypto\pa_apus_crypto_cifra.C
if errorlevel 1 exit /b 1
cl /nologo /c /TP /EHsc /O2 /W3 %INCLUDES% /Fo:build\test_apus_crypto.obj unit\test_apus_crypto.C
if errorlevel 1 exit /b 1
link /nologo /OUT:build\test_apus_crypto.exe %CRYPTO_OBJ% build\test_apus_crypto.obj %CIFRA_OBJ%
if errorlevel 1 exit /b 1
build\test_apus_crypto.exe
if errorlevel 1 exit /b 1

cl /nologo /c /TP /EHsc /O2 /W3 %INCLUDES% /Fo:build\test_vectors.obj unit\test_vectors.C
if errorlevel 1 exit /b 1
link /nologo /OUT:build\test_vectors.exe %CRYPTO_OBJ% build\test_vectors.obj %CIFRA_OBJ%
if errorlevel 1 exit /b 1
build\test_vectors.exe
if errorlevel 1 exit /b 1

cl /nologo /c /TP /EHsc /O2 /W3 %INCLUDES% /Fo:build\test_legacy.obj unit\test_legacy.C
if errorlevel 1 exit /b 1
link /nologo /OUT:build\test_legacy.exe %CRYPTO_OBJ% build\test_legacy.obj %CIFRA_OBJ%
if errorlevel 1 exit /b 1
build\test_legacy.exe
if errorlevel 1 exit /b 1

cl /nologo /c /TP /EHsc /O2 /W3 %INCLUDES% /Fo:build\test_cifra_primitives.obj unit\test_cifra_primitives.C
if errorlevel 1 exit /b 1
link /nologo /OUT:build\test_cifra_primitives.exe build\test_cifra_primitives.obj %CIFRA_OBJ%
if errorlevel 1 exit /b 1
build\test_cifra_primitives.exe
if errorlevel 1 exit /b 1

cl /nologo /c /TP /EHsc /O2 /W3 %INCLUDES% /Fo:build\test_framework.obj unit\test_framework.C
if errorlevel 1 exit /b 1
link /nologo /OUT:build\test_framework.exe build\test_framework.obj
if errorlevel 1 exit /b 1
build\test_framework.exe
if errorlevel 1 exit /b 1

cl /nologo /c /TP /EHsc /O2 /W3 %INCLUDES% /Fo:build\test_apus_crypto_policy.obj unit\test_apus_crypto_policy.C
if errorlevel 1 exit /b 1
link /nologo /OUT:build\test_apus_crypto_policy.exe build\test_apus_crypto_policy.obj
if errorlevel 1 exit /b 1
build\test_apus_crypto_policy.exe
if errorlevel 1 exit /b 1

cl /nologo /c /TP /EHsc /O2 /W3 %INCLUDES% /Fo:build\test_argon2.obj unit\test_argon2.C
if errorlevel 1 exit /b 1
link /nologo /OUT:build\test_argon2.exe build\test_argon2.obj %ARGON2_OBJ%
if errorlevel 1 exit /b 1
build\test_argon2.exe
if errorlevel 1 exit /b 1

cl /nologo /c /TP /EHsc /O2 /W3 %INCLUDES% /Fo:build\test_wipe.obj unit\test_wipe.C
if errorlevel 1 exit /b 1
link /nologo /OUT:build\test_wipe.exe build\test_wipe.obj
if errorlevel 1 exit /b 1
build\test_wipe.exe
if errorlevel 1 exit /b 1

cl /nologo /c /TP /EHsc /O2 /W3 %INCLUDES% /Fo:build\pa_os.obj parser3\src\main\pa_os.C
if errorlevel 1 exit /b 1
cl /nologo /c /TP /EHsc /O2 /W3 %INCLUDES% /Fo:build\test_timer.obj unit\test_timer.C
if errorlevel 1 exit /b 1
link /nologo /OUT:build\test_timer.exe build\test_timer.obj build\pa_os.obj
if errorlevel 1 exit /b 1
build\test_timer.exe
if errorlevel 77 exit /b 0
if errorlevel 1 exit /b 1

cl /nologo /c /TC /O2 /W3 %INCLUDES% /Fo:build\pa_sha2.obj parser3\src\lib\md5\pa_sha2.c
if errorlevel 1 exit /b 1
cl /nologo /c /TC /O2 /W3 /DSHA2_UNROLL_TRANSFORM %INCLUDES% /Fo:build\pa_sha2_uni.obj parser3\src\lib\md5\pa_sha2.c
if errorlevel 1 exit /b 1
cl /nologo /c /TC /O2 /W3 %INCLUDES% /Fo:build\test_sha2.obj unit\test_sha2.c
if errorlevel 1 exit /b 1
link /nologo /OUT:build\test_sha2.exe build\pa_sha2.obj build\test_sha2.obj
if errorlevel 1 exit /b 1
build\test_sha2.exe
if errorlevel 1 exit /b 1
link /nologo /OUT:build\test_sha2_unrolled.exe build\pa_sha2_uni.obj build\test_sha2.obj
if errorlevel 1 exit /b 1
build\test_sha2_unrolled.exe
