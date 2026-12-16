# column one comment
  # indented hash is text
@USE
/lib/base.p

@CLASS
apus/example

@OPTIONS
partial

@BASE
Parent

@oneOf[s;list][t] trailing comment
<div class="$className" onclick="^js[$x]">^if($a){<b>$title</b>}</div>
<!-- comment $x ^if(1){} -->
<script>var x = ^json:string[$h];</script>
<style>.a { color: $c; }</style>
^apus/crypto:aes-encrypt[$data;$.mode[gcm]]
^table::sql{select * from t}
^var.inc[] ^var.dec[] ^var.inc(7) ^var.++[] ^var.--[]
$lActionIndex($lActionIndex + 1)
${foo-bar} $hash.[$key].x
^rem{ comment { nested } ^} }
literal () [] {} brackets
