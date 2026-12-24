@USE
pf2/lib/sql/models/structs.p

@CLASS
aqlProfileCore
@BASE
pfModelModule
@OPTIONS
locals

@create[aOptions]
  ^BASE:create[$aOptions]
  ^self.assignModule[servicesASU;models/profile/asu/services_asu.p@aqlProfileCoreServicesAsu]
  ^self.assignModule[mc;models/profile/mc.p@aqlProfileCoreMc]

@ping[]
  $result[ok]
