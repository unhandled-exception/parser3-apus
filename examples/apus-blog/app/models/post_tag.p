@USE
pf2/lib/sql/models/structs.p

@CLASS
PostTag

## Модель связи публикации и тега (таблица post_tags).

@OPTIONS
locals

@BASE
pfModelTable

@create[aOptions]
## aOptions.tableName[post_tags]
  ^BASE:create[
    ^hash::create[$aOptions]
    $.tableName[^if(def $aOptions.tableName){$aOptions.tableName}{post_tags}]
    $.tableAlias[pt]
    $.allAsTable(true)
  ]

  ^self.addFields[
    $.postID[$.dbField[post_id] $.processor[uint] $.plural[posts]]
    $.tagID[$.dbField[tag_id] $.processor[uint] $.plural[tags]]
  ]
