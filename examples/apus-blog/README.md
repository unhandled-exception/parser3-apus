# apus-blog — тестовый блог на Parser3/PF2

`examples/apus-blog/` — небольшое приложение на Parser3 и PF2 для ручной приёмки
отладчика Parser3 в VS Code: реальный встроенный httpd Parser3, PostgreSQL в
Docker, ORM PF2, шаблоны `.pt`, формы, вывод пользовательского текста и
ошибки.

Приложение открывается как отдельный workspace `examples/apus-blog`, например
в VS Code с установленным расширением `parser3-apus-code` и типом отладчика
`parser3-apus`.

## Что нужно

- macOS arm64 или Linux с компилятором C/C++ и `make`;
- Docker с `docker compose`;
- Node.js 20 или новее (тесты используют `node:test` и `fetch`, npm-зависимостей
  нет);
- PostgreSQL-клиент `psql` не обязателен на хосте: схема применяется через
  `psql` внутри контейнера;
- Homebrew `libpq` и `libtool` на macOS: драйвер собирается с заголовками
  `libpq` из `pg_config` (`/opt/homebrew/opt/libpq`) и линкуется с `libltdl`.

Исходники Parser3 должны быть собраны в корне рабочего дерева (`bin/parser3`,
`bin/charsets`). Отладчик собирается только с явным `--with-debugger`.
Если сборки нет, `make runtime` выполнит
`../../apus build --with-debugger` из корня рабочего дерева; при ручной сборке
используйте тот же флаг. Если `bin/parser3` уже существует, пересоберите его
с `--with-debugger`, иначе `make debug-server` завершится ошибкой
`debugger_not_built`. Для сборки Parser3 нужны зависимости из корневого
`README.md` (OpenSSL и т. п.).

## Быстрый старт

Из каталога `examples/apus-blog`:

```sh
make deps      # клонирует PF2 и parser3postgresql в gitignored vendor/
make runtime   # собирает драйвер и раскладывает bin/
make up        # поднимает PostgreSQL 18 в Docker
make schema    # применяет DDL из app/sql/schema.sql
make seed      # идемпотентно заполняет БД через PF2-модели
make run       # запускает httpd Parser3 на http://127.0.0.1:8080/
```

`make run` работает в foreground; порт можно переопределить:

```sh
make run PORT=8090
```

### Автоперечитывание кода

Приложение на Parser3 не требует dev-сервера: httpd создаёт новый `Request` на
каждый HTTP-запрос, поэтому изменения `.p`/`.pt`, контроллеров, моделей,
шаблонов и статических файлов подхватываются после сохранения и обычного
обновления страницы в браузере. В `app/config/auto.p` отключён `code-cache`,
чтобы изменения самого `auto.p` тоже перечитывались сразу. Перезапуск
httpd/`make run` нужен только после изменения C++-кода Parser3, SQL-драйвера
или схемы БД.

После старта откройте `http://127.0.0.1:8080/`: на главной странице видны
опубликованные публикации с пагинацией, фильтром по тегу и поиском. Админка
доступна по адресу `http://127.0.0.1:8080/admin/posts`.

### Зависимости и `PF2_DIR`

`make deps` клонирует PF2 в `vendor/pf2` на закреплённом коммите
`5176964ac16a8cdf013926ff50b72fcd184d5253` и драйвер
`https://github.com/unhandled-exception/parser3postgresql` в
`vendor/parser3postgresql` на коммите
`dc1ab594e0ccb8a536a05892e61b31ddb1a8c8e7`. Каталог `vendor/` не коммитится.

Чтобы не клонировать PF2, укажите локальный чекаут:

```sh
make deps PF2_DIR=/Users/Sumo/pf2
make runtime PF2_DIR=/Users/Sumo/pf2
```

`make deps` создаёт симлинк `vendor/pf2 -> $PF2_DIR`; путь `PF2_DIR` должен
содержать `lib/`.

Драйвер собирается скриптом `scripts/build-driver.sh` напрямую из
`vendor/parser3postgresql/parser3pgsql.C` с заголовком
`parser3/src/sql/pa_sql_driver.h` и `libpq-fe.h` из Homebrew. Каталог `bin/`
не коммитится; `make runtime` раскладывает в него:

```text
bin/parser3
bin/charsets/
bin/lib/libparser3postgresql.so
bin/lib/system/libpq.so -> /opt/homebrew/opt/libpq/lib/libpq.5.dylib
bin/lib/system/libpq.dylib -> /opt/homebrew/opt/libpq/lib/libpq.5.dylib
```

Протокол `postgresql` зарегистрирован в `app/config/auto.p` и
`app/console/manage.p` и использует стандартную строку подключения
`postgresql://user:password@host:port/database`.

## Make-цели

| Цель | Назначение |
|---|---|
| `make deps` | Клонировать/закрепить PF2 и `parser3postgresql` в `vendor/` (или подключить `PF2_DIR`). |
| `make driver` | Собрать `bin/lib/libparser3postgresql.so`. |
| `make runtime` | Собрать драйвер и разложить `bin/parser3`, `bin/charsets/`, `bin/lib/`. |
| `make up` / `make db` | Поднять PostgreSQL в Docker и дождаться healthcheck. |
| `make schema` | Применить `app/sql/schema.sql` к базе `apus_blog` (или `DATABASE=...`). |
| `make seed` | Выполнить `bin/parser3 app/console/manage.p seed` — идемпотентные сиды через PF2-модели. |
| `make stats` | Выполнить `bin/parser3 app/console/manage.p stats`. |
| `make run` | Запустить httpd Parser3 в foreground (`PORT=8080` по умолчанию). |
| `make debug-server` | Запустить httpd с переменными отладки для attach (`PARSER3_DEBUG_PORT`, `PARSER3_DEBUG_TOKEN`, `PARSER3_DEBUG_WAIT`). |
| `make test` | Поднять БД, подготовить `apus_blog_test`, прогнать PF2 unittest и HTTP-тесты. |
| `make down` | Остановить контейнеры, сохранив volume с данными. |
| `make db-reset` | Остановить контейнеры и удалить volume. |

## База данных

`docker-compose.yml` поднимает официальный образ `postgres:18`:

- порт на хосте: `127.0.0.1:55432`;
- база, пользователь и пароль: `apus_blog` / `apus_blog` / `apus_blog`;
- named volume `apus_blog_pgdata` (внутри контейнера `/var/lib/postgresql`);
- healthcheck через `pg_isready`.

Схема (`app/sql/schema.sql`) создаёт таблицы `authors`, `tags`, `posts`,
`post_tags`, `comments`. При применении `make schema` таблицы пересоздаются
(`DROP TABLE IF EXISTS ... CASCADE`), поэтому повторный `make schema` даёт
чистую схему. `make down` volume не удаляет; для полного сброса данных
используйте `make db-reset`.

Сиды (`app/console/manage.p seed`) создают детерминированные данные: 3 авторов,
6 тегов, 8 публикаций (6 опубликованных и 2 черновика) и 6 комментариев.
Повторный запуск `make seed` не создаёт дубликатов. Консольный сценарий также
проверяется командой `make stats`.

## Запуск вручную и приложение

Структура приложения:

```text
app/config/auto.p        конфигурация встроенного httpd Parser3 и раздача статики
app/config/app_config.p   строка подключения, сборка Blog и контроллера
app/models/               Author, Tag, Post, PostTag, Comment и корневая Blog
app/controllers/blog.p    маршруты публичной части и админки
app/views/                шаблоны .pt (Bootstrap 5)
app/public/               статика: Bootstrap 5.3.3 и app.css
app/console/manage.p      консольные команды seed и stats
app/sql/schema.sql        DDL PostgreSQL
tests/                    PF2 unittest и HTTP-тесты Node.js
scripts/                  сборка драйвера, runtime и ожидание httpd
```

Маршруты:

- `GET /` — опубликованные публикации с пагинацией, фильтром `?tag=slug` и
  поиском `?q=...`;
- `GET /posts/:slug` — публикация, теги, комментарии и форма комментария;
- `POST /posts/:slug/comments` — добавление комментария без модерации;
- `GET /admin/posts` — все публикации, включая черновики;
- `GET /admin/posts/new`, `POST /admin/posts` — создание публикации;
- `GET /admin/posts/:id/edit`, `POST /admin/posts/:id` — редактирование;
- `POST /admin/posts/:id/delete` — удаление.

В приложении нет аутентификации, сессий и CSRF-защиты: это локальный
демонстрационный пример. Пользовательский текст из форм и БД выводится через
`^taint[html][...]`; SQL-запросы строятся через ORM PF2.

## Отладка в VS Code

1. Соберите приложение и поднимите базу:
   ```sh
   make deps runtime up schema seed
   ```
   `make runtime` собирает `bin/parser3` с отладчиком (`--with-debugger`);
   готовый бинарник должен содержать токен `debugger` в выводе `bin/parser3 -h`.
2. Соберите и установите расширение `parser3-apus-code` из корня репозитория
   `parser3-apus`:
   ```sh
   cd vscode.ext
   npm ci
   npm run build
   npm run package:vsix
   code --install-extension dist-artifacts/parser3-apus-code-*.vsix
   ```
   Для отладки требуется сборка расширения с поддержкой типа отладчика
   `parser3-apus`.
3. Откройте в VS Code каталог `examples/apus-blog` как workspace. В
   `.vscode/launch.json` доступны конфигурации:
   - `Console: manage.p seed` — запуск `app/console/manage.p seed` в режиме
     консоли;
   - `Console: manage.p stats` — запуск `app/console/manage.p stats` в режиме
     консоли;
   - `HTTPD sequential (stop on entry)` — httpd на порту 8080 в
     последовательном режиме с остановкой на входе;
   - `HTTPD threaded` — httpd на порту 8080 в многопоточном режиме;
   - `Attach to debug-server (9229)` — подключение к уже запущенному
     `make debug-server` по порту 9229 и токену из переменной окружения
     `APUS_DEBUG_TOKEN`.

Все launch-конфигурации используют `runtime`:
`${workspaceFolder}/bin/parser3`, `documentRoot`: `${workspaceFolder}/app/public`
и `configFile`: `${workspaceFolder}/app/config/auto.p`.

Для сценария attach задайте одинаковый токен в окружении и для сервера, и для
VS Code, например:

```sh
export APUS_DEBUG_TOKEN=local-debug-token
make debug-server
```

`make debug-server` запускает Parser3 с окружением:

```text
PARSER3_DEBUG_PORT=9229
PARSER3_DEBUG_TOKEN=${APUS_DEBUG_TOKEN:-local-debug-token}
PARSER3_DEBUG_WAIT=1
```

Имена переменных окружения зафиксированы в `Makefile` и в этом разделе; при
изменении движка отладчика их нужно согласовать здесь и в `Makefile`.

Файл `.vscode/tasks.json` содержит задачи для `make deps`, `make runtime`,
`make up`, `make schema`, `make seed`, `make run`, `make debug-server`,
`make test` и `make down`.

## Тесты

```sh
make test
```

`make test` самодостаточен и детерминирован:

1. `make up` поднимает контейнер и ждёт его healthcheck;
2. в контейнере создаётся (если нет) тестовая база `apus_blog_test`;
3. схема пересоздаётся, выполняется `manage.p seed`;
4. запускаются PF2 unittest (`tests/run_models.p`, файл
   `tests/models_test.p`) против реальной БД: идемпотентность сидов,
   пагинация/фильтры/поиск, создание и валидация публикаций, теги,
   комментарии, каскадное удаление, ORM-операции и SQL-экранирование;
5. схема и сиды пересоздаются заново, `manage.p stats` проверяет консольный
   сценарий;
6. httpd запускается на свободном порту, готовность ожидается событийным
   опросом `scripts/wait-for-server.mjs` без фиксированного `sleep`;
7. `tests/http_test.mjs` на `node:test` и `fetch` проверяет главную,
   пагинацию, тег, поиск, страницу публикации, 404, комментарии, валидацию,
   админский CRUD, экранирование HTML и устойчивость к SQL-инъекции в поиске;
8. после тестов httpd останавливается; лог httpd пишется в
   `test-httpd.log`.

Тестовая база `apus_blog_test` не затрагивает демонстрационную базу
`apus_blog`.
