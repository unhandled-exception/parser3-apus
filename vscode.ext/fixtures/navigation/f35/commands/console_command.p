@USE
pf2/lib/console/console_app.p
@USE
pf2/lib/sql/models/structs.p

@CLASS
aqlBaseConsoleCommand
@BASE
pfConsoleCommandWithSubcommands
@OPTIONS
locals

@create[aOptions]
## aOptions.core
  ^BASE:create[$aOptions]
  ^pfModelChainMixin:mixin[$self;$aOptions]
  $self.help[Base command.]
