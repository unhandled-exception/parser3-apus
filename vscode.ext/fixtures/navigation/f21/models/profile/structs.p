@CLASS
pfSQLTable

@GET_TE[]
  $result[$self._table]

@SET_TE[aValue]
  $self._table[$aValue]

@CLASS
pfModelTable
@BASE
pfSQLTable

@create[aOptions]
  ^self.addFields[$aOptions.fields]
