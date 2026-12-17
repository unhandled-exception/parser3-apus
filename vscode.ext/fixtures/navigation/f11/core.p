@CLASS
Core
@BASE
pfModelModule

@create[aOptions]
  ^BASE:create[$aOptions]
  ^self.assignModule[accounts;accounts.p@Accounts]
  ^self.assignModule[utils;Utils]

@ping[]
  $result[1]
