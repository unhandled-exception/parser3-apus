@CLASS
NamedManager

@create[aName;aOptions]
  $aThis.blog[$aOptions.blog]

@run[]
  $lList[^self.blog.listPublished[]]
