@USE
structs.p
@CLASS
aqlProfileCoreAccountsCharges
@BASE
pfModelTable

@create[aOptions]
  ^BASE:create[$aOptions]
  ^self.assignModule[balances;models/profile/bills.p@aqlProfileCoreAccountsBalances]

@CLASS
aqlProfileCoreAccountsBalances
@BASE
pfModelTable
@OPTIONS
locals

@create[aOptions]
  ^BASE:create[$aOptions]
  ^self.addFields[
    $.accountID[$.dbField[account_id]]
    $.balanceIn[$.dbField[balance_in]]
    $.period[$.dbField[period]]
  ]
