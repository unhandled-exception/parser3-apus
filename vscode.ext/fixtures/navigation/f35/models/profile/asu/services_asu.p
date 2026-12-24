@USE
pf2/lib/sql/models/structs.p

@CLASS
aqlProfileCoreServicesAsu
@BASE
pfModelTable

@postAggregate[aOptions]
  $result[ok]

@aggregate[aOptions]
  $result[ok]
