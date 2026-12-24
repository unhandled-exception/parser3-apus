@CLASS
Demo

@OPTIONS
locals

@create[aOptions]
  $self.worker[^if($aOptions.worker){^DemoWorker::create[$self]}]
  $self.stamp[^if($aOptions.stamp){^date::create[2026-12-24]}]

@direct[]
  $result[^self.worker.work[]]

@base[]
  $result[^self.worker.baseRun[]]

@bare[]
  $result[^worker.work[]]

@alias[]
  $lWorker[$self.worker]
  $result[^lWorker.work[]]

@stamp[]
  $lStamp[$self.stamp]
  $result[^lStamp.iso-string[]]
