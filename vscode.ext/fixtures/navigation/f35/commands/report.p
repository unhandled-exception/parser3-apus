@CLASS
ReportCommand

@BASE
BaseConsoleCommand

@OPTIONS
locals

@create[aOptions]
## aOptions.core
  ^BASE:create[$aOptions]

@aggregate[aArgs;aSwitches]
  $lMC[^core.items.one[$.mcID[$aArgs.1]]]
  $a[$core]
  $b[$self.core]
  $lRawServices[$core.reportService]
  $lSelfServices[$self.core.reportService]

  ^self.core.reportService.postAggregate[
    $.mcID[$aArgs.1]
  ]
  ^core.reportService.aggregate[
    $.mcID[$aArgs.1]
  ]
