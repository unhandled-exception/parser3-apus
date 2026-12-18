@CLASS
pfModelChainMixin

@__init__[aThis;aOptions]
  $aOptions[^hash::create[$aOptions]]
  ^if(!def $aOptions.core){
    $aOptions.core[$aThis]
  }
  $lDefaultModelExportFields[
    $.sql[_csql]
    $.core[_core]
  ]
  $aThis._core[$aOptions.core]
  $aThis.core[$aThis._core]

@CLASS
pfModelTable
@BASE
pfSQLTable

@create[aOptions]
  ^pfModelChainMixin:mixin[$self]
