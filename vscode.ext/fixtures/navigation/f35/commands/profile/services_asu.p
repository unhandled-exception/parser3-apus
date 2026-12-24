@USE
commands/console_command.p

@CLASS
ServicesAsuCommand
@BASE
aqlBaseConsoleCommand
@OPTIONS
locals

@create[aOptions]
## aOptions.core
  ^BASE:create[$aOptions]

@aggregate[aArgs;aSwitches]
  $lMC[^core.mc.one[$.mcID[$aArgs.1]]]
  $a[$core]
  $b[$self.core]
  ^self.core.servicesASU.postAggregate[
    $.mcID[$aArgs.1]
  ]
  ^core.servicesASU.aggregate[
    $.mcID[$aArgs.1]
  ]
