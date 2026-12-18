@CLASS
MixedManager

@create[aOptions]
  $self.blog[$aOptions.blog]

@run[]
  $lList[^self.blog.listPublished[]]

@CLASS
DeepManager

@create[aOptions]
  $self.blog[$aOptions.blog.extra]

@run[]
  $lList[^self.blog.listPublished[]]
