@USE
commands/console_command.p

@CLASS
IgnoredSqlBase
@BASE
pfConsoleCommandWithSubcommands
@OPTIONS
locals

@create[aOptions]
  ^BASE:create[$aOptions]
  ^pfModelChainMixin:mixin[$self;^hash::create[$aOptions]
    $.ignoreSQLFields(true)
  ]

@CLASS
IgnoredSqlCommand
@BASE
IgnoredSqlBase
@OPTIONS
locals

@create[aOptions]
## aOptions.core
## aOptions.sql
## aOptions.schema
  ^BASE:create[$aOptions]

@run[]
  $lTx[^self.CSQL.transaction[]]
  $lCore[^self.core.ping[]]
