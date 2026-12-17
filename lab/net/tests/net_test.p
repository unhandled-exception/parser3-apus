@USE
../net.p

@CLASS
TestApusNet

@BASE
pfTestCase

@OPTIONS
locals

@joinParams[aTable]
## Строка параметров name=value/hasEquals через ';' для проверки таблицы params.
  $result[]
  ^aTable.menu{
    ^if($result ne ""){
      $result[${result}^;]
    }
    $result[${result}$aTable.name=$aTable.value/$aTable.hasEquals]
  }

@paramValue[aTable;aName]
## Значение первого параметра с именем aName.
  $result[]
  ^aTable.menu{
    ^if($aTable.name eq $aName && $result eq ""){
      $result[$aTable.value]
    }
  }

@assertInvalid[aURL]
## Проверяет, что невалидный URL даёт пустой результат.
  $lResult[^apusNet:parseURL[$aURL]]
  ^self.assertNotDef[$lResult]

@testAuthorityFull[]
## Полный URL authority: userinfo, host, port, path, query, fragment и params.
  $lResult[^apusNet:parseURL[https://user:pass@example.com:8080/a/b?x=1&flag&z=2#frag]]

  ^self.assertEq[$lResult.kind;authority]
  ^self.assertEq[$lResult.scheme;https]
  ^self.assertEq[$lResult.user;user]
  ^self.assertEq[$lResult.password;pass]
  ^self.assertEq[$lResult.host;example.com]
  ^self.assertEq[$lResult.port;8080]
  ^self.assertEq[$lResult.path;/a/b]
  ^self.assertEq[$lResult.query;x=1&flag&z=2]
  ^self.assertEq[$lResult.fragment;frag]
  ^self.assertEq[$lResult.url;https://user:pass@example.com:8080/a/b?x=1&flag&z=2#frag]
  ^self.assertEq[^self.joinParams[$lResult.params];x=1/true^;flag=/false^;z=2/true]

@testProtocolRelativeAndNoUserinfo[]
## Protocol-relative URL и authority без userinfo/port/path.
  $lResult[^apusNet:parseURL[//host/path]]
  ^self.assertEq[$lResult.kind;authority]
  ^self.assertEq[$lResult.scheme;]
  ^self.assertEq[$lResult.user;]
  ^self.assertEq[$lResult.password;]
  ^self.assertEq[$lResult.host;host]
  ^self.assertEq[$lResult.port;]
  ^self.assertEq[$lResult.path;/path]

  $lResult2[^apusNet:parseURL[https://example.com]]
  ^self.assertEq[$lResult2.kind;authority]
  ^self.assertEq[$lResult2.host;example.com]
  ^self.assertEq[$lResult2.path;]
  ^self.assertEq[$lResult2.query;]
  ^self.assertEq[$lResult2.fragment;]

@testOpaqueSchemes[]
## Opaque URL (mailto/tel/urn): host и port пустые, остальное в path/query/fragment.
  $lMail[^apusNet:parseURL[mailto:user@example.com]]
  ^self.assertEq[$lMail.kind;opaque]
  ^self.assertEq[$lMail.scheme;mailto]
  ^self.assertEq[$lMail.host;]
  ^self.assertEq[$lMail.port;]
  ^self.assertEq[$lMail.path;user@example.com]

  $lTel[^apusNet:parseURL[tel:+123456]]
  ^self.assertEq[$lTel.kind;opaque]
  ^self.assertEq[$lTel.scheme;tel]
  ^self.assertEq[$lTel.path;+123456]

  $lUrn[^apusNet:parseURL[urn:isbn:0451450523?x=1#part]]
  ^self.assertEq[$lUrn.kind;opaque]
  ^self.assertEq[$lUrn.scheme;urn]
  ^self.assertEq[$lUrn.path;isbn:0451450523]
  ^self.assertEq[$lUrn.query;x=1]
  ^self.assertEq[$lUrn.fragment;part]

@testRelativeForms[]
## Relative URL: путь, запрос, фрагмент и их комбинации.
  $lPath[^apusNet:parseURL[/path?a=1#h]]
  ^self.assertEq[$lPath.kind;relative]
  ^self.assertEq[$lPath.scheme;]
  ^self.assertEq[$lPath.host;]
  ^self.assertEq[$lPath.path;/path]
  ^self.assertEq[$lPath.query;a=1]
  ^self.assertEq[$lPath.fragment;h]

  $lBare[^apusNet:parseURL[foo/bar]]
  ^self.assertEq[$lBare.kind;relative]
  ^self.assertEq[$lBare.path;foo/bar]

  $lQuery[^apusNet:parseURL[?a=1&a=2]]
  ^self.assertEq[$lQuery.kind;relative]
  ^self.assertEq[$lQuery.path;]
  ^self.assertEq[$lQuery.query;a=1&a=2]
  ^self.assertEq[^self.joinParams[$lQuery.params];a=1/true^;a=2/true]

  $lHash[^apusNet:parseURL[#hash]]
  ^self.assertEq[$lHash.kind;relative]
  ^self.assertEq[$lHash.path;]
  ^self.assertEq[$lHash.fragment;hash]

@testSchemelessHostPortHeuristic[]
## Schemeless example.com:8080/path — host:port, если после : цифры; иначе схема.
  $lHostPort[^apusNet:parseURL[example.com:8080/path?q=1]]
  ^self.assertEq[$lHostPort.kind;authority]
  ^self.assertEq[$lHostPort.scheme;]
  ^self.assertEq[$lHostPort.host;example.com]
  ^self.assertEq[$lHostPort.port;8080]
  ^self.assertEq[$lHostPort.path;/path]
  ^self.assertEq[$lHostPort.query;q=1]

  $lOpaque[^apusNet:parseURL[example.com:abc/path]]
  ^self.assertEq[$lOpaque.kind;opaque]
  ^self.assertEq[$lOpaque.scheme;example.com]
  ^self.assertEq[$lOpaque.host;]

@testPortValidation[]
## Port валидируется как 1..65535, иначе пусто.
  $lValid[^apusNet:parseURL[https://example.com:65535/]]
  ^self.assertEq[$lValid.port;65535]

  $lMaxInvalid[^apusNet:parseURL[https://example.com:65536/]]
  ^self.assertEq[$lMaxInvalid.kind;authority]
  ^self.assertEq[$lMaxInvalid.host;example.com]
  ^self.assertEq[$lMaxInvalid.port;]

  $lZero[^apusNet:parseURL[https://example.com:0/]]
  ^self.assertEq[$lZero.kind;authority]
  ^self.assertEq[$lZero.port;]

  $lBig[^apusNet:parseURL[https://example.com:99999/]]
  ^self.assertEq[$lBig.kind;authority]
  ^self.assertEq[$lBig.port;]

@testIPv6AndIDN[]
## IPv6 в квадратных скобках и IDN-хост.
  $lIPv6[^apusNet:parseURL[https://[::1]:8080/a]]
  ^self.assertEq[$lIPv6.kind;authority]
  ^self.assertEq[$lIPv6.host;[::1]]
  ^self.assertEq[$lIPv6.port;8080]
  ^self.assertEq[$lIPv6.path;/a]

  $lIDN[^apusNet:parseURL[https://пример.рф/путь?q=1]]
  ^self.assertEq[$lIDN.kind;authority]
  ^self.assertEq[$lIDN.host;пример.рф]
  ^self.assertEq[$lIDN.path;/путь]
  ^self.assertEq[$lIDN.query;q=1]

@testParamsFlagsAndEmpty[]
## Query params: флаги, пустые значения, дубликаты, разделитель ';' и пустые куски.
  $lResult[^apusNet:parseURL[/p?flag&&a=1^;b=2&flag=^;=x&a=3]]
  ^self.assertEq[^self.joinParams[$lResult.params];flag=/false^;a=1/true^;b=2/true^;flag=/true^;=x/true^;a=3/true]

@testDecode[]
## decode(true) декодирует %XX и + только в name/value параметров.
  $lResult[^apusNet:parseURL[https://example.com/?em=user%2Btag%40example.com&q=a+b][$.decode(true)]]
  ^self.assertEq[$lResult.query;em=user%2Btag%40example.com&q=a+b]
  ^self.assertEq[^self.paramValue[$lResult.params;em];user+tag@example.com]
  ^self.assertEq[^self.paramValue[$lResult.params;q];a b]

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
  ^self.assertEq[$lResult.host;evil.com]
  ^self.assertEq[^self.paramValue[$lResult.params;email];a@trusted.com]

  $lUserHost[^apusNet:parseURL[https://trusted.com@evil.com/]]
  ^self.assertEq[$lUserHost.host;evil.com]
  ^self.assertEq[$lUserHost.user;trusted.com]

  ^self.assertInvalid[https://a@b@c/]
  ^self.assertInvalid[https://evil.com\@trusted.com/]

  $lEncodedAt[^apusNet:parseURL[https://evil.com%40trusted.com/]]
  ^self.assertEq[$lEncodedAt.kind;authority]
  ^self.assertEq[$lEncodedAt.host;evil.com%40trusted.com]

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

  ^self.assertEq[$lResult.kind;authority]
  ^self.assertEq[$lResult.host;example.com]
  ^self.assertEq[$lResult.query;q=1]
  ^self.assertNumEq[^lResult.path.length[];2001]

@testEmptyHostAndMalformedAuthority[]
## Authority без host и лишние '@' не разбираются как host.
  ^self.assertInvalid[https:///path]
  ^self.assertInvalid[https://@/path]
  ^self.assertInvalid[https://host:port/path]
