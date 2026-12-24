@CLASS
CommandRoot

@OPTIONS
locals

@create[aOptions]
  $self.help[Root command.]


#--------------------------------------------------------------------------------------------------

@CLASS
BaseConsoleCommand

@BASE
CommandRoot

@OPTIONS
locals

@create[aOptions]
## aOptions.core
  ^BASE:create[$aOptions]
  ^pfModelChainMixin:mixin[$self;$aOptions]
  $self.help[Base command.]
