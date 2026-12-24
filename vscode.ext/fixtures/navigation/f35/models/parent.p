@CLASS
ParentModuleHost

@BASE
pfModelModule

@OPTIONS
locals

@create[aOptions]
  $self.backend[^StubBackend::create[]]
  ^BASE:create[$aOptions]

  ^self.assignModule[worker;models/worker.p@WorkerModule;$.backend[$self.backend]]
  ^self.assignModule[worker2;models/worker.p@WorkerModule]

@run[]
  $result[^self.worker.run[]]
