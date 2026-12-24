@CLASS
pfModelChainMixin

@__init__[aThis;aOptions]
## aOptions.core
## aOptions.sql
## aOptions.schema
## aOptions.ignoreSQLFields(false)
  $aOptions[^hash::create[$aOptions]]
  ^if(!def $aOptions.core){
    $aOptions.core[$aThis]
  }
  $aThis._core[$aOptions.core]
  $aThis.core[$aThis._core]
  ^if(!^aOptions.ignoreSQLFields.bool(false)){
    $aThis._csql[$aOptions.sql]
    $aThis.CSQL[$aThis._csql]
    $aThis._schema[$aOptions.schema]
    $aThis.SCHEMA[$aThis._schema]
  }

@CLASS
pfModelModule
@BASE
pfClass

@create[aOptions]
## aOptions.core
## aOptions.sql
## aOptions.schema
  ^BASE:create[$aOptions]
  ^if(!^aOptions.ignoreChainMixin.bool(false)){
    ^pfModelChainMixin:mixin[$self;$aOptions]
  }

@CLASS
pfModelTable
@BASE
pfClass

@create[aOptions]
## aOptions.core
## aOptions.sql
## aOptions.schema
  ^BASE:create[$aOptions]
  ^if(!^aOptions.ignoreChainMixin.bool(false)){
    ^pfModelChainMixin:mixin[$self;^hash::create[$aOptions]
      $.ignoreSQLFields(true)
    ]
  }
