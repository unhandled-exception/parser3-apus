@USE
vendor/pf2/unittest.p

@auto[]
  $CLASS_PATH[^table::create{path
.
}]

@main[][locals]
  $lProgram[^pfUnittestProgram::create[]]
  $lProgram._loader[^labTestsLoader::create[]]
  ^lProgram.main[]

#--------------------------------------------------------------------------------------------------

@CLASS
labTestsLoader

@BASE
pfTestsLoader

@OPTIONS
locals

@loadFromPath[aPath;aOptions]
## Без пути загружает тесты только из каталога lab/, где лежит run_tests.p.
  ^if(!def $aPath){
    $aPath[^file:dirname[$request:argv.0]]
    ^if(!^aPath.match[^^/]){
      $lRoot[$request:document-root]
      $aPath[$lRoot$aPath]
    }
  }
  $result[^BASE:loadFromPath[$aPath;$aOptions]]
