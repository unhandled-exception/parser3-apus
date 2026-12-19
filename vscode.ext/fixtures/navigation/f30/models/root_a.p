@USE
structs.p
@CLASS
RootA
@BASE
pfModelTable

@create[aOptions]
  ^BASE:create[$aOptions]
  ^self.assignModule[amod;models/a_mod.p@AMod]
