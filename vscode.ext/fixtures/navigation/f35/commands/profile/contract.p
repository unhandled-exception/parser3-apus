@USE
commands/console_command.p

@CLASS
ContractCommand
@BASE
aqlBaseConsoleCommand
@OPTIONS
locals

@create[aOptions]
## aOptions.core
## aOptions.sql
## aOptions.schema
  ^BASE:create[$aOptions]

@run[]
  $lTx[^self.CSQL.transaction[]]
  $lTables[^self.SCHEMA.table[]]
  $lCore[^self.core.ping[]]
