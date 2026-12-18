@USE
pf2/lib/sql/models/structs.p

@CLASS
Comment

## Модель комментария к публикации.

@OPTIONS
locals

@BASE
pfModelTable

@create[aOptions]
## aOptions.tableName[comments]
  ^BASE:create[
    ^hash::create[$aOptions]
    $.tableName[^if(def $aOptions.tableName){$aOptions.tableName}{comments}]
    $.tableAlias[c]
  ]

  ^self.addFields[
    $.id[$.dbField[id] $.primary(true) $.processor[uint]]
    $.postID[$.dbField[post_id] $.processor[uint] $.plural[posts]]
    $.authorName[$.dbField[author_name]]
    $.body[$.dbField[body]]
    $.createdAt[$.dbField[created_at] $.processor[auto_now] $.skipOnUpdate(true)]
  ]

  $_defaultOrderBy[$.createdAt[asc] $.id[asc]]

@forPost[aPostID]
## Возвращает комментарии публикации в порядке добавления.
  $result[^self.all[
    $.postID[$aPostID]
    $.orderBy[$.createdAt[asc] $.id[asc]]
    $.asArray(true)
  ]]
