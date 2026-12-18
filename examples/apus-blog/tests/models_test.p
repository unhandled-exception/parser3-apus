@USE
pf2/lib/tests/unittest.p

@CLASS
TestBlogModels

## Тесты моделей и ORM PF2 для блога apus-blog.

@OPTIONS
locals

@BASE
pfTestCase

@setUp[]
  $self.sql[^pfSQLConnection::create[$MAIN:CONF.connectString;
    $.enableMemoryCache(false)
  ]]
  $self.blog[^Blog::create[
    $.sql[$self.sql]
    $.conf[$MAIN:CONF]
  ]]
  ^self._cleanup[]

@tearDown[]
  ^self._cleanup[]

@_cleanup[]
## Удаляет данные, созданные тестами, не затрагивая сиды.
  $lSlugs[^array::create[unit-test-post;unit-test-comment;unit-test-quote]]
  ^lSlugs.foreach[;lSlug]{
    $lPost[^self.blog.posts.one[$.slug[$lSlug]]]
    ^if(def $lPost.id){
      ^self.blog.deletePost[$lPost.id]
    }
  }
  ^self.blog.comments.deleteAll[$.authorName[Юнит Автор]]
  ^self.blog.tags.deleteAll[$.slug[unit-test-tag]]
  ^self.blog.authors.deleteAll[$.email[unit-test@example.ru]]

@_createTestPost[aSlug;aTitle] -> [id]
## Создаёт тестовую публикацию от Анны с тегом Parser3.
  $lAuthor[^self.blog.authors.one[$.email[anna@example.ru]]]
  $lTag[^self.blog.tags.one[$.slug[parser3]]]
  $lData[
    $.slug[$aSlug]
    $.title[^if(def $aTitle){$aTitle}{Тестовая публикация}]
    $.excerpt[Анонс тестовой публикации]
    $.body[Текст тестовой публикации]
    $.authorID[$lAuthor.id]
    $.status[published]
    $.publishedAt[2025-07-01 12:00]
    $.tagIDs[^array::create[$lTag.id]]
  ]
  $lResult[^self.blog.savePost[;$lData]]
  ^self.assertNotDef[$lResult.errors][Не удалось создать тестовую публикацию]
  $result[$lResult.id]

@testSeedIsIdempotent[]
  $lBefore[^self.blog.stats[]]
  ^self.assertNumEq[$lBefore.authors;3]
  ^self.assertNumEq[$lBefore.tags;6]
  ^self.assertNumEq[$lBefore.postsTotal;8]
  ^self.assertNumEq[$lBefore.postsPublished;6]
  ^self.assertNumEq[$lBefore.postsDraft;2]
  ^self.assertNumEq[$lBefore.comments;6]

  ^self.blog.seed[]
  $lAfter[^self.blog.stats[]]
  ^self.assertNumEq[$lAfter.authors;3]
  ^self.assertNumEq[$lAfter.tags;6]
  ^self.assertNumEq[$lAfter.postsTotal;8]
  ^self.assertNumEq[$lAfter.postsPublished;6]
  ^self.assertNumEq[$lAfter.postsDraft;2]
  ^self.assertNumEq[$lAfter.comments;6]

@testListPublishedPaginationAndFilters[]
  $lPage1[^self.blog.listPublished[$.page(1) $.perPage(3)]]
  ^self.assertNumEq[$lPage1.total;6]
  ^self.assertNumEq[$lPage1.pages;2]
  ^self.assertNumEq[$lPage1.page;1]
  ^self.assertNumEq[$lPage1.posts;3]
  ^self.assertEq[$lPage1.posts.0.slug;kak-ustroen-pf2]

  $lPage2[^self.blog.listPublished[$.page(2) $.perPage(3)]]
  ^self.assertNumEq[$lPage2.posts;3]
  ^self.assertEq[$lPage2.posts.0.slug;shablony-pt-i-taint]
  ^self.assertNe[$lPage1.posts.0.slug;$lPage2.posts.0.slug]

  $lPage99[^self.blog.listPublished[$.page(99) $.perPage(3)]]
  ^self.assertNumEq[$lPage99.page;2]
  ^self.assertNumEq[$lPage99.posts;3]

  $lTagged[^self.blog.listPublished[$.tag[postgresql] $.perPage(10)]]
  ^self.assertNumEq[$lTagged.total;1]
  ^self.assertEq[$lTagged.posts.0.slug;postgresql-v-lokalnom-docker]

  $lParser3Tag[^self.blog.listPublished[$.tag[parser3] $.perPage(10)]]
  ^self.assertNumEq[$lParser3Tag.total;4]

  $lUnknownTag[^self.blog.listPublished[$.tag[no-such-tag]]]
  ^self.assertNumEq[$lUnknownTag.total;0]

  $lSearch[^self.blog.listPublished[$.q[Docker]]]
  ^self.assertNumEq[$lSearch.total;1]
  ^self.assertEq[$lSearch.posts.0.slug;postgresql-v-lokalnom-docker]

  $lNoSearch[^self.blog.listPublished[$.q[' OR 1=1 --]]]
  ^self.assertNumEq[$lNoSearch.total;0]

@testPostSaveValidationAndTags[]
  $lInvalid[^self.blog.savePost[;^hash::create[]]]
  ^self.assertDef[$lInvalid.errors.slug]
  ^self.assertDef[$lInvalid.errors.title]
  ^self.assertDef[$lInvalid.errors.body]
  ^self.assertDef[$lInvalid.errors.authorID]
  ^self.assertDef[$lInvalid.errors.status]
  ^self.assertNotDef[$lInvalid.id]

  $lBadSlug[^self.blog.savePost[;
    $.slug[Bad Slug]
    $.title[Заголовок]
    $.body[Текст]
    $.authorID[1]
    $.status[published]
  ]]
  ^self.assertDef[$lBadSlug.errors.slug]
  ^self.assertNotDef[$lBadSlug.id]

  $lAuthor[^self.blog.authors.one[$.email[anna@example.ru]]]
  $lTag1[^self.blog.tags.one[$.slug[parser3]]]
  $lTag2[^self.blog.tags.one[$.slug[debugger]]]
  $lData[
    $.slug[unit-test-post]
    $.title[Юнит-тест публикации]
    $.excerpt[Анонс юнит-теста]
    $.body[Текст юнит-теста]
    $.authorID[$lAuthor.id]
    $.status[published]
    $.publishedAt[2025-07-01 12:00]
    $.tagIDs[^array::create[$lTag1.id;$lTag2.id]]
  ]
  $lCreated[^self.blog.savePost[;$lData]]
  ^self.assertNotDef[$lCreated.errors]
  ^self.assertDef[$lCreated.id]

  $lPost[^self.blog.findPostByID[$lCreated.id]]
  ^self.assertEq[$lPost.slug;unit-test-post]
  ^self.assertEq[$lPost.title;Юнит-тест публикации]
  ^self.assertEq[$lPost.authorName;Анна Смирнова]
  ^self.assertEq[$lPost.status;published]
  ^self.assertEq[$lPost.publishedAt;2025-07-01 12:00:00]
  $lTags[^self.blog.tagsForPost[$lCreated.id]]
  ^self.assertNumEq[$lTags;2]

  $lDuplicate[^self.blog.savePost[;$lData]]
  ^self.assertDef[$lDuplicate.errors.slug]

  $lUpdate[
    $.slug[unit-test-post]
    $.title[Обновлённый юнит-тест]
    $.excerpt[Новый анонс]
    $.body[Новый текст]
    $.authorID[$lAuthor.id]
    $.status[draft]
    $.publishedAt[]
    $.tagIDs[^array::create[$lTag2.id]]
  ]
  $lUpdated[^self.blog.savePost[$lCreated.id;$lUpdate]]
  ^self.assertNotDef[$lUpdated.errors]
  $lAfterUpdate[^self.blog.findPostByID[$lCreated.id]]
  ^self.assertEq[$lAfterUpdate.title;Обновлённый юнит-тест]
  ^self.assertEq[$lAfterUpdate.status;draft]
  ^self.assertNotDef[$lAfterUpdate.publishedAt]
  $lAfterTags[^self.blog.tagsForPost[$lCreated.id]]
  ^self.assertNumEq[$lAfterTags;1]
  ^self.assertEq[$lAfterTags.0.slug;debugger]

@testPostDeleteCascadesComments[]
  $lPostID[^self._createTestPost[unit-test-comment;Публикация для удаления]]
  $lPost[^self.blog.findPostByID[$lPostID]]
  $lComment[^self.blog.createComment[$lPost;$.authorName[Гость] $.body[Текст комментария]]]
  ^self.assertNotDef[$lComment.errors]
  $lCommentIDExists($lComment.id > 0)
  ^self.assertTrue($lCommentIDExists)
  $lComments[^self.blog.commentsForPost[$lPostID]]
  ^self.assertNumEq[$lComments;1]
  ^self.assertEq[$lComments.0.authorName;Гость]

  ^self.blog.deletePost[$lPostID]
  $lGone[^self.blog.findPostByID[$lPostID]]
  ^self.assertNotDef[$lGone.id]
  $lCommentsLeft(^self.blog.comments.count[$.postID[$lPostID]])
  ^self.assertNumEq[$lCommentsLeft;0]
  $lLinksLeft(^self.blog.postTags.count[$.postID[$lPostID]])
  ^self.assertNumEq[$lLinksLeft;0]

@testCommentValidationAndNotFound[]
  $lDraft[^self.blog.findPublishedPostBySlug[chernovik-nastrojki-ci]]
  ^self.assertNotDef[$lDraft.id]
  $lMissing[^self.blog.findPublishedPostBySlug[no-such-post]]
  ^self.assertNotDef[$lMissing.id]

  $lPostID[^self._createTestPost[unit-test-quote;Публикация с кавычками]]
  $lPost[^self.blog.findPostByID[$lPostID]]
  $lInvalid[^self.blog.createComment[$lPost;^hash::create[]]]
  ^self.assertDef[$lInvalid.errors.authorName]
  ^self.assertDef[$lInvalid.errors.body]
  ^self.assertNotDef[$lInvalid.id]

  $lLongName[^self.blog.createComment[$lPost;$.authorName[^for[i](1;101){x}] $.body[Текст]]]
  ^self.assertDef[$lLongName.errors.authorName]

  $lValid[^self.blog.createComment[$lPost;$.authorName[Юнит Автор] $.body[Комментарий с <b>HTML</b>]]]
  ^self.assertNotDef[$lValid.errors]
  ^self.assertDef[$lValid.id]
  $lComments[^self.blog.commentsForPost[$lPostID]]
  ^self.assertNumEq[$lComments;1]
  ^self.assertEq[$lComments.0.body;Комментарий с <b>HTML</b>]

@testSqlQuoteAndHtmlRoundtrip[]
  $lTitle[O'Reilly <script>alert(1)</script>]
  $lPostID[^self._createTestPost[unit-test-quote;$lTitle]]
  $lPost[^self.blog.findPostByID[$lPostID]]
  ^self.assertEq[$lPost.title;$lTitle]
  ^self.assertEq[$lPost.slug;unit-test-quote]

  $lSearch[^self.blog.listPublished[$.q[O'Reilly]]]
  ^self.assertNumEq[$lSearch.total;1]
  ^self.assertEq[$lSearch.posts.0.id;$lPostID]

@testOrmDirectCrud[]
  $lAuthorID(^self.blog.authors.new[$.name[Юнит Автор] $.email[unit-test@example.ru]])
  $lAuthor[^self.blog.authors.get[$lAuthorID]]
  ^self.assertEq[$lAuthor.name;Юнит Автор]
  ^self.assertEq[$lAuthor.email;unit-test@example.ru]

  ^self.blog.authors.modify[$lAuthorID;$.name[Юнит Автор Изменённый]]
  $lAuthorUpdated[^self.blog.authors.get[$lAuthorID]]
  ^self.assertEq[$lAuthorUpdated.name;Юнит Автор Изменённый]

  $lTagID(^self.blog.tags.new[$.name[Юнит-тег] $.slug[unit-test-tag]])
  $lTag[^self.blog.tags.get[$lTagID]]
  ^self.assertEq[$lTag.name;Юнит-тег]
  ^self.assertEq[$lTag.slug;unit-test-tag]

  ^self.blog.tags.modify[$lTagID;$.name[Юнит-тег обновлён]]
  $lTagUpdated[^self.blog.tags.get[$lTagID]]
  ^self.assertEq[$lTagUpdated.name;Юнит-тег обновлён]

  ^self.blog.authors.delete[$lAuthorID]
  $lAuthorGone[^self.blog.authors.get[$lAuthorID]]
  ^self.assertNotDef[$lAuthorGone.id]
  ^self.blog.tags.delete[$lTagID]
  $lTagGone[^self.blog.tags.get[$lTagID]]
  ^self.assertNotDef[$lTagGone.id]
