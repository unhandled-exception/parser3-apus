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
  ^self.setupTables[]

@setupTables[]
  $self.tables[
    $.services_accounts[services_accounts]
    $.services_accounts_balances[services_accounts_balances]
  ]
