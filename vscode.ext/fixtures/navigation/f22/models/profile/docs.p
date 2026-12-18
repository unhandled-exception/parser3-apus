@USE
structs.p
@CLASS
aqlProfileCoreAccountsDocs
@BASE
pfModelTable
@OPTIONS
locals

@balance[]
  $b[$core.accounts.balances]
  $cb[$core.accounts.charges.balances]
  $x[$cb]
  $result[^CSQL.connect{
    select $cb.period, $cb.accountID, $cb.balanceIn, $cb.TE, $b.accountID
    from $cb.TE
    where $cb.accountID = $b.accountID
  }]
  $plainTE[$cb.TE]
  $plainName[$x.accountID]
  $unknown[$aOptions.unknown]
  $unknown.accountID
  $same[$core.accounts.charges]
  $same[$core.accounts.balances]
  $same.accountID
  ^if(def $cb){
    $ifField[$cb.accountID]
  }
