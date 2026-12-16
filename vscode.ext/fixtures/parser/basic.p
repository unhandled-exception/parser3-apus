@USE
lib/used.p

@CLASS
apus/example

@OPTIONS
partial

@BASE
Parent

@static:double[a;*rest][locals;result] trailing header comment
$hash[^hash::create[$hash]]
$table[^table::create{col1	col2
a	b}]
$i(1)
^i.inc[]
^i.inc(7)
^i.dec(3)
$n(^i.++[])
$n[^i.--[]]
$lActionIndex($lActionIndex + 1)
$lActionIndex($lActionIndex - 1)
$var[value]
${foo-bar}
$hash.[$key].x
$array.($i)
$request:uri
$CLASS:field
^if($a <b && $c){ok}{no}
^for[i](0;4){loop}
^table::sql{select * from t where id = $i}
^apus/crypto:aes-encrypt[$data;$secret;$.mode[gcm] $.bits(256)]
^apus/crypto::create[]
^string.match[pattern][]{replacement}
$result[^string:upper[$text]]
^rem{ nested { braces } and ^} escape $x }
^if($a # comment (nested)
){x}
