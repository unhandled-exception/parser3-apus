@USE
base_profile.p
@CLASS
Profile
@BASE
BaseProfile
@OPTIONS
locals

@create[]
  $self.withField[initial]

## Сводка профиля
@buildSummary[aOptions] Хвост buildSummary
  $result[1]

@pendingField[]
  $result[pending method]

@withField[]
  $result[method withField]

@runSelf[]
  $result[$self.pendingField + $self.withField + $.buildSummary + $self.buildSummary]

@setWithField[aValue]
  $self.withField[$aValue]

@callSummary[]
  $result[^self.buildSummary[]]
