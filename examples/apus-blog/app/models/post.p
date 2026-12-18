@USE
pf2/lib/sql/models/structs.p

@CLASS
Post

## Модель публикации блога.

@OPTIONS
locals

@BASE
pfModelTable

@create[aOptions]
## aOptions.tableName[posts]
  ^BASE:create[
    ^hash::create[$aOptions]
    $.tableName[^if(def $aOptions.tableName){$aOptions.tableName}{posts}]
    $.tableAlias[p]
  ]

  ^self.addFields[
    $.id[$.dbField[id] $.primary(true) $.processor[uint]]
    $.slug[$.dbField[slug]]
    $.title[$.dbField[title]]
    $.excerpt[$.dbField[excerpt]]
    $.body[$.dbField[body]]
    $.authorID[$.dbField[author_id] $.processor[uint] $.plural[authors]]
    $.status[$.dbField[status]]
    $.publishedAt[$.dbField[published_at] $.processor[datetime]]
    $.createdAt[$.dbField[created_at] $.processor[auto_now] $.skipOnUpdate(true)]
    $.updatedAt[$.dbField[updated_at] $.processor[auto_now]]
    $.authorName[$.expression[a.name] $.fieldExpression[a.name]]
  ]

  $_defaultOrderBy[$.publishedAt[desc] $.id[desc]]

@_allJoin[aOptions]
## Присоединяет таблицу авторов, чтобы получить имя автора одним запросом.
  $result[left join authors as a on a.id = $self.authorID]

@findBySlug[aSlug;aOptions]
## Находит публикацию по slug.
## aOptions.publishedOnly(false) — искать только опубликованные публикации.
  $lConditions[$.slug[$aSlug]]
  ^if(^aOptions.publishedOnly.bool(false)){
    $lConditions[$.slug[$aSlug] $.status[published]]
  }
  $result[^self.one[$lConditions]]
  ^if(!def $result.id){
    $result[^hash::create[]]
  }
