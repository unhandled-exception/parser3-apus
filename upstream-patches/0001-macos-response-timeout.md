# `0001-macos-response-timeout.patch`

**Проблема.** На macOS не включался `PA_RESPONSE_TIMEOUT`: условие в
`src/include/pa_config_includes.h` проверяло только `HAVE_GETTID` и
`HAVE_THR_SELF`. Таймер в `src/main/pa_os.C` использует
`timer_create`/`SIGEV_THREAD_ID`, которых нет в Darwin. Поэтому macOS-сборка не
показывала `response-timeout` в `help`, а `$response:timeout` не прерывал
запрос.

**Что меняет патч.**

- `src/include/pa_config_includes.h`: включает `PA_RESPONSE_TIMEOUT` при
  `__APPLE__`.
- `src/include/pa_os.h`: указывает macOS в списке платформ с поддержкой
  таймера.
- `src/main/pa_os.C`: добавляет ветку `__APPLE__` для
  `pa_timer_start`/`pa_timer_stop` на `dispatch_source_t`. Событие приходит
  через `pthread_kill(SIGVTALRM)`, используются только `_f`-коллбэки
  libdispatch. После первого срабатывания таймер перезапускается с интервалом
  `interval`, чтобы работал grace period. `pa_timer_stop` отменяет источник,
  дожидается очереди и освобождает состояние. Blocks и C++11 не используются.

**Что не меняет.**

- Ветка `timer_create` для Linux и FreeBSD остаётся прежней.
- Публичный API `pa_timer_start`/`pa_timer_stop` и поведение остальных платформ
  не меняются.

**Тесты.** Патч не добавляет тестов: в upstream уже есть golden
`tests/475.html` с эталоном `tests/results/475.processed` и HTTPD-сценарий
`tests/httpd/response-timeout/run_tests.sh`. Golden `475` проверяет
`$response:timeout(1)` в busy-цикле под `^try`: на macOS без патча он падает,
с патчем ожидается `parser.interrupted: response timeout (1 s) exceeded`
и пустые `marks:`. HTTPD-сценарий проверяет режимы sequential, parallel
и threaded: прерывание блокирующих вызовов, отмену и перезапуск таймера, kill
дочерних процессов, grace period и kill процесса после него.

**Проверка.**

- Патч применяется через `git am` к чистому `upstream/master` (`3e6cc8ef`).
- На macOS arm64 полная сборка upstream с
  `CXXFLAGS='-std=c++03 -g -O2'` проходит; `help` показывает
  `response-timeout`.
- `tests/475.html` завершается с
  `parser.interrupted: response timeout (1 s) exceeded`;
  `tests/httpd/response-timeout/run_tests.sh` проходит в режимах sequential,
  parallel и threaded, включая kill после grace period.
- `make tests`: 14 отличий окружения и платформы. На чистом upstream без патча
  те же 14 отличий и дополнительно падает `475`. Патч исправляет `475` и не
  добавляет новых падений.

**Применение.**

```sh
git am /path/to/0001-macos-response-timeout.patch
```
