@USE
commands/console_command.p

@CLASS
OrphanCommand
@BASE
aqlBaseConsoleCommand
@OPTIONS
locals

@run[]
  $lCore[$core]
  $lSelfCore[$self.core]
  ^core.servicesASU.aggregate[]
  ^self.core.servicesASU.aggregate[]
