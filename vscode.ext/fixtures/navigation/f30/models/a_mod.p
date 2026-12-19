@USE
structs.p
@CLASS
AMod
@BASE
pfModelTable

@run[aOptions]
  $result[^core.amod.get[1]]
  $x1[$core.amod.get]
  $x2[$self.core.amod.get]
  $x3[$.core.amod.get]
  $x4[$aOptions.core.amod.get]
  $x5[^self.core.amod.get[1]]
