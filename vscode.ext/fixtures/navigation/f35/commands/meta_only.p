@CLASS
MetaOnlyCommand

@BASE
BaseConsoleCommand

@OPTIONS
locals

@create[aOptions]
## aOptions.core
  ^BASE:create[$aOptions]

@run[]
  $lCore[$core]
