@USE
structs.p
@CLASS
RootOne
@BASE
pfModelTable

@create[aOptions]
  ^BASE:create[$aOptions]
  ^self.assignModule[shared;models/shared.p@SharedMod]
