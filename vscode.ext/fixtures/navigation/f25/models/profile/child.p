@USE
base.p
@CLASS
ChildModel
@BASE
BaseModel
@OPTIONS
locals

@work[]
  $result[2]

@foreachRun[]
  $h[$.alpha[$.val[1]] $.beta[$.val[2]]]
  ^h.foreach[k;v]{
    $v.val
    $k
  }

@readAccount[]
  $result[$self.accountID + $self.status]

@missingProps[]
  $result[$self.missingProp + $self.onlyGet]
  $self.newField[1]
  $result[$self.accountID]

@aliasRun[]
  $alias[^hash::create[$.k[1]]]
  $alias
