@USE
pf2/lib/sql/models/structs.p

@CLASS
Blog

## Корневая модель блога: модули таблиц и доменные операции.

@OPTIONS
locals

@BASE
pfModelModule

@create[aOptions]
## aOptions.conf — конфигурация приложения.
## aOptions.sql — соединение с базой данных.
  ^BASE:create[$aOptions]

  $self.conf[$aOptions.conf]

  ^self.assignModule[authors;models/author.p@Author]
  ^self.assignModule[tags;models/tag.p@Tag]
  ^self.assignModule[posts;models/post.p@Post]
  ^self.assignModule[postTags;models/post_tag.p@PostTag]
  ^self.assignModule[comments;models/comment.p@Comment]

@allTags[]
## Возвращает все теги, отсортированные по названию.
  $result[^self.tags.all[$.asArray(true) $.orderBy[$.name[asc] $.id[asc]]]]

@allAuthors[]
## Возвращает всех авторов, отсортированных по имени.
  $result[^self.authors.all[$.asArray(true) $.orderBy[$.name[asc] $.id[asc]]]]

@tagsForPost[aPostID]
## Возвращает массив тегов публикации.
  $result[^array::create[]]
  $lLinks[^self.postTags.all[
    $.postID[$aPostID]
    $.orderBy[$.tagID[asc]]
    $.asArray(true)
  ]]
  ^if($lLinks){
    ^lLinks.foreach[;lLink]{
      $lTag[^self.tags.get[$lLink.tagID]]
      ^if(def $lTag.id){
        ^result.append[$lTag]
      }
    }
  }

@postTagIDs[aPostID]
## Возвращает хеш идентификаторов тегов публикации для формы.
  $result[^hash::create[]]
  $lTags[^self.tagsForPost[$aPostID]]
  ^lTags.foreach[;lTag]{
    $result.[$lTag.id](true)
  }

@selectedTagIDs[aForm]
## Собирает выбранные в форме теги из чекбоксов tag_<id>.
  $result[^array::create[]]
  $lTags[^self.allTags[]]
  ^if($lTags){
    ^lTags.foreach[;lTag]{
      $lName[tag_$lTag.id]
      ^if(def $aForm.[$lName]){
        ^result.append[$lTag.id]
      }
    }
  }

@countPublished[aOptions]
## Считает опубликованные публикации с учётом фильтров.
  $lFilter[^self._filterConditions[$aOptions]]
  $result(^self.posts.count[$lFilter.conditions])

@_filterConditions[aOptions] -> [$.conditions[hash] $.empty $.tagSlug $.query]
## Строит условия ORM для списка опубликованных публикаций.
## aOptions.tag — slug тега.
## aOptions.q — поисковая строка.
  $result[
    $.conditions[^hash::create[]]
    $.empty(false)
    $.tagSlug[]
    $.query[]
  ]
  $lTagSlug[^if(def $aOptions.tag){^aOptions.tag.trim[]}]
  $lQuery[^if(def $aOptions.q){^aOptions.q.trim[]}]
  $result.tagSlug[$lTagSlug]
  $result.query[$lQuery]

  $lConditions[$.status[published]]
  ^if(def $lTagSlug && $lTagSlug ne ""){
    $lTag[^self.tags.one[$.slug[$lTagSlug]]]
    ^if(!def $lTag.id){
      $result.empty(true)
      ^return[$result]
    }
    $lLinks[^self.postTags.all[$.tagID[$lTag.id] $.asArray(true)]]
    ^if(!$lLinks){
      $result.empty(true)
      ^return[$result]
    }
    $lPostIDs[^array::create[]]
    ^lLinks.foreach[;lLink]{
      ^lPostIDs.append[$lLink.postID]
    }
    $lConditions[$.status[published] $.[id in][$lPostIDs]]
  }
  ^if(def $lQuery && $lQuery ne ""){
    $lPattern[%${lQuery}%]
    $lSearch[
      $.[title like][$lPattern]
      $.[excerpt like][$lPattern]
      $.[body like][$lPattern]
    ]
    $lConditions[^hash::create[$lConditions] $.OR[$lSearch]]
  }
  $result.conditions[$lConditions]

@listPublished[aOptions] -> [$.posts[array] $.total $.page $.pages $.tag $.q]
## Возвращает страницу опубликованных публикаций с тегами.
## aOptions.page(1) — номер страницы.
## aOptions.perPage — размер страницы (по умолчанию из conf.perPage).
## aOptions.tag — slug тега для фильтра.
## aOptions.q — поисковая строка по заголовку, анонсу и тексту.
  $result[
    $.posts[^array::create[]]
    $.total(0)
    $.page(1)
    $.pages(0)
    $.tag[]
    $.q[]
  ]
  $lPerPage(^aOptions.perPage.int($self.conf.perPage))
  ^if($lPerPage < 1){$lPerPage(3)}
  $lFilter[^self._filterConditions[$aOptions]]
  $result.tag[$lFilter.tagSlug]
  $result.q[$lFilter.query]
  ^if($lFilter.empty){
    ^return[$result]
  }

  $lConds[$lFilter.conditions]
  $lTotal(^self.posts.count[$lConds])
  $result.total($lTotal)

  $lPage(^aOptions.page.int(1))
  ^if($lPage < 1){$lPage(1)}
  $lPages(0)
  ^if($lTotal > 0){
    $lPages(^math:ceiling($lTotal / $lPerPage))
  }
  ^if($lPages > 0 && $lPage > $lPages){$lPage($lPages)}
  $result.page($lPage)
  $result.pages($lPages)

  ^if($lTotal == 0){
    ^return[$result]
  }

  $lOffset(($lPage - 1) * $lPerPage)
  $lPosts[^self.posts.all[
    ^hash::create[$lConds]
    $.orderBy[$.publishedAt[desc] $.id[desc]]
    $.limit($lPerPage)
    $.offset($lOffset)
    $.asArray(true)
  ]]
  $lResultPosts[^array::create[]]
  ^if($lPosts){
    ^lPosts.foreach[;lPost]{
      $lTagList[^self.tagsForPost[$lPost.id]]
      ^lResultPosts.append[
        ^hash::create[$lPost]
        $.tags[$lTagList]
      ]
    }
  }
  $result.posts[$lResultPosts]

@findPublishedPostBySlug[aSlug]
## Находит опубликованную публикацию по slug.
  $result[^self.posts.findBySlug[$aSlug;$.publishedOnly(true)]]

@findPostByID[aPostID]
## Находит публикацию по идентификатору (для админки).
  $result[^hash::create[]]
  ^if(!def $aPostID || !^aPostID.match[^^\d+^$]){
    ^return[$result]
  }
  $lPost[^self.posts.get[$aPostID]]
  ^if(def $lPost.id){
    $result[$lPost]
  }

@commentsForPost[aPostID]
## Возвращает комментарии публикации.
  $result[^self.comments.forPost[$aPostID]]

@savePost[aPostID;aData] -> [$.id $.errors[hash]]
## Проверяет и сохраняет публикацию вместе с тегами.
## aPostID — пусто для новой публикации, иначе идентификатор изменяемой.
## aData — поля формы: slug, title, excerpt, body, authorID, status, publishedAt, tagIDs.
## Возвращает идентификатор сохранённой публикации или хеш ошибок валидации.
  $result[$.id[] $.errors[^hash::create[]]]
  $lErrors[$result.errors]

  $lSlug[^if(def $aData.slug){^aData.slug.trim[]}]
  $lTitle[^if(def $aData.title){^aData.title.trim[]}]
  $lExcerpt[^if(def $aData.excerpt){^aData.excerpt.trim[]}]
  $lBody[^if(def $aData.body){^aData.body.trim[]}]
  $lStatus[^if(def $aData.status){^aData.status.trim[]}]
  $lAuthorID[^if(def $aData.authorID){^aData.authorID.trim[]}]
  $lPublishedRaw[^if(def $aData.publishedAt){^aData.publishedAt.trim[]}]

  ^if(!def $lSlug || $lSlug eq ""){
    $lErrors.slug[Укажите slug публикации.]
  }{
    ^if(!^lSlug.match[^^[a-z0-9]+(?:-[a-z0-9]+)*^$]){
      $lErrors.slug[Slug может содержать только строчные латинские буквы, цифры и дефисы.]
    }{
      $lExistingSlug[^self.posts.one[$.slug[$lSlug]]]
      ^if(def $lExistingSlug.id && $lExistingSlug.id ne $aPostID){
        $lErrors.slug[Публикация с таким slug уже существует.]
      }
    }
  }

  ^if(!def $lTitle || $lTitle eq ""){
    $lErrors.title[Укажите заголовок публикации.]
  }
  ^if(!def $lBody || $lBody eq ""){
    $lErrors.body[Укажите текст публикации.]
  }

  $lAuthor[]
  ^if(!def $lAuthorID || !^lAuthorID.match[^^\d+^$]){
    $lErrors.authorID[Выберите автора публикации.]
  }{
    $lAuthor[^self.authors.one[$.id[$lAuthorID]]]
    ^if(!def $lAuthor.id){
      $lErrors.authorID[Выбранный автор не найден.]
    }
  }

  ^if(!def $lStatus || ($lStatus ne "draft" && $lStatus ne "published")){
    $lErrors.status[Некорректный статус публикации.]
  }

  $lPublishedAt[]
  ^if($lStatus eq "published"){
    ^if(def $lPublishedRaw && $lPublishedRaw ne ""){
      $lNormalized[^lPublishedRaw.replace[T; ]]
      ^if(^lNormalized.match[^^\d{4}-\d{2}-\d{2} \d{2}:\d{2}^$]){
        $lNormalized[${lNormalized}:00]
      }
      ^if(!^lNormalized.match[^^\d{4}-\d{2}-\d{2} \d{2}:\d{2}:\d{2}^$]){
        $lErrors.publishedAt[Укажите дату публикации в формате ГГГГ-ММ-ДД ЧЧ:ММ.]
      }{
        ^unsafe{
          $lPublishedAt[^date::create[$lNormalized]]
        }{
          $exception.handled(true)
          $lErrors.publishedAt[Некорректная дата публикации.]
        }
      }
    }{
      ^if($aPostID){
        $lExisting[^self.findPostByID[$aPostID]]
        $lPublishedAt[$lExisting.publishedAt]
      }
      ^if(!def $lPublishedAt || $lPublishedAt eq ""){
        $lPublishedAt[^date::now[]]
      }
    }
  }

  ^if($lErrors){
    ^return[$result]
  }

  $lData[
    $.slug[$lSlug]
    $.title[$lTitle]
    $.excerpt[$lExcerpt]
    $.body[$lBody]
    $.authorID[$lAuthor.id]
    $.status[$lStatus]
    $.publishedAt[$lPublishedAt]
  ]

  $lSelected[^hash::create[]]
  $lRawTagIDs[$aData.tagIDs]
  ^if(def $lRawTagIDs){
    ^lRawTagIDs.foreach[;lTagID]{
      ^if(^lTagID.match[^^\d+^$]){
        $lTag[^self.tags.one[$.id[$lTagID]]]
        ^if(def $lTag.id){
          $lSelected.[$lTag.id](true)
        }
      }
    }
  }

  ^self.CSQL.transaction{
    ^if($aPostID){
      ^self.posts.modify[$aPostID;$lData]
      $lPostID($aPostID)
    }{
      $lPostID(^self.posts.new[$lData])
    }
    $result.id[$lPostID]

    ^self.postTags.deleteAll[$.postID[$lPostID]]
    ^lSelected.foreach[lTagID;]{
      ^self.postTags.new[
        $.postID[$lPostID]
        $.tagID[$lTagID]
      ]
    }
  }

@deletePost[aPostID]
## Удаляет публикацию, её теги и комментарии.
  ^self.CSQL.transaction{
    ^self.postTags.deleteAll[$.postID[$aPostID]]
    ^self.comments.deleteAll[$.postID[$aPostID]]
    ^self.posts.delete[$aPostID]
  }

@createComment[aPost;aData] -> [$.id $.errors[hash]]
## Проверяет и сохраняет комментарий к публикации.
## aPost — хеш публикации.
## aData — поля формы: authorName, body.
  $result[$.id[] $.errors[^hash::create[]]]
  $lErrors[$result.errors]
  $lAuthorName[^if(def $aData.authorName){^aData.authorName.trim[]}]
  $lBody[^if(def $aData.body){^aData.body.trim[]}]

  ^if(!def $lAuthorName || $lAuthorName eq ""){
    $lErrors.authorName[Укажите имя автора комментария.]
  }{
    $lLength(^lAuthorName.length[])
    ^if($lLength > 100){
      $lErrors.authorName[Имя автора не должно превышать 100 символов.]
    }
  }
  ^if(!def $lBody || $lBody eq ""){
    $lErrors.body[Введите текст комментария.]
  }{
    $lLength(^lBody.length[])
    ^if($lLength > 5000){
      $lErrors.body[Комментарий не должен превышать 5000 символов.]
    }
  }

  ^if($lErrors){
    ^return[$result]
  }

  $lCommentID(^self.comments.new[
    $.postID[$aPost.id]
    $.authorName[$lAuthorName]
    $.body[$lBody]
  ])
  $result.id[$lCommentID]

@stats[] -> [$.authors $.tags $.postsTotal $.postsPublished $.postsDraft $.comments]
## Возвращает статистику по данным блога.
  $result[
    $.authors(^self.authors.count[])
    $.tags(^self.tags.count[])
    $.postsTotal(^self.posts.count[])
    $.postsPublished(^self.posts.count[$.status[published]])
    $.postsDraft(^self.posts.count[$.status[draft]])
    $.comments(^self.comments.count[])
  ]

@seed[]
## Заполняет базу детерминированными тестовыми данными. Идемпотентно.
  $lAuthorIDs[^hash::create[]]
  $lTags[^array::create[]]
  ^lTags.append[$.name[Parser3] $.slug[parser3]]
  ^lTags.append[$.name[PF2] $.slug[pf2]]
  ^lTags.append[$.name[Отладчик] $.slug[debugger]]
  ^lTags.append[$.name[VS Code] $.slug[vscode]]
  ^lTags.append[$.name[PostgreSQL] $.slug[postgresql]]
  ^lTags.append[$.name[Инфраструктура] $.slug[infrastruktura]]

  $lTagIDs[^hash::create[]]
  ^lTags.foreach[;lTag]{
    $lExisting[^self.tags.one[$.slug[$lTag.slug]]]
    ^if(def $lExisting.id){
      $lID($lExisting.id)
    }{
      $lID(^self.tags.new[
        $.name[$lTag.name]
        $.slug[$lTag.slug]
      ])
    }
    $lTagIDs.[$lTag.slug]($lID)
  }

  $lAuthors[^array::create[]]
  ^lAuthors.append[$.name[Анна Смирнова] $.email[anna@example.ru]]
  ^lAuthors.append[$.name[Дмитрий Орлов] $.email[dmitry@example.ru]]
  ^lAuthors.append[$.name[Елена Козлова] $.email[elena@example.ru]]
  ^lAuthors.foreach[;lAuthor]{
    $lExisting[^self.authors.one[$.email[$lAuthor.email]]]
    ^if(def $lExisting.id){
      $lID($lExisting.id)
    }{
      $lID(^self.authors.new[$lAuthor])
    }
    $lAuthorIDs.[$lAuthor.email]($lID)
  }

  $lPosts[^array::create[]]
  ^lPosts.append[
    $.slug[kak-ustroen-pf2]
    $.title[Как устроен PF2: модели, контроллеры и шаблоны]
    $.excerpt[Разбираем структуру приложения на PF2: от таблиц-моделей до шаблонов .pt.]
    $.body[PF2 строится вокруг трёх слоёв: моделей таблиц, контроллеров с роутером и шаблонов .pt. В этом примере показано, как связать их в небольшом приложении и не потерять читаемость кода.]
    $.authorEmail[anna@example.ru]
    $.status[published]
    $.publishedAt[2025-05-20 10:00:00]
    $.createdAt[2025-05-19 09:00:00]
    $.updatedAt[2025-05-20 10:00:00]
    $.tagSlugs[^array::create[pf2;parser3]]
  ]
  ^lPosts.append[
    $.slug[otladchik-parser3-v-vscode]
    $.title[Отладчик Parser3 в VS Code: точки останова и стек]
    $.excerpt[Как запускать консольные сценарии и httpd под отладчиком и смотреть значения переменных.]
    $.body[Отладчик запускает Parser3 в режиме консоли или httpd, останавливается на точках останова и передаёт стек вызовов в VS Code. Для httpd можно использовать последовательный режим или подключение attach к уже запущенному серверу.]
    $.authorEmail[dmitry@example.ru]
    $.status[published]
    $.publishedAt[2025-05-12 12:30:00]
    $.createdAt[2025-05-11 11:00:00]
    $.updatedAt[2025-05-12 12:30:00]
    $.tagSlugs[^array::create[debugger;vscode;parser3]]
  ]
  ^lPosts.append[
    $.slug[postgresql-v-lokalnom-docker]
    $.title[PostgreSQL в локальном Docker: схема и тесты]
    $.excerpt[Поднимаем Postgres 18 в контейнере и применяем схему блога через psql.]
    $.body[Контейнер с PostgreSQL публикуется только на 127.0.0.1:55432 и хранит данные в именованном volume. Схема применяется отдельной командой make schema, а сиды создаются через PF2-модели консольной командой.]
    $.authorEmail[elena@example.ru]
    $.status[published]
    $.publishedAt[2025-04-28 09:15:00]
    $.createdAt[2025-04-27 16:00:00]
    $.updatedAt[2025-04-28 09:15:00]
    $.tagSlugs[^array::create[postgresql;infrastruktura]]
  ]
  ^lPosts.append[
    $.slug[shablony-pt-i-taint]
    $.title[Шаблоны .pt и taint: безопасный вывод данных]
    $.excerpt[Почему данные из формы и базы нужно экранировать и как помогает taint в Parser3.]
    $.body[Шаблоны PF2 — это обычные классы Parser3. Данные из формы приходят tainted и экранируются при выводе в HTML. Значения из базы данных помечают явно через ^taint[html], чтобы пользовательский текст не превратился в разметку.]
    $.authorEmail[anna@example.ru]
    $.status[published]
    $.publishedAt[2025-04-10 18:45:00]
    $.createdAt[2025-04-09 12:00:00]
    $.updatedAt[2025-04-10 18:45:00]
    $.tagSlugs[^array::create[pf2;parser3]]
  ]
  ^lPosts.append[
    $.slug[marshrutizatsiya-i-formy]
    $.title[Маршрутизация и формы в PF2]
    $.excerpt[Описываем маршруты через router.assign и обрабатываем GET и POST в одном контроллере.]
    $.body[Роутер PF2 различает маршруты по шаблону и HTTP-методу. Обработчик получает объект запроса с полями формы, а ответ можно вернуть строкой или хешем со статусом и телом.]
    $.authorEmail[dmitry@example.ru]
    $.status[published]
    $.publishedAt[2025-03-22 11:00:00]
    $.createdAt[2025-03-21 10:00:00]
    $.updatedAt[2025-03-22 11:00:00]
    $.tagSlugs[^array::create[pf2;parser3]]
  ]
  ^lPosts.append[
    $.slug[debug-server-i-attach]
    $.title[Отладочный сервер и attach: как это работает]
    $.excerpt[Запускаем make debug-server и подключаемся к Parser3 по токену отладки.]
    $.body[Цель debug-server — не запускать запросы сразу, а дождаться подключения клиента отладчика. Порт и токен передаются через переменные окружения PARSER3_DEBUG_PORT, PARSER3_DEBUG_TOKEN и PARSER3_DEBUG_WAIT.]
    $.authorEmail[elena@example.ru]
    $.status[published]
    $.publishedAt[2025-03-05 15:20:00]
    $.createdAt[2025-03-04 14:00:00]
    $.updatedAt[2025-03-05 15:20:00]
    $.tagSlugs[^array::create[debugger;vscode]]
  ]
  ^lPosts.append[
    $.slug[chernovik-nastrojki-ci]
    $.title[Черновик: настройка CI для примеров]
    $.excerpt[Черновик заметки о том, как запускать пример в CI.]
    $.body[Это черновик. Он не должен показываться на главной странице, но виден в админке.]
    $.authorEmail[anna@example.ru]
    $.status[draft]
    $.publishedAt[$void]
    $.createdAt[2025-06-01 10:00:00]
    $.updatedAt[2025-06-01 10:00:00]
    $.tagSlugs[^array::create[infrastruktura]]
  ]
  ^lPosts.append[
    $.slug[chernovik-plany-razvitiya]
    $.title[Черновик: планы развития блога]
    $.excerpt[Черновик с планами развития демонстрационного приложения.]
    $.body[Этот черновик тоже скрыт с главной страницы. Его можно опубликовать из админки.]
    $.authorEmail[dmitry@example.ru]
    $.status[draft]
    $.publishedAt[$void]
    $.createdAt[2025-06-02 11:30:00]
    $.updatedAt[2025-06-02 11:30:00]
    $.tagSlugs[^array::create[pf2]]
  ]

  $lPostIDs[^hash::create[]]
  ^lPosts.foreach[;lSeedPost]{
    $lExisting[^self.posts.one[$.slug[$lSeedPost.slug]]]
    ^if(def $lExisting.id){
      $lPostID($lExisting.id)
    }{
      $lPublishedAt[]
      ^if($lSeedPost.status eq "published"){
        $lPublishedAt[^date::create[$lSeedPost.publishedAt]]
      }
      $lPostID(^self.posts.new[
        $.slug[$lSeedPost.slug]
        $.title[$lSeedPost.title]
        $.excerpt[$lSeedPost.excerpt]
        $.body[$lSeedPost.body]
        $.authorID[$lAuthorIDs.[$lSeedPost.authorEmail]]
        $.status[$lSeedPost.status]
        $.publishedAt[$lPublishedAt]
        $.createdAt[^date::create[$lSeedPost.createdAt]]
        $.updatedAt[^date::create[$lSeedPost.updatedAt]]
      ])
    }
    $lPostIDs.[$lSeedPost.slug]($lPostID)

    ^lSeedPost.tagSlugs.foreach[;lSlug]{
      $lTagID[$lTagIDs.[$lSlug]]
      $lLink[^self.postTags.one[$.postID[$lPostID] $.tagID[$lTagID]]]
      ^if(!def $lLink.postID){
        ^self.postTags.new[
          $.postID[$lPostID]
          $.tagID[$lTagID]
        ]
      }
    }
  }

  $lComments[^array::create[]]
  ^lComments.append[
    $.slug[kak-ustroen-pf2]
    $.authorName[Иван Петров]
    $.body[Спасибо за обзор! Особенно полезен раздел про модели.]
    $.createdAt[2025-05-20 11:10:00]
  ]
  ^lComments.append[
    $.slug[kak-ustroen-pf2]
    $.authorName[Мария Волкова]
    $.body[А где почитать про ленивые модули подробнее?]
    $.createdAt[2025-05-21 09:05:00]
  ]
  ^lComments.append[
    $.slug[otladchik-parser3-v-vscode]
    $.authorName[Сергей Кузнецов]
    $.body[Пробовал attach — работает как ожидалось.]
    $.createdAt[2025-05-13 08:40:00]
  ]
  ^lComments.append[
    $.slug[postgresql-v-lokalnom-docker]
    $.authorName[Ольга Лебедева]
    $.body[Хорошая идея с отдельной тестовой базой.]
    $.createdAt[2025-04-29 16:20:00]
  ]
  ^lComments.append[
    $.slug[shablony-pt-i-taint]
    $.authorName[Павел Морозов]
    $.body[Taint в шаблонах — тема, которую часто недооценивают.]
    $.createdAt[2025-04-11 10:15:00]
  ]
  ^lComments.append[
    $.slug[marshrutizatsiya-i-formy]
    $.authorName[Наталья Соколова]
    $.body[Помогло разобраться с httpMethod у маршрутов.]
    $.createdAt[2025-03-23 14:00:00]
  ]
  ^lComments.foreach[;lComment]{
    $lPostID[$lPostIDs.[$lComment.slug]]
    $lExists(^self.comments.count[
      $.postID[$lPostID]
      $.authorName[$lComment.authorName]
      $.body[$lComment.body]
    ])
    ^if($lExists == 0){
      ^self.comments.new[
        $.postID[$lPostID]
        $.authorName[$lComment.authorName]
        $.body[$lComment.body]
        $.createdAt[^date::create[$lComment.createdAt]]
      ]
    }
  }
