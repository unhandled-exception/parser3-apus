@CLASS
pfSQLTable

@GET_TE[]
  $result[$self._table]

@CLASS
pfModelTable
@BASE
pfSQLTable

@create[aOptions]
  ^self.addFields[$aOptions.fields]
