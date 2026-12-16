# lab/argparse: экспериментальный порт публичного интерфейса Python argparse на Parser3.
# Эталон поведения и текстов — Python 3.15.3. См. lab/argparse/README.md.
#
# Устройство класса apusArgparse:
# - _actions: упорядоченный хеш номер -> хеш действия.
# - _optionActions: хеш option-string -> номер действия (для точного поиска опций).
# - _actionCount: следующий номер действия.
# - _width: ширина форматирования help (78 = 80 - 2, как у Python в не-терминале).
#
# Поля хеша действия:
#   optionStrings — массив строк-опций (пустой у позиционного аргумента);
#   dest — имя поля в Namespace; action — токен действия (store, storeConst,
#   storeTrue, storeFalse, append, appendConst, count, help, version);
#   nargs — "default" (ровно один), "0", число, "?", "*", "+", "remainder";
#   const/default/defaultSuppress/type/choices/required/help/metavar/version/isPositional.
#
# Алгоритм разбора (порт CPython _parse_known_args):
# 1. Строится шаблон aPattern — по символу на входной аргумент:
#    "A" — значение/позиционный, "O" — опция (известная или неизвестная),
#    "-" — разделитель "--" (дальше все аргументы получают "A").
# 2. Позиционные аргументы матчатся с backtracking (как конкатенация regex
#    nargs-шаблонов в Python), опции разбираются с учётом '=', коротких
#    кластеров и сокращений (allowAbbrev).
# 3. Действия применяются к Namespace-хешу; ошибки бросают apusArgparse.exit.

@CLASS
apusArgparse

@OPTIONS
locals

@create[aOptions]
## Создаёт парсер: prog, usage, description, epilog, addHelp, allowAbbrev.
  $self._actions[^hash::create[]]
  $self._optionActions[^hash::create[]]
  $self._actionCount(0)
  $self._width(78)

  $self.prog[]

  ^if($aOptions is hash && ^aOptions.contains[prog]){
    $self.prog[$aOptions.prog]
  }{
    ^if(def $request:argv.0){
      $lDefaultProg[^file:basename[$request:argv.0]]
      $self.prog[$lDefaultProg]
    }
  }

  $self.usage[^if($aOptions is hash && ^aOptions.contains[usage]){$aOptions.usage}{$void}]
  $self.description[^if($aOptions is hash && ^aOptions.contains[description]){$aOptions.description}{$void}]
  $self.epilog[^if($aOptions is hash && ^aOptions.contains[epilog]){$aOptions.epilog}{$void}]
  $self._addHelp[^if($aOptions is hash && ^aOptions.contains[addHelp])($aOptions.addHelp)(true)]
  $self._allowAbbrev[^if($aOptions is hash && ^aOptions.contains[allowAbbrev])($aOptions.allowAbbrev)(true)]

  $self._digitsRegex[^regex::create[^^[0-9]+^$][n]]
  $self._intRegex[^regex::create[^^[+-]?[0-9]+(?:_[0-9]+)*^$][n]]
  $self._doubleRegex[^regex::create[^^[+-]?(?:(?:[0-9](?:_?[0-9])*)(?:\.(?:[0-9](?:_?[0-9])*)?)?|\.(?:[0-9](?:_?[0-9])*))(?:[eE][+-]?(?:[0-9](?:_?[0-9])*))?^$][n]]

  ^if($self._addHelp){
    ^self.addArgument[-h;--help;$.action[help]]
  }

@addArgument[*aArgs]
## Добавляет аргумент: имена/флаги, затем один или несколько хешей опций.
  $lArgCount(^aArgs.count[])

  ^if($lArgCount == 0){
    $result[]
    ^return[]
  }

# все завершающие хеши-аргументы считаются опциями (их поля объединяются)
  $lOptions[^hash::create[]]
  $lNameEnd($lArgCount - 1)

  ^while($lNameEnd >= 0){
    $lTrailingArg[$aArgs.[$lNameEnd]]

    ^if($lTrailingArg is hash){
      ^lOptions.add[$lTrailingArg]
      $lNameEnd($lNameEnd - 1)
    }{
      ^break[]
    }
  }

  $lNamesCount($lNameEnd + 1)

  $lNames[^array::create[]]

  ^for[i](0;$lNamesCount - 1){
    ^lNames.append[$aArgs.[$i]]
  }

  ^if(^lNames.count[] == 0){
    $result[]
    ^return[]
  }

  $lFirstName[$lNames.0]
  $lIsPositional(false)

  ^if(^lFirstName.left(1) ne "-"){
    $lIsPositional(true)
  }

  $lActionName[store]

  ^if(^lOptions.contains[action]){
    $lActionName[$lOptions.action]
  }

# dest: имя позиционного аргумента или первый длинный option-string (--x > -x)
  $lDest[$void]
  $lOptionStrings[^array::create[]]

  ^if($lIsPositional){
    $lDest[^if(^lOptions.contains[dest]){$lOptions.dest}{$lNames.0}]
  }{
    $lOptionStrings[^array::copy[$lNames]]

    ^if(^lOptions.contains[dest]){
      $lDest[$lOptions.dest]
    }{
      $lPriority(0)
      ^lOptionStrings.foreach[;lOption]{
        $lOptionLength(^lOption.length[])

        ^if($lOptionLength <= 2){
          ^if($lPriority < 1){
            $lDest[^self._stripPrefix[$lOption]]
            $lPriority(1)
          }
        }{
          $lSecondChar[^lOption.mid(1;1)]

          ^if($lSecondChar ne "-"){
            ^if($lPriority < 2){
              $lDest[^self._stripPrefix[$lOption]]
              $lPriority(2)
            }
          }{
            $lDest[^self._stripPrefix[$lOption]]
            $lPriority(3)
          }
        }

        ^if($lPriority >= 3){
          ^break[]
        }
      }

      $lDest[^lDest.replace[-;_]]
    }
  }

# nargs нормализуем к строке: default, 0, число, ?, *, +, remainder
  $lNargs[default]

  ^if(^lOptions.contains[nargs]){
    $lRawNargs[$lOptions.nargs]

    ^if($lRawNargs is string){
      $lNargs[$lRawNargs]

      ^if($lNargs eq "..."){
        $lNargs[remainder]
      }
    }{
      $lNargs[${lRawNargs}]
    }
  }

  $lConst[$void]
  $lDefault[$void]
  $lDefaultSuppress(false)
  $lRequired(false)
  $lHelp[$void]
  $lMetavar[$void]
  $lChoices[$void]
  $lType[str]
  $lVersion[$void]

  ^if(^lOptions.contains[type]){
    $lType[$lOptions.type]
  }

  ^if(^lOptions.contains[metavar]){
    $lMetavar[$lOptions.metavar]
  }

  ^if(^lOptions.contains[choices]){
    $lChoices[^self._normalizeCollection[$lOptions.choices]]
  }

  ^if(^lOptions.contains[help]){
    $lHelp[$lOptions.help]
  }

# предустановки действий: nargs, const, default, подавление default
  ^switch[$lActionName]{
    ^case[store]{
      ^if(^lOptions.contains[const]){$lConst[$lOptions.const]}
    }

    ^case[storeConst]{
      $lNargs[0]

      ^if(^lOptions.contains[const]){$lConst[$lOptions.const]}
    }

    ^case[storeTrue]{
      $lNargs[0]
      $lConst(true)
      $lDefault(false)
    }

    ^case[storeFalse]{
      $lNargs[0]
      $lConst(false)
      $lDefault(true)
    }

    ^case[append]{
      ^if(^lOptions.contains[const]){$lConst[$lOptions.const]}
    }

    ^case[appendConst]{
      $lNargs[0]

      ^if(^lOptions.contains[const]){$lConst[$lOptions.const]}
    }

    ^case[count]{
      $lNargs[0]
    }

    ^case[help]{
      $lNargs[0]
      $lDefaultSuppress(true)

      ^if($lHelp is void){$lHelp[show this help message and exit]}
    }

    ^case[version]{
      $lNargs[0]
      $lDefaultSuppress(true)

      ^if($lHelp is void){$lHelp[show program's version number and exit]}

      ^if(^lOptions.contains[version]){
        $lVersion[$lOptions.version]
      }
    }

    ^case[DEFAULT]{
      ^self.error[unknown action: ${lActionName}]
    }
  }

  ^if(^lOptions.contains[default]){
    $lDefault[$lOptions.default]
  }

# позиционные обязательны, кроме nargs ? и *; required из опций главнее
  ^if($lIsPositional){
    $lRequired(true)

    ^if($lNargs eq "*" || $lNargs eq "?"){
      $lRequired(false)
    }
  }

  ^if(^lOptions.contains[required]){
    $lRequired[^self._parseBoolOption[$lOptions.required](false)]
  }

  $lAction[
    $.optionStrings[$lOptionStrings]
    $.dest[$lDest]
    $.action[$lActionName]
    $.nargs[$lNargs]
    $.const[$lConst]
    $.default[$lDefault]
    $.defaultSuppress[$lDefaultSuppress]
    $.type[$lType]
    $.choices[$lChoices]
    $.required[$lRequired]
    $.help[$lHelp]
    $.metavar[$lMetavar]
    $.version[$lVersion]
    $.isPositional[$lIsPositional]
  ]

  $lActionIndex($self._actionCount)
  $self._actions.[$lActionIndex][$lAction]
  ^self._actionCount.inc[]

  ^if(!$lIsPositional){
    ^lOptionStrings.foreach[;lOption]{
      $self._optionActions.[$lOption][$lActionIndex]
    }
  }

  $result[]

@parseArgs[aArgs;aNamespace]
## Разбирает аргументы и возвращает Namespace (хеш); лишние аргументы — ошибка.
  $lNamespace[^if($aNamespace is hash){$aNamespace}{^hash::create[]}]
  $lParsed[^self.parseKnownArgs[$aArgs;$lNamespace]]
  $lExtras[$lParsed.1]

  ^if(^lExtras.count[] > 0){
    $lJoined[^self._joinStrings[$lExtras][ ]]
    ^self.error[unrecognized arguments: ${lJoined}]
  }

  $result[$lParsed.0]

@parseKnownArgs[aArgs;aNamespace]
## Разбирает известные аргументы; возвращает [namespace; extras].
  $lNamespace[^if($aNamespace is hash){$aNamespace}{^hash::create[]}]

# шаг 0: defaults всех действий, у которых нет defaultSuppress
  ^self._setDefaults[$lNamespace]

  $lArgs[^self._normalizeArgs[$aArgs]]
  $lArgCount(^lArgs.count[])

# шаг 1: классифицируем аргументы и строим шаблон A/O/-
  $lOptionTuples[^hash::create[]]
  $lPattern[]
  $lMaxOption(-1)
  $lAfterDashes(false)
  $lIndex(0)

  ^while($lIndex < $lArgCount){
    $lArg[$lArgs.[$lIndex]]

    ^if($lAfterDashes){
      $lPattern[${lPattern}A]
    }{
      ^if($lArg eq "--"){
        $lPattern[${lPattern}-]
        $lAfterDashes(true)
      }{
        $lParsed[^self._parseOptional[$lArg]]

        ^if($lParsed.isOption){
          $lOptionTuples.[$lIndex][$lParsed.tuples]
          $lPattern[${lPattern}O]
          $lMaxOption($lIndex)
        }{
          $lPattern[${lPattern}A]
        }
      }
    }

    $lIndex($lIndex + 1)
  }

  $lPositionals[^array::create[]]
  $lActionIndex(0)

  ^while($lActionIndex < $self._actionCount){
    $lAction[$self._actions.[$lActionIndex]]

    ^if(^lAction.optionStrings.count[] == 0){
      ^lPositionals.append[$lActionIndex]
    }

    $lActionIndex($lActionIndex + 1)
  }

# шаг 2: идём по шаблону, чередуя позиционные и опции как CPython
  $lExtras[^array::create[]]
  $lSeen[^hash::create[]]
  $lStart(0)

  ^while($lStart <= $lMaxOption){
    $lNext($lStart)

    ^while($lNext <= $lMaxOption && !^lOptionTuples.contains[$lNext]){
      $lNext($lNext + 1)
    }

    ^if($lStart != $lNext){
      $lOldStart($lStart)
      $lStart[^self._consumePositionals[$lStart;$lArgs;$lPattern;$lPositionals;$lNamespace;$lSeen]]

      ^if($lStart > $lOldStart){
        ^continue[]
      }
    }

    ^if(!^lOptionTuples.contains[$lStart]){
      ^while($lStart < $lNext && $lStart < $lArgCount){
        ^lExtras.append[$lArgs.[$lStart]]
        $lStart($lStart + 1)
      }
    }

    $lStart[^self._consumeOptional[$lStart;$lArgs;$lPattern;$lOptionTuples;$lNamespace;$lSeen;$lExtras]]
  }

  $lStop[^self._consumePositionals[$lStart;$lArgs;$lPattern;$lPositionals;$lNamespace;$lSeen]]

  ^while($lStop < $lArgCount){
    ^lExtras.append[$lArgs.[$lStop]]
    $lStop($lStop + 1)
  }

# шаг 3: проверяем обязательные действия
  $lRequiredNames[^array::create[]]
  $lActionIndex(0)

  ^while($lActionIndex < $self._actionCount){
    ^if(!^lSeen.contains[$lActionIndex]){
      $lAction[$self._actions.[$lActionIndex]]

      ^if($lAction.required){
        ^lRequiredNames.append[^self._actionName[$lAction]]
      }
    }

    $lActionIndex($lActionIndex + 1)
  }

  ^if(^lRequiredNames.count[] > 0){
    $lRequiredList[^self._joinStrings[$lRequiredNames][, ]]
    ^self.error[the following arguments are required: ${lRequiredList}]
  }

# шаг 4: строковые default невстреченных действий приводим к их type
  $lActionIndex(0)

  ^while($lActionIndex < $self._actionCount){
    ^if(!^lSeen.contains[$lActionIndex]){
      $lAction[$self._actions.[$lActionIndex]]
      $lDefault[$lAction.default]

      ^if(!($lDefault is void)){
        ^if($lDefault is string && ^lNamespace.contains[$lAction.dest]){
          $lNamespaceValue[$lNamespace.[$lAction.dest]]

          ^if($lNamespaceValue eq $lDefault){
            $lConverted[^self._getValue[$lAction;$lDefault]]
            $lNamespace.[$lAction.dest][$lConverted]
          }
        }
      }
    }

    $lActionIndex($lActionIndex + 1)
  }

  $lResultArray[^array::create[$lNamespace;$lExtras]]
  $result[$lResultArray]

@formatUsage[]
## Возвращает строку usage в формате Python argparse.
  $lUsageLine[usage: ]

  ^if(!($self.usage is void)){
    $lUsageText[$self.usage]
    $lUsageText[^lUsageText.replace[%(prog)s;$self.prog]]
    $lUsageLine[${lUsageLine}${lUsageText}]
    $result[${lUsageLine}^#0A]
    ^return[]
  }

  $lUsageLine[${lUsageLine}$self.prog]
  $lParts[^array::create[]]
  $lActionIndex(0)

  ^while($lActionIndex < $self._actionCount){
    $lAction[$self._actions.[$lActionIndex]]

    ^if(!$lAction.isPositional){
      $lOption[$lAction.optionStrings.0]
      $lPart[$lOption]

      ^if($lAction.nargs ne "0"){
        $lArgString[^self._formatArgs[$lAction;^lAction.dest.upper[]]]
        $lPart[${lOption} ${lArgString}]
      }

      ^if(!$lAction.required){
        $lPart[[${lPart}]]
      }

      ^lParts.append[$lPart]
    }

    $lActionIndex($lActionIndex + 1)
  }

  $lActionIndex(0)

  ^while($lActionIndex < $self._actionCount){
    $lAction[$self._actions.[$lActionIndex]]

    ^if($lAction.isPositional){
      $lArgString[^self._formatArgs[$lAction;$lAction.dest]]
      ^lParts.append[$lArgString]
    }

    $lActionIndex($lActionIndex + 1)
  }

  ^lParts.foreach[;lPart]{
    $lUsageLine[${lUsageLine} ${lPart}]
  }

  $result[${lUsageLine}^#0A]

@formatHelp[]
## Возвращает строку help в формате Python argparse.
  $lUsage[^self.formatUsage[]]
  $lHelp[$lUsage]

  ^if(!($self.description is void) && $self.description ne ""){
    $lDescriptionText[^self._expandProgText[$self.description]]
    $lDescription[^self._fillText[$lDescriptionText]]
    $lHelp[${lHelp}
${lDescription}^#0A]
  }

  $lPositionals[^array::create[]]
  $lOptionals[^array::create[]]
  $lActionIndex(0)

  ^while($lActionIndex < $self._actionCount){
    $lAction[$self._actions.[$lActionIndex]]

    ^if($lAction.isPositional){
      ^lPositionals.append[$lAction]
    }{
      ^lOptionals.append[$lAction]
    }

    $lActionIndex($lActionIndex + 1)
  }

  $lMaxLength(0)
  ^lPositionals.foreach[;lAction]{
    $lInvocation[^self._formatActionInvocation[$lAction]]
    $lLength(^lInvocation.length[])
    $lLength($lLength + 2)

    ^if($lLength > $lMaxLength){$lMaxLength($lLength)}
  }

  ^lOptionals.foreach[;lAction]{
    $lInvocation[^self._formatActionInvocation[$lAction]]
    $lLength(^lInvocation.length[])
    $lLength($lLength + 2)

    ^if($lLength > $lMaxLength){$lMaxLength($lLength)}
  }

  $lHelpPosition(^eval($lMaxLength + 2))

  ^if($lHelpPosition > 24){$lHelpPosition(24)}

  ^if(^lPositionals.count[] > 0){
    $lHelp[${lHelp}
positional arguments:^#0A]
    ^lPositionals.foreach[;lAction]{
      $lItem[^self._formatActionHelp[$lAction;$lHelpPosition]]
      $lHelp[${lHelp}${lItem}]
    }
  }

  ^if(^lOptionals.count[] > 0){
    $lHelp[${lHelp}
options:^#0A]
    ^lOptionals.foreach[;lAction]{
      $lItem[^self._formatActionHelp[$lAction;$lHelpPosition]]
      $lHelp[${lHelp}${lItem}]
    }
  }

  ^if(!($self.epilog is void) && $self.epilog ne ""){
    $lEpilogText[^self._expandProgText[$self.epilog]]
    $lEpilog[^self._fillText[$lEpilogText]]
    $lHelp[${lHelp}
${lEpilog}^#0A]
  }

  $result[$lHelp]

@printUsage[]
## Библиотечный вариант print_usage: возвращает строку, не печатает.
  $result[^self.formatUsage[]]

@printHelp[]
## Библиотечный вариант print_help: возвращает строку, не печатает.
  $result[^self.formatHelp[]]

@error[aMessage]
## Бросает apusArgparse.exit со статусом 2, usage и сообщением об ошибке.
  $lUsage[^self.formatUsage[]]
  $lText[${lUsage}$self.prog: error: ${aMessage}^#0A]
  ^throw[apusArgparse.exit;2;$lText]

@exit[aStatus;aMessage]
## Бросает apusArgparse.exit: source=статус (0 по умолчанию), comment=текст.
  $lStatus(0)

  ^if(!($aStatus is void)){
    $lStatus($aStatus)
  }

  $lMessage[]

  ^if(!($aMessage is void)){
    $lMessage[$aMessage]
  }

  ^throw[apusArgparse.exit;$lStatus;$lMessage]

@_stripPrefix[aValue]
## Срезает все ведущие '-' (аналог lstrip(prefix_chars) в Python).
  $lValue[$aValue]

  ^while(^lValue.left(1) eq "-"){
    $lValue[^lValue.mid(1)]
  }

  $result[$lValue]

@_hashToArray[aHash;aSkipZero]
## Превращает хеш с числовыми ключами в массив по возрастанию ключей.
## aSkipZero=true — ключ 0 (имя программы в $request:argv) пропускается.
  $lResult[^array::create[]]
  $lMax(0)
  ^aHash.foreach[lKey;]{
    $lKeyInt(^lKey.int[])

    ^if($lKeyInt > $lMax){$lMax($lKeyInt)}
  }

  ^for[i](0;$lMax){
    $lKeyString[$i]

    ^if((!$aSkipZero || $i != 0) && ^aHash.contains[$lKeyString]){
      ^lResult.append[$aHash.[$lKeyString]]
    }
  }

  $result[$lResult]

@_joinStrings[aItems;aSeparator]
## Склеивает элементы массива через aSeparator.
  $lResult[]
  ^aItems.foreach[;lItem]{
    ^if($lResult ne ""){$lResult[${lResult}${aSeparator}]}
    $lResult[${lResult}${lItem}]
  }

  $result[$lResult]

@_spaces[aCount]
## Возвращает строку из aCount пробелов.
  $lResult[]
  $lIndex(0)

  ^while($lIndex < $aCount){
    $lResult[${lResult} ]
    $lIndex($lIndex + 1)
  }

  $result[$lResult]

@_splitEquals[aArg]
## Делит строку опции по первому '=' на prefix, sep ('=' или void) и explicit.
  $lPrefix[$aArg]
  $lSep[$void]
  $lExplicit[$void]
  $lEqPos[^aArg.pos[=]]

  ^if($lEqPos >= 0){
    $lPrefix[^aArg.left($lEqPos)]
    $lSep[=]
    $lExplicit[^aArg.mid($lEqPos + 1)]
  }

  $result[$.prefix[$lPrefix] $.sep[$lSep] $.explicit[$lExplicit]]

@_parseBoolOption[aValue;aDefault]
## Приводит значение опции к bool: bool, "true"/"false"/"0"/число, void -> aDefault.
  $lResult($aDefault)

  ^if($aValue is void){
    $result($lResult)
    ^return[]
  }

  ^if($aValue is bool){
    $result($aValue)
    ^return[]
  }

  ^if($aValue is string){
    ^if($aValue eq "false" || $aValue eq "0" || $aValue eq ""){
      $result(false)
    }{
      $result(true)
    }

    ^return[]
  }

  ^if($aValue == 0){
    $result(false)
  }{
    $result(true)
  }

@_normalizeCollection[aValue]
## Копирует массив или числовой хеш (choices) в обычный массив.
  $lResult[^array::create[]]

  ^if($aValue is array){
    $lResult[^array::copy[$aValue]]
  }{
    ^if($aValue is hash){
      $lResult[^self._hashToArray[$aValue](false)]
    }
  }

  $result[$lResult]

@_normalizeArgs[aArgs]
## Приводит аргументы к массиву строк: массив, числовой хеш или $request:argv без [0].
  $lResult[^array::create[]]

  ^if($aArgs is array){
    $lResult[^array::copy[$aArgs]]
    $result[$lResult]
    ^return[]
  }

  ^if($aArgs is hash){
    $result[^self._hashToArray[$aArgs](true)]
    ^return[]
  }

  $lArgv[$request:argv]

  ^if($lArgv is hash){
    $lResult[^self._hashToArray[$lArgv](true)]
  }

  $result[$lResult]

@_setDefaults[aNamespace]
## Заполняет Namespace значениями default для действий без defaultSuppress.
  $lActionIndex(0)

  ^while($lActionIndex < $self._actionCount){
    $lAction[$self._actions.[$lActionIndex]]

    ^if(!$lAction.defaultSuppress){
      ^if(!^aNamespace.contains[$lAction.dest]){
        $aNamespace.[$lAction.dest][$lAction.default]
      }
    }

    $lActionIndex($lActionIndex + 1)
  }

  $result[]

@_charAt[aString;aPos]
## Символ строки по позиции; за пределами строки — пустая строка.
  $lLength(^aString.length[])

  ^if($aPos < 0 || $aPos >= $lLength){
    $result[]
    ^return[]
  }

  $result[^aString.mid($aPos;1)]

@_isAllDigits[aString]
## true, если строка непустая и состоит только из цифр [0-9].
  $lMatched(^aString.match[$self._digitsRegex])

  ^if($lMatched > 0){
    $result(true)
  }{
    $result(false)
  }

@_isNegativeNumber[aArg]
## Проверяет, похож ли аргумент на отрицательное число (Python regex ^-\d+$|^-\d*\.\d+$).
  ^if(^aArg.left(1) ne "-"){
    $result(false)
    ^return[]
  }

  $lRest[^aArg.mid(1)]

  ^if(^self._isAllDigits[$lRest]){
    $result(true)
    ^return[]
  }

  $lDotChar[.]
  $lDot[^lRest.pos[$lDotChar]]

  ^if($lDot < 0){
    $result(false)
    ^return[]
  }

  $lBefore[^lRest.left($lDot)]
  $lAfter[^lRest.mid($lDot + 1)]

  ^if($lBefore ne "" && !^self._isAllDigits[$lBefore]){
    $result(false)
    ^return[]
  }

  ^if($lAfter eq "" || !^self._isAllDigits[$lAfter]){
    $result(false)
    ^return[]
  }

  $result(true)

@_hasNegativeNumberOptionals[]
## Есть ли среди опций опции, похожие на отрицательные числа (тогда "-5" — опция).
  $lFound(false)
  ^self._optionActions.foreach[lOption;]{
    ^if(^self._isNegativeNumber[$lOption]){
      $lFound(true)
      ^break[]
    }
  }

  $result($lFound)

@_parseOptional[aArg]
## Классифицирует аргумент: позиционный/значение или опция.
## Возвращает $.isOption и $.tuples (массив кандидатов; action=-1 — неизвестная опция).
## Учитывает точное совпадение, '=', allowAbbrev, короткие кластеры, отрицательные числа и пробелы.
  $lResult[$.isOption(false)]

  ^if($aArg eq ""){
    $result[$lResult]
    ^return[]
  }

  ^if(^aArg.left(1) ne "-"){
    $result[$lResult]
    ^return[]
  }

  ^if(^self._optionActions.contains[$aArg]){
    $lTuple[^self._makeTuple[$self._optionActions.[$aArg];$aArg;$void;$void]]
    $result[$.isOption(true) $.tuples[^array::create[$lTuple]]]
    ^return[]
  }

  ^if(^aArg.length[] == 1){
    $result[$lResult]
    ^return[]
  }

  $lEqPos[^aArg.pos[=]]

  ^if($lEqPos >= 0){
    $lPrefix[^aArg.left($lEqPos)]

    ^if(^self._optionActions.contains[$lPrefix]){
      $lExplicit[^aArg.mid($lEqPos + 1)]
      $lTuple[^self._makeTuple[$self._optionActions.[$lPrefix];$lPrefix;=;$lExplicit]]
      $result[$.isOption(true) $.tuples[^array::create[$lTuple]]]
      ^return[]
    }
  }

  $lTuples[^self._getOptionTuples[$aArg]]

  ^if(^lTuples.count[] > 0){
    $result[$.isOption(true) $.tuples[$lTuples]]
    ^return[]
  }

  ^if(^self._isNegativeNumber[$aArg]){
    $lHasNegative[^self._hasNegativeNumberOptionals[]]

    ^if(!$lHasNegative){
      $result[$lResult]
      ^return[]
    }
  }

  ^if(^aArg.pos[ ] >= 0){
    $result[$lResult]
    ^return[]
  }

  $lUnknownAction(-1)
  $lTuple[^self._makeTuple[$lUnknownAction;$aArg;$void;$void]]
  $result[$.isOption(true) $.tuples[^array::create[$lTuple]]]

@_makeTuple[aActionIndex;aOptionString;aSep;aExplicit]
## Кандидат разбора опции: номер действия, option-string, разделитель и явное значение.
  $result[
    $.action[$aActionIndex]
    $.optionString[$aOptionString]
    $.sep[$aSep]
    $.explicit[$aExplicit]
  ]

@_getOptionTuples[aArg]
## Ищет варианты опции для --long (с allowAbbrev) и коротких кластеров.
  $lResult[^array::create[]]
  $lArgLeftTwo[^aArg.left(2)]
  $lTwoDashes(false)

  ^if($lArgLeftTwo eq "--"){$lTwoDashes(true)}
  $lParts[^self._splitEquals[$aArg]]
  $lPrefix[$lParts.prefix]
  $lSep[$lParts.sep]
  $lExplicit[$lParts.explicit]

  ^if($lTwoDashes){
    ^if($self._allowAbbrev){
      $lPrefixLength(^lPrefix.length[])
      ^self._optionActions.foreach[lOption;lActionIndex]{
        ^if(^lOption.length[] >= $lPrefixLength && ^lOption.left($lPrefixLength) eq $lPrefix){
          ^lResult.append[^self._makeTuple[$lActionIndex;$lOption;$lSep;$lExplicit]]
        }
      }
    }
  }{
    $lShortPrefix[^aArg.left(2)]
    $lShortExplicit[^aArg.mid(2)]
    $lPrefixLength(^lPrefix.length[])
    ^self._optionActions.foreach[lOption;lActionIndex]{
      ^if($lOption eq $lShortPrefix){
        ^lResult.append[^self._makeTuple[$lActionIndex;$lOption;;$lShortExplicit]]
      }{
        ^if($self._allowAbbrev && ^lOption.length[] >= $lPrefixLength && ^lOption.left($lPrefixLength) eq $lPrefix){
          ^lResult.append[^self._makeTuple[$lActionIndex;$lOption;$lSep;$lExplicit]]
        }
      }
    }
  }

  $result[$lResult]

@_consumeNargs[aAction;aPattern;aPos;aIsOption]
## Сколько символов шаблона съедает действие с позиции aPos при своём nargs.
## Возвращает $.ok и $.n; порядок символов соответствует regex-шаблонам CPython.
## Для опций допустимы только A/O, для позиционных — с учётом маркера "--" ("-").
  $lNargs[$aAction.nargs]
  $lFail[$.ok(false) $.n(0)]

  ^if($lNargs eq "default"){
    $lChar[^self._charAt[$aPattern;$aPos]]

    ^if($aIsOption){
      ^if($lChar eq "A"){
        $result[$.ok(true) $.n(1)]
      }{
        $result[$lFail]
      }

      ^return[]
    }

    $lPos($aPos)

    ^while(^self._charAt[$aPattern;$lPos] eq "-"){
      $lPos($lPos + 1)
    }

    $lChar[^self._charAt[$aPattern;$lPos]]

    ^if($lChar eq "A"){
      $lPos($lPos + 1)

      ^while(^self._charAt[$aPattern;$lPos] eq "-"){
        $lPos($lPos + 1)
      }

      $result[$.ok(true) $.n($lPos - $aPos)]
    }{
      $result[$lFail]
    }

    ^return[]
  }

  ^if($lNargs eq "?"){
    ^if($aIsOption){
      ^if(^self._charAt[$aPattern;$aPos] eq "A"){
        $result[$.ok(true) $.n(1)]
      }{
        $result[$.ok(true) $.n(0)]
      }

      ^return[]
    }

    $lPos($aPos)

    ^while(^self._charAt[$aPattern;$lPos] eq "-"){
      $lPos($lPos + 1)
    }

    ^if(^self._charAt[$aPattern;$lPos] eq "A"){
      $lPos($lPos + 1)
    }

    ^while(^self._charAt[$aPattern;$lPos] eq "-"){
      $lPos($lPos + 1)
    }

    $result[$.ok(true) $.n($lPos - $aPos)]
    ^return[]
  }

  ^if($lNargs eq "*"){
    $lPos($aPos)

    ^if($aIsOption){
      ^while(^self._charAt[$aPattern;$lPos] eq "A"){
        $lPos($lPos + 1)
      }
    }{
      ^while(^self._charAt[$aPattern;$lPos] eq "A" || ^self._charAt[$aPattern;$lPos] eq "-"){
        $lPos($lPos + 1)
      }
    }

    $result[$.ok(true) $.n($lPos - $aPos)]
    ^return[]
  }

  ^if($lNargs eq "+"){
    $lPos($aPos)
    $lMatched(0)

    ^if($aIsOption){
      ^while(^self._charAt[$aPattern;$lPos] eq "A"){
        $lMatched($lMatched + 1)
        $lPos($lPos + 1)
      }
    }{
      ^while(^self._charAt[$aPattern;$lPos] eq "A" || ^self._charAt[$aPattern;$lPos] eq "-"){
        ^if(^self._charAt[$aPattern;$lPos] eq "A"){
          $lMatched($lMatched + 1)
        }

        $lPos($lPos + 1)
      }
    }

    ^if($lMatched > 0){
      $result[$.ok(true) $.n($lPos - $aPos)]
    }{
      $result[$lFail]
    }

    ^return[]
  }

  ^if($lNargs eq "remainder"){
    $lLength(^aPattern.length[])
    $result[$.ok(true) $.n($lLength - $aPos)]
    ^return[]
  }

  $lN(^lNargs.int(0))

  ^if($aIsOption){
    $lIndex(0)

    ^while($lIndex < $lN){
      $lCharPos($aPos + $lIndex)
      $lChar[^self._charAt[$aPattern;$lCharPos]]

      ^if($lChar ne "A" && $lChar ne "O"){
        $result[$lFail]
        ^return[]
      }

      $lIndex($lIndex + 1)
    }

    $result[$.ok(true) $.n($lN)]
    ^return[]
  }

  $lPos($aPos)
  $lIndex(0)

  ^while($lIndex < $lN){
    ^while(^self._charAt[$aPattern;$lPos] eq "-"){
      $lPos($lPos + 1)
    }

    ^if(^self._charAt[$aPattern;$lPos] ne "A"){
      $result[$lFail]
      ^return[]
    }

    $lPos($lPos + 1)
    $lIndex($lIndex + 1)
  }

  ^while(^self._charAt[$aPattern;$lPos] eq "-"){
    $lPos($lPos + 1)
  }

  $result[$.ok(true) $.n($lPos - $aPos)]

@_nargsErrorMessage[aAction]
## Текст ошибки Python для неподходящего числа аргументов действия.
  $lNargs[$aAction.nargs]

  ^if($lNargs eq "default"){
    $result[expected one argument]
    ^return[]
  }

  ^if($lNargs eq "?"){
    $result[expected at most one argument]
    ^return[]
  }

  ^if($lNargs eq "+"){
    $result[expected at least one argument]
    ^return[]
  }

  $lN(^lNargs.int(0))

  ^if($lN == 1){
    $result[expected 1 argument]
  }{
    $result[expected ${lN} arguments]
  }

@_actionName[aAction]
## Имя действия для сообщений: option-strings через '/', metavar или dest.
  ^if(^aAction.optionStrings.count[] > 0){
    $result[^self._joinStrings[$aAction.optionStrings][/]]
    ^return[]
  }

  ^if(!($aAction.metavar is void)){
    $result[$aAction.metavar]
    ^return[]
  }

  $result[$aAction.dest]

@_failAction[aAction;aMessage]
## Ошибка разбора аргумента: "argument <имя>: <текст>" через error[].
  $lName[^self._actionName[$aAction]]
  $lText[argument ${lName}: ${aMessage}]
  ^self.error[$lText]

@_ignoredExplicit[aAction;aExplicit]
## Ошибка Python "ignored explicit argument '...'".
  ^self._failAction[$aAction;ignored explicit argument '${aExplicit}']

@_removeAt[aArray;aIndex]
## Удаляет элемент массива по индексу (индекс приводится к int для P3.remove).
  $lIndex(^aIndex.int[])
  ^aArray.remove($lIndex)
  $result[]

@_sliceArray[aArray;aStart;aCount]
## Копия среза массива: aCount элементов начиная с aStart.
  $lResult[^array::create[]]
  $lIndex(0)

  ^while($lIndex < $aCount){
    $lSourceIndex($aStart + $lIndex)
    ^lResult.append[$aArray.[$lSourceIndex]]
    $lIndex($lIndex + 1)
  }

  $result[$lResult]

@_matchesPositionalSlice[aAction;aPattern;aPos;aCount]
## Проверяет, что срез шаблона длины aCount матчится nargs-шаблоном позиционного действия.
  $lNargs[$aAction.nargs]

  ^if($lNargs eq "remainder"){
    $result(true)
    ^return[]
  }

  $lSlice[^aPattern.mid($aPos;$aCount)]
  $lA(0)
  $lIndex(0)
  $lLength(^lSlice.length[])

  ^while($lIndex < $lLength){
    $lChar[^lSlice.mid($lIndex;1)]

    ^if($lChar eq "A"){
      $lA($lA + 1)
    }{
      ^if($lChar ne "-"){
        $result(false)
        ^return[]
      }
    }

    $lIndex($lIndex + 1)
  }

  ^if($lNargs eq "default"){
    ^if($lA == 1){$result(true)}{$result(false)}
    ^return[]
  }

  ^if($lNargs eq "?"){
    ^if($lA <= 1){$result(true)}{$result(false)}
    ^return[]
  }

  ^if($lNargs eq "*"){
    $result(true)
    ^return[]
  }

  ^if($lNargs eq "+"){
    ^if($lA >= 1){$result(true)}{$result(false)}
    ^return[]
  }

  $lN(^lNargs.int(0))

  ^if($lA == $lN){$result(true)}{$result(false)}

@_possiblePositionalCounts[aAction;aPattern;aPos]
## Возвращает возможные длины среза для позиционного действия от большего к меньшему
## (по одному символу A на аргумент, '-' — маркер "--").
  $lResult[^array::create[]]
  $lLength(^aPattern.length[])
  $lMax($lLength - $aPos)

  ^if($aAction.nargs ne "remainder"){
    $lScan($aPos)

    ^while($lScan < $lLength && ^self._charAt[$aPattern;$lScan] ne "O"){
      $lScan($lScan + 1)
    }

    $lMax($lScan - $aPos)
  }

  $lCount($lMax)

  ^while($lCount >= 0){
    ^if(^self._matchesPositionalSlice[$aAction;$aPattern;$aPos]($lCount)){
      ^lResult.append[$lCount]
    }

    $lCount($lCount - 1)
  }

  $result[$lResult]

@_matchPositionalsRec[aPositionals;aIndex;aCount;aPattern;aPos;aCounts]
## Backtracking-матчинг последовательности позиционных действий.
## Перебирает возможные длины срезов жадно (как regex CPython), откатываясь при неудаче.
  ^if($aIndex >= $aCount){
    $result[$.ok(true) $.counts[$aCounts] $.end($aPos)]
    ^return[]
  }

  $lActionIndex[$aPositionals.[$aIndex]]
  $lAction[$self._actions.[$lActionIndex]]
  $lPossible[^self._possiblePositionalCounts[$lAction;$aPattern;$aPos]]
  ^lPossible.foreach[;lPossibleCount]{
    ^aCounts.append[$lPossibleCount]
    $lNextPos($aPos + $lPossibleCount)
    $lChild[^self._matchPositionalsRec[$aPositionals]($aIndex + 1)($aCount)[$aPattern]($lNextPos)[$aCounts]]

    ^if($lChild.ok){
      $result[$lChild]
      ^return[]
    }

    $lDropped[^aCounts.pop[]]
  }

  $result[$.ok(false)]

@_matchActionsPartial[aPositionals;aPattern;aCount]
## Пробует сматчить префикс из aCount позиционных действий; возвращает $.ok, $.counts, $.end.
  $lTryCount($aCount)

  ^while($lTryCount > 0){
    $lCounts[^array::create[]]
    $lMatch[^self._matchPositionalsRec[$aPositionals](0)($lTryCount)[$aPattern](0)[$lCounts]]

    ^if($lMatch.ok){
      $lMatchCounts[$lMatch.counts]
      $lEnd($lMatch.end)

      ^if($lEnd < ^aPattern.length[] && ^self._charAt[$aPattern;$lEnd] eq "O"){
        $lLastIndex(^lMatchCounts.count[] - 1)

        ^while(^lMatchCounts.count[] > 0 && $lMatchCounts.[$lLastIndex] == 0){
          ^self._removeAt[$lMatchCounts;$lLastIndex]
          $lLastIndex($lLastIndex - 1)
        }
      }

      $result[$.ok(true) $.counts[$lMatchCounts] $.end($lEnd)]
      ^return[]
    }

    $lTryCount($lTryCount - 1)
  }

  $result[$.ok(false)]

@_consumePositionals[aStart;aArgs;aPattern;aPositionals;aNamespace;aSeen]
## Съедает столько позиционных аргументов, сколько матчится с начала aStart.
## Снимает "--" из значений, применяет действия и удаляет разобранные позиционные из aPositionals.
## Возвращает новую позицию в aArgs.
  $lPositionalsCount(^aPositionals.count[])

  ^if($lPositionalsCount == 0){
    $result($aStart)
    ^return[]
  }

  $lSelectedPattern[^aPattern.mid($aStart)]
  $lCounts[^array::create[]]
  $lFound(false)
  $lTryCount($lPositionalsCount)

  ^while($lTryCount > 0){
    $lMatch[^self._matchActionsPartial[$aPositionals;$lSelectedPattern]($lTryCount)]

    ^if($lMatch.ok){

#     хвостовые нулевые срезы уже сняты в _matchActionsPartial, как в CPython
      $lCounts[^array::copy[$lMatch.counts]]
      $lFound(true)
      ^break[]
    }

    $lTryCount($lTryCount - 1)
  }

  ^if($lFound){
    $lPos($aStart)
    $lMatchedCount(^lCounts.count[])
    $lIndex(0)

    ^while($lIndex < $lMatchedCount){
      $lActionIndex[$aPositionals.0]
      $lAction[$self._actions.[$lActionIndex]]
      $lArgCount($lCounts.[$lIndex])
      $lActionArgs[^self._sliceArray[$aArgs;$lPos]($lArgCount)]

      ^if($lAction.nargs ne "remainder"){
        $lDashSearch(0)
        $lDashFound(false)

        ^while($lDashSearch < ^lActionArgs.count[]){
          $lPossibleDash[$lActionArgs.[$lDashSearch]]

          ^if($lPossibleDash eq "--"){
            ^self._removeAt[$lActionArgs;$lDashSearch]
            $lDashFound(true)
            ^break[]
          }

          $lDashSearch($lDashSearch + 1)
        }
      }

      ^self._takeAction[$lActionIndex;$lAction;$lActionArgs;$void;$aNamespace;$aSeen]
      $lPos($lPos + $lArgCount)
      ^self._removeAt[$aPositionals](0)
      $lIndex($lIndex + 1)
    }

    $result($lPos)
    ^return[]
  }

  $result($aStart)

@_consumeOptional[aStartIndex;aArgs;aPattern;aOptionTuples;aNamespace;aSeen;aExtras]
## Разбирает одну опцию на позиции aStartIndex: --opt=value, -n5, короткие кластеры,
## неизвестные опции (в aExtras) и аргументы действия. Возвращает новую позицию.
  $lTuples[$aOptionTuples.[$aStartIndex]]
  $lTupleCount(^lTuples.count[])

  ^if($lTupleCount > 1){
    $lMatchItems[^array::create[]]
    ^lTuples.foreach[;lTuple]{
      ^lMatchItems.append[$lTuple.optionString]
    }

    $lMatches[^self._joinStrings[$lMatchItems][, ]]
    $lArg[$aArgs.[$aStartIndex]]
    ^self.error[ambiguous option: ${lArg} could match ${lMatches}]
  }

  $lTuple[$lTuples.0]
  $lActionIndex[$lTuple.action]
  $lOptionString[$lTuple.optionString]
  $lSep[$lTuple.sep]
  $lExplicit[$lTuple.explicit]
  $lActionTuples[^array::create[]]
  $lStop($aStartIndex + 1)
  $lSinglePattern[A]
  $lLoop(true)

  ^while($lLoop){
    ^if($lActionIndex == -1){
      ^aExtras.append[$aArgs.[$aStartIndex]]
      $result($aStartIndex + 1)
      ^return[]
    }

    $lAction[$self._actions.[$lActionIndex]]

    ^if(!($lExplicit is void)){

#     --opt=val или -n5: проверяем, сколько аргументов ждёт действие
      $lRes[^self._consumeNargs[$lAction;$lSinglePattern](0)(true)]

      ^if(!$lRes.ok){
        $lErrMessage[^self._nargsErrorMessage[$lAction]]
        ^self._failAction[$lAction;$lErrMessage]
      }

      $lArgCount($lRes.n)
      $lOptionSecondChar[^lOptionString.mid(1;1)]

      ^if($lArgCount == 0 && $lOptionSecondChar ne "-" && $lExplicit ne ""){
        $lExplicitFirst[^lExplicit.left(1)]
        $lBadSeparator(false)

        ^if(!($lSep is void)){
          ^if($lSep ne ""){$lBadSeparator(true)}
        }

        ^if($lExplicitFirst eq "-"){$lBadSeparator(true)}

        ^if($lBadSeparator){
          ^self._ignoredExplicit[$lAction;$lExplicit]
        }

#       короткий кластер -abc: символы без аргументов режем по одной опции
        ^lActionTuples.append[$.actionIndex[$lActionIndex] $.args[^array::create[]] $.optionString[$lOptionString]]
        $lChar[^lOptionString.left(1)]
        $lNewOptionString[${lChar}${lExplicitFirst}]

        ^if(^self._optionActions.contains[$lNewOptionString]){
          $lActionIndex[$self._optionActions.[$lNewOptionString]]
          $lAction[$self._actions.[$lActionIndex]]
          $lExplicit[^lExplicit.mid(1)]

          ^if($lExplicit eq ""){
            $lSep[$void]
            $lExplicit[$void]
          }{
            ^if(^lExplicit.left(1) eq "="){
              $lSep[=]
              $lExplicit[^lExplicit.mid(1)]
            }{
              $lSep[]
            }
          }
        }{
          $lRest[${lChar}${lExplicit}]
          ^aExtras.append[$lRest]
          $lStop($aStartIndex + 1)
          $lLoop(false)
        }
      }{
        ^if($lArgCount == 1){
          $lStop($aStartIndex + 1)
          $lActionArgs[^array::create[$lExplicit]]
          ^lActionTuples.append[$.actionIndex[$lActionIndex] $.args[$lActionArgs] $.optionString[$lOptionString]]
          $lLoop(false)
        }{
          ^self._ignoredExplicit[$lAction;$lExplicit]
        }
      }
    }{

#     без явного значения берём следующие аргументы по шаблону
      $lArgsStart($aStartIndex + 1)
      $lSelectedPattern[^aPattern.mid($lArgsStart)]
      $lRes[^self._consumeNargs[$lAction;$lSelectedPattern](0)(true)]

      ^if($lRes.ok){
        $lArgCount($lRes.n)
        $lActionArgs[^self._sliceArray[$aArgs;$lArgsStart]($lArgCount)]
        $lStop($lArgsStart + $lArgCount)
        ^lActionTuples.append[$.actionIndex[$lActionIndex] $.args[$lActionArgs] $.optionString[$lOptionString]]
        $lLoop(false)
      }{
        $lErrMessage[^self._nargsErrorMessage[$lAction]]
        ^self._failAction[$lAction;$lErrMessage]
      }
    }
  }

  ^lActionTuples.foreach[;lActionTuple]{
    $lAction[$self._actions.[$lActionTuple.actionIndex]]
    ^self._takeAction[$lActionTuple.actionIndex;$lAction;$lActionTuple.args;$lActionTuple.optionString;$aNamespace;$aSeen]
  }

  $result($lStop)

@_getValue[aAction;aRaw]
## Приводит сырую строку к типу действия: str, int (с '_' как в Python), double,
## либо вызывает method-junction кастомного type. Ошибки — через _failAction.
  $lType[$aAction.type]

  ^if($lType is junction){
    $lValue[$void]

    ^try{
      $lValue[^lType[$aRaw]]
    }{
      ^if($exception.type eq "apusArgparse.argumentTypeError"){
        $exception.handled(true)
        $lMessage[$exception.source]

        ^if($lMessage is void){
          $lMessage[$exception.comment]
        }

        ^self._failAction[$aAction;$lMessage]
      }

      $exception.handled(true)
      ^throw[$exception]
    }

    $result[$lValue]
    ^return[]
  }

  ^if($lType eq "str"){
    $result[$aRaw]
    ^return[]
  }

  ^if($lType eq "int"){
    $lTrimmed[^aRaw.trim[both]]

    ^if(^lTrimmed.match[$self._intRegex] > 0){
      $lEmpty[]
      $lClean[^lTrimmed.replace[_;$lEmpty]]
      $lValue(^lClean.int(0))
      $result($lValue)
      ^return[]
    }

    ^self._failAction[$aAction;invalid int value: '${aRaw}']
  }

  ^if($lType eq "double"){
    $lTrimmed[^aRaw.trim[both]]

    ^if(^lTrimmed.match[$self._doubleRegex] > 0){
      $lEmpty[]
      $lClean[^lTrimmed.replace[_;$lEmpty]]
      $lValue(^lClean.double(0))
      $result($lValue)
      ^return[]
    }

    $lLower[^lTrimmed.lower[]]
    $lUnsigned[$lLower]

    ^if(^lUnsigned.left(1) eq "+" || ^lUnsigned.left(1) eq "-"){
      $lUnsigned[^lUnsigned.mid(1)]
    }

    ^if($lUnsigned eq "inf" || $lUnsigned eq "infinity" || $lUnsigned eq "nan"){
      $lValue(^lTrimmed.double(0))
      $result($lValue)
      ^return[]
    }

    ^self._failAction[$aAction;invalid double value: '${aRaw}']
  }

  ^self._failAction[$aAction;unknown type: ${lType}]

@_valueToString[aValue]
## Строковое представление значения для сообщений (None/True/False и скаляры).
  ^if($aValue is void){
    $result[None]
    ^return[]
  }

  ^if($aValue is bool){
    ^if($aValue){$result[True]}{$result[False]}
    ^return[]
  }

  $result[${aValue}]

@_valuesEqual[aFirst;aSecond]
## Сравнение значений с учётом типа (void/bool/string/числа) для choices.
  ^if($aFirst is void || $aSecond is void){
    ^if($aFirst is void && $aSecond is void){
      $result(true)
    }{
      $result(false)
    }

    ^return[]
  }

  ^if($aFirst is bool || $aSecond is bool){
    ^if($aFirst is bool && $aSecond is bool){
      ^if($aFirst && $aSecond || !$aFirst && !$aSecond){
        $result(true)
      }{
        $result(false)
      }
    }{
      $result(false)
    }

    ^return[]
  }

  ^if($aFirst is string || $aSecond is string){
    ^if($aFirst is string && $aSecond is string){
      ^if($aFirst eq $aSecond){
        $result(true)
      }{
        $result(false)
      }
    }{
      $result(false)
    }

    ^return[]
  }

  ^if($aFirst == $aSecond){
    $result(true)
  }{
    $result(false)
  }

@_checkValue[aAction;aValue]
## Проверяет значение по choices и бросает Python-совместимую ошибку invalid choice.
  $lChoices[$aAction.choices]

  ^if($lChoices is void){
    $result[]
    ^return[]
  }

  $lMatch(false)
  ^lChoices.foreach[;lChoice]{
    $lEqual[^self._valuesEqual[$lChoice;$aValue]]

    ^if($lEqual){
      $lMatch(true)
      ^break[]
    }
  }

  ^if($lMatch){
    $result[]
    ^return[]
  }

  $lChoiceItems[^array::create[]]
  ^lChoices.foreach[;lChoice]{
    $lChoiceString[^self._valueToString[$lChoice]]
    ^lChoiceItems.append['${lChoiceString}']
  }

  $lChoicesList[^self._joinStrings[$lChoiceItems][, ]]
  $lValueString[^self._valueToString[$aValue]]
  ^self._failAction[$aAction;invalid choice: '${lValueString}' (choose from ${lChoicesList})]

@_getValues[aAction;aArgStrings]
## Преобразует сырые строки действия в значение(я) с учётом nargs, const, default и choices.
  $lNargs[$aAction.nargs]
  $lCount(^aArgStrings.count[])
  $lIsOptional(^aAction.optionStrings.count[] > 0)

  ^if($lCount == 0 && $lNargs eq "?"){
    $lValue[$void]

    ^if($lIsOptional){
      $lValue[$aAction.const]
    }{
      $lValue[$aAction.default]
    }

    ^if($lValue is string){
      $lValue[^self._getValue[$aAction;$lValue]]
    }

    $result[$lValue]
    ^return[]
  }

  ^if($lCount == 0 && $lNargs eq "*" && !$lIsOptional){
    $lValue[$aAction.default]

    ^if($lValue is void){
      $lValue[^array::create[]]
    }

    $result[$lValue]
    ^return[]
  }

  ^if($lCount == 1 && ($lNargs eq "default" || $lNargs eq "?")){
    $lValue[^self._getValue[$aAction;$aArgStrings.0]]
    ^self._checkValue[$aAction;$lValue]
    $result[$lValue]
    ^return[]
  }

  $lValues[^array::create[]]
  ^aArgStrings.foreach[;lArgString]{
    $lValue[^self._getValue[$aAction;$lArgString]]
    ^lValues.append[$lValue]

    ^if($lNargs ne "remainder"){
      ^self._checkValue[$aAction;$lValue]
    }
  }

  $result[$lValues]

@_takeAction[aActionIndex;aAction;aArgStrings;aOptionString;aNamespace;aSeen]
## Применяет действие к Namespace: store/storeConst/storeTrue/storeFalse/append/
## appendConst/count/help/version; отмечает действие в aSeen.
  $aSeen.[$aActionIndex](true)
  $lValues[^self._getValues[$aAction;$aArgStrings]]
  $lActionName[$aAction.action]

  ^if($lActionName eq "help"){
    $lHelpText[^self.formatHelp[]]
    ^self.exit[0;$lHelpText]
  }

  ^if($lActionName eq "version"){
    $lVersionText[$aAction.version]

    ^if($lVersionText is void){
      $lVersionText[]
    }

    $lVersionText[^lVersionText.replace[%(prog)s;$self.prog]]
    $lMessage[${lVersionText}^#0A]
    ^self.exit[0;$lMessage]
  }

# help/version печатают в Python и завершают процесс; здесь — exit-исключение
  $lDest[$aAction.dest]

  ^if($lActionName eq "store"){
    $aNamespace.[$lDest][$lValues]
    $result[]
    ^return[]
  }

  ^if($lActionName eq "storeConst" || $lActionName eq "storeTrue" || $lActionName eq "storeFalse"){
    $aNamespace.[$lDest][$aAction.const]
    $result[]
    ^return[]
  }

  ^if($lActionName eq "append" || $lActionName eq "appendConst"){
    $lCurrent[$void]

    ^if(^aNamespace.contains[$lDest]){
      $lCurrent[$aNamespace.[$lDest]]
    }

    $lItems[^array::create[]]

    ^if($lCurrent is array){
      $lItems[^array::copy[$lCurrent]]
    }

    ^if($lActionName eq "append"){
      ^lItems.append[$lValues]
    }{
      ^lItems.append[$aAction.const]
    }

    $aNamespace.[$lDest][$lItems]
    $result[]
    ^return[]
  }

  ^if($lActionName eq "count"){
    $lCurrent(0)

    ^if(^aNamespace.contains[$lDest]){
      $lCurrentValue[$aNamespace.[$lDest]]

      ^if(!($lCurrentValue is void)){
        $lCurrent($lCurrentValue)
      }
    }

    $lNewCount($lCurrent + 1)
    $aNamespace.[$lDest][$lNewCount]
    $result[]
    ^return[]
  }

@_expandProgText[aText]
## Подставляет %(prog)s в текст description/epilog/help (как Python).
  $lText[$aText]
  $lText[^lText.replace[%(prog)s;$self.prog]]
  $result[$lText]

@_fillText[aText]
## Сворачивает пробелы и переносит текст по ширине _width (description/epilog).
  $lCollapsed[^aText.trim[both]]
  $lWidth($self._width)
  $lResult[^self._wrapText[$lCollapsed;$lWidth]]
  $result[$lResult]

@_wrapText[aText;aWidth]
## Жадный перенос слов по ширине aWidth, возвращает строку с \n.
  $lLines[^array::create[]]
  $lCurrent[]
  $lWords[^self._splitWords[$aText]]
  ^lWords.foreach[;lWord]{
    $lWordLength(^lWord.length[])

    ^if($lCurrent eq ""){
      $lCurrent[$lWord]
    }{
      $lCurrentLength(^lCurrent.length[])

      ^if($lCurrentLength + 1 + $lWordLength > $aWidth){
        ^lLines.append[$lCurrent]
        $lCurrent[$lWord]
      }{
        $lCurrent[${lCurrent} ${lWord}]
      }
    }
  }

  ^if($lCurrent ne ""){
    ^lLines.append[$lCurrent]
  }

  ^if(^lLines.count[] == 0){
    ^lLines.append[]
  }

  $lOutput[]
  ^lLines.foreach[;lLine]{
    ^if($lOutput ne ""){
      $lOutput[${lOutput}^#0A]
    }

    $lOutput[${lOutput}${lLine}]
  }

  $result[$lOutput]

@_splitWords[aText]
## Разбивает текст по пробельным символам на массив слов.
  $lWords[^array::create[]]
  $lCurrent[]
  $lLength(^aText.length[])
  $lIndex(0)

  ^while($lIndex < $lLength){
    $lChar[^aText.mid($lIndex;1)]

    ^if($lChar eq " " || $lChar eq "^#09" || $lChar eq "^#0A" || $lChar eq "^#0D"){
      ^if($lCurrent ne ""){
        ^lWords.append[$lCurrent]
        $lCurrent[]
      }
    }{
      $lCurrent[${lCurrent}${lChar}]
    }

    $lIndex($lIndex + 1)
  }

  ^if($lCurrent ne ""){
    ^lWords.append[$lCurrent]
  }

  $result[$lWords]

@_metavar[aAction;aDefault]
## Metavar действия: явный, {choices} или значение по умолчанию (DEST/имя).
  ^if(!($aAction.metavar is void)){
    $result[$aAction.metavar]
    ^return[]
  }

  ^if(!($aAction.choices is void) && ^aAction.choices.count[] > 0){
    $lNames[]
    ^aAction.choices.foreach[;lChoice]{
      $lChoiceString[^self._valueToString[$lChoice]]

      ^if($lNames ne ""){$lNames[${lNames},]}
      $lNames[${lNames}${lChoiceString}]
    }

    $result[{${lNames}}]
    ^return[]
  }

  $result[$aDefault]

@_formatArgs[aAction;aDefaultMetavar]
## Форматирует аргументы действия для usage/help по nargs (как Python _format_args).
  $lNargs[$aAction.nargs]
  $lMetavar[^self._metavar[$aAction;$aDefaultMetavar]]

  ^if($lNargs eq "default"){
    $result[$lMetavar]
    ^return[]
  }

  ^if($lNargs eq "0"){
    $result[]
    ^return[]
  }

  ^if($lNargs eq "?"){
    $result[[${lMetavar}]]
    ^return[]
  }

  ^if($lNargs eq "*"){
    $result[[${lMetavar} ...]]
    ^return[]
  }

  ^if($lNargs eq "+"){
    $result[${lMetavar} [${lMetavar} ...]]
    ^return[]
  }

  ^if($lNargs eq "remainder"){
    $result[...]
    ^return[]
  }

  $lN(^lNargs.int(0))
  $lResult[]
  $lIndex(0)

  ^while($lIndex < $lN){
    ^if($lIndex > 0){$lResult[${lResult} ]}
    $lResult[${lResult}${lMetavar}]
    $lIndex($lIndex + 1)
  }

  $result[$lResult]

@_formatActionInvocation[aAction]
## Заголовок действия в help: опции через ", " и аргументы; для позиционного — metavar.
  ^if($aAction.isPositional){
    $result[^self._metavar[$aAction;$aAction.dest]]
    ^return[]
  }

  $lInvocation[^self._joinStrings[$aAction.optionStrings][, ]]

  ^if($aAction.nargs ne "0"){
    $lArgs[^self._formatArgs[$aAction;^aAction.dest.upper[]]]
    $lInvocation[${lInvocation} ${lArgs}]
  }

  $result[$lInvocation]

@_formatActionHelp[aAction;aHelpPosition]
## Строка действия в секции help с выравниванием колонки help и переносом текста.
  $lInvocation[^self._formatActionInvocation[$aAction]]
  $lActionWidth($aHelpPosition - 4)
  $lHelpWidth($self._width - $aHelpPosition)

  ^if($lHelpWidth < 11){$lHelpWidth(11)}
  $lHeader[  ${lInvocation}]
  $lHelpText[$aAction.help]

  ^if($lHelpText is void || $lHelpText eq ""){
    $result[${lHeader}^#0A]
    ^return[]
  }

  $lHelpText[^self._expandProgText[$lHelpText]]
  $lInvocationLength(^lInvocation.length[])
  $lFirstIndent(0)

  ^if($lInvocationLength <= $lActionWidth){
    $lPadding($lActionWidth - $lInvocationLength + 2)
    $lSpaces[^self._spaces($lPadding)]
    $lHeader[  ${lInvocation}${lSpaces}]
  }{
    $lHeader[  ${lInvocation}^#0A]
    $lFirstIndent($aHelpPosition)
  }

  $lHelpLines[^self._splitHelpLines[$lHelpText]($lHelpWidth)]
  $lResultOut[$lHeader]
  $lLineIndex(0)
  ^lHelpLines.foreach[;lLine]{
    ^if($lLineIndex == 0 && $lFirstIndent > 0){
      $lSpaces2[^self._spaces($lFirstIndent)]
      $lResultOut[${lResultOut}${lSpaces2}${lLine}^#0A]
    }{
      ^if($lLineIndex == 0){
        $lResultOut[${lResultOut}${lLine}^#0A]
      }{
        $lSpaces2[^self._spaces($aHelpPosition)]
        $lResultOut[${lResultOut}${lSpaces2}${lLine}^#0A]
      }
    }

    $lLineIndex($lLineIndex + 1)
  }

  $result[$lResultOut]

@_splitHelpLines[aText;aWidth]
## Переносит help-текст по ширине и возвращает массив строк.
  $lWrapped[^self._wrapText[$aText;$aWidth]]
  $lLines[^array::create[]]
  $lCurrent[]
  $lLength(^lWrapped.length[])
  $lIndex(0)

  ^while($lIndex < $lLength){
    $lChar[^lWrapped.mid($lIndex;1)]

    ^if($lChar eq "^#0A"){
      ^lLines.append[$lCurrent]
      $lCurrent[]
    }{
      $lCurrent[${lCurrent}${lChar}]
    }

    $lIndex($lIndex + 1)
  }

  ^lLines.append[$lCurrent]
  $result[$lLines]
