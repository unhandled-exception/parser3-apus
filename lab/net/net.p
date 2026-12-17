@CLASS
apusNet

## Экспериментальный разбор URL на regexp: scheme, userinfo, host, port, path/query/fragment и params.

@OPTIONS
locals
static

@auto[]
  $self.__urlRegexes[^hash::create[]]

@parseURL[aURL;aOptions] -> [hash]
## Разбирает URL и возвращает хеш компонентов; пустой/невалидный вход — [].
## aURL — разбираемый URL.
## aOptions.decode(false) — декодировать %XX и + в params.name/params.value.
## Regexp компилируются лениво при первом обращении и кешируются в $self.__urlRegexes.
## Возвращает хеш: scheme, user, password, host, port, path, query, fragment, url, params, kind.
  $result[]

  ^if(!($aURL is string) || $aURL eq ""){
    ^return[]
  }

  $aOptions[^hash::create[$aOptions]]
  $lDecode(^aOptions.decode.bool(false))

# ленивая инициализация regexp: компилируем только отсутствующий ключ
  ^if(!^self.__urlRegexes.contains[authority]){
    $self.__urlRegexes.authority[^regex::create[^^(?:([A-Za-z][A-Za-z0-9+.-]*):)?//(?:([^^/?#@\s\\]*)@)?(\[[0-9A-Fa-f:.]+\]|[^^/?#@\s\\:]+)(?::([0-9]{1,5}))?(/[^^?#\s\x00-\x1f\x7f]*)?(?:\?([^^#\s\x00-\x1f\x7f]*))?(?:\#([^^\s\x00-\x1f\x7f]*))?^$][xi]]
  }
  ^if(!^self.__urlRegexes.contains[relative]){
    $self.__urlRegexes.relative[^regex::create[^^([^^?#\s\x00-\x1f\x7f]*)(?:\?([^^#\s\x00-\x1f\x7f]*))?(?:\#([^^\s\x00-\x1f\x7f]*))?^$][x]]
  }
  ^if(!^self.__urlRegexes.contains[opaque]){
    $self.__urlRegexes.opaque[^regex::create[^^([A-Za-z][A-Za-z0-9+.-]*):(.*)^$][s]]
  }

  $lAuthorityRe[$self.__urlRegexes.authority]
  $lRelativeRe[$self.__urlRegexes.relative]
  $lOpaqueRe[$self.__urlRegexes.opaque]

  $lWorkURL[$aURL]
  $lKind[]
  $lScheme[]
  $lUser[]
  $lPassword[]
  $lHost[]
  $lPort[]
  $lPath[]
  $lQuery[]
  $lFragment[]

  $lMatched[^lWorkURL.match[$lAuthorityRe]]

# schemeless host:port — эвристика, если после : идут цифры
  ^if(!$lMatched){
    $lColon[^aURL.pos[:]]
    ^if($lColon > 0){
      $lAfter[^aURL.mid($lColon + 1)]
      $lDigits[]
      $lRest[]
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
        $lRest[^lAfter.mid($lIndex)]
        ^break[]
      }

      ^if($lDigits ne ""){
        $lCandidate[//$aURL]
        $lCandidateMatch[^lCandidate.match[$lAuthorityRe]]
        ^if($lCandidateMatch){
          $lMatched[$lCandidateMatch]
          $lWorkURL[$lCandidate]
        }
      }
    }
  }

  ^if($lMatched){
    $lKind[authority]

    ^if(def $lMatched.1){
      $lScheme[^lMatched.1.lower[]]
    }

    ^if(def $lMatched.2 && $lMatched.2 ne ""){
      $lColonPos[^lMatched.2.pos[:]]
      ^if($lColonPos >= 0){
        $lUser[^lMatched.2.left($lColonPos)]
        $lPassword[^lMatched.2.mid($lColonPos + 1)]
      }{
        $lUser[$lMatched.2]
        $lPassword[]
      }
    }

    $lHost[$lMatched.3]

    ^if(def $lMatched.4 && $lMatched.4 ne ""){
      $lPortValue(^lMatched.4.int(0))
      ^if($lPortValue >= 1 && $lPortValue <= 65535){
        $lPort[$lPortValue]
      }
    }

    ^if(def $lMatched.5){
      $lPath[$lMatched.5]
    }
    ^if(def $lMatched.6){
      $lQuery[$lMatched.6]
    }
    ^if(def $lMatched.7){
      $lFragment[$lMatched.7]
    }
  }{
    ^if(^aURL.left(2) eq "//"){
      ^return[]
    }

    $lOpaqueMatch[^aURL.match[$lOpaqueRe]]
    ^if($lOpaqueMatch){
      $lRest[$lOpaqueMatch.2]
      ^if(^lRest.left(2) eq "//"){
        ^return[]
      }

      $lParts[^lRest.match[$lRelativeRe]]
      ^if(!$lParts){
        ^return[]
      }

      $lKind[opaque]
      $lScheme[^lOpaqueMatch.1.lower[]]
      $lPath[^if(def $lParts.1){$lParts.1}]
      $lQuery[^if(def $lParts.2){$lParts.2}]
      $lFragment[^if(def $lParts.3){$lParts.3}]
    }{
      $lRelativeMatch[^aURL.match[$lRelativeRe]]
      ^if(!$lRelativeMatch){
        ^return[]
      }

      $lKind[relative]
      $lPath[^if(def $lRelativeMatch.1){$lRelativeMatch.1}]
      $lQuery[^if(def $lRelativeMatch.2){$lRelativeMatch.2}]
      $lFragment[^if(def $lRelativeMatch.3){$lRelativeMatch.3}]
    }
  }

  $lParams[^table::create{name^#09value^#09hasEquals}]
  ^if($lQuery ne ""){
    $lRest[$lQuery]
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
        ^lParams.append{$lName^#09$lValue^#09true}
      }{
        ^lParams.append{$lName^#09$lValue^#09false}
      }
    }
  }

  $result[
    $.scheme[$lScheme]
    $.user[$lUser]
    $.password[$lPassword]
    $.host[$lHost]
    $.port[$lPort]
    $.path[$lPath]
    $.query[$lQuery]
    $.fragment[$lFragment]
    $.url[$aURL]
    $.params[$lParams]
    $.kind[$lKind]
  ]
