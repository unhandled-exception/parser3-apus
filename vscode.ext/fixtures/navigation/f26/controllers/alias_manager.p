@CLASS
AliasBase

@create[aOptions]
  $self.item[$aOptions.item]

@CLASS
AliasManager
@BASE
AliasBase

@create[aOptions]
  ^BASE:create[^hash::create[$.item[$aOptions.blog]]]

@run[]
  $lList[^self.item.listPublished[]]
