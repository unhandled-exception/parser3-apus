@USE
pf2/lib/sql/models/structs.p

@CLASS
WorkerModule
@BASE
pfModelModule
@OPTIONS
locals

@create[aOptions]
  ^BASE:create[$aOptions]
  $self.backend[$aOptions.backend]

@run[]
  $result[^self.backend.run[]]
