@USE
pf2/lib/console/console_app.p

@CLASS
SeedCommand

## Команда manage.p seed: заполняет базу тестовыми данными.

@OPTIONS
locals

@BASE
pfConsoleCommand

@create[aOptions]
## aOptions.blog — корневая модель Blog.
  ^BASE:create[$aOptions]
  $self.blog[$aOptions.blog]

@process[aArgs;aSwitches]
  ^BASE:process[$aArgs;$aSwitches]
  ^self.blog.seed[]
  $lStats[^self.blog.stats[]]
  ^self.print[Сид завершён. Авторов: $lStats.authors, тегов: $lStats.tags, публикаций: $lStats.postsTotal (опубликовано: $lStats.postsPublished, черновиков: $lStats.postsDraft), комментариев: $lStats.comments]
  $result[]

#----------------------------------------------------------------------------------------------

@CLASS
StatsCommand

## Команда manage.p stats: печатает статистику блога.

@OPTIONS
locals

@BASE
pfConsoleCommand

@create[aOptions]
## aOptions.blog — корневая модель Blog.
  ^BASE:create[$aOptions]
  $self.blog[$aOptions.blog]

@process[aArgs;aSwitches]
  ^BASE:process[$aArgs;$aSwitches]
  $lStats[^self.blog.stats[]]
  ^self.print[Статистика блога:]
  ^self.print[  Авторов: $lStats.authors]
  ^self.print[  Тегов: $lStats.tags]
  ^self.print[  Публикаций: $lStats.postsTotal]
  ^self.print[  Опубликовано: $lStats.postsPublished]
  ^self.print[  Черновиков: $lStats.postsDraft]
  ^self.print[  Комментариев: $lStats.comments]
  $result[]
