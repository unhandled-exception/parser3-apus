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

@CLASS
ConditionalBindManager

@create[aOptions]
  ^if($env:FLAG){
    $self.blog[$aOptions.blog]
  }

@run[]
  $lList[^self.blog.listPublished[]]

@CLASS
UnknownOptionManager

@create[aOptions]
  $self.blog[$aOptions.blog]

@run[]
  $lList[^self.blog.listPublished[]]

@CLASS
IfCallManager

@create[aOptions]
  $self.blog[$aOptions.blog]

@run[]
  $lList[^self.blog.listPublished[]]

@CLASS
ConditionalReturnManager

@create[aOptions]
  $self.blog[$aOptions.blog]

@run[]
  $lList[^self.blog.ping[]]

@CLASS
ConditionalCallManager

@create[aOptions]
  $self.blog[$aOptions.blog]

@run[]
  $lList[^self.blog.listPublished[]]

@CLASS
NestedManager

@create[aOptions]
  $self.nested.sub[$aOptions.nested]

@run[]
  $lList[^self.nested.listPublished[]]

@CLASS
ZeroArgManager

@create[aOptions]
  $self.blog[$aOptions.blog]

@run[]
  $lList[^self.blog.listPublished[]]

@CLASS
TopLevelManager

@create[aOptions]
  $self.blog[$aOptions.blog]

@run[]
  $lList[^self.blog.listPublished[]]

@CLASS
ExprEvalManager

@create[aOptions]
  $self.blog[$aOptions.blog]

@run[]
  $lList[^self.blog.listPublished[]]

@CLASS
ExprIfManager

@create[aOptions]
  $self.blog[$aOptions.blog]

@run[]
  $lList[^self.blog.listPublished[]]

@CLASS
ResultIfManager

@create[aOptions]
  $self.blog[$aOptions.blog]

@run[]
  $lList[^self.blog.listPublished[]]

@CLASS
DirectConflictManager

@create[aOptions]
  $self.blog[$aOptions.blog]

@assignDirect[]
  $self.blog[^First::create[]]

@run[]
  $lList[^self.blog.listPublished[]]

@CLASS
ChainManager

@create[aOptions]
  $self.blog[$aOptions.blog]

@run[]
  $lList[^self.blog.listPublished[]]

@CLASS
MethodManager

@create[aOptions]
  $self.blog[$aOptions.blog]

@run[]
  $lList[^self.blog.listPublished[]]

@CLASS
LocalAliasManager

@create[aOptions]
  $self.blog[$aOptions.blog]

@run[]
  $lList[^self.blog.listPublished[]]

@CLASS
LocalUnknownManager

@create[aOptions]
  $self.blog[$aOptions.blog]

@run[]
  $lList[^self.blog.listPublished[]]

@CLASS
LocalResultManager

@create[aOptions]
  $self.blog[$aOptions.blog]

@run[]
  $lList[^self.blog.listPublished[]]

@CLASS
LocalResultUnknownManager

@create[aOptions]
  $self.blog[$aOptions.blog]

@run[]
  $lList[^self.blog.listPublished[]]
