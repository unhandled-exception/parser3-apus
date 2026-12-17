@CLASS
Core
@BASE
pfModelModule

@create[aOptions]
  ^BASE:create[$aOptions]
  ^self.assignModule[accounts;accounts.p;$.unused[1]]
  ^self.assignModule[ext;ext_file.p]
  ^self.assignModule[utils;Utils]

@ping[]
  $result[1]
