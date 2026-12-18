@USE
models/profile/base.p
@CLASS
ClassUser
@BASE
RenameMe
@OPTIONS
locals

@useIt[]
  $result[^RenameMe:ping[]]
  ^ChildModel:work[]
  ^BaseModel:work[]
