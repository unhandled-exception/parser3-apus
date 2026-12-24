@CLASS
ProfileCore

@BASE
pfModelModule

@OPTIONS
locals

@create[aOptions]
  ^BASE:create[$aOptions]

  ^self.assignModule[reportService;models/report_module.p@ReportServiceModule]
  ^self.assignModule[items;models/items.p@ItemModule]

@ping[]
  $result[ok]
