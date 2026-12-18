#!/usr/bin/env parser3

@main[][locals]
## Консольный менеджер apus-blog: manage.p seed | manage.p stats.
  ^use[config/app_config.p]
  ^use[pf2/lib/console/console_app.p]

  $lBlog[^create_blog[]]
  $lApp[^pfConsoleApp::create[]]
  ^lApp.assignCommand[seed;console/commands.p@SeedCommand;$.blog[$lBlog]]
  ^lApp.assignCommand[stats;console/commands.p@StatsCommand;$.blog[$lBlog]]
  $result[^lApp.run[]]

@auto[filespec]
## Автономная настройка Parser3 для консольного запуска.
  $confdir[^file:dirname[$filespec]]
  $appDir[^file:dirname[$confdir]]
  $projectRoot[^file:dirname[$appDir]]
  $request:document-root[$projectRoot]

  $CLASS_PATH[^table::create{path
/app
/vendor
}]

  $binDir[$projectRoot/bin]
  $SQL[
    $.drivers[^table::create{protocol	driver	client
postgresql	$binDir/lib/libparser3postgresql.so	$binDir/lib/system/libpq.so
}]
  ]

@unhandled_exception[exception;stack]
Unhandled Exception^if(def $exception.type){ ($exception.type)}
Source: $exception.source
Comment: $exception.comment
^if(def $exception.file){File: $exception.file (${exception.lineno}:${exception.colno})}
^if($stack){
Stack trace:
^stack.foreach[;lFrame]{$lFrame.name^#09$lFrame.file (${lFrame.lineno}:${lFrame.colno})}[^#0A]
}
