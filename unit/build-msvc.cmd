@echo off
setlocal
if not exist build mkdir build

set CIFRA_OBJ=build\aes.obj build\blockwise.obj build\chash.obj build\gcm.obj build\gf128.obj build\hmac.obj build\modes.obj build\sha256.obj
set INCLUDES=/Iparser3\src\lib\cifra /Iparser3\src\lib\pa_apus_crypto /Iunit

cl /nologo /c /TC /O2 /W3 %INCLUDES% /Fo:build\ ^
 parser3\src\lib\cifra\aes.c parser3\src\lib\cifra\blockwise.c parser3\src\lib\cifra\chash.c parser3\src\lib\cifra\gcm.c ^
 parser3\src\lib\cifra\gf128.c parser3\src\lib\cifra\hmac.c parser3\src\lib\cifra\modes.c parser3\src\lib\cifra\sha256.c
if errorlevel 1 exit /b 1

cl /nologo /c /TP /EHsc /O2 /W3 %INCLUDES% /Fo:build\pa_apus_crypto.obj parser3\src\lib\pa_apus_crypto\pa_apus_crypto.C
if errorlevel 1 exit /b 1
cl /nologo /c /TP /EHsc /O2 /W3 %INCLUDES% /Fo:build\test_apus_crypto.obj unit\test_apus_crypto.C
if errorlevel 1 exit /b 1
link /nologo /OUT:build\test_apus_crypto.exe build\pa_apus_crypto.obj build\test_apus_crypto.obj %CIFRA_OBJ%
if errorlevel 1 exit /b 1
build\test_apus_crypto.exe
if errorlevel 1 exit /b 1

cl /nologo /c /TP /EHsc /O2 /W3 %INCLUDES% /Fo:build\test_vectors.obj unit\test_vectors.C
if errorlevel 1 exit /b 1
link /nologo /OUT:build\test_vectors.exe build\pa_apus_crypto.obj build\test_vectors.obj %CIFRA_OBJ%
if errorlevel 1 exit /b 1
build\test_vectors.exe
if errorlevel 1 exit /b 1

cl /nologo /c /TP /EHsc /O2 /W3 %INCLUDES% /Fo:build\test_framework.obj unit\test_framework.C
if errorlevel 1 exit /b 1
link /nologo /OUT:build\test_framework.exe build\test_framework.obj
if errorlevel 1 exit /b 1
build\test_framework.exe
