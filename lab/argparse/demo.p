@USE
argparse.p

@main[]
  $lParser[^apusArgparse::create[$.prog[apus-argparse-demo] $.description[Demo of the Parser3 argparse experiment.] $.epilog[Try: demo.p -v --count 3 file.txt]]]
  ^lParser.addArgument[-v;--verbose;$.action[storeTrue] $.help[enable verbose output]]
  ^lParser.addArgument[-c;--count;$.type[int] $.default[1] $.help[number of retries]]
  ^lParser.addArgument[file;$.help[input file]]
  ^try{
    $lNamespace[^lParser.parseArgs[]]
  }{
    ^if($exception.type eq "apus.argparse.exit"){
      $exception.handled(true)
      $lComment[^exception.comment.trim[end]]
      $console:line[$lComment]
      $response:status[$exception.source]
      $result[]
      ^return[]
    }
    $exception.handled(true)
    ^throw[$exception]
  }
  $console:line[file=$lNamespace.file]
  ^if($lNamespace.verbose){
    $console:line[verbose=true]
  }{
    $console:line[verbose=false]
  }
  $lNumRetries[$lNamespace.[count]]
  $console:line[count=$lNumRetries]
  $result[]
