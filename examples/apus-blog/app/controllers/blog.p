@USE
controllers/blog_base.p

@CLASS
BlogManager

## Главный контроллер блога: публичная часть и админка публикаций.

@OPTIONS
locals

@BASE
BlogBaseController

@create[aOptions]
## aOptions.blog — корневая модель Blog.
## aOptions.conf — конфигурация приложения.
  ^BASE:create[$aOptions]
  $self.blog[$aOptions.blog]
  $self.conf[$aOptions.conf]

  $self.autoRoutes(true)
  ^router.where[$.id[\d+]]

@/[aRequest]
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
    $.prevPage[$lPrev]
    $.nextPage[$lNext]
    $.activeTag[$lList.tag]
    $.q[$lList.q]
    $.tags[^self.blog.allTags[]]
  ]]

@/posts/{slug} ~ post[aRequest]
## Страница опубликованной публикации с комментариями.
  $lPost[^self.blog.findPublishedPostBySlug[$aRequest.slug]]
  ^if(!$lPost){^abort(404)}
  $result[^self._renderPost[$lPost;^hash::create[];^hash::create[]]]

@/posts/{slug}/comments<post> ~ post-comments[aRequest]
## Создаёт комментарий к публикации.
  $lPost[^self.blog.findPublishedPostBySlug[$aRequest.slug]]
  ^if(!$lPost){^abort(404)}
  $lResult[^self.blog.createComment[$lPost;$aRequest.form]]
  ^if($lResult.errors){
    $result[
      $.status(422)
      $.body[^self._renderPost[$lPost;$lResult.errors;$aRequest.form]]
    ]
  }{
    ^redirectFor[post;$lPost]
  }

@/admin/posts<get>[aRequest]
## Список всех публикаций, включая черновики.
  $lPosts[^self.blog.posts.all[
    $.orderBy[$.updatedAt[desc] $.id[desc]]
    $.asArray(true)
  ]]
  $result[^render[/admin/posts.pt;
    $.title[Управление публикациями]
    $.posts[$lPosts]
  ]]

@/admin/posts<post>[aRequest]
## Создаёт публикацию из формы.
  $lTagIDs[^self.blog.selectedTagIDs[$aRequest.form]]
  $lData[^hash::create[$aRequest.form] $.tagIDs[$lTagIDs]]
  $lResult[^self.blog.savePost[;$lData]]
  ^if($lResult.errors){
    $result[
      $.status(422)
      $.body[^render[/admin/new.pt;
        $.title[Новая публикация]
        $.formData[$aRequest.form]
        $.errors[$lResult.errors]
        $.tags[^self.blog.allTags[]]
        $.authors[^self.blog.allAuthors[]]
        $.selectedTags[^self._selectedTagsHash[$lTagIDs]]
      ]]
    ]
  }{
    ^redirectTo[admin/posts]
  }

@/admin/posts/new[aRequest]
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
  $result[^render[/admin/new.pt;
    $.title[Новая публикация]
    $.formData[$lForm]
    $.errors[^hash::create[]]
    $.tags[^self.blog.allTags[]]
    $.authors[$lAuthors]
    $.selectedTags[^hash::create[]]
  ]]

@/admin/posts/{id}/edit ~ admin-post-edit[aRequest]
## Форма редактирования публикации.
  $lPost[^self.blog.findPostByID[$aRequest.id]]
  ^if(!$lPost){^abort(404)}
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
  $result[^render[/admin/edit.pt;
    $.title[Редактирование публикации]
    $.post[$lPost]
    $.formData[$lForm]
    $.errors[^hash::create[]]
    $.tags[^self.blog.allTags[]]
    $.authors[^self.blog.allAuthors[]]
    $.selectedTags[$lSelected]
  ]]

@/admin/posts/{id}<post> ~ admin-post-update[aRequest]
## Обновляет публикацию из формы.
  $lPost[^self.blog.findPostByID[$aRequest.id]]
  ^if(!$lPost){^abort(404)}
  $lTagIDs[^self.blog.selectedTagIDs[$aRequest.form]]
  $lData[^hash::create[$aRequest.form] $.tagIDs[$lTagIDs]]
  $lResult[^self.blog.savePost[$lPost.id;$lData]]
  ^if($lResult.errors){
    $result[
      $.status(422)
      $.body[^render[/admin/edit.pt;
        $.title[Редактирование публикации]
        $.post[$lPost]
        $.formData[$aRequest.form]
        $.errors[$lResult.errors]
        $.tags[^self.blog.allTags[]]
        $.authors[^self.blog.allAuthors[]]
        $.selectedTags[^self._selectedTagsHash[$lTagIDs]]
      ]]
    ]
  }{
    ^redirectTo[admin/posts]
  }

@/admin/posts/{id}/delete<post> ~ admin-post-delete[aRequest]
## Удаляет публикацию.
  $lPost[^self.blog.findPostByID[$aRequest.id]]
  ^if(!$lPost){^abort(404)}
  ^self.blog.deletePost[$lPost.id]
  ^redirectTo[admin/posts]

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

@_selectedTagsHash[aTagIDs]
## Превращает массив выбранных тегов в хеш для чекбоксов шаблона.
  $result[^hash::create[]]
  ^if(def $aTagIDs){
    ^aTagIDs.foreach[;lTagID]{
      $result.[$lTagID](true)
    }
  }
