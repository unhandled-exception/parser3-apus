@USE
structs.p
@CLASS
aqlProfileCoreAccounts
@BASE
pfModelTable

@run[]
  $result[^core.mc.get[1]]
  $a[$core]
  $b[$self.core]
  $c[$aOptions.core]
  $d[$self.core.tables]
