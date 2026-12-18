@USE
structs.p
@CLASS
aqlProfileCoreAccounts
@BASE
pfModelTable
@OPTIONS
locals

@create[aOptions]
  $self.tableName[$aOptions.core.tables.services_accounts]
  $lObj[^aqlProfileCoreManComps::create[]]
  $lName[$lObj.name]
  $lHash[^hash::create[$.alpha[1] $.beta[2]]]
  $lAlpha[$lHash.alpha]
  $lLit[$.gamma[3] $.delta[4]]
  $lGamma[$lLit.gamma]
  $self.config[^hash::create[$.mode[fast]]]
  $lMode[$self.config.mode]
  $self.obj[^aqlProfileCoreManComps::create[]]
  $lObjName[$self.obj.name]
  $a[$aOptions.unknown.deep]
