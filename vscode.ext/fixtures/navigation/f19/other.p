@USE
models/profile/structs.p
@CLASS
aqlProfileOther
@BASE
pfModelTable

@create[aOptions]
  ^BASE:create[$aOptions]
  ^self.assignModule[mc;models/profile/other_mc.p@aqlOtherManComps]
