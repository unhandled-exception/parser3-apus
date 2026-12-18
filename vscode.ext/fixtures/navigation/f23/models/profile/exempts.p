@USE
structs.p
@USE
../sql/connection.p
@CLASS
aqlProfileCoreExempts
@BASE
pfModelTable
@OPTIONS
locals

@hasExemptsInfo[aAccount]
  $result[^CSQL.int{
    select 1
  }[$.default(0)]]

@selfCall[]
  $result[^self.CSQL.int{select 1}[]]

@unknownCall[]
  $result[^unknown.int[]]
