@CLASS
OrphanCommand

@BASE
BaseConsoleCommand

@OPTIONS
locals

@run[]
  $lCore[$core]
  $lSelfCore[$self.core]
  ^core.reportService.aggregate[]
  ^self.core.reportService.aggregate[]
