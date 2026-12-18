@USE
structs.p
@CLASS
aqlProfileCore
@BASE
pfModelTable

@create[aOptions]
  ^BASE:create[$aOptions]
  ^self.assignModule[mc;models/profile/man_comps.p@aqlProfileCoreManComps]
  ^self.assignModule[accounts;models/profile/accounts.p@aqlProfileCoreAccounts]
