@CLASS
Accounts
@BASE
pfModelTable

@create[aOptions]
  ^BASE:create[$aOptions]
  ^self.assignModule[attrs;Attrs]

@all[aOptions]
  $result[]
