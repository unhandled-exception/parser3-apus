@CLASS
IgnoredSqlBase

@BASE
CommandRoot

@OPTIONS
locals

@create[aOptions]
  ^BASE:create[$aOptions]
  ^pfModelChainMixin:mixin[$self;$aOptions]


#--------------------------------------------------------------------------------------------------

@CLASS
IgnoredSqlCommand

@BASE
IgnoredSqlBase

@OPTIONS
locals

@create[aOptions]
## aOptions.core
## aOptions.sql
## aOptions.schema
## aOptions.ignoreSQLFields
  ^BASE:create[$aOptions]

@run[]
  $lTx[^self.CSQL.transaction[]]
  $lCore[^self.core.ping[]]


#--------------------------------------------------------------------------------------------------

@CLASS
DirectIgnoredSqlBase

@BASE
CommandRoot

@OPTIONS
locals

@create[aOptions]
  ^BASE:create[$aOptions]
  ^pfModelChainMixin:mixin[$self;^hash::create[$aOptions]
    $.ignoreSQLFields(true)
  ]


#--------------------------------------------------------------------------------------------------

@CLASS
DirectIgnoredSqlCommand

@BASE
DirectIgnoredSqlBase

@OPTIONS
locals

@create[aOptions]
## aOptions.core
## aOptions.sql
## aOptions.schema
  ^BASE:create[$aOptions]

@run[]
  $lTx[^self.CSQL.transaction[]]
  $lCore[^self.core.ping[]]
