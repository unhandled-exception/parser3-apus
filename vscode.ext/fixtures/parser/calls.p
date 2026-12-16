@main[]
^use
lib/literal.p
^use[lib/literal.p]
^use[lib/literal.p; $.origin[/other/mod.p]]
^use[$dynamic]
^include[lib/inc.p]
^caller.$name.inc($step)
^var.inc[]
^var.dec[]
^var.inc(7)
^var.++
^var.--
^self.CSQL.void{select 1}
^void:sql{select '^$tag^$', 'a^;b'}
^connect[$conn]{ $t[^table::sql{select 2}] }
