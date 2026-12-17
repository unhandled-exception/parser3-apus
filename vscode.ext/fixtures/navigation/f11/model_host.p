@CLASS
ModelHost
@create[aOptions]
  ^pfModelChainMixin:mixin[$self;$.exportFields[$.tenant[secret]]]
  ^self.assignModule[sub;Sub]
