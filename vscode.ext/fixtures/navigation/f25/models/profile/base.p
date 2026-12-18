@USE
structs.p
@CLASS
BaseModel
@BASE
pfModelTable
@OPTIONS
locals

@create[aOptions]
  ^BASE:create[$aOptions]
  ^self.addFields[
    $.accountID[$.dbField[account_id]]
    $.isOutdated[$.dbField[is_outdated]]
  ]

@GET_status[]
  $result[1]

@SET_status[aValue]
  $self._status[$aValue]

@GET_onlyGet[]
  $result[2]

@run[oldParam]
  $localVar[1]
  $result[$localVar + $oldParam + $self.accountID + $self.status]

@work[]
  $result[1]
