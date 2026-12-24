@USE
pf2/lib/sql/models/structs.p

@CLASS
aqlMetaprofileCore
@BASE
pfModelModule
@OPTIONS
locals

@create[aOptions]
  ^BASE:create[$aOptions]

@ping[]
  $result[ok]
