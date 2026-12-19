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

@conditionalShadow[]
  ^if($flag){
    $CSQL[^pfSQLConnection::create[]]
  }
  $result[^CSQL.transaction[]]

@missingProperty[]
  ^missing.transaction[]
