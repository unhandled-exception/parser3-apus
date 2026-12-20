@CLASS
apusNet

## Экспериментальный разбор URL на regexp: scheme, userinfo, host, port, path/query/fragment и params.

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
  $lHexMap[0123456789abcdefABCDEF]

  ^if(!^self._urlRegexes.contains[authority]){
    $self._urlRegexes.authority[^regex::create[^^(?:([A-Za-z][A-Za-z0-9+.-]*):)?//(?:([^^/?#@\s\\\x00-\x1f\x7f]*)@)?(\[[0-9A-Fa-f:.]*:[0-9A-Fa-f:.]*\]|[^^/?#@\s\\:\[\]\x00-\x1f\x7f]+)(?::([0-9]{1,5}))?(/[^^?#\s\x00-\x1f\x7f]*)?(?:\?([^^#\s\x00-\x1f\x7f]*))?(?:\#([^^\s\x00-\x1f\x7f]*))?^$][xi]]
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
    $lHostValid(true)

    ^if(^lHostText.left(1) eq "["){
      $lHostLength(^lHostText.length[])
      $lIPv6[^lHostText.mid(1;$lHostLength - 2)]
      $lIPv6Length(^lIPv6.length[])
      ^if($lIPv6Length eq 0){
        $lHostValid(false)
      }
      ^if($lHostValid){
        $lDoublePos[^lIPv6.pos[::]]
        $lHasDouble(false)
        $lLeft[$lIPv6]
        $lRight[]
        ^if($lDoublePos >= 0){
          $lHasDouble(true)
          $lLeft[^lIPv6.left($lDoublePos)]
          $lRight[^lIPv6.mid($lDoublePos + 2)]
          ^if(^lRight.pos[::] >= 0){
            $lHostValid(false)
          }
          ^if($lLeft ne "" && (^lLeft.left(1) eq ":" || ^lLeft.right(1) eq ":")){
            $lHostValid(false)
          }
          ^if($lRight ne "" && (^lRight.left(1) eq ":" || ^lRight.right(1) eq ":")){
            $lHostValid(false)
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

        $lGroupCount(0)
        ^if($lHostValid){
          ^lGroups.foreach[gi;grp]{
            ^if(!$lHostValid){
              ^break[]
            }
            ^if($grp eq ""){
              $lHostValid(false)
              ^break[]
            }
            ^if(^grp.pos[.] >= 0){
              ^if($gi ne ^lGroups.count[] - 1){
                $lHostValid(false)
                ^break[]
              }
              $lOctets(0)
              $lGrpStart(0)
              $lGrpLen(^grp.length[])
              ^while($lGrpStart <= $lGrpLen){
                $lGrpDot[^grp.pos[.]($lGrpStart)]
                ^if($lGrpDot < 0){
                  $lGrpDot($lGrpLen)
                }
                $lGrpOct[^grp.mid($lGrpStart;$lGrpDot - $lGrpStart)]
                ^if($lGrpOct eq "" || ^lGrpOct.length[] > 3 || (^lGrpOct.length[] > 1 && ^lGrpOct.left(1) eq "0")){
                  $lHostValid(false)
                  ^break[]
                }
                $lOctCheck(true)
                $lScanOct(0)
                ^while($lScanOct < ^lGrpOct.length[]){
                  ^if(^lDigitMap.pos[^lGrpOct.mid($lScanOct;1)] < 0){
                    $lOctCheck(false)
                    ^break[]
                  }
                  ^lScanOct.inc[]
                }
                $lOctVal(^lGrpOct.int(-1))
                ^if(!$lOctCheck || $lOctVal < 0 || $lOctVal > 255){
                  $lHostValid(false)
                  ^break[]
                }
                ^lOctets.inc[]
                ^if($lGrpDot >= $lGrpLen){
                  ^break[]
                }
                $lGrpStart($lGrpDot + 1)
              }
              ^if($lOctets != 4){
                $lHostValid(false)
              }
              $lGroupCount($lGroupCount + 2)
            }{
              $lGrpLen(^grp.length[])
              ^if($lGrpLen < 1 || $lGrpLen > 4){
                $lHostValid(false)
                ^break[]
              }
              $lScanGrp(0)
              ^while($lScanGrp < $lGrpLen){
                ^if(^lHexMap.pos[^grp.mid($lScanGrp;1)] < 0){
                  $lHostValid(false)
                  ^break[]
                }
                ^lScanGrp.inc[]
              }
              ^if(!$lHostValid){
                ^break[]
              }
              $lGroupCount($lGroupCount + 1)
            }
          }
        }
        ^if($lHostValid){
          ^if($lHasDouble){
            ^if($lGroupCount > 7){
              $lHostValid(false)
            }
          }{
            ^if($lGroupCount != 8){
              $lHostValid(false)
            }
          }
        }
      }
    }{
      $lDigitsDots(true)
      $lScanHost(0)
      ^while($lScanHost < ^lHostText.length[]){
        $lHostChar[^lHostText.mid($lScanHost;1)]
        ^if(^lDigitMap.pos[$lHostChar] < 0 && $lHostChar ne "."){
          $lDigitsDots(false)
          ^break[]
        }
        ^lScanHost.inc[]
      }
      ^if($lDigitsDots){
        $lOctets(0)
        $lHostStart(0)
        $lHostLen2(^lHostText.length[])
        ^while($lHostStart <= $lHostLen2){
          $lHostDot[^lHostText.pos[.]($lHostStart)]
          ^if($lHostDot < 0){
            $lHostDot($lHostLen2)
          }
          $lHostOct[^lHostText.mid($lHostStart;$lHostDot - $lHostStart)]
          ^if($lHostOct eq "" || ^lHostOct.length[] > 3 || (^lHostOct.length[] > 1 && ^lHostOct.left(1) eq "0")){
            $lHostValid(false)
            ^break[]
          }
          $lOctCheck(true)
          $lScanOct(0)
          ^while($lScanOct < ^lHostOct.length[]){
            ^if(^lDigitMap.pos[^lHostOct.mid($lScanOct;1)] < 0){
              $lOctCheck(false)
              ^break[]
            }
            ^lScanOct.inc[]
          }
          $lOctVal(^lHostOct.int(-1))
          ^if(!$lOctCheck || $lOctVal < 0 || $lOctVal > 255){
            $lHostValid(false)
            ^break[]
          }
          ^lOctets.inc[]
          ^if($lHostDot >= $lHostLen2){
            ^break[]
          }
          $lHostStart($lHostDot + 1)
        }
        ^if($lOctets != 4){
          $lHostValid(false)
        }
      }
    }

    ^if(!$lHostValid){
      ^return[$void]
    }
    $result.host[$lHostText]

#   Порт берём только из диапазона 1..65535; невалидный порт оставляем пустым.

    ^if(def $lMatched.4 && $lMatched.4 ne ""){
      $lPortValue(^lMatched.4.int(0))
      ^if($lPortValue >= 1 && $lPortValue <= 65535){
        $result.port[${lPortValue}]
      }
    }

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
#   Authority не найден. '//...' без хоста или с невалидным authority — ошибка разбора.

    ^if(^aURL.left(2) eq "//"){
      ^return[$void]
    }

#   Ищем opaque-вид scheme:rest (mailto:, tel:, urn:): схема есть, но после ':' нет '//'.
    $lOpaqueMatch[^aURL.match[$self._urlRegexes.opaque]]

    ^if($lOpaqueMatch){
      $lRest[$lOpaqueMatch.2]
      ^if(^lRest.left(2) eq "//"){
        ^return[$void]
      }

#     В остатке opaque ищем границы path/query/fragment.
      $lParts[^lRest.match[$self._urlRegexes.relative]]
      ^if(!$lParts){
        ^return[$void]
      }

      $result.kind[opaque]
      $result.scheme[^lOpaqueMatch.1.lower[]]
      $result.path[^if(def $lParts.1){$lParts.1}]
      $result.query[^if(def $lParts.2){$lParts.2}]
      $result.fragment[^if(def $lParts.3){$lParts.3}]
    }{
#     Не authority и не opaque — ищем path/query/fragment прямо в исходной строке.
      $lRelativeMatch[^aURL.match[$self._urlRegexes.relative]]
      ^if(!$lRelativeMatch){
        ^return[$void]
      }

      $result.kind[relative]
      $result.path[^if(def $lRelativeMatch.1){$lRelativeMatch.1}]
      $result.query[^if(def $lRelativeMatch.2){$lRelativeMatch.2}]
      $result.fragment[^if(def $lRelativeMatch.3){$lRelativeMatch.3}]
    }
  }

# Разбираем query слева направо: делим на параметры по '&' и ';', пустые куски пропускаем.
# В каждом параметре ищем '=': до него name, после value; без '=' это флаг hasEquals=false.
  $result.params[^table::create{name^#09value^#09hasEquals}]
  ^if($result.query ne ""){
    $lRest[$result.query]

    ^while($lRest ne ""){
#     Ищем ближайший разделитель параметров: всё до него — очередной кусок query.
      $lSepAmp[^lRest.pos[&]]
      $lSepSemi[^lRest.pos[^;]]
      $lSep(-1)
      ^if($lSepAmp >= 0 && ($lSepSemi < 0 || $lSepAmp < $lSepSemi)){
        $lSep($lSepAmp)
      }{
        ^if($lSepSemi >= 0){
          $lSep($lSepSemi)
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

#     Наличие '=' отличает параметр со значением от флага.
      $lEq[^lPiece.pos[=]]
      ^if($lEq >= 0){
        $lName[^lPiece.left($lEq)]
        $lValue[^lPiece.mid($lEq + 1)]
        $lHasEquals(true)
      }{
        $lName[$lPiece]
        $lValue[]
        $lHasEquals(false)
      }

      ^if($lDecode){
        $lName[^string:unescape[uri;$lName]]
        $lValue[^string:unescape[uri;$lValue]]
      }

#     Сохраняем имя, значение и признак наличия '=' в порядке появления.
      ^if($lHasEquals){
        ^result.params.append[$.name[$lName] $.value[$lValue] $.hasEquals[true]]
      }{
        ^result.params.append[$.name[$lName] $.value[$lValue] $.hasEquals[false]]
      }
    }
  }
