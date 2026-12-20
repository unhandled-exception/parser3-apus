# lab/argparse: экспериментальный порт публичного интерфейса Python argparse на Parser3.
# Эталон поведения и текстов — Python 3.15.3. См. lab/argparse/README.md.
#
# Устройство класса apusArgparse:
# - _actions: упорядоченный хеш номер -> хеш действия.
# - _optionActions: хеш option-string -> номер действия (для точного поиска опций).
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
# 3. Действия применяются к Namespace-хешу; ошибки бросают apus.argparse.exit.

@CLASS
apusArgparse

## Порт публичного интерфейса Python argparse: разбор аргументов командной строки.

@OPTIONS
locals

@create[aOptions]
## Создаёт парсер аргументов командной строки.
## aOptions.prog — имя программы; по умолчанию basename из $request:argv.0.
## aOptions.usage — явная строка usage; пусто — строится автоматически.
## aOptions.description — текст после usage в help.
## aOptions.epilog — текст в конце help.
## aOptions.addHelp(true) — автоматически добавить -h/--help.
## aOptions.allowAbbrev(true) — разрешать однозначные сокращения длинных опций.
  $aOptions[^hash::create[$aOptions]]
  $self._actions[^hash::create[]]
  $self._optionActions[^hash::create[]]
  $self._width(78)

  $self.prog[]
  ^if(^aOptions.contains[prog]){
    $self.prog[$aOptions.prog]
  }{
    ^if(def $request:argv.0){
      $lDefaultProg[^file:basename[$request:argv.0]]
      $self.prog[$lDefaultProg]
    }
  }

  $self.usage[$aOptions.usage]
  $self.description[$aOptions.description]
  $self.epilog[$aOptions.epilog]
  $self._addHelp(^aOptions.addHelp.bool(true))
  $self._allowAbbrev(^aOptions.allowAbbrev.bool(true))

  $self._digitsRegex[^regex::create[^^[0-9]+^$][n]]
  $self._intRegex[^regex::create[^^[+-]?[0-9]+(?:_[0-9]+)*^$][n]]
  $self._doubleRegex[^regex::create[^^[+-]?(?:(?:[0-9](?:_?[0-9])*)(?:\.(?:[0-9](?:_?[0-9])*)?)?|\.(?:[0-9](?:_?[0-9])*))(?:[eE][+-]?(?:[0-9](?:_?[0-9])*))?^$][n]]

  ^if($self._addHelp){
    ^self.addArgument[-h;--help;
      $.action[help]
    ]
  }

@addArgument[*aArgs] -> []
## Добавляет аргумент: имена/флаги, затем один или несколько хешей опций.
## aArgs[array] — имена/флаги первыми, затем один или несколько хешей опций; хеши объединяются.
## aArgs.action[store|storeConst|storeTrue|storeFalse|append|appendConst|count|help|version] — действие над Namespace; по умолчанию store.
## aArgs.nargs[число|?|*|+|remainder|...] — сколько значений берёт действие; не задан — ровно один; remainder и ... эквивалентны.
## aArgs.const — константа для storeConst, appendConst, ?, storeTrue и storeFalse (любое значение).
## aArgs.default — значение в Namespace, если аргумент не задан (любое значение; строка приводится к type).
## aArgs.type[str|int|double|method-junction] — преобразование сырой строки; по умолчанию str.
## aArgs.choices[array] — допустимые значения после type; ^A[] запрещает все значения.
## aArgs.required(false) — обязательность опции.
## aArgs.help — описание в секции help; %(prog)s подставляется.
## aArgs.metavar — подпись значения в usage/help.
## aArgs.dest — имя поля в Namespace; по умолчанию правило Python (--dry-run → dry_run).
## aArgs.version — текст для action[version]; %(prog)s подставляется.
## Возвращает [].
  $result[]
  ^if(!$aArgs){
    ^return[]
  }

# все завершающие хеши-аргументы считаются опциями (их поля объединяются)
  $lOptions[^hash::create[]]
  $lNameEnd($aArgs - 1)
  ^while($lNameEnd >= 0){
    $lTrailingArg[$aArgs.[$lNameEnd]]
    ^if(!($lTrailingArg is hash)){
      ^break[]
    }

    ^lOptions.add[$lTrailingArg]
    ^lNameEnd.dec[]
  }

  $lNames[^A[]]
  ^for[i](0;$lNameEnd){
    ^lNames.append[$aArgs.[$i]]
  }

  ^if(!$lNames){
    ^return[]
  }

  $lFirstName[$lNames.0]
  $lIsPositional(^lFirstName.left(1) ne "-")

  $lActionName[store]
  ^if(^lOptions.contains[action]){
    $lActionName[$lOptions.action]
  }

# dest: имя позиционного аргумента или первый длинный option-string (--x > -x)
  $lDest[]
  $lOptionStrings[^A[]]
  ^if($lIsPositional){
    $lDest[^if(^lOptions.contains[dest]){$lOptions.dest}{$lNames.0}]
  }{
    $lOptionStrings[^array::copy[$lNames]]

    ^if(^lOptions.contains[dest]){
      $lDest[$lOptions.dest]
    }{
      $lPriority(0)
      ^lOptionStrings.foreach[;v]{
        $lOptionLength(^v.length[])
        ^if($lOptionLength <= 2){
          ^if($lPriority < 1){
            $lDest[^self._stripPrefix[$v]]
            $lPriority(1)
          }
        }{
          $lSecondChar[^v.mid(1;1)]
          ^if($lSecondChar ne "-"){
            ^if($lPriority < 2){
              $lDest[^self._stripPrefix[$v]]
              $lPriority(2)
            }
          }{
            $lDest[^self._stripPrefix[$v]]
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
      $lNargs[$lRawNargs]
    }
  }

  $lConst[]
  $lDefault[]
  $lDefaultSuppress(false)
  $lRequired(false)
  $lHelp[]
  $lMetavar[]
  $lChoices[]
  $lType[str]
  $lVersion[]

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
      ^if(^lOptions.contains[const]){
        $lConst[$lOptions.const]
      }
    }
    ^case[storeConst]{
      $lNargs[0]

      ^if(^lOptions.contains[const]){
        $lConst[$lOptions.const]
      }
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
      ^if(^lOptions.contains[const]){
        $lConst[$lOptions.const]
      }
    }
    ^case[appendConst]{
      $lNargs[0]

      ^if(^lOptions.contains[const]){
        $lConst[$lOptions.const]
      }
    }
    ^case[count]{
      $lNargs[0]
    }
    ^case[help]{
      $lNargs[0]
      $lDefaultSuppress(true)

      ^if(!def $lHelp){
        $lHelp[show this help message and exit]
      }
    }
    ^case[version]{
      $lNargs[0]
      $lDefaultSuppress(true)

      ^if(!def $lHelp){
        $lHelp[show program's version number and exit]
      }

      ^if(^lOptions.contains[version]){
        $lVersion[$lOptions.version]
      }
    }
    ^case[DEFAULT]{
      ^self.error[unknown action: $lActionName]
    }
  }

  ^if(^lOptions.contains[default]){
    $lDefault[$lOptions.default]
  }

# позиционные обязательны, кроме nargs ? и *; required из опций главнее
  $lRequired($lIsPositional && !($lNargs eq "*" || $lNargs eq "?"))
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

  $lActionIndex($self._actions)
  $self._actions.[$lActionIndex][$lAction]

  ^if(!$lIsPositional){
    ^lOptionStrings.foreach[;v]{
      $self._optionActions.[$v][$lActionIndex]
    }
  }

@parseArgs[aArgs;aNamespace] -> [hash] <apus.argparse.exit>
## Разбирает аргументы и возвращает Namespace (хеш); лишние аргументы — ошибка.
## aArgs[array|hash] — аргументы; если не массив/хеш — $request:argv без имени программы.
## aNamespace[hash] — предзаполненный Namespace; мутирует переданный хеш, иначе создаёт новый.
## Возвращает хеш Namespace.
## Бросает <apus.argparse.exit> при ошибке разбора или лишних аргументах.
  $aNamespace[^if($aNamespace is hash){$aNamespace}{^hash::create[]}]

  $lParsed[^self.parseKnownArgs[$aArgs;$aNamespace]]
  $lExtras[$lParsed.1]
  ^if($lExtras){
    $lJoined[^self._joinStrings[$lExtras][ ]]
    ^self.error[unrecognized arguments: $lJoined]
  }

  $result[$lParsed.0]

@parseKnownArgs[aArgs;aNamespace] -> [array] <apus.argparse.exit>
## Разбирает известные аргументы; возвращает [namespace; extras].
## aArgs[array|hash] — аргументы; если не массив/хеш — $request:argv без имени программы.
## aNamespace[hash] — предзаполненный Namespace; мутирует переданный хеш, иначе создаёт новый.
## Возвращает массив [namespace; extras]: $.0 — хеш Namespace, $.1 — массив лишних аргументов.
## В отличие от parseArgs, лишние аргументы возвращаются в extras, а не бросают ошибку.
## Бросает <apus.argparse.exit> при ошибке разбора (кроме лишних аргументов).
  $aNamespace[^if($aNamespace is hash){$aNamespace}{^hash::create[]}]

# шаг 0: defaults всех действий, у которых нет defaultSuppress
  ^self._setDefaults[$aNamespace]

  $lArgs[^self._normalizeArgs[$aArgs]]
# шаг 1: классифицируем аргументы и строим шаблон A/O/-
  $lOptionTuples[^hash::create[]]
  $lPatternParts[^A[]]
  $lMaxOption(-1)
  $lAfterDashes(false)

  ^lArgs.foreach[i;v]{
    ^if($lAfterDashes){
      ^lPatternParts.append[A]
    }{
      ^if($v eq "--"){
        ^lPatternParts.append[-]
        $lAfterDashes(true)
      }{
        $lParsed[^self._parseOptional[$v]]
        ^if($lParsed.isOption){
          $lOptionTuples.[$i][$lParsed.tuples]
          ^lPatternParts.append[O]
          $lMaxOption($i)
        }{
          ^lPatternParts.append[A]
        }
      }
    }
  }

  $lPattern[^lPatternParts.foreach[;v]{$v}[]]
  $lPositionals[^A[]]
  ^self._actions.foreach[k;v]{
    ^if(!$v.optionStrings){
      ^lPositionals.append[$k]
    }
  }

# шаг 2: идём по шаблону, чередуя позиционные и опции как CPython
  $lExtras[^A[]]
  $lSeen[^hash::create[]]
  $lStart(0)
  ^while($lStart <= $lMaxOption){
    $lNext($lStart)
    ^while($lNext <= $lMaxOption && !^lOptionTuples.contains[$lNext]){
      ^lNext.inc[]
    }

    ^if($lStart != $lNext){
      $lOldStart($lStart)
      $lStart[^self._consumePositionals[$lStart;$lArgs;$lPattern;$lPositionals;$aNamespace;$lSeen]]
      ^if($lStart > $lOldStart){
        ^continue[]
      }
    }

    ^if(!^lOptionTuples.contains[$lStart] && $lStart < $lNext){
      $lSlice[^lArgs.mid($lStart;$lNext - $lStart)]
      ^lSlice.foreach[;v]{
        ^lExtras.append[$v]
      }
      $lStart($lNext)
    }

    $lStart[^self._consumeOptional[$lStart;$lArgs;$lPattern;$lOptionTuples;$aNamespace;$lSeen;$lExtras]]
  }

  $lStop(^self._consumePositionals[$lStart;$lArgs;$lPattern;$lPositionals;$aNamespace;$lSeen])
  ^if($lStop < $lArgs){
    $lSlice[^lArgs.mid($lStop;$lArgs - $lStop)]
    ^lSlice.foreach[;v]{
      ^lExtras.append[$v]
    }
  }

# шаг 3: проверяем обязательные действия
  $lRequiredNames[^A[]]
  ^self._actions.foreach[k;v]{
    ^if(!^lSeen.contains[$k] && $v.required){
      ^lRequiredNames.append[^self._actionName[$v]]
    }
  }

  ^if($lRequiredNames){
    $lRequiredList[^self._joinStrings[$lRequiredNames][, ]]
    ^self.error[the following arguments are required: $lRequiredList]
  }

# шаг 4: строковые default невстреченных действий приводим к их type
  ^self._actions.foreach[k;v]{
    ^if(!^lSeen.contains[$k]){
      $lDefault[$v.default]
      ^if(def $lDefault && $lDefault is string && ^aNamespace.contains[$v.dest]){
        $lValue[$aNamespace.[$v.dest]]
        ^if($lValue eq $lDefault){
          $lConverted[^self._getValue[$v;$lDefault]]
          $aNamespace.[$v.dest][$lConverted]
        }
      }
    }
  }

  $result[^A[$aNamespace;$lExtras]]

@formatUsage[] -> []
## Возвращает строку usage в формате Python argparse; ничего не печатает.
  $result[usage: ]

  ^if(def $self.usage){
    $lUsageText[$self.usage]
    $lUsageText[^lUsageText.replace[%(prog)s;$self.prog]]
    ^return[${result}$lUsageText^#0A]
  }

  $result[${result}$self.prog]
  $lParts[^A[]]

  ^self._actions.foreach[;v]{
    ^if(!$v.isPositional){
      $lOption[$v.optionStrings.0]
      $lPart[$lOption]
      ^if($v.nargs ne "0"){
        $lPart[$lOption ^self._formatArgs[$v;^v.dest.upper[]]]
      }

      ^if(!$v.required){
        $lPart[[$lPart]]
      }

      ^lParts.append[$lPart]
    }
  }

  ^self._actions.foreach[;v]{
    ^if($v.isPositional){
      ^lParts.append[^self._formatArgs[$v;$v.dest]]
    }
  }

  ^if($lParts){
    $result[$result ^lParts.foreach[;v]{$v}[ ]]
  }

  $result[$result^#0A]

@formatHelp[] -> []
## Возвращает строку help в формате Python argparse; ничего не печатает.
  $result[^self.formatUsage[]]
  ^if(def $self.description){
    $lDescription[^self._fillText[^self._expandProgText[$self.description]]]
    $result[$result^#0A$lDescription^#0A]
  }

  $lPositionals[^A[]]
  $lOptionals[^A[]]
  ^self._actions.foreach[;v]{
    ^if($v.isPositional){
      ^lPositionals.append[$v]
    }{
      ^lOptionals.append[$v]
    }
  }

  $lMaxLength(0)
  ^lPositionals.foreach[;v]{
    $lInvocation[^self._formatActionInvocation[$v]]
    $lLength(^lInvocation.length[])
    ^lLength.inc(2)

    ^if($lLength > $lMaxLength){
      $lMaxLength($lLength)
    }
  }

  ^lOptionals.foreach[;v]{
    $lInvocation[^self._formatActionInvocation[$v]]
    $lLength(^lInvocation.length[])
    ^lLength.inc(2)

    ^if($lLength > $lMaxLength){
      $lMaxLength($lLength)
    }
  }

  $lHelpPosition($lMaxLength + 2)
  ^if($lHelpPosition > 24){
    $lHelpPosition(24)
  }

  ^if($lPositionals){
    $lItems[^lPositionals.foreach[;v]{^self._formatActionHelp[$v;$lHelpPosition]}]
    $result[$result^#0Apositional arguments:^#0A$lItems]
  }

  ^if($lOptionals){
    $lItems[^lOptionals.foreach[;v]{^self._formatActionHelp[$v;$lHelpPosition]}]
    $result[$result^#0Aoptions:^#0A$lItems]
  }

  ^if(def $self.epilog){
    $lEpilog[^self._fillText[^self._expandProgText[$self.epilog]]]
    $result[$result^#0A$lEpilog^#0A]
  }

@printUsage[] -> []
## Библиотечный вариант print_usage: возвращает строку, не печатает.
  $result[^self.formatUsage[]]

@printHelp[] -> []
## Библиотечный вариант print_help: возвращает строку, не печатает.
  $result[^self.formatHelp[]]

@error[aMessage] -> [] <apus.argparse.exit>
## Бросает apus.argparse.exit со статусом 2, usage и сообщением об ошибке.
## aMessage[string] — текст ошибки после "{prog}: error: ".
  ^throw[apus.argparse.exit;2;^self.formatUsage[]$self.prog: error: $aMessage^#0A]

@exit[aStatus;aMessage] -> [] <apus.argparse.exit>
## Бросает apus.argparse.exit.
## aStatus(0) — статус, попадает в source исключения.
## aMessage[string] — текст, попадает в comment исключения.
  ^throw[apus.argparse.exit;^aStatus.int(0);$aMessage]

@_stripPrefix[aValue] -> []
## Срезает все ведущие '-' (аналог lstrip(prefix_chars) в Python).
  $result[^aValue.trim[left;-]]

@_hashToArray[aHash;aSkipZero] -> [array]
## Превращает хеш с числовыми ключами в массив по возрастанию ключей.
## aSkipZero(true) — ключ 0 (имя программы в $request:argv) пропускается.
  $result[^hash::create[$aHash]]
  ^result.sort[k;](^k.int[])

  ^if($aSkipZero){
    $result[^result.select[k;]($k != 0)]
  }

  $result[^result.array[values]]

@_joinStrings[aItems;aSeparator] -> []
## Склеивает элементы массива через aSeparator.
  $result[^aItems.foreach[;v]{$v}[$aSeparator]]

@_spaces[aCount] -> []
## Возвращает строку из aCount пробелов.
  $result[^for[i](0;$aCount - 1){ }]

@_splitEquals[aArg] -> [$.prefix $.sep $.explicit]
## Делит строку опции по первому '=' на prefix, sep ('none', '=' или '') и explicit.
  $lPrefix[$aArg]
  $lSep[none]
  $lExplicit[]
  $lEqPos[^aArg.pos[=]]
  ^if($lEqPos >= 0){
    $lPrefix[^aArg.left($lEqPos)]
    $lSep[=]
    $lExplicit[^aArg.mid($lEqPos + 1)]
  }

  $result[
    $.prefix[$lPrefix]
    $.sep[$lSep]
    $.explicit[$lExplicit]
  ]

@_parseBoolOption[aValue;aDefault] -> []
## Приводит значение опции к bool: bool, "true"/"false"/"0"/число; отсутствующее -> aDefault.
  $result[^aValue.bool($aDefault)]
  ^if($aValue is string){
    $result(!($aValue eq "false" || $aValue eq "0" || $aValue eq ""))
  }

@_normalizeCollection[aValue] -> [array]
## Копирует массив или числовой хеш (choices) в обычный массив.
  $result[^A[]]

  ^switch(true){
    ^case($aValue is array){
      ^return[^array::copy[$aValue]]
    }
    ^case($aValue is hash){
      ^return[^self._hashToArray[$aValue](false)]
    }
  }

@_normalizeArgs[aArgs] -> [array]
## Приводит аргументы к массиву строк: массив, числовой хеш или $request:argv без [0].
  $result[^A[]]

  ^switch(true){
    ^case($aArgs is array){
      ^return[^array::copy[$aArgs]]
    }
    ^case($aArgs is hash){
      ^return[^self._hashToArray[$aArgs](true)]
    }
  }

  $result[^self._hashToArray[$request:argv](true)]

@_setDefaults[aNamespace] -> []
## Заполняет Namespace значениями default для действий без defaultSuppress.
  $result[]
  ^self._actions.foreach[;v]{
    ^if(!$v.defaultSuppress && !^aNamespace.contains[$v.dest]){
      $aNamespace.[$v.dest][$v.default]
    }
  }

@_charAt[aString;aPos] -> []
## Символ строки по позиции; за пределами строки — пустая строка.
  $result[]
  ^if($aPos < 0 || $aPos >= ^aString.length[]){
    ^return[]
  }

  $result[^aString.mid($aPos;1)]

@_isAllDigits[aString] -> []
## true, если строка непустая и состоит только из цифр [0-9].
  $result(^aString.match[$self._digitsRegex])

@_isNegativeNumber[aArg] -> []
## Проверяет, похож ли аргумент на отрицательное число (Python regex ^-\d+$|^-\d*\.\d+$).
  $result[]
  ^if(^aArg.left(1) ne "-"){
    ^return(false)
  }

  $lRest[^aArg.mid(1)]
  ^if(^self._isAllDigits[$lRest]){
    ^return(true)
  }

  $lDotChar[.]
  $lDot[^lRest.pos[$lDotChar]]
  ^if($lDot < 0){
    ^return(false)
  }

  $lBefore[^lRest.left($lDot)]
  $lAfter[^lRest.mid($lDot + 1)]

  ^if($lBefore ne "" && !^self._isAllDigits[$lBefore]){
    ^return(false)
  }

  ^if($lAfter eq "" || !^self._isAllDigits[$lAfter]){
    ^return(false)
  }

  $result(true)

@_hasNegativeNumberOptionals[] -> []
## Есть ли среди опций опции, похожие на отрицательные числа (тогда "-5" — опция).
  $result(false)
  ^self._optionActions.foreach[k;]{
    ^if(^self._isNegativeNumber[$k]){
      $result(true)
      ^break[]
    }
  }

@_parseOptional[aArg] -> [$.isOption $.tuples]
## Классифицирует аргумент: позиционный/значение или опция.
## Возвращает $.isOption и $.tuples (хеш кандидата или массив при неоднозначности; unknown=true — неизвестная опция).
## Учитывает точное совпадение, '=', allowAbbrev, короткие кластеры, отрицательные числа и пробелы.
  $result[$.isOption(false)]

  ^if($aArg eq ""){
    ^return[]
  }

  ^if(^aArg.left(1) ne "-"){
    ^return[]
  }

  ^if(^self._optionActions.contains[$aArg]){
    ^return[
      $.isOption(true)
      $.tuples[
        $.action[$self._optionActions.[$aArg]]
        $.optionString[$aArg]
        $.sep[none]
        $.explicit[]
      ]
    ]
  }

  ^if(^aArg.length[] == 1){
    ^return[]
  }

  $lEqPos[^aArg.pos[=]]
  ^if($lEqPos >= 0){
    $lPrefix[^aArg.left($lEqPos)]
    ^if(^self._optionActions.contains[$lPrefix]){
      $lExplicit[^aArg.mid($lEqPos + 1)]
      ^return[
        $.isOption(true)
        $.tuples[
          $.action[$self._optionActions.[$lPrefix]]
          $.optionString[$lPrefix]
          $.sep[=]
          $.explicit[$lExplicit]
        ]
      ]
    }
  }

  $lTuples[^self._getOptionTuples[$aArg]]
  ^if($lTuples){
    ^return[
      $.isOption(true)
      $.tuples[$lTuples]
    ]
  }

  ^if(^self._isNegativeNumber[$aArg]){
    $lHasNegative[^self._hasNegativeNumberOptionals[]]
    ^if(!$lHasNegative){
      ^return[]
    }
  }

  ^if(^aArg.pos[ ] >= 0){
    ^return[]
  }

  $result[
    $.isOption(true)
    $.tuples[
      $.unknown(true)
      $.optionString[$aArg]
      $.sep[none]
      $.explicit[]
    ]
  ]

@_getOptionTuples[aArg] -> [hash|array]
## Ищет варианты опции для --long (с allowAbbrev) и коротких кластеров.
## Возвращает хеш одного кандидата, массив кандидатов или пустой массив.
  $result[^A[]]
  $lArgLeftTwo[^aArg.left(2)]
  $lTwoDashes($lArgLeftTwo eq "--")
  $lParts[^self._splitEquals[$aArg]]
  $lPrefix[$lParts.prefix]
  $lSep[$lParts.sep]
  $lExplicit[$lParts.explicit]

  ^if($lTwoDashes){
    ^if($self._allowAbbrev){
      $lPrefixLength(^lPrefix.length[])
      ^self._optionActions.foreach[k;v]{
        ^if(^k.length[] >= $lPrefixLength && ^k.left($lPrefixLength) eq $lPrefix){
          ^result.append[
            $.action[$v]
            $.optionString[$k]
            $.sep[$lSep]
            $.explicit[$lExplicit]
          ]
        }
      }
    }
  }{
    $lShortPrefix[^aArg.left(2)]
    $lShortExplicit[^aArg.mid(2)]
    $lPrefixLength(^lPrefix.length[])
    ^self._optionActions.foreach[k;v]{
      ^if($k eq $lShortPrefix){
        ^result.append[
          $.action[$v]
          $.optionString[$k]
          $.sep[]
          $.explicit[$lShortExplicit]
        ]
      }{
        ^if($self._allowAbbrev && ^k.length[] >= $lPrefixLength && ^k.left($lPrefixLength) eq $lPrefix){
          ^result.append[
            $.action[$v]
            $.optionString[$k]
            $.sep[$lSep]
            $.explicit[$lExplicit]
          ]
        }
      }
    }
  }
  $lCount($result)
  ^if($lCount == 1){
    $lSingle[$result.0]
    $result[$lSingle]
  }

@_consumeNargs[aAction;aPattern;aPos;aIsOption] -> [$.ok $.n]
## Сколько символов шаблона съедает действие с позиции aPos при своём nargs.
## Возвращает $.ok и $.n; порядок символов соответствует regex-шаблонам CPython.
## Для опций допустимы только A/O, для позиционных — с учётом маркера "--" ("-").
  $result[]
  $lNargs[$aAction.nargs]
  $lFail[
    $.ok(false)
    $.n(0)
  ]

  ^if($lNargs eq "default"){
    $lChar[^self._charAt[$aPattern;$aPos]]
    ^if($aIsOption){
      ^if($lChar eq "A"){
        ^return[
          $.ok(true)
          $.n(1)
        ]
      }
      ^return[$lFail]
    }

    $lPos($aPos)
    ^while(^self._charAt[$aPattern;$lPos] eq "-"){
      ^lPos.inc[]
    }

    $lChar[^self._charAt[$aPattern;$lPos]]
    ^if($lChar eq "A"){
      ^lPos.inc[]
      ^while(^self._charAt[$aPattern;$lPos] eq "-"){
        ^lPos.inc[]
      }

      ^return[
        $.ok(true)
        $.n($lPos - $aPos)
      ]
    }
    ^return[$lFail]
  }

  ^if($lNargs eq "?"){
    ^if($aIsOption){
      ^if(^self._charAt[$aPattern;$aPos] eq "A"){
        ^return[
          $.ok(true)
          $.n(1)
        ]
      }
      ^return[
        $.ok(true)
        $.n(0)
      ]
    }

    $lPos($aPos)
    ^while(^self._charAt[$aPattern;$lPos] eq "-"){
      ^lPos.inc[]
    }
    ^if(^self._charAt[$aPattern;$lPos] eq "A"){
      ^lPos.inc[]
    }
    ^while(^self._charAt[$aPattern;$lPos] eq "-"){
      ^lPos.inc[]
    }

    ^return[
      $.ok(true)
      $.n($lPos - $aPos)
    ]
  }

  ^if($lNargs eq "*"){
    $lPos($aPos)
    ^if($aIsOption){
      ^while(^self._charAt[$aPattern;$lPos] eq "A"){
        ^lPos.inc[]
      }
    }{
      ^while(^self._charAt[$aPattern;$lPos] eq "A" || ^self._charAt[$aPattern;$lPos] eq "-"){
        ^lPos.inc[]
      }
    }

    ^return[
      $.ok(true)
      $.n($lPos - $aPos)
    ]
  }

  ^if($lNargs eq "+"){
    $lPos($aPos)
    $lMatched(0)
    ^if($aIsOption){
      ^while(^self._charAt[$aPattern;$lPos] eq "A"){
        ^lMatched.inc[]
        ^lPos.inc[]
      }
    }{
      ^while(^self._charAt[$aPattern;$lPos] eq "A" || ^self._charAt[$aPattern;$lPos] eq "-"){
        ^if(^self._charAt[$aPattern;$lPos] eq "A"){
          ^lMatched.inc[]
        }

        ^lPos.inc[]
      }
    }

    ^if($lMatched > 0){
      ^return[
        $.ok(true)
        $.n($lPos - $aPos)
      ]
    }
    ^return[$lFail]
  }

  ^if($lNargs eq "remainder"){
    $lLength(^aPattern.length[])
    ^return[
      $.ok(true)
      $.n($lLength - $aPos)
    ]
  }

  $lN(^lNargs.int(0))
  ^if($aIsOption){
    ^for[i](0;$lN - 1){
      $lCharPos($aPos + $i)
      $lChar[^self._charAt[$aPattern;$lCharPos]]
      ^if($lChar ne "A" && $lChar ne "O"){
        ^return[$lFail]
      }
    }

    ^return[
      $.ok(true)
      $.n($lN)
    ]
  }

  $lPos($aPos)
  ^for[i](0;$lN - 1){
    ^while(^self._charAt[$aPattern;$lPos] eq "-"){
      ^lPos.inc[]
    }

    ^if(^self._charAt[$aPattern;$lPos] ne "A"){
      ^return[$lFail]
    }

    ^lPos.inc[]
  }
  ^while(^self._charAt[$aPattern;$lPos] eq "-"){
    ^lPos.inc[]
  }

  $result[
    $.ok(true)
    $.n($lPos - $aPos)
  ]

@_nargsErrorMessage[aAction] -> []
## Текст ошибки Python для неподходящего числа аргументов действия.
  $result[]
  $lNargs[$aAction.nargs]
  ^switch[$lNargs]{
    ^case[default]{
      ^return[expected one argument]
    }
    ^case[?]{
      ^return[expected at most one argument]
    }
    ^case[+]{
      ^return[expected at least one argument]
    }
  }

  $lN(^lNargs.int(0))
  ^if($lN == 1){
    ^return[expected 1 argument]
  }

  $result[expected $lN arguments]

@_actionName[aAction] -> []
## Имя действия для сообщений: option-strings через '/', metavar или dest.
  $result[]
  ^if($aAction.optionStrings){
    ^return[^self._joinStrings[$aAction.optionStrings][/]]
  }

  ^if(def $aAction.metavar){
    ^return[$aAction.metavar]
  }

  $result[$aAction.dest]

@_failAction[aAction;aMessage] -> [] <apus.argparse.exit>
## Ошибка разбора аргумента: "argument <имя>: <текст>" через error[].
  $lName[^self._actionName[$aAction]]
  $lText[argument ${lName}: $aMessage]
  ^self.error[$lText]

@_ignoredExplicit[aAction;aExplicit] -> [] <apus.argparse.exit>
## Ошибка Python "ignored explicit argument '...'".
  ^self._failAction[$aAction;ignored explicit argument '$aExplicit']

@_removeAt[aArray;aIndex] -> []
## Удаляет элемент массива по индексу (индекс приводится к int для P3.remove).
  $result[]
  ^aArray.remove(^aIndex.int[])

@_matchesPositionalSlice[aAction;aPattern;aPos;aCount] -> []
## Проверяет, что срез шаблона длины aCount матчится nargs-шаблоном позиционного действия.
  $result[]
  $lNargs[$aAction.nargs]
  ^if($lNargs eq "remainder"){
    ^return(true)
  }

  $lSlice[^aPattern.mid($aPos;$aCount)]
  $lA(0)
  $lLength(^lSlice.length[])
  ^for[i](0;$lLength - 1){
    $lChar[^lSlice.mid($i;1)]
    ^if($lChar eq "A"){
      ^lA.inc[]
    }{
      ^if($lChar ne "-"){
        ^return(false)
      }
    }
  }

  ^switch[$lNargs]{
    ^case[default]{
      ^return($lA == 1)
    }
    ^case[?]{
      ^return($lA <= 1)
    }
    ^case[*]{
      ^return(true)
    }
    ^case[+]{
      ^return($lA >= 1)
    }
  }

  $lN(^lNargs.int(0))
  $result($lA == $lN)

@_possiblePositionalCounts[aAction;aPattern;aPos] -> [array]
## Возвращает возможные длины среза для позиционного действия от большего к меньшему
## (по одному символу A на аргумент, '-' — маркер "--").
  $result[^A[]]
  $lLength(^aPattern.length[])
  $lMax($lLength - $aPos)
  ^if($aAction.nargs ne "remainder"){
    $lNextO[^aPattern.pos[O]($aPos)]
    ^if($lNextO >= 0){
      $lMax($lNextO - $aPos)
    }
  }
  ^for[i](0;$lMax){
    $lCount($lMax - $i)
    ^if(^self._matchesPositionalSlice[$aAction;$aPattern;$aPos]($lCount)){
      ^result.append[$lCount]
    }
  }

@_matchPositionalsRec[aPositionals;aIndex;aCount;aPattern;aPos;aCounts] -> [$.ok $.counts $.end]
## Backtracking-матчинг последовательности позиционных действий.
## Перебирает возможные длины срезов жадно (как regex CPython), откатываясь при неудаче.
  $result[]
  ^if($aIndex >= $aCount){
    ^return[
      $.ok(true)
      $.counts[$aCounts]
      $.end($aPos)
    ]
  }

  $lActionIndex[$aPositionals.[$aIndex]]
  $lAction[$self._actions.[$lActionIndex]]
  $lPossible[^self._possiblePositionalCounts[$lAction;$aPattern;$aPos]]
  ^lPossible.foreach[;v]{
    ^aCounts.append[$v]
    $lNextPos($aPos + $v)
    $lChild[^self._matchPositionalsRec[$aPositionals]($aIndex + 1)($aCount)[$aPattern]($lNextPos)[$aCounts]]
    ^if($lChild.ok){
      ^return[$lChild]
    }

    $lDropped[^aCounts.pop[]]
  }

  $result[$.ok(false)]

@_matchActionsPartial[aPositionals;aPattern;aCount] -> [$.ok $.counts $.end]
## Пробует сматчить префикс из aCount позиционных действий; возвращает $.ok, $.counts, $.end.
  $result[]
  $lTryCount($aCount)
  ^while($lTryCount > 0){
    $lCounts[^A[]]
    $lMatch[^self._matchPositionalsRec[$aPositionals](0)($lTryCount)[$aPattern](0)[$lCounts]]
    ^if($lMatch.ok){
      $lMatchCounts[$lMatch.counts]
      $lEnd($lMatch.end)
      ^if($lEnd < ^aPattern.length[] && ^self._charAt[$aPattern;$lEnd] eq "O"){
        $lLastIndex($lMatchCounts - 1)
        ^while($lMatchCounts && $lMatchCounts.[$lLastIndex] == 0){
          ^self._removeAt[$lMatchCounts;$lLastIndex]
          ^lLastIndex.dec[]
        }
      }

      ^return[
        $.ok(true)
        $.counts[$lMatchCounts]
        $.end($lEnd)
      ]
    }

    ^lTryCount.dec[]
  }

  $result[$.ok(false)]

@_consumePositionals[aStart;aArgs;aPattern;aPositionals;aNamespace;aSeen] -> []
## Съедает столько позиционных аргументов, сколько матчится с начала aStart.
## Снимает "--" из значений, применяет действия и удаляет разобранные позиционные из aPositionals.
## Возвращает новую позицию в aArgs.
  $result[]
  ^if(!$aPositionals){
    ^return($aStart)
  }

  $lSelectedPattern[^aPattern.mid($aStart)]
  $lCounts[^A[]]
  $lFound(false)
  $lTryCount($aPositionals)
  ^while($lTryCount > 0){
    $lMatch[^self._matchActionsPartial[$aPositionals;$lSelectedPattern]($lTryCount)]
    ^if($lMatch.ok){

#     хвостовые нулевые срезы уже сняты в _matchActionsPartial, как в CPython
      $lCounts[^array::copy[$lMatch.counts]]
      $lFound(true)
      ^break[]
    }

    ^lTryCount.dec[]
  }

  ^if($lFound){
    $lPos($aStart)

    ^lCounts.foreach[;v]{
      $lActionIndex[$aPositionals.0]
      $lAction[$self._actions.[$lActionIndex]]
      $lArgCount($v)
      $lActionArgs[^aArgs.mid($lPos;$lArgCount)]

      ^if($lAction.nargs ne "remainder"){
        $lDashSearch(0)
        $lDashFound(false)
        ^while($lDashSearch < $lActionArgs){
          $lPossibleDash[$lActionArgs.[$lDashSearch]]
          ^if($lPossibleDash eq "--"){
            ^self._removeAt[$lActionArgs;$lDashSearch]
            $lDashFound(true)
            ^break[]
          }

          ^lDashSearch.inc[]
        }
      }

      ^self._takeAction[$lActionIndex;$lAction;$lActionArgs;[];$aNamespace;$aSeen]
      ^lPos.inc($lArgCount)
      ^self._removeAt[$aPositionals](0)
    }

    ^return($lPos)
  }

  $result($aStart)

@_consumeOptional[aStartIndex;aArgs;aPattern;aOptionTuples;aNamespace;aSeen;aExtras] -> []
## Разбирает одну опцию на позиции aStartIndex: --opt=value, -n5, короткие кластеры,
## неизвестные опции (в aExtras) и аргументы действия. Возвращает новую позицию.
  $result[]
  $lTuples[$aOptionTuples.[$aStartIndex]]

  ^if($lTuples is array){
    $lMatchItems[^A[]]
    ^lTuples.foreach[;v]{
      ^lMatchItems.append[$v.optionString]
    }

    $lMatches[^self._joinStrings[$lMatchItems][, ]]
    $lArg[$aArgs.[$aStartIndex]]
    ^self.error[ambiguous option: $lArg could match $lMatches]
  }

  $lTuple[$lTuples]
  ^if($lTuple.unknown){
    ^aExtras.append[$aArgs.[$aStartIndex]]
    ^return($aStartIndex + 1)
  }

  $lActionIndex[$lTuple.action]
  $lOptionString[$lTuple.optionString]
  $lSep[$lTuple.sep]
  $lExplicit[$lTuple.explicit]
  $lActionTuples[^A[]]
  $lStop($aStartIndex + 1)
  $lSinglePattern[A]
  $lLoop(true)

  ^while($lLoop){
    $lAction[$self._actions.[$lActionIndex]]
    ^if($lSep ne "none"){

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
        $lBadSeparator($lSep eq "=" || $lExplicitFirst eq "-")
        ^if($lBadSeparator){
          ^self._ignoredExplicit[$lAction;$lExplicit]
        }

#       короткий кластер -abc: символы без аргументов режем по одной опции
        ^lActionTuples.append[
          $.actionIndex[$lActionIndex]
          $.args[^A[]]
          $.optionString[$lOptionString]
        ]
        $lChar[^lOptionString.left(1)]
        $lNewOptionString[${lChar}$lExplicitFirst]
        ^if(^self._optionActions.contains[$lNewOptionString]){
          $lActionIndex[$self._optionActions.[$lNewOptionString]]
          $lAction[$self._actions.[$lActionIndex]]
          $lExplicit[^lExplicit.mid(1)]
          ^if($lExplicit eq ""){
            $lSep[none]
            $lExplicit[]
          }{
            ^if(^lExplicit.left(1) eq "="){
              $lSep[=]
              $lExplicit[^lExplicit.mid(1)]
            }{
              $lSep[]
            }
          }
        }{
          $lRest[${lChar}$lExplicit]
          ^aExtras.append[$lRest]
          $lStop($aStartIndex + 1)
          $lLoop(false)
        }
      }{
        ^if($lArgCount == 1){
          $lStop($aStartIndex + 1)
          $lActionArgs[^A[$lExplicit]]
          ^lActionTuples.append[
            $.actionIndex[$lActionIndex]
            $.args[$lActionArgs]
            $.optionString[$lOptionString]
          ]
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
        $lActionArgs[^aArgs.mid($lArgsStart;$lArgCount)]
        $lStop($lArgsStart + $lArgCount)
        ^lActionTuples.append[
          $.actionIndex[$lActionIndex]
          $.args[$lActionArgs]
          $.optionString[$lOptionString]
        ]
        $lLoop(false)
      }{
        $lErrMessage[^self._nargsErrorMessage[$lAction]]
        ^self._failAction[$lAction;$lErrMessage]
      }
    }
  }

  ^lActionTuples.foreach[;v]{
    $lAction[$self._actions.[$v.actionIndex]]
    ^self._takeAction[$v.actionIndex;$lAction;$v.args;$v.optionString;$aNamespace;$aSeen]
  }

  $result($lStop)

@_getValue[aAction;aRaw] -> [string|int|double|bool|array|hash]
## Приводит сырую строку к типу действия: str, int (с '_' как в Python), double,
## либо вызывает method-junction кастомного type. Ошибки — через _failAction.
  $result[]
  $lType[$aAction.type]
  ^if($lType is junction){
    $lValue[]

    ^try{
      $lValue[^lType[$aRaw]]
    }{
      ^if($exception.type eq "apus.argparse.argumentTypeError"){
        $exception.handled(true)
        $lMessage[$exception.source]
        ^if(!def $lMessage){
          $lMessage[$exception.comment]
        }

        ^self._failAction[$aAction;$lMessage]
      }
    }

    ^return[$lValue]
  }

  ^if($lType eq "str"){
    ^return[$aRaw]
  }

  ^if($lType eq "int"){
    $lTrimmed[^aRaw.trim[both]]
    ^if(^lTrimmed.match[$self._intRegex] > 0){
      $lEmpty[]
      $lClean[^lTrimmed.replace[_;$lEmpty]]
      $lValue(^lClean.int(0))
      ^return($lValue)
    }

    ^self._failAction[$aAction;invalid int value: '$aRaw']
  }

  ^if($lType eq "double"){
    $lTrimmed[^aRaw.trim[both]]
    ^if(^lTrimmed.match[$self._doubleRegex] > 0){
      $lEmpty[]
      $lClean[^lTrimmed.replace[_;$lEmpty]]
      $lValue(^lClean.double(0))
      ^return($lValue)
    }

    $lLower[^lTrimmed.lower[]]
    $lUnsigned[$lLower]
    ^if(^lUnsigned.left(1) eq "+" || ^lUnsigned.left(1) eq "-"){
      $lUnsigned[^lUnsigned.mid(1)]
    }

    ^if($lUnsigned eq "inf" || $lUnsigned eq "infinity" || $lUnsigned eq "nan"){
      $lValue(^lTrimmed.double(0))
      ^return($lValue)
    }

    ^self._failAction[$aAction;invalid float value: '$aRaw']
  }

  ^self._failAction[$aAction;unknown type: $lType]

@_valueToString[aValue] -> []
## Строковое представление значения для сообщений (True/False, массивы и скаляры).
  $result[]

  ^switch(true){
    ^case($aValue is bool){
      ^if($aValue){
        ^return[True]
      }
      ^return[False]
    }
    ^case($aValue is array){
      ^return[^self._joinStrings[$aValue][,]]
    }
  }

  $result[$aValue]

@_valuesEqual[aFirst;aSecond] -> []
## Сравнение значений с учётом типа (bool/string/числа) для choices.
  $result[]

  ^switch(true){
    ^case($aFirst is bool || $aSecond is bool){
      ^return($aFirst is bool && $aSecond is bool && ($aFirst && $aSecond || !$aFirst && !$aSecond))
    }
    ^case($aFirst is string || $aSecond is string){
      ^return($aFirst is string && $aSecond is string && $aFirst eq $aSecond)
    }
  }

  $result($aFirst == $aSecond)

@_checkValue[aAction;aValue] -> [] <apus.argparse.exit>
## Проверяет значение по choices и бросает Python-совместимую ошибку invalid choice.
  $result[]
  $lChoices[$aAction.choices]
  ^if(!($lChoices is array)){
    ^return[]
  }

  $lMatch(false)
  ^lChoices.foreach[;v]{
    $lEqual[^self._valuesEqual[$v;$aValue]]
    ^if($lEqual){
      $lMatch(true)
      ^break[]
    }
  }

  ^if($lMatch){
    ^return[]
  }

  $lChoiceItems[^A[]]
  ^lChoices.foreach[;v]{
    $lChoiceString[^self._valueToString[$v]]
    ^lChoiceItems.append['$lChoiceString']
  }

  $lChoicesList[^self._joinStrings[$lChoiceItems][, ]]
  $lValueString[^self._valueToString[$aValue]]
  ^self._failAction[$aAction;invalid choice: '$lValueString' (choose from $lChoicesList)]

@_getValues[aAction;aArgStrings] -> [string|int|double|bool|array|hash]
## Преобразует сырые строки действия в значение(я) с учётом nargs, const, default и choices.
  $result[]
  $lNargs[$aAction.nargs]
  ^if(!$aArgStrings && $lNargs eq "?"){
    $lValue[]
    ^if($aAction.optionStrings){
      $lValue[$aAction.const]
    }{
      $lValue[$aAction.default]
    }

    ^if(def $lValue && $lValue is string){
      $lValue[^self._getValue[$aAction;$lValue]]
    }

    ^return[$lValue]
  }

  ^if(!$aArgStrings && $lNargs eq "*" && !$aAction.optionStrings){
    $lValue[$aAction.default]
    ^if(!def $lValue){
      $lValue[^A[]]
    }

    ^return[$lValue]
  }

  ^if($aArgStrings == 1 && ($lNargs eq "default" || $lNargs eq "?")){
    $lValue[^self._getValue[$aAction;$aArgStrings.0]]
    ^self._checkValue[$aAction;$lValue]
    ^return[$lValue]
  }

  $lValues[^A[]]
  ^aArgStrings.foreach[;v]{
    $lValue[^self._getValue[$aAction;$v]]
    ^lValues.append[$lValue]

    ^if($lNargs ne "remainder"){
      ^self._checkValue[$aAction;$lValue]
    }
  }

  $result[$lValues]

@_takeAction[aActionIndex;aAction;aArgStrings;aOptionString;aNamespace;aSeen] -> [] <apus.argparse.exit>
## Применяет действие к Namespace: store/storeConst/storeTrue/storeFalse/append/
## appendConst/count/help/version; отмечает действие в aSeen.
  $result[]
  $aSeen.[$aActionIndex](true)
  $lValues[^self._getValues[$aAction;$aArgStrings]]
  $lActionName[$aAction.action]
  ^if($lActionName eq "help"){
    $lHelpText[^self.formatHelp[]]
    ^self.exit[0;$lHelpText]
  }

  ^if($lActionName eq "version"){
    $lVersionText[$aAction.version]
    $lVersionText[^lVersionText.replace[%(prog)s;$self.prog]]
    $lMessage[$lVersionText^#0A]
    ^self.exit[0;$lMessage]
  }

# help/version печатают в Python и завершают процесс; здесь — exit-исключение
  $lDest[$aAction.dest]

  ^if($lActionName eq "store"){
    $aNamespace.[$lDest][$lValues]
    ^return[]
  }

  ^if($lActionName eq "storeConst" || $lActionName eq "storeTrue" || $lActionName eq "storeFalse"){
    $aNamespace.[$lDest][$aAction.const]
    ^return[]
  }

  ^if($lActionName eq "append" || $lActionName eq "appendConst"){
    $lCurrent[]
    ^if(^aNamespace.contains[$lDest]){
      $lCurrent[$aNamespace.[$lDest]]
    }

    $lItems[^A[]]
    ^if($lCurrent is array){
      $lItems[^array::copy[$lCurrent]]
    }

    ^if($lActionName eq "append"){
      ^lItems.append[$lValues]
    }{
      ^lItems.append[$aAction.const]
    }

    $aNamespace.[$lDest][$lItems]
    ^return[]
  }

  ^if($lActionName eq "count"){
    $lCurrent(0)
    ^if(^aNamespace.contains[$lDest]){
      $lCurrentValue[$aNamespace.[$lDest]]
      ^if(def $lCurrentValue){
        $lCurrent($lCurrentValue)
      }
    }

    $lNewCount($lCurrent + 1)
    $aNamespace.[$lDest][$lNewCount]
    ^return[]
  }

@_expandProgText[aText] -> []
## Подставляет %(prog)s в текст description/epilog/help (как Python).
  $result[$aText]
  $result[^result.replace[%(prog)s;$self.prog]]

@_fillText[aText] -> []
## Сворачивает пробелы и переносит текст по ширине _width (description/epilog).
  $result[^self._wrapText[^aText.trim[both];$self._width]]

@_wrapText[aText;aWidth] -> []
## Жадный перенос слов по ширине aWidth, возвращает строку с \n.
  $lLines[^A[]]
  $lCurrent[]
  $lWords[^self._splitWords[$aText]]
  ^lWords.foreach[;v]{
    $lWordLength(^v.length[])

    ^if($lCurrent eq ""){
      $lCurrent[$v]
    }{
      $lCurrentLength(^lCurrent.length[])
      ^if($lCurrentLength + 1 + $lWordLength > $aWidth){
        ^lLines.append[$lCurrent]
        $lCurrent[$v]
      }{
        $lCurrent[$lCurrent $v]
      }
    }
  }

  ^if($lCurrent ne ""){
    ^lLines.append[$lCurrent]
  }

  ^if(!$lLines){
    ^lLines.append[]
  }

  $result[^lLines.foreach[;v]{$v}[^#0A]]

@_splitWords[aText] -> [array]
## Разбивает текст по пробельным символам на массив слов.
  $lWords[^A[]]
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
      $lCurrent[${lCurrent}$lChar]
    }

    ^lIndex.inc[]
  }

  ^if($lCurrent ne ""){
    ^lWords.append[$lCurrent]
  }

  $result[$lWords]

@_metavar[aAction;aDefault] -> []
## Metavar действия: явный, {choices} или значение по умолчанию (DEST/имя).
  $result[]
  ^if(def $aAction.metavar){
    ^return[$aAction.metavar]
  }

  ^if($aAction.choices is array){
    $lNames[^aAction.choices.foreach[;v]{^self._valueToString[$v]}[,]]
    ^return[{$lNames}]
  }

  $result[$aDefault]

@_formatArgs[aAction;aDefaultMetavar] -> []
## Форматирует аргументы действия для usage/help по nargs (как Python _format_args).
  $result[]
  $lNargs[$aAction.nargs]
  $lMetavar[^self._metavar[$aAction;$aDefaultMetavar]]

  ^switch[$lNargs]{
    ^case[default]{
      ^return[$lMetavar]
    }
    ^case[0]{
      ^return[]
    }
    ^case[?]{
      ^return[[$lMetavar]]
    }
    ^case[*]{
      ^return[[$lMetavar ...]]
    }
    ^case[+]{
      ^return[$lMetavar [$lMetavar ...]]
    }
    ^case[remainder]{
      ^return[...]
    }
  }

  $lN(^lNargs.int(0))
  $result[^for[i](0;$lN - 1){$lMetavar}[ ]]

@_formatActionInvocation[aAction] -> []
## Заголовок действия в help: опции через ", " и аргументы; для позиционного — metavar.
  $result[]
  ^if($aAction.isPositional){
    ^return[^self._metavar[$aAction;$aAction.dest]]
  }

  $lInvocation[^self._joinStrings[$aAction.optionStrings][, ]]
  ^if($aAction.nargs ne "0"){
    $lArgs[^self._formatArgs[$aAction;^aAction.dest.upper[]]]
    $lInvocation[$lInvocation $lArgs]
  }

  $result[$lInvocation]

@_formatActionHelp[aAction;aHelpPosition] -> []
## Строка действия в секции help с выравниванием колонки help и переносом текста.
  $result[]
  $lInvocation[^self._formatActionInvocation[$aAction]]
  $lActionWidth($aHelpPosition - 4)
  $lHelpWidth($self._width - $aHelpPosition)
  ^if($lHelpWidth < 11){
    $lHelpWidth(11)
  }
  $lHeader[  $lInvocation]
  $lHelpText[$aAction.help]
  ^if(!def $lHelpText){
    ^return[$lHeader^#0A]
  }

  $lHelpText[^self._expandProgText[$lHelpText]]
  $lInvocationLength(^lInvocation.length[])
  $lFirstIndent(0)
  ^if($lInvocationLength <= $lActionWidth){
    $lPadding($lActionWidth - $lInvocationLength + 2)
    $lSpaces[^self._spaces($lPadding)]
    $lHeader[  ${lInvocation}$lSpaces]
  }{
    $lHeader[  $lInvocation^#0A]
    $lFirstIndent($aHelpPosition)
  }

  $lHelpLines[^self._splitHelpLines[$lHelpText]($lHelpWidth)]
  $lOut[^A[]]
  ^lHelpLines.foreach[i;v]{
    ^if($i == 0 && $lFirstIndent > 0){
      $lSpaces2[^self._spaces($lFirstIndent)]
      ^lOut.append[${lSpaces2}$v]
    }{
      ^if($i == 0){
        ^lOut.append[$v]
      }{
        $lSpaces2[^self._spaces($aHelpPosition)]
        ^lOut.append[${lSpaces2}$v]
      }
    }
  }

  $lLinesText[^lOut.foreach[;v]{$v}[^#0A]]
  $result[${lHeader}$lLinesText^#0A]

@_splitHelpLines[aText;aWidth] -> [array]
## Переносит help-текст по ширине и возвращает массив строк.
  $lWrapped[^self._wrapText[$aText;$aWidth]]
  $lLines[^A[]]
  $lCurrent[]
  $lLength(^lWrapped.length[])
  $lIndex(0)
  ^while($lIndex < $lLength){
    $lChar[^lWrapped.mid($lIndex;1)]
    ^if($lChar eq "^#0A"){
      ^lLines.append[$lCurrent]
      $lCurrent[]
    }{
      $lCurrent[${lCurrent}$lChar]
    }

    ^lIndex.inc[]
  }

  ^lLines.append[$lCurrent]
  $result[$lLines]
