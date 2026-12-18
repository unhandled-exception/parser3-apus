@USE
pf2/lib/sql/models/structs.p

@CLASS
Author

## Модель автора публикации.

@OPTIONS
locals

@BASE
pfModelTable

@create[aOptions]
## aOptions.tableName[authors]
  ^BASE:create[
    ^hash::create[$aOptions]
    $.tableName[^if(def $aOptions.tableName){$aOptions.tableName}{authors}]
    $.tableAlias[a]
  ]

  ^self.addFields[
    $.id[$.dbField[id] $.primary(true) $.processor[uint]]
    $.name[$.dbField[name]]
    $.email[$.dbField[email]]
  ]

  $_defaultOrderBy[$.name[asc] $.id[asc]]
