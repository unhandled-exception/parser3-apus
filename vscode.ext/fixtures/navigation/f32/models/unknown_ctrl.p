@USE
root_a.p
@USE
root_b.p
@CLASS
UnknownCtrl
@OPTIONS
locals

@create[aOptions]
  ^self.assignVars[
    $.parseCBCList[$core.amod.get]
  ]
  $self.core[$aOptions.core]

@run[]
  $a[$core.amod.get]
  $b[$self.core.amod.get]
  $c[$.core.amod.get]
  $d[$aOptions.core.amod.get]
  $e[^core.amod.get[1]]
  $f[^self.core.amod.get[1]]
