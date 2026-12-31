@CLASS
apusNet

## Разбор URL на regexp: scheme, userinfo, host, port, path/query/fragment и params.

@OPTIONS
locals
static

@auto[]
  $self._urlRegexes[^hash::create[]]

@parseURL[aURL;aOptions] -> [hash]
## Разбирает URL и возвращает хеш компонентов; пустой/невалидный вход — [].
## aURL — разбираемый URL.
## aOptions.decode(false) — декодировать %XX и + в params.name/params.value.
## Regexp компилируются лениво при первом обращении и кешируются в $self._urlRegexes.
## Возвращает хеш: scheme, user, password, host, port, path, query, fragment, url, params, kind.
## Инварианты: url — исходный вход; scheme в lower-case, пуст у relative и authority без явной схемы;
## host — домен или валидный IP-литерал (IPv4/IPv6 без zone id), иначе [];
## host/port непусты только у authority;
## port — каноническая строка 1..65535 или пусто; path/query/fragment сырые без ведущих ?/#;
## params строится по query в порядке появления; невалидный вход — [] без исключений.
  $result[]

  ^if(!($aURL is string) || $aURL eq ""){
    ^return[$void]
  }

  $aOptions[^hash::create[$aOptions]]
  $lDecode(^aOptions.decode.bool(false))
  $lDigitMap[0123456789]

  ^if(!^self._urlRegexes.contains[authority]){
    $self._urlRegexes.authority[^regex::create[^^(?:([A-Za-z][A-Za-z0-9+.-]*):)?//(?:([^^/?#@\s\\\x00-\x1f\x7f]*)@)?(\[[0-9A-Fa-f:.]*:[0-9A-Fa-f:.]*\]|[^^/?#@\s\\:\[\]\x00-\x1f\x7f]+)(?::([0-9]+))?(/[^^?#\s\x00-\x1f\x7f]*)?(?:\?([^^#\s\x00-\x1f\x7f]*))?(?:\#([^^\s\x00-\x1f\x7f]*))?^$][xi]]
  }

  ^if(!^self._urlRegexes.contains[relative]){
    $self._urlRegexes.relative[^regex::create[^^([^^?#\s\x00-\x1f\x7f]*)(?:\?([^^#\s\x00-\x1f\x7f]*))?(?:\#([^^\s\x00-\x1f\x7f]*))?^$][x]]
  }

  ^if(!^self._urlRegexes.contains[opaque]){
    $self._urlRegexes.opaque[^regex::create[^^([A-Za-z][A-Za-z0-9+.-]*):(.*)^$][s]]
  }

  $lWorkURL[$aURL]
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
    $.params[]
    $.kind[]
  ]

# Ищем в URL authority-вид: [scheme://]userinfo@host[:port][/path][?query][#fragment].
# Тот же шаблон отсекает строки с недопустимыми символами в authority.
  $lMatched[^lWorkURL.match[$self._urlRegexes.authority]]

  ^if(!$lMatched){
#   Authority не найден. Проверяем schemeless host:port: если после двоеточия идут
#   только цифры до /?#, пробуем разобрать строку как authority, добавив //.
    $lColon[^aURL.pos[:]]

    ^if($lColon > 0){
      $lAfter[^aURL.mid($lColon + 1)]
      $lDigits[]
      $lIndex(0)
      $lLength(^lAfter.length[])
      ^while($lIndex < $lLength){
        $lChar[^lAfter.mid($lIndex;1)]
        ^if(^lDigitMap.pos[$lChar] >= 0){
          $lDigits[${lDigits}$lChar]
          ^lIndex.inc[]
          ^continue[]
        }
        ^break[]
      }

      ^if($lDigits ne ""){
        $lCandidate[//$aURL]
        $lCandidateMatch[^lCandidate.match[$self._urlRegexes.authority]]
        ^if($lCandidateMatch){
          $lMatched[$lCandidateMatch]
          $lWorkURL[$lCandidate]
        }
      }
    }
  }

  ^if($lMatched){
#   Authority найден: раскладываем захваты в поля результата.
    $result.kind[authority]

    ^if(def $lMatched.1){
      $result.scheme[^lMatched.1.lower[]]
    }

#   В userinfo ищем первое ':': до него user, после — password; без ':' всё userinfo — user.

    ^if(def $lMatched.2 && $lMatched.2 ne ""){
      $lColonPos[^lMatched.2.pos[:]]
      ^if($lColonPos >= 0){
        $result.user[^lMatched.2.left($lColonPos)]
        $result.password[^lMatched.2.mid($lColonPos + 1)]
      }{
        $result.user[$lMatched.2]
        $result.password[]
      }
    }

#   Host — часть authority до порта и пути; IPv6 уже вместе с квадратными скобками.
    $lHostText[$lMatched.3]

    ^if(!^self._isValidHost[$lHostText]){
      ^return[$void]
    }

    $result.host[$lHostText]

#   Порт берём только из диапазона 1..65535; невалидный порт оставляем пустым.
    $result.port[^self._canonicalPort[$lMatched.4]]

    ^if(def $lMatched.5){
      $result.path[$lMatched.5]
    }

    ^if(def $lMatched.6){
      $result.query[$lMatched.6]
    }

    ^if(def $lMatched.7){
      $result.fragment[$lMatched.7]
    }
  }{
#   Authority не найден: '//...' — ошибка; иначе opaque scheme:rest или relative.
    ^if(^aURL.startswith[//]){
      ^return[$void]
    }

#   Ищем opaque-вид scheme:rest (mailto:, tel:, urn:): схема есть, но после ':' нет '//'.
    $lOpaqueMatch[^aURL.match[$self._urlRegexes.opaque]]
    $lKind[relative]
    $lScheme[]
    ^if($lOpaqueMatch){
      $lRest[$lOpaqueMatch.2]
      ^if(^lRest.startswith[//]){
        ^return[$void]
      }

      $lParts[^lRest.match[$self._urlRegexes.relative]]
      $lKind[opaque]
      $lScheme[^lOpaqueMatch.1.lower[]]
    }{
#     Не authority и не opaque — ищем path/query/fragment прямо в исходной строке.
      $lParts[^aURL.match[$self._urlRegexes.relative]]
    }

    ^if(!$lParts){
      ^return[$void]
    }

    $result.kind[$lKind]
    $result.scheme[$lScheme]
    $result.path[^if(def $lParts.1){$lParts.1}]
    $result.query[^if(def $lParts.2){$lParts.2}]
    $result.fragment[^if(def $lParts.3){$lParts.3}]
  }

  $result.params[^self._parseParams[$result.query]($lDecode)]

@_canonicalPort[aPortText] -> []
## Каноническое значение порта 1..65535 или пусто; ведущие нули снимаются,
## перед int длина ограничивается пятью цифрами, чтобы не было переполнения.
  $result[]

  ^if(!def $aPortText || $aPortText eq ""){
    ^return[]
  }

  $lStart(0)
  $lLength(^aPortText.length[])
  ^while($lStart < $lLength && ^aPortText.mid($lStart;1) eq "0"){
    ^lStart.inc[]
  }

  ^if($lStart >= $lLength){
    ^return[]
  }

  $lDigits[^aPortText.mid($lStart)]
  ^if(^lDigits.length[] > 5){
    ^return[]
  }

  $lPortValue(^lDigits.int(0))
  ^if($lPortValue >= 1 && $lPortValue <= 65535){
    $result[${lPortValue}]
  }

@_parseParams[aQuery;aDecode] -> [table]
## Разбирает query слева направо: параметры по '&' и ';', пустые куски пропускаются.
## В параметре '=' отделяет name от value; без '=' это флаг hasEquals=false.
  $result[^table::create{name^#09value^#09hasEquals}]

  ^if($aQuery eq ""){
    ^return[$result]
  }

  $lRest[$aQuery]

  ^while($lRest ne ""){
    $lAmp[^lRest.pos[&]]
    $lSemi[^lRest.pos[^;]]
    $lSep(-1)

    ^if($lAmp >= 0 && ($lSemi < 0 || $lAmp < $lSemi)){
      $lSep($lAmp)
    }{
      ^if($lSemi >= 0){
        $lSep($lSemi)
      }
    }

    ^if($lSep >= 0){
      $lPiece[^lRest.left($lSep)]
      $lRest[^lRest.mid($lSep + 1)]
    }{
      $lPiece[$lRest]
      $lRest[]
    }

    ^if($lPiece eq ""){
      ^continue[]
    }

    $lEq[^lPiece.pos[=]]
    $lHasEquals[false]
    $lName[$lPiece]
    $lValue[]
    ^if($lEq >= 0){
      $lName[^lPiece.left($lEq)]
      $lValue[^lPiece.mid($lEq + 1)]
      $lHasEquals[true]
    }

    ^if($aDecode){
      $lName[^string:unescape[uri;$lName]]
      $lValue[^string:unescape[uri;$lValue]]
    }

    ^result.append[$.name[$lName] $.value[$lValue] $.hasEquals[$lHasEquals]]
  }

@_isValidHost[aHostText] -> []
## Host authority: [IPv6] в скобках, IPv4 из 4 октетов или домен.
  $result[]

  ^if(^aHostText.startswith[^[]){
    ^return[^self._isValidIPv6[^aHostText.mid(1;^aHostText.length[] - 2)]]
  }

  $result[^self._isValidIPv4OrDomain[$aHostText]]

@_isValidIPv6[aIPv6] -> []
## IPv6-литерал без скобок: hex-группы до 4 цифр, не больше одного "::", с IPv4-хвостом (4 октета).
  $result(true)

  ^if(^aIPv6.length[] eq 0){
    ^return(false)
  }

  $lHasDouble(false)
  $lLeft[$aIPv6]
  $lRight[]
  $lDoublePos[^aIPv6.pos[::]]

  ^if($lDoublePos >= 0){
    $lHasDouble(true)
    $lLeft[^aIPv6.left($lDoublePos)]
    $lRight[^aIPv6.mid($lDoublePos + 2)]
    ^if(^lRight.pos[::] >= 0){
      ^return(false)
    }
    ^if($lLeft ne "" && (^lLeft.startswith[:] || ^lLeft.endswith[:])){
      ^return(false)
    }
    ^if($lRight ne "" && (^lRight.startswith[:] || ^lRight.endswith[:])){
      ^return(false)
    }
  }

  $lParts[^A[]]

  ^if($lLeft ne ""){
    ^lParts.append[$lLeft]
  }

  ^if($lHasDouble && $lRight ne ""){
    ^lParts.append[$lRight]
  }

  $lGroups[^A[]]
  ^lParts.foreach[;part]{
    $lPartLen(^part.length[])
    $lStart(0)
    ^while($lStart <= $lPartLen){
      $lNext[^part.pos[:]($lStart)]
      ^if($lNext < 0){
        $lNext($lPartLen)
      }

      ^lGroups.append[^part.mid($lStart;$lNext - $lStart)]
      ^if($lNext >= $lPartLen){
        ^break[]
      }

      $lStart($lNext + 1)
    }
  }

  $lHexMap[0123456789abcdefABCDEF]
  $lGroupCount(0)

  ^lGroups.foreach[gi;grp]{
    ^if($grp eq ""){
      ^return(false)
    }

    ^if(^grp.pos[.] >= 0){
      ^if($gi ne ^lGroups.count[] - 1){
        ^return(false)
      }
      ^if(!^self._isValidIPv4[$grp]){
        ^return(false)
      }

      $lGroupCount($lGroupCount + 2)
    }{
      $lGrpLen(^grp.length[])
      ^if($lGrpLen < 1 || $lGrpLen > 4){
        ^return(false)
      }

      $lScan(0)
      ^while($lScan < $lGrpLen){
        ^if(^lHexMap.pos[^grp.mid($lScan;1)] < 0){
          ^return(false)
        }

        ^lScan.inc[]
      }

      $lGroupCount($lGroupCount + 1)
    }
  }

  ^if($lHasDouble){
    ^return($lGroupCount <= 7)
  }

  $result($lGroupCount == 8)

@_isValidIPv4OrDomain[aHost] -> []
## Домен валиден всегда; строка только из цифр и точек — только как IPv4 из 4 октетов 0..255.
  $lDigitMap[0123456789]
  $lIndex(0)

  ^while($lIndex < ^aHost.length[]){
    $lChar[^aHost.mid($lIndex;1)]
    ^if(^lDigitMap.pos[$lChar] < 0 && $lChar ne "."){
      ^return(true)
    }

    ^lIndex.inc[]
  }

  $result[^self._isValidIPv4[$aHost]]

@_isValidIPv4[aHost] -> []
## Ровно 4 октета 0..255 через точку; пустые октеты и ведущие нули запрещены.
  $lDigitMap[0123456789]
  $lOctets(0)
  $lStart(0)
  $lLength(^aHost.length[])

  ^while($lStart <= $lLength){
    $lDot[^aHost.pos[.]($lStart)]
    ^if($lDot < 0){
      $lDot($lLength)
    }

    $lOct[^aHost.mid($lStart;$lDot - $lStart)]
    ^if($lOct eq "" || ^lOct.length[] > 3 || (^lOct.length[] > 1 && ^lOct.startswith[0])){
      ^return(false)
    }

    $lScan(0)
    ^while($lScan < ^lOct.length[]){
      ^if(^lDigitMap.pos[^lOct.mid($lScan;1)] < 0){
        ^return(false)
      }

      ^lScan.inc[]
    }

    $lValue(^lOct.int(-1))
    ^if($lValue < 0 || $lValue > 255){
      ^return(false)
    }

    ^lOctets.inc[]
    ^if($lDot >= $lLength){
      ^break[]
    }

    $lStart($lDot + 1)
  }

  $result($lOctets == 4)
