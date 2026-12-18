@USE
structs.p
@CLASS
aqlProfileCoreAccounts
@BASE
pfModelTable

@create[aOptions]
  ^BASE:create[$aOptions]
  ^self.assignModule[balances;models/profile/bills.p@aqlProfileCoreAccountsBalances]
  ^self.assignModule[charges;models/profile/bills.p@aqlProfileCoreAccountsCharges]
  ^self.assignModule[docs;models/profile/docs.p@aqlProfileCoreAccountsDocs]
