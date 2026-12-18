@USE
models/blog.p
models/core.p
models/pair.p
controllers/base.p
controllers/blog.p
controllers/hash_manager.p

@create_blog[][locals]
  $result[^Blog::create[
    $.name[Apus]
  ]]

@create_app[][locals]
  $lBlog[^create_blog[]]
  $result[^BlogManager::create[
    $.blog[$lBlog]
    $.core[^Core::create[]]
  ]]

@create_hash_options[][locals]
  $lOptions[
    $.blog[^Blog::create[]]
    $.core[^Core::create[]]
  ]
  $result[^HashManager::create[$lOptions]]

@create_pair[][locals]
  $result[^Pair::create[
    $.kind[^First::create[]];
    $.kind[^Second::create[]]
  ]]

@create_unknown[][locals]
  $result[^BadManager::create[
    $.unknown[^Blog::create[]]
  ]]

@make_manager[][locals]
  $lBlog[^create_blog[]]
  ^return[^BlogManager::create[
    $.blog[$lBlog]
    $.core[^Core::create[]]
  ]]

@create_via_return[][locals]
  $lManager[^make_manager[]]
  $lResult[^lManager.list[]]

@create_unknown_value[][locals]
  $lUnknown[]
  $result[^BadManager::create[
    $.blog[$lUnknown]
  ]]

@make_ambiguous[][locals]
  ^if($env:FLAG){
    ^return[^First::create[]]
  }{
    ^return[^Second::create[]]
  }

@create_ambiguous[][locals]
  $lBlog[^make_ambiguous[]]
  $result[^BadManager::create[
    $.blog[$lBlog]
  ]]
