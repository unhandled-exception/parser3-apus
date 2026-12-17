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
    $.params[^table::create{name^#09value^#09hasEquals}]
    $.kind[$aKind]
  ]
  ^if(def $aOverrides){
    ^result.add[$aOverrides]
  }

@paramValue[aTable;aName]
## Значение первого параметра с именем aName.
  $result[]
  ^aTable.foreach[;row]{
    ^if($row.name eq $aName && $result eq ""){
      $result[$row.value]
    }
  }

@assertInvalid[aURL]
## Проверяет, что невалидный URL даёт пустой результат.
  $lResult[^apusNet:parseURL[$aURL]]
  ^self.assertNotDef[$lResult]

@testAuthorityFull[]
## Полный URL authority: все компоненты и params проверяются одним сравнением хеша.
  $lResult[^apusNet:parseURL[https://user:pass@example.com:8080/a/b?x=1&flag&z=2#frag]]

  $lExpectedParams[^table::create{name^#09value^#09hasEquals
x^#091^#09true
flag^#09^#09false
z^#092^#09true
}]
  $lExpected[
    $.kind[authority]
    $.scheme[https]
    $.user[user]
    $.password[pass]
    $.host[example.com]
    $.port[8080]
    $.path[/a/b]
    $.query[x=1&flag&z=2]
    $.fragment[frag]
    $.url[https://user:pass@example.com:8080/a/b?x=1&flag&z=2#frag]
    $.params[$lExpectedParams]
  ]

  ^self.assertHashEquals[$lResult;$lExpected]

@testProtocolRelativeAndNoUserinfo[]
## Protocol-relative URL и authority без userinfo/port/path.
  $lResult[^apusNet:parseURL[//host/path]]
  $lExpected[^self.expected[//host/path;authority;
    $.host[host]
    $.path[/path]
  ]]
  ^self.assertHashEquals[$lResult;$lExpected]

  $lResult2[^apusNet:parseURL[https://example.com]]
  $lExpected2[^self.expected[https://example.com;authority;
    $.scheme[https]
    $.host[example.com]
  ]]
  ^self.assertHashEquals[$lResult2;$lExpected2]

@testOpaqueSchemes[]
## Opaque URL (mailto/tel/urn): host и port пустые, остальное в path/query/fragment.
  $lMail[^apusNet:parseURL[mailto:user@example.com]]
  $lExpectedMail[^self.expected[mailto:user@example.com;opaque;
    $.scheme[mailto]
    $.path[user@example.com]
  ]]
  ^self.assertHashEquals[$lMail;$lExpectedMail]

  $lTel[^apusNet:parseURL[tel:+123456]]
  $lExpectedTel[^self.expected[tel:+123456;opaque;
    $.scheme[tel]
    $.path[+123456]
  ]]
  ^self.assertHashEquals[$lTel;$lExpectedTel]

  $lUrn[^apusNet:parseURL[urn:isbn:0451450523?x=1#part]]
  $lUrnParams[^table::create{name^#09value^#09hasEquals
x^#091^#09true
}]
  $lExpectedUrn[^self.expected[urn:isbn:0451450523?x=1#part;opaque;
    $.scheme[urn]
    $.path[isbn:0451450523]
    $.query[x=1]
    $.fragment[part]
    $.params[$lUrnParams]
  ]]
  ^self.assertHashEquals[$lUrn;$lExpectedUrn]

@testRelativeForms[]
## Relative URL: путь, запрос, фрагмент и их комбинации.
  $lPath[^apusNet:parseURL[/path?a=1#h]]
  $lPathParams[^table::create{name^#09value^#09hasEquals
a^#091^#09true
}]
  $lExpectedPath[^self.expected[/path?a=1#h;relative;
    $.path[/path]
    $.query[a=1]
    $.fragment[h]
    $.params[$lPathParams]
  ]]
  ^self.assertHashEquals[$lPath;$lExpectedPath]

  $lBare[^apusNet:parseURL[foo/bar]]
  $lExpectedBare[^self.expected[foo/bar;relative;
    $.path[foo/bar]
  ]]
  ^self.assertHashEquals[$lBare;$lExpectedBare]

  $lQuery[^apusNet:parseURL[?a=1&a=2]]
  $lQueryParams[^table::create{name^#09value^#09hasEquals
a^#091^#09true
a^#092^#09true
}]
  $lExpectedQuery[^self.expected[?a=1&a=2;relative;
    $.query[a=1&a=2]
    $.params[$lQueryParams]
  ]]
  ^self.assertHashEquals[$lQuery;$lExpectedQuery]

  $lHash[^apusNet:parseURL[#hash]]
  $lExpectedHash[^self.expected[#hash;relative;
    $.fragment[hash]
  ]]
  ^self.assertHashEquals[$lHash;$lExpectedHash]

@testSchemelessHostPortHeuristic[]
## Schemeless example.com:8080/path — host:port, если после : цифры; иначе схема.
  $lHostPort[^apusNet:parseURL[example.com:8080/path?q=1]]
  $lHostPortParams[^table::create{name^#09value^#09hasEquals
q^#091^#09true
}]
  $lExpectedHostPort[^self.expected[example.com:8080/path?q=1;authority;
    $.host[example.com]
    $.port[8080]
    $.path[/path]
    $.query[q=1]
    $.params[$lHostPortParams]
  ]]
  ^self.assertHashEquals[$lHostPort;$lExpectedHostPort]

  $lOpaque[^apusNet:parseURL[example.com:abc/path]]
  $lExpectedOpaque[^self.expected[example.com:abc/path;opaque;
    $.scheme[example.com]
    $.path[abc/path]
  ]]
  ^self.assertHashEquals[$lOpaque;$lExpectedOpaque]

@testPortValidation[]
## Port валидируется как 1..65535, иначе пусто.
  $lValid[^apusNet:parseURL[https://example.com:65535/]]
  $lExpectedValid[^self.expected[https://example.com:65535/;authority;
    $.scheme[https]
    $.host[example.com]
    $.port[65535]
    $.path[/]
  ]]
  ^self.assertHashEquals[$lValid;$lExpectedValid]

  $lMaxInvalid[^apusNet:parseURL[https://example.com:65536/]]
  $lExpectedMaxInvalid[^self.expected[https://example.com:65536/;authority;
    $.scheme[https]
    $.host[example.com]
    $.path[/]
  ]]
  ^self.assertHashEquals[$lMaxInvalid;$lExpectedMaxInvalid]

  $lZero[^apusNet:parseURL[https://example.com:0/]]
  $lExpectedZero[^self.expected[https://example.com:0/;authority;
    $.scheme[https]
    $.host[example.com]
    $.path[/]
  ]]
  ^self.assertHashEquals[$lZero;$lExpectedZero]

  $lBig[^apusNet:parseURL[https://example.com:99999/]]
  $lExpectedBig[^self.expected[https://example.com:99999/;authority;
    $.scheme[https]
    $.host[example.com]
    $.path[/]
  ]]
  ^self.assertHashEquals[$lBig;$lExpectedBig]

@testIPv6AndIDN[]
## IPv6 в квадратных скобках и IDN-хост.
  $lIPv6[^apusNet:parseURL[https://[::1]:8080/a]]
  $lExpectedIPv6[^self.expected[https://[::1]:8080/a;authority;
    $.scheme[https]
    $.host[[::1]]
    $.port[8080]
    $.path[/a]
  ]]
  ^self.assertHashEquals[$lIPv6;$lExpectedIPv6]

  $lIDN[^apusNet:parseURL[https://пример.рф/путь?q=1]]
  $lIDNParams[^table::create{name^#09value^#09hasEquals
q^#091^#09true
}]
  $lExpectedIDN[^self.expected[https://пример.рф/путь?q=1;authority;
    $.scheme[https]
    $.host[пример.рф]
    $.path[/путь]
    $.query[q=1]
    $.params[$lIDNParams]
  ]]
  ^self.assertHashEquals[$lIDN;$lExpectedIDN]

@testIPv4Addresses[]
## IPv4-литералы в host: loopback и полный адрес с портом.
  $lLoopback[^apusNet:parseURL[http://127.0.0.1/]]
  $lExpectedLoopback[^self.expected[http://127.0.0.1/;authority;
    $.scheme[http]
    $.host[127.0.0.1]
    $.path[/]
  ]]
  ^self.assertHashEquals[$lLoopback;$lExpectedLoopback]

  $lPrivate[^apusNet:parseURL[https://192.168.0.1:8443/path]]
  $lExpectedPrivate[^self.expected[https://192.168.0.1:8443/path;authority;
    $.scheme[https]
    $.host[192.168.0.1]
    $.port[8443]
    $.path[/path]
  ]]
  ^self.assertHashEquals[$lPrivate;$lExpectedPrivate]

@testIPv6Addresses[]
## Разные формы IPv6 в квадратных скобках: compressed, полный длинный, uppercase, IPv4-хвост.
  $lFull[^apusNet:parseURL[https://[2001:0db8:85a3:0000:0000:8a2e:0370:7334]/path?q=1]]
  $lFullParams[^table::create{name^#09value^#09hasEquals
q^#091^#09true
}]
  $lExpectedFull[^self.expected[https://[2001:0db8:85a3:0000:0000:8a2e:0370:7334]/path?q=1;authority;
    $.scheme[https]
    $.host[[2001:0db8:85a3:0000:0000:8a2e:0370:7334]]
    $.path[/path]
    $.query[q=1]
    $.params[$lFullParams]
  ]]
  ^self.assertHashEquals[$lFull;$lExpectedFull]

  $lUpper[^apusNet:parseURL[https://[2001:DB8::1]/]]
  $lExpectedUpper[^self.expected[https://[2001:DB8::1]/;authority;
    $.scheme[https]
    $.host[[2001:DB8::1]]
    $.path[/]
  ]]
  ^self.assertHashEquals[$lUpper;$lExpectedUpper]

  $lMapped[^apusNet:parseURL[https://[::ffff:192.0.2.128]/]]
  $lExpectedMapped[^self.expected[https://[::ffff:192.0.2.128]/;authority;
    $.scheme[https]
    $.host[[::ffff:192.0.2.128]]
    $.path[/]
  ]]
  ^self.assertHashEquals[$lMapped;$lExpectedMapped]

  $lLinkLocal[^apusNet:parseURL[https://[fe80::1]/]]
  $lExpectedLinkLocal[^self.expected[https://[fe80::1]/;authority;
    $.scheme[https]
    $.host[[fe80::1]]
    $.path[/]
  ]]
  ^self.assertHashEquals[$lLinkLocal;$lExpectedLinkLocal]

  $lUnspecified[^apusNet:parseURL[https://[::]/]]
  $lExpectedUnspecified[^self.expected[https://[::]/;authority;
    $.scheme[https]
    $.host[[::]]
    $.path[/]
  ]]
  ^self.assertHashEquals[$lUnspecified;$lExpectedUnspecified]

@testInvalidIPAddresses[]
## Некорректные IPv4/IPv6-литералы отклоняются fail-closed.
  ^self.assertInvalid[http://999.1.1.1/]
  ^self.assertInvalid[http://1.2.3/]
  ^self.assertInvalid[http://1.2.3.4.5/]
  ^self.assertInvalid[http://01.2.3.4/]
  ^self.assertInvalid[https://[::::]/]
  ^self.assertInvalid[https://[gg::1]/]
  ^self.assertInvalid[https://[2001:db8:::1]/]
  ^self.assertInvalid[https://^[2001:db8::1/]
  ^self.assertInvalid[https://[1:2:3:4:5:6:7]/]
  ^self.assertInvalid[https://[1:2:3:4:5:6:7:8:9]/]
  ^self.assertInvalid[https://[1::2::3]/]
  ^self.assertInvalid[https://[::ffff:999.0.0.1]/]
  ^self.assertInvalid[http://::1/]

@testParamsFlagsAndEmpty[]
## Query params: флаги, пустые значения, дубликаты, разделитель ';' и пустые куски.
  $lResult[^apusNet:parseURL[/p?flag&&a=1^;b=2&flag=^;=x&a=3]]
  $lParams[^table::create{name^#09value^#09hasEquals
flag^#09^#09false
a^#091^#09true
b^#092^#09true
flag^#09^#09true
^#09x^#09true
a^#093^#09true
}]
  $lExpected[^self.expected[/p?flag&&a=1^;b=2&flag=^;=x&a=3;relative;
    $.path[/p]
    $.query[flag&&a=1^;b=2&flag=^;=x&a=3]
    $.params[$lParams]
  ]]
  ^self.assertHashEquals[$lResult;$lExpected]

@testDecode[]
## decode(true) декодирует %XX и + только в name/value параметров.
  $lResult[^apusNet:parseURL[https://example.com/?em=user%2Btag%40example.com&q=a+b][$.decode(true)]]
  $lParams[^table::create{name^#09value^#09hasEquals
em^#09user+tag@example.com^#09true
q^#09a b^#09true
}]
  $lExpected[^self.expected[https://example.com/?em=user%2Btag%40example.com&q=a+b;authority;
    $.scheme[https]
    $.host[example.com]
    $.path[/]
    $.query[em=user%2Btag%40example.com&q=a+b]
    $.params[$lParams]
  ]]
  ^self.assertHashEquals[$lResult;$lExpected]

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

@testAtInQueryAndHostSecurity[]
## @ в query не меняет host; несколько @ и backslash дают невалидный URL.
  $lResult[^apusNet:parseURL[https://evil.com/?email=a@trusted.com]]
  $lParams[^table::create{name^#09value^#09hasEquals
email^#09a@trusted.com^#09true
}]
  $lExpected[^self.expected[https://evil.com/?email=a@trusted.com;authority;
    $.scheme[https]
    $.host[evil.com]
    $.path[/]
    $.query[email=a@trusted.com]
    $.params[$lParams]
  ]]
  ^self.assertHashEquals[$lResult;$lExpected]

  $lUserHost[^apusNet:parseURL[https://trusted.com@evil.com/]]
  $lExpectedUserHost[^self.expected[https://trusted.com@evil.com/;authority;
    $.scheme[https]
    $.user[trusted.com]
    $.host[evil.com]
    $.path[/]
  ]]
  ^self.assertHashEquals[$lUserHost;$lExpectedUserHost]

  ^self.assertInvalid[https://a@b@c/]
  ^self.assertInvalid[https://evil.com\@trusted.com/]

  $lEncodedAt[^apusNet:parseURL[https://evil.com%40trusted.com/]]
  $lExpectedEncodedAt[^self.expected[https://evil.com%40trusted.com/;authority;
    $.scheme[https]
    $.host[evil.com%40trusted.com]
    $.path[/]
  ]]
  ^self.assertHashEquals[$lEncodedAt;$lExpectedEncodedAt]

@testControlCharsWhitespaceAndEmpty[]
## Пустой, void и невалидный URL (пробелы, control chars, битый authority) дают [].
  ^self.assertInvalid[]
  $lEmpty[^taint[as-is][]]
  ^self.assertInvalid[$lEmpty]
  ^self.assertInvalid[https://exa mple.com/]
  ^self.assertInvalid[https://example.com/a b]
  ^self.assertInvalid[https://example.com/a^#01b]
  ^self.assertInvalid[https://exa^#01mple.com/]
  ^self.assertInvalid[https://user^#01:pass@example.com/]
  ^self.assertInvalid[//]
  ^self.assertInvalid[https://]
  ^self.assertInvalid[https://[123]/]

@testLongUrl[]
## Длинный URL разбирается линейно и без потери компонентов.
  $lPath[]
  ^for[i](1;2000){
    $lPath[${lPath}a]
  }

  $lResult[^apusNet:parseURL[https://example.com/${lPath}?q=1]]
  $lLongParams[^table::create{name^#09value^#09hasEquals
q^#091^#09true
}]
  $lExpected[^self.expected[https://example.com/${lPath}?q=1;authority;
    $.scheme[https]
    $.host[example.com]
    $.path[/${lPath}]
    $.query[q=1]
    $.params[$lLongParams]
  ]]
  ^self.assertHashEquals[$lResult;$lExpected]

@testEmptyHostAndMalformedAuthority[]
## Authority без host и лишние '@' не разбираются как host.
  ^self.assertInvalid[https:///path]
  ^self.assertInvalid[https://@/path]
  ^self.assertInvalid[https://host:port/path]
