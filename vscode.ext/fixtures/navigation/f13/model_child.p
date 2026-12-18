@CLASS
ChildModel
@BASE
BaseModel

@init[]
  ^BASE:init[]
  $self.name[child]
  $childOnly[2]

@useBase[]
  $result[$self.baseField + $self.name + $childOnly]
