@USE
pf2/lib/sql/models/structs.p

@CLASS
Tag

## Модель тега публикации.

@OPTIONS
locals

@BASE
pfModelTable

@create[aOptions]
## aOptions.tableName[tags]
  ^BASE:create[
    ^hash::create[$aOptions]
    $.tableName[^if(def $aOptions.tableName){$aOptions.tableName}{tags}]
    $.tableAlias[t]
  ]

  ^self.addFields[
    $.id[$.dbField[id] $.primary(true) $.processor[uint]]
    $.name[$.dbField[name]]
    $.slug[$.dbField[slug]]
  ]

  $_defaultOrderBy[$.name[asc] $.id[asc]]
