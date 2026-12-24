@CLASS
MissingCoreCommand

@BASE
BaseConsoleCommand

@OPTIONS
locals

@create[aOptions]
## aOptions.sql
  ^BASE:create[$aOptions]

@run[]
  $lCore[$core]
  $lSelfCore[$self.core]
