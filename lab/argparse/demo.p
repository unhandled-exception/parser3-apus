# Демо экспериментального argparse на Parser3.

@USE
argparse.p

@main[]
## Разбирает аргументы демо-парсера и печатает Namespace или текст ошибки.
  $result[]

  $lOptions[
    $.prog[apus-argparse-demo]
    $.description[Demo of the Parser3 argparse experiment.]
    $.epilog[Try: demo.p -v --count 3 file.txt]
  ]
  $lParser[^apusArgparse::create[$lOptions]]

  ^lParser.addArgument[-v;--verbose;
    $.action[storeTrue]
    $.help[enable verbose output]
  ]
  ^lParser.addArgument[-c;--count;
    $.type[int]
    $.default[1]
    $.help[number of retries]
  ]
  ^lParser.addArgument[file;
    $.help[input file]
  ]

  ^try{
    $lNamespace[^lParser.parseArgs[]]
  }{
    ^if($exception.type eq "apus.argparse.exit"){
      $exception.handled(true)
      $response:status[$exception.source]
      ^return[$exception.comment]
    }

    $exception.handled(true)
    ^throw[$exception]
  }

  $lVerbose[false]
  ^if($lNamespace.verbose){
    $lVerbose[true]
  }

  $lNumRetries[$lNamespace.[count]]
  $result[file=$lNamespace.file^#0Averbose=$lVerbose^#0Acount=$lNumRetries^#0A]
