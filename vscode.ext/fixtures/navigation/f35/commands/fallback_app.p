@CLASS
FallbackApp

@OPTIONS
locals

@init[]
  $self.core[^ProfileCore::create[]]

@registerConditional[]
  ^if($env:FLAG){
    $self.core[^ProfileCore::create[]]
  }

  ^self.assignCommand[conditional;commands/fallback.p@FallbackCommand][
    $.core[$self.core]
  ]

@registerNonUnique[]
  $lUnknown[]
  $self.core[$lUnknown]

  ^self.assignCommand[non_unique;commands/fallback.p@FallbackCommand][
    $.core[$self.core]
  ]
