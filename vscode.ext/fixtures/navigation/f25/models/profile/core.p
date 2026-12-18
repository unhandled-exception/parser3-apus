@USE
base.p
@USE
child.p
@USE
other.p
@USE
rename_me.p
@CLASS
aqlProfileCore
@BASE
pfModelTable
@OPTIONS
locals

@create[aOptions]
  ^BASE:create[$aOptions]
  ^self.assignModule[mc;models/profile/child.p@ChildModel]
  ^self.assignModule[pathOnly;models/profile/rename_me.p]
  ^self.assignModule[explicit;models/profile/rename_me.p@RenameMe]

@call[]
  $result[^self.mc.work[]]
  $mod[$self.mc]
  ^OtherClass:work[]
