@USE
structs.p
@CLASS
RootB
@BASE
pfModelTable

@create[aOptions]
  ^BASE:create[$aOptions]
  ^self.assignModule[bmod;models/b_mod.p@BMod]
