@USE
models/blog.p
models/core.p
models/pair.p
models/provider.p
controllers/base.p
controllers/blog.p
controllers/hash_manager.p
controllers/conflict_manager.p
controllers/named_manager.p
controllers/alias_manager.p
controllers/mixed_manager.p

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

@create_conflict[][locals]
  $lFirst[^ConflictManager::create[$.item[^First::create[]]]]
  $lSecond[^ConflictManager::create[$.item[^Second::create[]]]]

@create_named[][locals]
  $result[^NamedManager::create[main; $.blog[^Blog::create[]]]]

@create_alias[][locals]
  $result[^AliasManager::create[$.blog[^Blog::create[]]]]

@create_unknown_class[][locals]
  $result[^BadManager::create[$.blog[^Unknown::create[]]]]

@make_conditional[][locals]
  $lBlog[^Blog::create[]]
  ^if($env:FLAG){
    ^return[$lBlog]
  }

@create_conditional[][locals]
  $lBlog[^make_conditional[]]
  $result[^BadManager::create[$.blog[$lBlog]]]

@create_mixed[][locals]
  $lBlog[^Blog::create[]]
  $lUnknown[]
  $lOne[^MixedManager::create[$.blog[$lBlog]]]
  $lTwo[^MixedManager::create[$.blog[$lUnknown]]]

@create_deep[][locals]
  $result[^DeepManager::create[$.blog[$.extra[1]]]]

@create_conditional_bind[][locals]
  $result[^ConditionalBindManager::create[$.blog[^Blog::create[]]]]

@create_unknown_option[][locals]
  $result[^UnknownOptionManager::create[$.other[^Blog::create[]]]]

@create_call_in_if[][locals]
  ^if($env:FLAG){
    $result[^IfCallManager::create[$.blog[^Blog::create[]]]]
  }

@create_global_fallback[][locals]
  $lHolder.item[^Blog::create[]]
  $lHolder.blog[^Blog::create[]]
  $lHolder.nested[^Blog::create[]]

@make_conditional_mixed[][locals]
  ^if($env:FLAG){
    ^return[^Second::create[]]
  }
  ^return[^First::create[]]

@create_conditional_return[][locals]
  $lBlock[^make_conditional_mixed[]]
  $result[^ConditionalReturnManager::create[$.blog[$lBlock]]]

@create_conditional_call_mixed[][locals]
  $lFirst[^ConditionalCallManager::create[$.blog[^Blog::create[]]]]
  ^if($env:FLAG){
    $lSecond[^ConditionalCallManager::create[$.blog[^First::create[]]]]
  }

@create_nested[][locals]
  $result[^NestedManager::create[$.nested[^Blog::create[]]]]

@create_zero_arg_mixed[][locals]
  $lOne[^ZeroArgManager::create[$.blog[^Blog::create[]]]]
  $lTwo[^ZeroArgManager::create[]]

@create_expr_eval[][locals]
  $result[^ExprEvalManager::create[$.blog[^eval[^Blog::create[]]]]]

@create_expr_if[][locals]
  $result[^ExprIfManager::create[$.blog[^if($env:FLAG){^Blog::create[]}]]]

@make_result_if[][locals]
  $result[^if($env:FLAG){^Blog::create[]}]

@create_result_if[][locals]
  $lBlock[^make_result_if[]]
  $result[^ResultIfManager::create[$.blog[$lBlock]]]

@create_direct_conflict[][locals]
  $result[^DirectConflictManager::create[$.blog[^Blog::create[]]]]

@create_chain_option[][locals]
  $lProvider[^Provider::create[]]
  $result[^ChainManager::create[$.blog[$lProvider.blog]]]

@create_method_option[][locals]
  $result[^MethodManager::create[$.blog[^create_blog[]]]]

@create_conditional_local[][locals]
  ^if($env:FLAG){
    $lBlog[^Blog::create[]]
  }
  $result[^LocalAliasManager::create[$.blog[$lBlog]]]

@create_unknown_local[][locals]
  $lBlog[]
  $lBlog[^Blog::create[]]
  $result[^LocalUnknownManager::create[$.blog[$lBlog]]]

@make_result_local_conditional[]
  ^if($env:FLAG){
    $lAlias[^Blog::create[]]
  }
  $result[$lAlias]

@create_result_local[][locals]
  $lBlock[^make_result_local_conditional[]]
  $result[^LocalResultManager::create[$.blog[$lBlock]]]

@make_result_local_unknown[]
  $lAlias[]
  $lAlias[^Blog::create[]]
  $result[$lAlias]

@create_result_local_unknown[][locals]
  $lBlock[^make_result_local_unknown[]]
  $result[^LocalResultUnknownManager::create[$.blog[$lBlock]]]
