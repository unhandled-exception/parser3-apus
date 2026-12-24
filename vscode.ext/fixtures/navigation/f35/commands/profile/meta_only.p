@USE
commands/console_command.p

@CLASS
MetaOnlyCommand
@BASE
aqlBaseConsoleCommand
@OPTIONS
locals

@create[aOptions]
## aOptions.core
  ^BASE:create[$aOptions]

@run[]
  $lCore[$core]
