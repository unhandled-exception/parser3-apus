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
# Fail-closed контракт: пустой или нестроковый вход — это не ошибка вызывающего,
# а пустой результат; decode фиксируем заранее, потому что он влияет только на params.
  $result[]

  ^if(!($aURL is string) || $aURL eq ""){
    ^return[$void]
  }

  $aOptions[^hash::create[$aOptions]]
  $lDecode(^aOptions.decode.bool(false))

# authority, relative и opaque имеют разные наборы компонентов, поэтому разбираются
# тремя отдельными шаблонами; кеш не даёт компилировать их на каждом вызове.
  ^if(!^self._urlRegexes.contains[authority]){
    $self._urlRegexes.authority[^regex::create[^^(?:([A-Za-z][A-Za-z0-9+.-]*):)?//(?:([^^/?#@\s\\\x00-\x1f\x7f]*)@)?(\[[0-9A-Fa-f:.]*:[0-9A-Fa-f:.]*\]|[^^/?#@\s\\:\[\]\x00-\x1f\x7f]+)(?::([0-9]{1,5}))?(/[^^?#\s\x00-\x1f\x7f]*)?(?:\?([^^#\s\x00-\x1f\x7f]*))?(?:\#([^^\s\x00-\x1f\x7f]*))?^$][xi]]
  }
  ^if(!^self._urlRegexes.contains[relative]){
    $self._urlRegexes.relative[^regex::create[^^([^^?#\s\x00-\x1f\x7f]*)(?:\?([^^#\s\x00-\x1f\x7f]*))?(?:\#([^^\s\x00-\x1f\x7f]*))?^$][x]]
  }
  ^if(!^self._urlRegexes.contains[opaque]){
    $self._urlRegexes.opaque[^regex::create[^^([A-Za-z][A-Za-z0-9+.-]*):(.*)^$][s]]
  }

# Все поля задаём сразу, чтобы отсутствующие компоненты были пустыми строками, а не
# void: вызывающий код всегда получает ответ одной формы.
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

# Вид URL определяет, какие компоненты вообще существуют: host и port есть только
# у authority, а opaque и relative раскладываются по остатку строки.
  $lMatched[^lWorkURL.match[$self._urlRegexes.authority]]

#   В example.com:8080/path двоеточие похоже и на схему, и на порт: цифры после
#   ':' трактуем как host:port, иначе — как opaque-схему scheme:rest.
  ^if(!$lMatched){
    $lColon[^aURL.pos[:]]
    ^if($lColon > 0){
      $lAfter[^aURL.mid($lColon + 1)]
      $lDigits[]
      $lDigitMap[0123456789]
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
#   Authority разбираем от userinfo до fragment одним шаблоном; подозрительные
#   символы (пробелы, control chars, лишние '@', backslash) — невалидный URL,
#   чтобы host нельзя было подменить через userinfo или query.
    $result.kind[authority]

    ^if(def $lMatched.1){
      $result.scheme[^lMatched.1.lower[]]
    }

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

    $result.host[$lMatched.3]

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
#   У opaque схема отделяется от остатка, у relative схемы нет; path/query/fragment
#   в обоих случаях режутся одинаково. Не подошло ни под один вид — невалидный URL.
    ^if(^aURL.left(2) eq "//"){
      ^return[$void]
    }

    $lOpaqueMatch[^aURL.match[$self._urlRegexes.opaque]]
    ^if($lOpaqueMatch){
      $lRest[$lOpaqueMatch.2]
      ^if(^lRest.left(2) eq "//"){
        ^return[$void]
      }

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

# Query разбираем отдельно от основного шаблона: важны порядок, дубликаты имён и
# различие flag/flag=. decode(true) применяется только к name/value, query остаётся
# сырым, чтобы его можно было проверить отдельно.
  $result.params[^table::create{name^#09value^#09hasEquals}]
  ^if($result.query ne ""){
    $lRest[$result.query]
    ^while($lRest ne ""){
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

      ^if($lHasEquals){
        ^result.params.append{$lName^#09$lValue^#09true}
      }{
        ^result.params.append{$lName^#09$lValue^#09false}
      }
    }
  }
