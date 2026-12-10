@echo off
setlocal
if not exist build mkdir build

set CIFRA_OBJ=build\cifra_aes.obj build\cifra_blockwise.obj build\cifra_chash.obj build\cifra_gcm.obj build\cifra_gf128.obj build\cifra_hmac.obj build\cifra_modes.obj build\cifra_sha256.obj
set INCLUDES=/Iparser3\src\lib\cifra /Iparser3\src\lib\pa_apus_crypto /Iunit

cl /nologo /c /TC /O2 /W3 %INCLUDES% /Fo:build\ ^
 parser3\src\lib\cifra\aes.c parser3\src\lib\cifra\blockwise.c parser3\src\lib\cifra\chash.c parser3\src\lib\cifra\gcm.c ^
 parser3\src\lib\cifra\gf128.c parser3\src\lib\cifra\hmac.c parser3\src\lib\cifra\modes.c parser3\src\lib\cifra\sha256.c
if errorlevel 1 exit /b 1

cl /nologo /TP /EHsc /O2 /W3 %INCLUDES% /Fo:build\ /Fe:build\test_apus_crypto.exe ^
 parser3\src\lib\pa_apus_crypto\pa_apus_crypto.C unit\test_apus_crypto.C %CIFRA_OBJ%
if errorlevel 1 exit /b 1
build\test_apus_crypto.exe
if errorlevel 1 exit /b 1

cl /nologo /TP /EHsc /O2 /W3 %INCLUDES% /Fo:build\ /Fe:build\test_vectors.exe ^
 parser3\src\lib\pa_apus_crypto\pa_apus_crypto.C unit\test_vectors.C %CIFRA_OBJ%
if errorlevel 1 exit /b 1
build\test_vectors.exe
