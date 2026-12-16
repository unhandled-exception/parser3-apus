@USE
vendor/pf2/unittest.p

@auto[]
  $CLASS_PATH[^table::create{path
.
}]

@main[][locals]
  $loader[^pfTestsLoader::create[]]
  $stream[^pfTestStdoutStream::create[]]
  $runner[^pfTextTestsRunner::create[$.stream[$stream]]]

  $tests[^loader.loadFromPath[tests]]
  ^tests.sort[;v]{$v.name}
  ^runner.runTests[$tests;
    $.verbose(true)
  ]
  $result[^stream.flush[]]
