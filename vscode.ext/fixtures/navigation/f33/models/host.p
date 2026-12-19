@USE
sql/connection.p
@USE
module_impl.p
@CLASS
Host
@OPTIONS
locals

@GET_CSQL[]
  $result[^pfSQLConnection::create[]]

@GET_result[]
  $result[^pfSQLConnection::create[]]

@SET_writeOnly[aValue]
  $self._writeOnly[$aValue]

@create[]
  ^self.assignModule[mod;models/module_impl.p@ModuleImpl]

@bareCall[]
  ^CSQL.transaction[]
  ^self.CSQL.transaction[]
  ^mod.ping[]
  ^self.mod.ping[]

@beforeLocalWrite[]
  $result[^CSQL.transaction[]]
  $CSQL[^hash::create[]]

@localShadow[]
  $CSQL[^hash::create[]]
  $result[^CSQL.transaction[]]

@localShadowUnknown[]
  $CSQL[$undefinedValue]
  $result[^CSQL.transaction[]]

@foreachShadow[]
  $h[$.CSQL[^hash::create[]]]
  ^h.foreach[k;CSQL]{
    ^CSQL.transaction[]
  }

@resultShadow[]
  ^result.transaction[]

@setOnlyCase[]
  ^writeOnly.transaction[]
  ^self.writeOnly.transaction[]

@missingProperty[]
  ^missing.transaction[]

@CLASS
ExportedHost

@create[]
  ^pfChainMixin:mixin[$self;$.exportFields[$.exported[secret]]]

@run[]
  $self.secret[^pfSQLConnection::create[]]
  $result[^exported.transaction[]]
  $result2[^self.exported.transaction[]]

@CLASS
UntypedHost

@GET_CSQL[]
  $result[]

@run[]
  $CSQL[^pfSQLConnection::create[]]
  $result[^CSQL.transaction[]]
  $result2[^self.CSQL.transaction[]]
