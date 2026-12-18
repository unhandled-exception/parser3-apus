@USE
models/profile/structs.p
@CLASS
aqlProfileCore
@BASE
pfModelTable
@create[aOptions]
  ^BASE:create[$aOptions]
  ^self.assignModule[mc;models/profile/man_comps.p@aqlProfileCoreManComps]
  ^self.assignModule[acc;models/profile/accounts.p@aqlProfileCoreAccounts::create]
  ^self.assignModule[pathOnly;models/profile/path_only.p]
  ^self.assignModule[classOnly;ClassOnlyModule]

@run[]
  $result[^self.mc.get[]]
  $other[$self.mc.name]
  ^self.pathOnly.ping[]
  ^self.classOnly.ping[]
