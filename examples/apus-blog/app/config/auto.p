@conf[filespec]
## Конфигурация встроенного httpd Parser3 для apus-blog.
## Запуск: bin/parser3 -p 8080 -d app/public -f app/config/auto.p

$request:charset[utf-8]
$response:charset[utf-8]
$response:content-type[
  $.value[text/html]
  $.charset[$response:charset]
]

# В dev-приложении перекомпилируем auto.p на каждый запрос, чтобы правки
# подхватывались без перезапуска httpd.
$HTTPD[
  $.code-cache(false)
]

$CLASS_PATH[^table::create{path
/..
/../../vendor
}]

$binDir[$request:document-root/../../bin]
$SQL[
  $.drivers[^table::create{protocol	driver	client
postgresql	$binDir/lib/libparser3postgresql.so	$binDir/lib/system/libpq.so
}]
]

@auto[]
$request:charset[utf-8]
$response:charset[utf-8]
$response:content-type[
  $.value[text/html]
  $.charset[$response:charset]
]

@unhandled_exception[exception;stack][locals]
$response:status(500)
$response:content-type[
  $.value[text/html]
  $.charset[$response:charset]
]
<!DOCTYPE html>
<html lang="ru">
<head>
  <meta charset="utf-8">
  <title>Ошибка сервера</title>
  <link rel="stylesheet" href="/assets/bootstrap/css/bootstrap.min.css">
</head>
<body class="p-4">
  <div class="container">
    <h1>Внутренняя ошибка приложения</h1>
    <p>Тип: <code>^taint[html][$exception.type]</code></p>
    <p>Комментарий: <code>^taint[html][$exception.comment]</code></p>
    ^if(def $exception.file){
      <p>Файл: <code>^taint[html][$exception.file] (${exception.lineno}:${exception.colno})</code></p>
    }
    ^if($stack){
      <h2>Стек вызовов</h2>
      <table class="table table-sm">
        <thead><tr><th>Метод</th><th>Файл</th></tr></thead>
        <tbody>
        ^stack.foreach[;lFrame]{
          <tr><td>^taint[html][$lFrame.name]</td><td><code>^taint[html][$lFrame.file] (^taint[html][$lFrame.lineno]:^taint[html][$lFrame.colno])</code></td></tr>
        }
        </tbody>
      </table>
    }
  </div>
</body>
</html>

@GET_MIME-TYPES[]
$result[^table::create{ext	mime-type
css	text/css
js	application/javascript
json	application/json
txt	text/plain
svg	image/svg+xml
png	image/png
jpg	image/jpeg
jpeg	image/jpeg
gif	image/gif
ico	image/x-icon
woff	application/font-woff
woff2	font/woff2
}]

@CLASS
httpd

@OPTIONS
partial

@main[result][locals]
## Обслуживает статику из app/public и передаёт остальные запросы PF2-приложению.
  $lPath[$request:path]

  ^if(^lPath.match[^^/assets/] && -f $lPath){
    ^if(^lPath.match[\.css^$]){
      $response:content-type[
        $.value[text/css]
        $.charset[$response:charset]
      ]
    }(^lPath.match[\.js^$]){
      $response:content-type[
        $.value[application/javascript]
        $.charset[$response:charset]
      ]
    }{
      $response:content-type[
        $.value[application/octet-stream]
        $.charset[$response:charset]
      ]
    }
    $response:body[$.file[$lPath] $.name[]]
    ^return[]
  }

  ^use[config/app_config.p]
  $lApp[^create_app[]]
  ^lApp.run[]
