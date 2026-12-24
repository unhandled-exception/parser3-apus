@CLASS
ConsoleApp

@OPTIONS
locals

@__initMetaProfile__[]
  $self.core[^MetaCore::create[]]

  ^self.assignCommand[meta_only;commands/meta_only.p@MetaOnlyCommand][
    $.core[$self.core]
  ]

@__initProfile__[]
  $self.core[^ProfileCore::create[]]
  $lSql[^StubSqlConnection::create[]]
  $lSchema[^StubSqlSchema::create[]]
  $lNoType[]

  ^self.assignCommand[report;commands/report.p@ReportCommand][
    $.sql[$self.core.CSQL]
    $.core[$self.core]
  ]
  ^self.assignCommand[contract;commands/contract.p@ContractCommand][
    $.sql[$lSql]
    $.schema[$lSchema]
    $.core[$self.core]
  ]
  ^self.assignCommand[ignored_sql;commands/ignored_sql.p@IgnoredSqlCommand][
    $.sql[$lSql]
    $.schema[$lSchema]
    $.core[$self.core]
    $.ignoreSQLFields(true)
  ]
  ^self.assignCommand[direct_ignored_sql;commands/ignored_sql.p@DirectIgnoredSqlCommand][
    $.sql[$lSql]
    $.schema[$lSchema]
    $.core[$self.core]
  ]
  ^self.assignCommand[missing_core;commands/missing_core.p@MissingCoreCommand][
    $.sql[$lSql]
  ]
  ^self.assignCommand[untyped_core;commands/untyped_core.p@UntypedCoreCommand][
    $.core[$lNoType]
  ]
