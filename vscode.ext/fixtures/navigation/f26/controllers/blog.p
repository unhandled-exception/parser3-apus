@CLASS
BlogManager
@BASE
BaseController
@OPTIONS
locals

@create[aOptions]
  ^BASE:create[^hash::create[$aOptions] $.manager(true)]
  $self.blog[$aOptions.blog]

@list[]
  $lList[^self.blog.listPublished[
    $.page(1)
  ]]
  $lCore[^self.core.ping[]]
  $result[$lList]

@readBlogField[]
  $result[$self.blog]

@CLASS
BadManager

@create[aOptions]
  $self.blog[$aOptions.blog]

@run[]
  $lMissing[^self.blog.ping[]]
