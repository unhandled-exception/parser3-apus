@CLASS
pfSQLTable

@GET_TE[]
  $result[$self._table]

@CLASS
pfModelChainMixin
@OPTIONS
locals

@__init__[aThis;aOptions]
  $aThis._csql[$aOptions.sql]
  $aThis.CSQL[$aThis._csql]

@CLASS
pfModelTable
@BASE
pfSQLTable

@create[aOptions]
  ^pfModelChainMixin:mixin[$self]
