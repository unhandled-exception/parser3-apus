@USE
lib/x.p
@CLASS
MyClass
@OPTIONS
partial
@static:foo[a;*rest][locals;result]
$v[1]
$h.field
$hash[^hash::create[]]
^MyClass:foo[1]
^apus/crypto:aes-genkey[]
^if($v){x}
# plain comment
^rem{ nested { $x ^if(1){} } }
