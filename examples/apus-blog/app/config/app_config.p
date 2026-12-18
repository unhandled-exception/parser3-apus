@USE
models/blog.p

@auto[]
## Общая конфигурация приложения и строка подключения к БД.
  $lConnectString[$env:APUS_BLOG_CONNECT]
  ^if(!def $lConnectString || $lConnectString eq ""){
    $lConnectString[postgresql://apus_blog:apus_blog@127.0.0.1:55432/apus_blog]
  }

  $MAIN:CONF[
    $.siteName[Apus Blog]
    $.perPage(3)
    $.connectString[$lConnectString]
  ]

@create_blog[][locals]
## Создаёт корневую модель блога с отдельным SQL-соединением.
  $lSql[^pfSQLConnection::create[$MAIN:CONF.connectString;
    $.enableMemoryCache(false)
  ]]
  $result[^Blog::create[
    $.sql[$lSql]
    $.conf[$MAIN:CONF]
  ]]

@create_app[][locals]
## Создаёт корневой контроллер приложения для httpd.
  ^use[controllers/blog.p]
  $lBlog[^create_blog[]]
  $result[^BlogManager::create[
    $.blog[$lBlog]
    $.sql[$lBlog.CSQL]
    $.conf[$MAIN:CONF]
    $.templateFolder[/../views]
    $.appendSlash(false)
  ]]
