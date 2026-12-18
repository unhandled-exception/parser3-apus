@USE
models/profile/structs.p
@CLASS
aqlProfileCore
@BASE
pfModelTable

@create[aOptions]
  ^BASE:create[$aOptions]
  ^self.assignModule[accounts;models/profile/accounts.p@aqlProfileCoreAccounts]
