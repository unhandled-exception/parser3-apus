@USE
pf2/lib/web/controllers.p

@CLASS
BlogManager

## Главный контроллер блога: публичная часть и админка публикаций.

@OPTIONS
locals

@BASE
pfController

@create[aOptions]
## aOptions.blog — корневая модель Blog.
## aOptions.conf — конфигурация приложения.
  ^BASE:create[$aOptions]
  $self.blog[$aOptions.blog]
  $self.conf[$aOptions.conf]

  ^router.where[$.id[\d+]]

  ^router.assign[/;call::indexAction;$.httpMethod[get] $.as[index]]
  ^router.assign[posts/:slug;call::showPost;$.httpMethod[get] $.as[post]]
  ^router.assign[posts/:slug/comments;call::createComment;$.httpMethod[post] $.as[post-comments]]
  ^router.assign[admin/posts;call::adminPosts;$.httpMethod[get] $.as[admin-posts]]
  ^router.assign[admin/posts;call::createPost;$.httpMethod[post] $.as[admin-post-create]]
  ^router.assign[admin/posts/new;call::newPost;$.httpMethod[get] $.as[admin-post-new]]
  ^router.assign[admin/posts/:id/edit;call::editPost;$.httpMethod[get] $.as[admin-post-edit]]
  ^router.assign[admin/posts/:id;call::updatePost;$.httpMethod[post] $.as[admin-post-update]]
  ^router.assign[admin/posts/:id/delete;call::deletePost;$.httpMethod[post] $.as[admin-post-delete]]

@indexAction[aRequest]
## Главная страница: опубликованные публикации с пагинацией, тегом и поиском.
  $lList[^self.blog.listPublished[
    $.page(^aRequest.form.page.int(1))
    $.perPage($self.conf.perPage)
    $.tag[$aRequest.form.tag]
    $.q[$aRequest.form.q]
  ]]

  $lPrev(0)
  $lNext(0)
  ^if($lList.page > 1){$lPrev($lList.page - 1)}
  ^if($lList.page < $lList.pages){$lNext($lList.page + 1)}

  $result[^render[/index.pt;
    $.title[$self.conf.siteName]
    $.posts[$lList.posts]
    $.total[$lList.total]
    $.page($lList.page)
    $.pages($lList.pages)
    $.prevPage($lPrev)
    $.nextPage($lNext)
    $.activeTag[$lList.tag]
    $.q[$lList.q]
    $.tags[^self.blog.allTags[]]
  ]]

@showPost[aRequest]
## Страница опубликованной публикации с комментариями.
  $lPost[^self.blog.findPublishedPostBySlug[$aRequest.slug]]
  ^if(!def $lPost.id){^abort(404)}
  $result[^self._renderPost[$lPost;^hash::create[];^hash::create[]]]

@createComment[aRequest]
## Создаёт комментарий к публикации.
  $lPost[^self.blog.findPublishedPostBySlug[$aRequest.slug]]
  ^if(!def $lPost.id){^abort(404)}
  $lResult[^self.blog.createComment[$lPost;$aRequest.form]]
  ^if($lResult.errors){
    $result[
      $.status(422)
      $.body[^self._renderPost[$lPost;$lResult.errors;$aRequest.form]]
    ]
  }{
    ^redirect[/posts/$aRequest.slug]
  }

@adminPosts[aRequest]
## Список всех публикаций, включая черновики.
  $lPosts[^self.blog.posts.all[
    $.orderBy[$.updatedAt[desc] $.id[desc]]
    $.asArray(true)
  ]]
  $result[^render[/admin/posts.pt;
    $.title[Управление публикациями]
    $.posts[$lPosts]
  ]]

@newPost[aRequest]
## Форма новой публикации.
  $lAuthors[^self.blog.allAuthors[]]
  $lFirstAuthor[]
  ^if($lAuthors){
    $lFirstAuthor[$lAuthors.0.id]
  }
  $lForm[
    $.slug[]
    $.title[]
    $.excerpt[]
    $.body[]
    $.authorID[$lFirstAuthor]
    $.status[draft]
    $.publishedAt[]
  ]
  $result[^self._renderForm[;$lForm;^hash::create[];^hash::create[]]]

@createPost[aRequest]
## Создаёт публикацию из формы.
  $lTagIDs[^self.blog.selectedTagIDs[$aRequest.form]]
  $lData[^hash::create[$aRequest.form] $.tagIDs[$lTagIDs]]
  $lResult[^self.blog.savePost[;$lData]]
  ^if($lResult.errors){
    $result[
      $.status(422)
      $.body[^self._renderForm[;$aRequest.form;$lResult.errors;^self._selectedTagsHash[$lTagIDs]]]
    ]
  }{
    ^redirect[/admin/posts]
  }

@editPost[aRequest]
## Форма редактирования публикации.
  $lPost[^self.blog.findPostByID[$aRequest.id]]
  ^if(!def $lPost.id){^abort(404)}
  $lForm[
    $.slug[$lPost.slug]
    $.title[$lPost.title]
    $.excerpt[$lPost.excerpt]
    $.body[$lPost.body]
    $.authorID[$lPost.authorID]
    $.status[$lPost.status]
    $.publishedAt[$lPost.publishedAt]
  ]
  $lSelected[^self.blog.postTagIDs[$lPost.id]]
  $result[^self._renderForm[$lPost.id;$lForm;^hash::create[];$lSelected]]

@updatePost[aRequest]
## Обновляет публикацию из формы.
  $lPost[^self.blog.findPostByID[$aRequest.id]]
  ^if(!def $lPost.id){^abort(404)}
  $lTagIDs[^self.blog.selectedTagIDs[$aRequest.form]]
  $lData[^hash::create[$aRequest.form] $.tagIDs[$lTagIDs]]
  $lResult[^self.blog.savePost[$lPost.id;$lData]]
  ^if($lResult.errors){
    $result[
      $.status(422)
      $.body[^self._renderForm[$lPost.id;$aRequest.form;$lResult.errors;^self._selectedTagsHash[$lTagIDs]]]
    ]
  }{
    ^redirect[/admin/posts]
  }

@deletePost[aRequest]
## Удаляет публикацию.
  $lPost[^self.blog.findPostByID[$aRequest.id]]
  ^if(!def $lPost.id){^abort(404)}
  ^self.blog.deletePost[$lPost.id]
  ^redirect[/admin/posts]

@catch<http.404>[aRequest;aException]
## Страница 404.
  $result[
    $.status(404)
    $.body[^render[/404.pt;$.title[Страница не найдена]]]
  ]

@_renderPost[aPost;aErrors;aFormData]
## Рендерит страницу публикации с комментариями.
  $lComments[^self.blog.commentsForPost[$aPost.id]]
  $lTags[^self.blog.tagsForPost[$aPost.id]]
  $result[^render[/post.pt;
    $.title[$aPost.title]
    $.post[$aPost]
    $.postTags[$lTags]
    $.comments[$lComments]
    $.commentErrors[$aErrors]
    $.commentForm[$aFormData]
  ]]

@_renderForm[aPostID;aFormData;aErrors;aSelectedTags]
## Рендерит общую форму создания/редактирования публикации.
  $lTags[^self.blog.allTags[]]
  $lAuthors[^self.blog.allAuthors[]]
  $lAction[^if(def $aPostID){/admin/posts/$aPostID}{/admin/posts}]
  $lSubmit[^if(def $aPostID){Сохранить изменения}{Создать публикацию}]
  $lTitle[^if(def $aPostID){Редактирование публикации}{Новая публикация}]
  $result[^render[/admin/form.pt;
    $.title[$lTitle]
    $.formAction[$lAction]
    $.submitTitle[$lSubmit]
    $.formData[$aFormData]
    $.errors[$aErrors]
    $.tags[$lTags]
    $.authors[$lAuthors]
    $.selectedTags[$aSelectedTags]
  ]]

@_selectedTagsHash[aTagIDs]
## Превращает массив выбранных тегов в хеш для чекбоксов шаблона.
  $result[^hash::create[]]
  ^if(def $aTagIDs){
    ^aTagIDs.foreach[;lTagID]{
      $result.[$lTagID](true)
    }
  }
