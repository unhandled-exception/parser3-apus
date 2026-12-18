@CLASS
First

@ping[]
  $result[1]

@CLASS
Second

@ping[]
  $result[2]

@CLASS
Pair

@create[aFirst;aSecond]
  $self.first[$aFirst.kind]
  $self.second[$aSecond.kind]

@run[]
  $lFirst[^self.first.ping[]]
  $lSecond[^self.second.ping[]]
