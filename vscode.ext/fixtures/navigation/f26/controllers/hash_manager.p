@CLASS
HashManager

@create[aOptions]
  $self.blog[$aOptions.blog]

@run[]
  $lList[^self.blog.listPublished[]]
  $result[$lList]
