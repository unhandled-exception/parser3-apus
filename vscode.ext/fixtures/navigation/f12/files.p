@CLASS
FilesExchange
@BASE
pfModelTable

@create[aOptions]
  ^BASE:create[$aOptions]
  ^self.assignModule[versions;aqlProfileVersions]
  ^self.own[]
  ^self.helper[]

@own[]
  $result[1]
