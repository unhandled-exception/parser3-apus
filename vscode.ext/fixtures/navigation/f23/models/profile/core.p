@USE
structs.p
@USE
../sql/connection.p
@CLASS
aqlProfileCore
@BASE
pfModelTable
@OPTIONS
locals

@create[aOptions]
  $aOptions.sql[^pfSQLConnection::create[]]
  ^BASE:create[$aOptions]
  ^self.assignModule[accounts;models/profile/exempts.p@aqlProfileCoreExempts]
