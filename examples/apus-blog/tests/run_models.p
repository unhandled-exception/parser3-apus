#!/usr/bin/env parser3

@main[][locals]
## Запуск PF2 unittest для моделей и ORM против реальной БД.
  ^use[config/app_config.p]
  ^use[pf2/lib/tests/unittest.p]

  $lTests[^pfUnittestProgram::create[]]
  $result[^lTests.main[]]

@auto[filespec]
## Настраиваем Parser3 для запуска тестов из каталога tests.
  $confdir[^file:dirname[$filespec]]
  $projectRoot[^file:dirname[$confdir]]
  $request:document-root[$confdir]

  $CLASS_PATH[^table::create{path
/
/../app
/../vendor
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
