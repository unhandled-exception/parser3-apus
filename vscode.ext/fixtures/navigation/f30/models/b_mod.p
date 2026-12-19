@USE
structs.p
@CLASS
BMod
@BASE
pfModelTable

@run[]
  $result[^core.bmod.get[1]]
  $b1[$core.bmod.get]
  $b2[$self.core.bmod.get]
