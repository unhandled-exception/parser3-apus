@USE
structs.p
@CLASS
RootTwo
@BASE
pfModelTable

@create[aOptions]
  ^BASE:create[$aOptions]
  ^self.assignModule[shared;models/shared.p@SharedMod]
