@CLASS
Locals

@foo[a; b][locals;c]
  $result[$a + $b]
  $c[$result]
  $sum[0]
  $sum($sum + 1)
  ^sum.inc[1]
  ^field.run[]

@plain[]
  $result[1]
  $sum[2]
