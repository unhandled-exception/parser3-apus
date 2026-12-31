@USE
../net.p

@CLASS
TestApusNet

@BASE
pfTestCase

@OPTIONS
locals

@expected[aURL;aKind;aOverrides]
## Ожидаемый результат parseURL: пустые компоненты, params-заголовок, url/kind и переопределения.
  $result[
    $.scheme[]
    $.user[]
    $.password[]
    $.host[]
    $.port[]
    $.path[]
    $.query[]
    $.fragment[]
    $.url[$aURL]
    $.params[^self.params[]]
    $.kind[$aKind]
  ]
  ^if(def $aOverrides){
    ^result.add[$aOverrides]
  }

@params[aRows]
## Ожидаемая таблица params: заголовок и строки-хеши name/value/hasEquals.
  $result[^table::create{name^#09value^#09hasEquals}]
  ^if(def $aRows){
    ^aRows.foreach[;row]{
      ^result.append[$row]
    }
  }

@assertCases[aCases]
## Прогоняет валидные кейсы parseURL с одним assertHashEquals на кейс; при падении добавляет имя кейса.
  ^aCases.foreach[;c]{
    ^if(!($c is hash) || !def $c.name || $c.name eq ""){
      ^continue[]
    }
    $lActual[^apusNet:parseURL[$c.url][$c.options]]
    ^try{
      ^self.assertHashEquals[$lActual;$c.expected]
    }{
      $exception.handled(true)
      ^if($exception.type eq "pf.test.failure"){
        ^self.fail["case: $c.name"^;$exception.source]
      }
      ^throw[$exception]
    }
  }

@assertInvalidCases[aCases]
## Прогоняет невалидные кейсы parseURL; при падении добавляет имя кейса.
  ^aCases.foreach[;c]{
    ^if(!($c is hash) || !def $c.name || $c.name eq ""){
      ^continue[]
    }
    $lResult[^apusNet:parseURL[$c.url]]
    ^if(def $lResult){
      ^self.fail["case: $c.name"^;Invalid URL returned result]
    }
  }

@paramValue[aTable;aName]
## Значение первого параметра с именем aName.
  $result[]
  ^aTable.foreach[;row]{
    ^if($row.name eq $aName && $result eq ""){
      $result[$row.value]
    }
  }

@testAuthorityCases[]
## Authority-URL: полный URL, схемы, userinfo, порты, IPv4/IPv6 и IDN.
  $lCases[^A[
    $.name[full authority] $.url[https://user:pass@example.com:8080/a/b?x=1&flag&z=2#frag] $.expected[^self.expected[https://user:pass@example.com:8080/a/b?x=1&flag&z=2#frag;authority;
      $.scheme[https]
      $.user[user]
      $.password[pass]
      $.host[example.com]
      $.port[8080]
      $.path[/a/b]
      $.query[x=1&flag&z=2]
      $.fragment[frag]
      $.params[^self.params[^A[
        $.name[x] $.value[1] $.hasEquals[true];
        $.name[flag] $.value[] $.hasEquals[false];
        $.name[z] $.value[2] $.hasEquals[true]
      ]]]
    ]];
    $.name[protocol-relative] $.url[//host/path] $.expected[^self.expected[//host/path;authority;
      $.host[host]
      $.path[/path]
    ]];
    $.name[authority minimal] $.url[https://example.com] $.expected[^self.expected[https://example.com;authority;
      $.scheme[https]
      $.host[example.com]
    ]];
    $.name[schemeless host:port] $.url[example.com:8080/path?q=1] $.expected[^self.expected[example.com:8080/path?q=1;authority;
      $.host[example.com]
      $.port[8080]
      $.path[/path]
      $.query[q=1]
      $.params[^self.params[^A[$.name[q] $.value[1] $.hasEquals[true]]]]
    ]];
    $.name[schemeless long port] $.url[example.com:100000/path?q=1#frag] $.expected[^self.expected[example.com:100000/path?q=1#frag;authority;
      $.host[example.com]
      $.path[/path]
      $.query[q=1]
      $.fragment[frag]
      $.params[^self.params[^A[$.name[q] $.value[1] $.hasEquals[true]]]]
    ]];
    $.name[schemeless all-zero port] $.url[example.com:000000/path] $.expected[^self.expected[example.com:000000/path;authority;
      $.host[example.com]
      $.path[/path]
    ]];
    $.name[schemeless huge port] $.url[example.com:999999999999999999999999999/path?q=1] $.expected[^self.expected[example.com:999999999999999999999999999/path?q=1;authority;
      $.host[example.com]
      $.path[/path]
      $.query[q=1]
      $.params[^self.params[^A[$.name[q] $.value[1] $.hasEquals[true]]]]
    ]];
    $.name[IPv4 loopback] $.url[http://127.0.0.1/] $.expected[^self.expected[http://127.0.0.1/;authority;
      $.scheme[http]
      $.host[127.0.0.1]
      $.path[/]
    ]];
    $.name[IPv4 private] $.url[https://192.168.0.1:8443/path] $.expected[^self.expected[https://192.168.0.1:8443/path;authority;
      $.scheme[https]
      $.host[192.168.0.1]
      $.port[8443]
      $.path[/path]
    ]];
    $.name[IPv6 loopback] $.url[https://[::1]:8080/a] $.expected[^self.expected[https://[::1]:8080/a;authority;
      $.scheme[https]
      $.host[[::1]]
      $.port[8080]
      $.path[/a]
    ]];
    $.name[IDN host] $.url[https://пример.рф/путь?q=1] $.expected[^self.expected[https://пример.рф/путь?q=1;authority;
      $.scheme[https]
      $.host[пример.рф]
      $.path[/путь]
      $.query[q=1]
      $.params[^self.params[^A[$.name[q] $.value[1] $.hasEquals[true]]]]
    ]];
    $.name[IPv6 full] $.url[https://[2001:0db8:85a3:0000:0000:8a2e:0370:7334]/path?q=1] $.expected[^self.expected[https://[2001:0db8:85a3:0000:0000:8a2e:0370:7334]/path?q=1;authority;
      $.scheme[https]
      $.host[[2001:0db8:85a3:0000:0000:8a2e:0370:7334]]
      $.path[/path]
      $.query[q=1]
      $.params[^self.params[^A[$.name[q] $.value[1] $.hasEquals[true]]]]
    ]];
    $.name[IPv6 uppercase] $.url[https://[2001:DB8::1]/] $.expected[^self.expected[https://[2001:DB8::1]/;authority;
      $.scheme[https]
      $.host[[2001:DB8::1]]
      $.path[/]
    ]];
    $.name[IPv6 IPv4-mapped] $.url[https://[::ffff:192.0.2.128]/] $.expected[^self.expected[https://[::ffff:192.0.2.128]/;authority;
      $.scheme[https]
      $.host[[::ffff:192.0.2.128]]
      $.path[/]
    ]];
    $.name[IPv6 link-local] $.url[https://[fe80::1]/] $.expected[^self.expected[https://[fe80::1]/;authority;
      $.scheme[https]
      $.host[[fe80::1]]
      $.path[/]
    ]];
    $.name[IPv6 unspecified] $.url[https://[::]/] $.expected[^self.expected[https://[::]/;authority;
      $.scheme[https]
      $.host[[::]]
      $.path[/]
    ]];
    $.name[port max] $.url[https://example.com:65535/] $.expected[^self.expected[https://example.com:65535/;authority;
      $.scheme[https]
      $.host[example.com]
      $.port[65535]
      $.path[/]
    ]];
    $.name[port overflow] $.url[https://example.com:65536/] $.expected[^self.expected[https://example.com:65536/;authority;
      $.scheme[https]
      $.host[example.com]
      $.path[/]
    ]];
    $.name[port zero] $.url[https://example.com:0/] $.expected[^self.expected[https://example.com:0/;authority;
      $.scheme[https]
      $.host[example.com]
      $.path[/]
    ]];
    $.name[port too big] $.url[https://example.com:99999/] $.expected[^self.expected[https://example.com:99999/;authority;
      $.scheme[https]
      $.host[example.com]
      $.path[/]
    ]];
    $.name[port leading zeros] $.url[https://example.com:00080/] $.expected[^self.expected[https://example.com:00080/;authority;
      $.scheme[https]
      $.host[example.com]
      $.port[80]
      $.path[/]
    ]];
    $.name[port long with components] $.url[https://example.com:100000/path?x=1#frag] $.expected[^self.expected[https://example.com:100000/path?x=1#frag;authority;
      $.scheme[https]
      $.host[example.com]
      $.path[/path]
      $.query[x=1]
      $.fragment[frag]
      $.params[^self.params[^A[$.name[x] $.value[1] $.hasEquals[true]]]]
    ]];
    $.name[port overflow with components] $.url[https://example.com:65536/path?x=1#frag] $.expected[^self.expected[https://example.com:65536/path?x=1#frag;authority;
      $.scheme[https]
      $.host[example.com]
      $.path[/path]
      $.query[x=1]
      $.fragment[frag]
      $.params[^self.params[^A[$.name[x] $.value[1] $.hasEquals[true]]]]
    ]];
    $.name[port all zeros] $.url[https://example.com:000000/path?x=1#frag] $.expected[^self.expected[https://example.com:000000/path?x=1#frag;authority;
      $.scheme[https]
      $.host[example.com]
      $.path[/path]
      $.query[x=1]
      $.fragment[frag]
      $.params[^self.params[^A[$.name[x] $.value[1] $.hasEquals[true]]]]
    ]];
    $.name[port huge digits] $.url[https://example.com:999999999999999999999999999/path] $.expected[^self.expected[https://example.com:999999999999999999999999999/path;authority;
      $.scheme[https]
      $.host[example.com]
      $.path[/path]
    ]];
    $.name[port leading zeros over max] $.url[https://example.com:00000000000000065536/path] $.expected[^self.expected[https://example.com:00000000000000065536/path;authority;
      $.scheme[https]
      $.host[example.com]
      $.path[/path]
    ]];
    $.name[port max with components] $.url[https://example.com:65535/path?x=1#frag] $.expected[^self.expected[https://example.com:65535/path?x=1#frag;authority;
      $.scheme[https]
      $.host[example.com]
      $.port[65535]
      $.path[/path]
      $.query[x=1]
      $.fragment[frag]
      $.params[^self.params[^A[$.name[x] $.value[1] $.hasEquals[true]]]]
    ]];
    $.name[IPv6 long port] $.url[https://[::1]:100000/a] $.expected[^self.expected[https://[::1]:100000/a;authority;
      $.scheme[https]
      $.host[[::1]]
      $.path[/a]
    ]];
    $.name[userinfo does not change host] $.url[https://trusted.com@evil.com/] $.expected[^self.expected[https://trusted.com@evil.com/;authority;
      $.scheme[https]
      $.user[trusted.com]
      $.host[evil.com]
      $.path[/]
    ]];
    $.name[at in query] $.url[https://evil.com/?email=a@trusted.com] $.expected[^self.expected[https://evil.com/?email=a@trusted.com;authority;
      $.scheme[https]
      $.host[evil.com]
      $.path[/]
      $.query[email=a@trusted.com]
      $.params[^self.params[^A[$.name[email] $.value[a@trusted.com] $.hasEquals[true]]]]
    ]];
    $.name[encoded at in host] $.url[https://evil.com%40trusted.com/] $.expected[^self.expected[https://evil.com%40trusted.com/;authority;
      $.scheme[https]
      $.host[evil.com%40trusted.com]
      $.path[/]
    ]];
  ]]

  ^self.assertCases[$lCases]

@testOpaqueCases[]
## Opaque URL (mailto/tel/urn/без цифр после :) не имеют host/port.
  $lCases[^A[
    $.name[mailto] $.url[mailto:user@example.com] $.expected[^self.expected[mailto:user@example.com;opaque;
      $.scheme[mailto]
      $.path[user@example.com]
    ]];
    $.name[tel] $.url[tel:+123456] $.expected[^self.expected[tel:+123456;opaque;
      $.scheme[tel]
      $.path[+123456]
    ]];
    $.name[urn with query] $.url[urn:isbn:0451450523?x=1#part] $.expected[^self.expected[urn:isbn:0451450523?x=1#part;opaque;
      $.scheme[urn]
      $.path[isbn:0451450523]
      $.query[x=1]
      $.fragment[part]
      $.params[^self.params[^A[$.name[x] $.value[1] $.hasEquals[true]]]]
    ]];
    $.name[schemeless non-digits is scheme] $.url[example.com:abc/path] $.expected[^self.expected[example.com:abc/path;opaque;
      $.scheme[example.com]
      $.path[abc/path]
    ]];
  ]]

  ^self.assertCases[$lCases]

@testRelativeCases[]
## Relative URL: путь, запрос, фрагмент и их комбинации.
  $lCases[^A[
    $.name[path query fragment] $.url[/path?a=1#h] $.expected[^self.expected[/path?a=1#h;relative;
      $.path[/path]
      $.query[a=1]
      $.fragment[h]
      $.params[^self.params[^A[$.name[a] $.value[1] $.hasEquals[true]]]]
    ]];
    $.name[bare path] $.url[foo/bar] $.expected[^self.expected[foo/bar;relative;
      $.path[foo/bar]
    ]];
    $.name[duplicate params] $.url[?a=1&a=2] $.expected[^self.expected[?a=1&a=2;relative;
      $.query[a=1&a=2]
      $.params[^self.params[^A[
        $.name[a] $.value[1] $.hasEquals[true];
        $.name[a] $.value[2] $.hasEquals[true]
      ]]]
    ]];
    $.name[fragment only] $.url[#hash] $.expected[^self.expected[#hash;relative;
      $.fragment[hash]
    ]];
  ]]

  ^self.assertCases[$lCases]

@testParamsAndDecodeCases[]
## Query params: флаги, пустые значения, разделитель ';', пустые куски и decode(true).
  $lCases[^A[
    $.name[flags empty duplicates] $.url[/p?flag&&a=1^;b=2&flag=^;=x&a=3] $.expected[^self.expected[/p?flag&&a=1^;b=2&flag=^;=x&a=3;relative;
      $.path[/p]
      $.query[flag&&a=1^;b=2&flag=^;=x&a=3]
      $.params[^self.params[^A[
        $.name[flag] $.value[] $.hasEquals[false];
        $.name[a] $.value[1] $.hasEquals[true];
        $.name[b] $.value[2] $.hasEquals[true];
        $.name[flag] $.value[] $.hasEquals[true];
        $.name[] $.value[x] $.hasEquals[true];
        $.name[a] $.value[3] $.hasEquals[true]
      ]]]
    ]];
    $.name[decode true] $.url[https://example.com/?em=user%2Btag%40example.com&q=a+b] $.options[$.decode(true)] $.expected[^self.expected[https://example.com/?em=user%2Btag%40example.com&q=a+b;authority;
      $.scheme[https]
      $.host[example.com]
      $.path[/]
      $.query[em=user%2Btag%40example.com&q=a+b]
      $.params[^self.params[^A[
        $.name[em] $.value[user+tag@example.com] $.hasEquals[true];
        $.name[q] $.value[a b] $.hasEquals[true]
      ]]]
    ]];
  ]]

  ^self.assertCases[$lCases]

@testInvalidCases[]
## Невалидные IP-литералы, битый authority, '@'/backslash и control chars дают [].
  $lCases[^A[
    $.name[IPv4 octet over 255] $.url[http://999.1.1.1/];
    $.name[IPv4 3 octets] $.url[http://1.2.3/];
    $.name[IPv4 5 octets] $.url[http://1.2.3.4.5/];
    $.name[IPv4 leading zero] $.url[http://01.2.3.4/];
    $.name[IPv6 only colons] $.url[https://[::::]/];
    $.name[IPv6 bad hex] $.url[https://[gg::1]/];
    $.name[IPv6 one group] $.url[https://[123]/];
    $.name[IPv6 triple colon] $.url[https://[2001:db8:::1]/];
    $.name[IPv6 7 groups] $.url[https://[1:2:3:4:5:6:7]/];
    $.name[IPv6 9 groups] $.url[https://[1:2:3:4:5:6:7:8:9]/];
    $.name[IPv6 two double colons] $.url[https://[1::2::3]/];
    $.name[IPv6 bad IPv4 tail] $.url[https://[::ffff:999.0.0.1]/];
    $.name[IPv6 unbracketed] $.url[http://::1/];
    $.name[unclosed IPv6 bracket] $.url[https://^[2001:db8::1/];
    $.name[authority no host] $.url[https:///path];
    $.name[authority empty userinfo host] $.url[https://@/path];
    $.name[non-numeric port] $.url[https://host:port/path];
    $.name[multiple at] $.url[https://a@b@c/];
    $.name[backslash in authority] $.url[https://evil.com\@trusted.com/];
    $.name[space in host] $.url[https://exa mple.com/];
    $.name[space in path] $.url[https://example.com/a b];
    $.name[control in path] $.url[https://example.com/a^#01b];
    $.name[control in host] $.url[https://exa^#01mple.com/];
    $.name[control in userinfo] $.url[https://user^#01:pass@example.com/];
    $.name[empty protocol-relative] $.url[//];
    $.name[empty authority] $.url[https://];
  ]]

  ^self.assertInvalidCases[$lCases]

@testEmptyAndVoidInput[]
## Пустой и void вход дают [].
  $lEmpty[^taint[as-is][]]
  $lCases[^A[
    $.name[void] $.url[];
    $.name[empty string] $.url[$lEmpty];
  ]]
  ^self.assertInvalidCases[$lCases]

@testTaintPreserved[]
## Taint исходного URL сохраняется в компонентах и params; decode не снимает taint.
  $lTainted[^taint[html][https://example.com/?x=<b>]]
  $lResult[^apusNet:parseURL[$lTainted]]
  $lValue[^self.paramValue[$lResult.params;x]]
  $lApplied[^apply-taint[html;$lValue]]
  ^self.assertEq[$lApplied;&lt^;b&gt^;]

  $lDecoded[^apusNet:parseURL[^taint[html][https://example.com/?x=%3Cb%3E]][$.decode(true)]]
  $lDecodedValue[^self.paramValue[$lDecoded.params;x]]
  $lDecodedApplied[^apply-taint[html;$lDecodedValue]]
  ^self.assertEq[$lDecodedValue;<b>]
  ^self.assertEq[$lDecodedApplied;&lt^;b&gt^;]

@testLongUrl[]
## Длинный URL разбирается линейно и без потери компонентов.
  $lPath[]
  ^for[i](1;2000){
    $lPath[${lPath}a]
  }

  $lResult[^apusNet:parseURL[https://example.com/${lPath}?q=1]]
  $lLongParams[^self.params[^A[$.name[q] $.value[1] $.hasEquals[true]]]]
  $lExpected[^self.expected[https://example.com/${lPath}?q=1;authority;
    $.scheme[https]
    $.host[example.com]
    $.path[/${lPath}]
    $.query[q=1]
    $.params[$lLongParams]
  ]]
  ^self.assertHashEquals[$lResult;$lExpected]
