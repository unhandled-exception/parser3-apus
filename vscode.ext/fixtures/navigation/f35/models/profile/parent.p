@USE
pf2/lib/sql/models/structs.p

@CLASS
ParentModuleHost
@BASE
pfModelModule
@OPTIONS
locals

@create[aOptions]
  $self.backend[^FixtureBackend::create[]]
  ^BASE:create[$aOptions]
  ^self.assignModule[worker;models/profile/worker.p@WorkerModule;$.backend[$self.backend]]
  ^self.assignModule[worker2;models/profile/worker.p@WorkerModule]

@run[]
  $result[^self.worker.run[]]
