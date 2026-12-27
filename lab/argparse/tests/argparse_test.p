@USE
../argparse.p

@CLASS
TestApusArgparse

@BASE
pfTestCase

@OPTIONS
locals

@setUp[]
  $self.parser[^apusArgparse::create[$.prog[prog] $.addHelp(false)]]

@joinArray[aArray;aSeparator]
## Склеивает элементы массива через разделитель (для проверки массивов в assertEq).
  $result[^aArray.foreach[;v]{$v}[$aSeparator]]

@parseExit[aArgs]
## Запускает parseArgs и ловит apus.argparse.exit: возвращает type/source/comment или parsed.
  $result[^hash::create[]]
  $result.type[]
  $result.source[]
  $result.comment[]

  ^try{
    $lParsed[^self.parser.parseArgs[$aArgs]]
    $result.parsed[$lParsed]
  }{
    $exception.handled(true)
    $result.type[$exception.type]
    $result.source[$exception.source]
    $result.comment[$exception.comment]
  }

@testStoreTrue[]
## storeTrue: с флагом поле true, без флага — false.
  ^self.parser.addArgument[--verbose;$.action[storeTrue]]

  $lNamespace[^self.parser.parseArgs[^A[--verbose]]]

  ^self.assertTrue($lNamespace.verbose)

@testStorePositionalAndEmptyDefault[]
## store-опция без значения даёт пустую строку; позиционный аргумент получает своё значение.
  ^self.parser.addArgument[--foo]
  ^self.parser.addArgument[file]

  $lNamespace[^self.parser.parseArgs[^A[bar]]]

  ^self.assertNotDef[$lNamespace.foo]
  ^self.assertEq[$lNamespace.file;bar]

  $lNamespace2[^self.parser.parseArgs[^A[--foo;x;bar]]]

  ^self.assertEq[$lNamespace2.foo;x]
  ^self.assertEq[$lNamespace2.file;bar]

@testTypesAndDefaultConversion[]
## type int/double/str и приведение строкового default к type.
  ^self.parser.addArgument[--num;$.type[int] $.default[42]]
  ^self.parser.addArgument[--ratio;$.type[double]]
  ^self.parser.addArgument[--name]

  $lNamespace[^self.parser.parseArgs[^A[--ratio;2.5;--name;bob]]]

  ^self.assertNumEq[$lNamespace.num;42]
  ^self.assertNumEq[$lNamespace.ratio;2.5]
  ^self.assertEq[$lNamespace.name;bob]

  $lNamespace2[^self.parser.parseArgs[^A[--num;7;--ratio;1.25]]]

  ^self.assertNumEq[$lNamespace2.num;7]
  ^self.assertNumEq[$lNamespace2.ratio;1.25]

@testOptionFormsAndClusters[]
## Формы --long=value, --long value, -n5 и короткий кластер -vb.
  ^self.parser.addArgument[-v;--verbose;$.action[storeTrue]]
  ^self.parser.addArgument[-b;$.action[storeTrue]]
  ^self.parser.addArgument[-n;$.type[int]]
  ^self.parser.addArgument[--long]

  $lNamespace[^self.parser.parseArgs[^A[-vb;--long=value;-n5]]]

  ^self.assertTrue($lNamespace.verbose)
  ^self.assertTrue($lNamespace.b)
  ^self.assertNumEq[$lNamespace.n;5]
  ^self.assertEq[$lNamespace.long;value]

  $lNamespace2[^self.parser.parseArgs[^A[--verbose;--long;other;-n;9]]]

  ^self.assertTrue($lNamespace2.verbose)
  ^self.assertEq[$lNamespace2.long;other]
  ^self.assertNumEq[$lNamespace2.n;9]

@testDoubleDashPositional[]
## Всё после "--" считается позиционным значением, даже если похоже на опцию.
  ^self.parser.addArgument[-v;$.action[storeTrue]]
  ^self.parser.addArgument[file]

  $lNamespace[^self.parser.parseArgs[^A[-v;--;-x]]]

  ^self.assertTrue($lNamespace.v)
  ^self.assertEq[$lNamespace.file;-x]

@testActions[]
## Действия count, append, appendConst, storeConst, storeFalse и их default.
  ^self.parser.addArgument[-v;$.action[count]]
  ^self.parser.addArgument[--tag;$.action[append]]
  ^self.parser.addArgument[--const;$.action[appendConst] $.const[X]]
  ^self.parser.addArgument[--mode;$.action[storeConst] $.const[m]]
  ^self.parser.addArgument[--no;$.action[storeFalse]]

  $lNamespace[^self.parser.parseArgs[^A[]]]

  ^self.assertNotDef[$lNamespace.v]
  ^self.assertNotDef[$lNamespace.tag]
  ^self.assertNotDef[$lNamespace.const]
  ^self.assertNotDef[$lNamespace.mode]
  ^self.assertTrue($lNamespace.no)

  $lNamespace2[^self.parser.parseArgs[^A[-vvv;--tag;a;--tag;b;--const;--const;--mode;--no]]]

  ^self.assertNumEq[$lNamespace2.v;3]
  ^self.assertEq[^self.joinArray[$lNamespace2.tag;,];a,b]
  ^self.assertEq[^self.joinArray[$lNamespace2.const;,];X,X]
  ^self.assertEq[$lNamespace2.mode;m]
  ^self.assertFalse($lNamespace2.no)

@testNargs[]
## nargs +, 2, ? и remainder вместе с choices, const и default.
  ^self.parser.addArgument[--items;$.nargs[+] $.choices[^A[a;b;c]]]
  ^self.parser.addArgument[--pair;$.nargs(2) $.type[int]]
  ^self.parser.addArgument[--maybe;$.nargs[?] $.const[C] $.default[D]]
  ^self.parser.addArgument[--rest;$.nargs[remainder]]

  $lNamespace[^self.parser.parseArgs[^A[--items;a;b;--pair;1;2;--maybe;--rest;--x;y;--items;a]]]

  ^self.assertEq[^self.joinArray[$lNamespace.items;,];a,b]
  ^self.assertEq[^self.joinArray[$lNamespace.pair;,];1,2]
  ^self.assertEq[$lNamespace.maybe;C]
  ^self.assertEq[^self.joinArray[$lNamespace.rest;,];--x,y,--items,a]

  $lNamespace2[^self.parser.parseArgs[^A[--maybe;x]]]

  ^self.assertEq[$lNamespace2.maybe;x]

  $lNamespace3[^self.parser.parseArgs[^A[]]]

  ^self.assertEq[$lNamespace3.maybe;D]

@testPositionalNargs[]
## Позиционный nargs *: собирает значения, пустой default — пустой массив.
  ^self.parser.addArgument[files;$.nargs[*]]

  $lNamespace[^self.parser.parseArgs[^A[a;b;c]]]

  ^self.assertEq[^self.joinArray[$lNamespace.files;,];a,b,c]

  $lNamespace2[^self.parser.parseArgs[^A[]]]

  ^self.assertTrue($lNamespace2.files is array)
  ^self.assertTrue(!$lNamespace2.files)

  $lNamespace3[^self.parser.parseArgs[^A[]]]

  ^self.assertTrue($lNamespace3.files is array)

@testParseKnownArgsExtras[]
## parseKnownArgs возвращает массив [namespace; extras] с неизвестными аргументами.
  ^self.parser.addArgument[-v;$.action[storeTrue]]

  $lResult[^self.parser.parseKnownArgs[^A[-v;--unknown;x]]]

  ^self.assertTrue($lResult is array)
  ^self.assertTrue($lResult.0.v)
  ^self.assertEq[^self.joinArray[$lResult.1;,];--unknown,x]

@testArgsInputForms[]
## Входные формы parseArgs: массив, числовой хеш (ключ 0 пропускается), пустой массив, существующий namespace.
  ^self.parser.addArgument[-v;$.action[storeTrue]]
  ^self.parser.addArgument[file]
  ^self.parser.addArgument[--count;$.type[int] $.default[1]]
  $lArray[^A[-v;x]]

  $lParsedArray[^self.parser.parseArgs[$lArray]]

  ^self.assertEq[$lParsedArray.file;x]

  $lHash[^hash::create[]]
  $lHash.0[ignoredProg]
  $lHash.1[-v]
  $lHash.2[y]

  $lNamespace[^self.parser.parseArgs[$lHash]]

  ^self.assertTrue($lNamespace.v)
  ^self.assertEq[$lNamespace.file;y]

  $lHash2[^hash::create[]]
  $lHash2.1[z]

  $lParsedHash2[^self.parser.parseArgs[$lHash2]]

  ^self.assertEq[$lParsedHash2.file;z]

  $lEmptyParser[^apusArgparse::create[$.prog[prog] $.addHelp(false)]]
  ^lEmptyParser.addArgument[--flag;$.action[storeTrue]]
  $lEmpty[^A[]]

  $lNamespaceEmpty[^lEmptyParser.parseArgs[$lEmpty]]

  ^self.assertFalse($lNamespaceEmpty.flag)

  $lExisting[^hash::create[]]
  $lExisting.foo[keep]

  $lReturned[^self.parser.parseArgs[$lArray;$lExisting]]

  ^self.assertTrue($lReturned is hash)
  ^self.assertEq[$lReturned.foo;keep]
  ^self.assertEq[$lExisting.file;x]

@testRequiredError[]
## Золотая ошибка обязательной опции: the following arguments are required: -n/--num.
  ^self.parser.addArgument[-n;--num;$.type[int] $.required(true)]
  ^self.parser.addArgument[src]
  ^self.parser.addArgument[dst]

  $lResult[^self.parseExit[^A[a;b]]]

  ^self.assertEq[$lResult.type;apus.argparse.exit]
  ^self.assertEq[$lResult.source;2]
  ^self.assertEq[$lResult.comment;usage: prog -n NUM src dst
prog: error: the following arguments are required: -n/--num
]

@testChoicesError[]
## Золотая ошибка choices: invalid choice со списком допустимых значений.
  ^self.parser.addArgument[--color;$.choices[^A[red;green;blue]]]

  $lResult[^self.parseExit[^A[--color;yelow]]]

  ^self.assertEq[$lResult.type;apus.argparse.exit]
  ^self.assertEq[$lResult.source;2]
  ^self.assertEq[$lResult.comment;usage: prog [--color {red,green,blue}]
prog: error: argument --color: invalid choice: 'yelow' (choose from 'red', 'green', 'blue')
]

@testInvalidIntError[]
## Золотая ошибка type=int: invalid int value.
  ^self.parser.addArgument[-n;--num;$.type[int] $.required(true)]

  $lResult[^self.parseExit[^A[-n;x]]]

  ^self.assertEq[$lResult.comment;usage: prog -n NUM
prog: error: argument -n/--num: invalid int value: 'x'
]

@testUnrecognizedError[]
## Золотая ошибка лишнего аргумента: unrecognized arguments.
  ^self.parser.addArgument[-n;--num;$.type[int] $.required(true)]

  $lResult[^self.parseExit[^A[-n;1;--bogus]]]

  ^self.assertEq[$lResult.comment;usage: prog -n NUM
prog: error: unrecognized arguments: --bogus
]

@testMissingValueError[]
## Золотая ошибка опции без значения: expected one argument.
  ^self.parser.addArgument[-n;--num;$.type[int] $.required(true)]

  $lResult[^self.parseExit[^A[-n]]]

  ^self.assertEq[$lResult.comment;usage: prog -n NUM
prog: error: argument -n/--num: expected one argument
]

@testNargsErrors[]
## Золотые ошибки нехватки аргументов: expected at least one argument и expected 2 arguments.
  ^self.parser.addArgument[--items;$.nargs[+]]
  ^self.parser.addArgument[--pair;$.nargs(2)]

  $lResult[^self.parseExit[^A[--items]]]

  ^self.assertEq[$lResult.comment;usage: prog [--items ITEMS [ITEMS ...]] [--pair PAIR PAIR]
prog: error: argument --items: expected at least one argument
]

  $lResult2[^self.parseExit[^A[--pair;1]]]

  ^self.assertEq[$lResult2.comment;usage: prog [--items ITEMS [ITEMS ...]] [--pair PAIR PAIR]
prog: error: argument --pair: expected 2 arguments
]

@testFormatUsageAndHelp[]
## Золотые строки formatUsage и formatHelp с позиционным аргументом и опциями.
  ^self.parser.addArgument[-v;--verbose;$.action[storeTrue] $.help[verbose output]]
  ^self.parser.addArgument[--count;$.type[int] $.default[1] $.help[count it]]
  ^self.parser.addArgument[file;$.help[input file]]

  ^self.assertEq[^self.parser.formatUsage[];usage: prog [-v] [--count COUNT] file
]
  ^self.assertEq[^self.parser.formatHelp[];usage: prog [-v] [--count COUNT] file

positional arguments:
  file           input file

options:
  -v, --verbose  verbose output
  --count COUNT  count it
]

@testFormatHelpWithDescription[]
## Золотой help с description, epilog и опцией --foo FOO.
  $lParser[^apusArgparse::create[$.prog[prog] $.description[My description.] $.epilog[My epilog.]]]
  ^lParser.addArgument[--foo;$.metavar[FOO] $.help[foo help]]

  ^self.assertEq[^lParser.formatHelp[];usage: prog [-h] [--foo FOO]

My description.

options:
  -h, --help  show this help message and exit
  --foo FOO   foo help

My epilog.
]

@testHelpAndVersionActions[]
## --help и --version бросают apus.argparse.exit со статусом 0 и золотым текстом.
  $self.parser[^apusArgparse::create[$.prog[prog]]]
  ^self.parser.addArgument[--version;$.action[version] $.version[%(prog)s 1.0]]

  $lHelpResult[^self.parseExit[^A[--help]]]

  ^self.assertEq[$lHelpResult.type;apus.argparse.exit]
  ^self.assertEq[$lHelpResult.source;0]
  ^self.assertEq[$lHelpResult.comment;usage: prog [-h] [--version]

options:
  -h, --help  show this help message and exit
  --version   show program's version number and exit
]

  $lVersionResult[^self.parseExit[^A[--version]]]

  ^self.assertEq[$lVersionResult.type;apus.argparse.exit]
  ^self.assertEq[$lVersionResult.source;0]
  ^self.assertEq[$lVersionResult.comment;prog 1.0
]

@testAbbreviationsAndErrors[]
## Сокращение --for до --force и золотая ошибка ambiguous option для --fo.
  ^self.parser.addArgument[--foo]
  ^self.parser.addArgument[--force;$.action[storeTrue]]

  $lNamespace[^self.parser.parseArgs[^A[--for]]]

  ^self.assertTrue($lNamespace.force)

  $lResult[^self.parseExit[^A[--fo]]]

  ^self.assertEq[$lResult.type;apus.argparse.exit]
  ^self.assertEq[$lResult.source;2]
  ^self.assertEq[$lResult.comment;usage: prog [--foo FOO] [--force]
prog: error: ambiguous option: --fo could match --foo, --force
]

@testAllowAbbrevFalse[]
## При allowAbbrev=false сокращение --verb считается неизвестным аргументом.
  $self.parser[^apusArgparse::create[$.prog[prog] $.addHelp(false) $.allowAbbrev(false)]]
  ^self.parser.addArgument[--verbose;$.action[storeTrue]]

  $lResult[^self.parseExit[^A[--verb]]]

  ^self.assertEq[$lResult.type;apus.argparse.exit]
  ^self.assertEq[$lResult.comment;usage: prog [--verbose]
prog: error: unrecognized arguments: --verb
]

@testIgnoredExplicitAndUnknownCluster[]
## Явное значение у флага даёт ignored explicit argument; неизвестный -x в кластере -vx уходит в extras.
  ^self.parser.addArgument[-v;$.action[storeTrue]]
  ^self.parser.addArgument[--verbose;$.action[storeTrue]]

  $lResult[^self.parseExit[^A[-v=x]]]

  ^self.assertEq[$lResult.comment;usage: prog [-v] [--verbose]
prog: error: argument -v: ignored explicit argument 'x'
]

  $lResult2[^self.parseExit[^A[--verbose=x]]]

  ^self.assertEq[$lResult2.comment;usage: prog [-v] [--verbose]
prog: error: argument --verbose: ignored explicit argument 'x'
]

  $lResult3[^self.parseExit[^A[-vx]]]

  ^self.assertEq[$lResult3.comment;usage: prog [-v] [--verbose]
prog: error: unrecognized arguments: -x
]

@testNegativeNumberPositional[]
## Отрицательное число -5 не считается опцией и идёт позиционному type=int.
  ^self.parser.addArgument[n;$.type[int]]

  $lNamespace[^self.parser.parseArgs[^A[-5]]]

  ^self.assertNumEq[$lNamespace.n;-5]

@testPositionalNargsForms[]
## Позиционные nargs ? с default, + после обязательного и фиксированный nargs 2.
  $lParser[^apusArgparse::create[$.prog[prog] $.addHelp(false)]]
  ^lParser.addArgument[opt;$.nargs[?] $.default[fallback]]

  $lNamespace[^lParser.parseArgs[^A[]]]

  ^self.assertEq[$lNamespace.opt;fallback]

  $lNamespace2[^lParser.parseArgs[^A[value]]]

  ^self.assertEq[$lNamespace2.opt;value]

  $lParser2[^apusArgparse::create[$.prog[prog] $.addHelp(false)]]
  ^lParser2.addArgument[one]
  ^lParser2.addArgument[rest;$.nargs[+]]

  $lNamespace3[^lParser2.parseArgs[^A[a;b;c]]]

  ^self.assertEq[$lNamespace3.one;a]
  ^self.assertEq[^self.joinArray[$lNamespace3.rest;,];b,c]

  $lParser3[^apusArgparse::create[$.prog[prog] $.addHelp(false)]]
  ^lParser3.addArgument[pair;$.nargs(2) $.type[int]]

  $lNamespace4[^lParser3.parseArgs[^A[1;2]]]

  ^self.assertEq[^self.joinArray[$lNamespace4.pair;,];1,2]

@testEmptyParserAndCustomUsage[]
## Парсер без аргументов: usage/help из одного prog; явная опция usage.
  $self.parser[^apusArgparse::create[$.prog[prog] $.addHelp(false)]]

  ^self.assertEq[^self.parser.formatUsage[];usage: prog
]
  ^self.assertEq[^self.parser.formatHelp[];usage: prog
]

  $lParser[^apusArgparse::create[$.prog[prog] $.addHelp(false) $.usage[%(prog)s [-x] custom]]]

  ^self.assertEq[^lParser.formatUsage[];usage: prog [-x] custom
]

@testPrintErrorExitMethods[]
## printHelp/printUsage возвращают те же строки; error[] и exit[] бросают apus.argparse.exit.
  ^self.parser.addArgument[-v;$.action[storeTrue]]

  ^self.assertEq[^self.parser.printUsage[];usage: prog [-v]
]
  ^self.assertEq[^self.parser.printHelp[];usage: prog [-v]

options:
  -v
]

  $lError[^hash::create[]]

  ^try{
    ^self.parser.error[boom]
  }{
    $exception.handled(true)
    $lError.type[$exception.type]
    $lError.source[$exception.source]
    $lError.comment[$exception.comment]
  }

  ^self.assertEq[$lError.type;apus.argparse.exit]
  ^self.assertEq[$lError.source;2]
  ^self.assertEq[$lError.comment;usage: prog [-v]
prog: error: boom
]

  $lExit[^hash::create[]]

  ^try{
    ^self.parser.exit[3;bye]
  }{
    $exception.handled(true)
    $lExit.type[$exception.type]
    $lExit.source[$exception.source]
    $lExit.comment[$exception.comment]
  }

  ^self.assertEq[$lExit.type;apus.argparse.exit]
  ^self.assertEq[$lExit.source;3]
  ^self.assertEq[$lExit.comment;bye]

@testDefaultProgAndArgsFromRequest[]
## prog по умолчанию — basename $request:argv.0; parseArgs[] берёт аргументы из $request:argv без [0].
  $lParser[^apusArgparse::create[$.addHelp(false)]]
  ^lParser.addArgument[--flag;$.action[storeTrue]]
  $lProg[^file:basename[$request:argv.0]]
  $lExpected[usage: $lProg [--flag]
]

  ^self.assertEq[^lParser.formatUsage[];$lExpected]

  ^if(^request:argv.count[] > 1){
#   Раннер передаёт свои аргументы; parseArgs[] обязан увидеть их в $request:argv.
    $lExit[^self.parseExit[$void]]
    ^self.assertEq[$lExit.type;apus.argparse.exit]
    ^self.assertEq[$lExit.source;2]
  }{
    $lNamespace[^lParser.parseArgs[]]
    ^self.assertFalse($lNamespace.flag)
  }

@testCustomType[]
## Свой type-junction возвращает значение; ArgumentTypeError становится ошибкой разбора.
  $lHelper[^apusArgparseTestHelper::create[]]
  $lFn[$lHelper.parsePort]
  ^self.parser.addArgument[--port;$.type[$lFn]]

  $lNamespace[^self.parser.parseArgs[^A[--port;8080]]]

  ^self.assertNumEq[$lNamespace.port;8081]

  $lBadFn[$lHelper.reject]
  $lParser2[^apusArgparse::create[$.prog[prog] $.addHelp(false)]]
  ^lParser2.addArgument[--bad;$.type[$lBadFn]]
  $lResult[^hash::create[]]

  ^try{
    ^lParser2.parseArgs[^A[--bad;x]]
  }{
    $exception.handled(true)
    $lResult.type[$exception.type]
    $lResult.comment[$exception.comment]
  }

  ^self.assertEq[$lResult.type;apus.argparse.exit]
  ^self.assertEq[$lResult.comment;usage: prog [--bad BAD]
prog: error: argument --bad: custom bad
]

@testCustomTypeCommentFallback[]
## Сообщение apus.argparse.type.invalid берётся из comment, если он задан.
  $lHelper[^apusArgparseTestHelper::create[]]
  $lFn[$lHelper.rejectWithComment]
  ^self.parser.addArgument[--bad;$.type[$lFn]]
  $lResult[^hash::create[]]

  ^try{
    ^self.parser.parseArgs[^A[--bad;x]]
  }{
    $exception.handled(true)
    $lResult.type[$exception.type]
    $lResult.source[$exception.source]
    $lResult.comment[$exception.comment]
  }

  ^self.assertEq[$lResult.type;apus.argparse.exit]
  ^self.assertEq[$lResult.source;2]
  ^self.assertEq[$lResult.comment;usage: prog [--bad BAD]
prog: error: argument --bad: comment only
]

@testCustomTypeLegacyTypePropagates[]
## Старый тип apus.argparse.argumentTypeError больше не перехватывается и пробрасывается как есть.
  $lHelper[^apusArgparseTestHelper::create[]]
  $lFn[$lHelper.rejectLegacy]
  ^self.parser.addArgument[--bad;$.type[$lFn]]
  $lResult[^hash::create[]]

  ^try{
    ^self.parser.parseArgs[^A[--bad;x]]
  }{
    $exception.handled(true)
    $lResult.type[$exception.type]
    $lResult.source[$exception.source]
  }

  ^self.assertEq[$lResult.type;apus.argparse.argumentTypeError]
  ^self.assertEq[$lResult.source;legacy bad]

@testLongHelpWrapping[]
## Длинный help переносится по ширине 78 с выравниванием колонки.
  ^self.parser.addArgument[--foo;$.help[this is a long help text that should wrap around the limit of the help formatter because it is definitely longer than eighty characters in total]]

  ^self.assertEq[^self.parser.formatHelp[];usage: prog [--foo FOO]

options:
  --foo FOO  this is a long help text that should wrap around the limit of the
             help formatter because it is definitely longer than eighty
             characters in total
]

@testPositionalNargsHelp[]
## Золотой help для позиционных nargs ?, + и фиксированного N.
  ^self.parser.addArgument[a;$.nargs[?] $.help[optional file]]
  ^self.parser.addArgument[b;$.nargs[+] $.help[many]]
  ^self.parser.addArgument[c;$.nargs(2) $.help[two]]

  ^self.assertEq[^self.parser.formatHelp[];usage: prog [a] b [b ...] c c

positional arguments:
  a  optional file
  b  many
  c  two
]

@testIntegerChoices[]
## choices с type=int: значение 2 входит в choices [1; 2].
  ^self.parser.addArgument[--color;$.type[int] $.choices[^A[1;2]]]

  $lNamespace[^self.parser.parseArgs[^A[--color;2]]]

  ^self.assertNumEq[$lNamespace.color;2]

@testAddArgumentTicketSyntax[]
## Синтаксис addArgument с несколькими хешами опций через ";".
  ^self.parser.addArgument[-v;--verbose;$.action[storeTrue];$.help[verbose output]]

  $lNamespace[^self.parser.parseArgs[^A[-v]]]

  ^self.assertTrue($lNamespace.verbose)
  ^self.assertEq[^self.parser.formatHelp[];usage: prog [-v]

options:
  -v, --verbose  verbose output
]

@testOptionStarNargs[]
## nargs * у опции: без значений пустой массив, со значениями — массив значений.
  ^self.parser.addArgument[--tag;$.nargs[*]]

  $lNamespace[^self.parser.parseArgs[^A[--tag]]]

  ^self.assertTrue($lNamespace.tag is array)
  ^self.assertTrue(!$lNamespace.tag)

  $lNamespace2[^self.parser.parseArgs[^A[--tag;a;b]]]

  ^self.assertEq[^self.joinArray[$lNamespace2.tag;,];a,b]

@testNargsQuestionExplicit[]
## nargs ?: явное --maybe=value и default при отсутствии опции.
  ^self.parser.addArgument[--maybe;$.nargs[?] $.const[C] $.default[D]]

  $lNamespace[^self.parser.parseArgs[^A[--maybe=value]]]

  ^self.assertEq[$lNamespace.maybe;value]

  $lNamespace2[^self.parser.parseArgs[^A[]]]

  ^self.assertEq[$lNamespace2.maybe;D]

@testCustomTypeOtherExceptionPropagates[]
## Не-ArgumentTypeError исключение своего type пробрасывается без подмены на exit.
  $lHelper[^apusArgparseTestHelper::create[]]
  $lFn[$lHelper.explode]
  ^self.parser.addArgument[--boom;$.type[$lFn]]
  $lType[]

  ^try{
    ^self.parser.parseArgs[^A[--boom;x]]
  }{
    $exception.handled(true)
    $lType[$exception.type]
  }

  ^self.assertEq[$lType;boom]

@testDestRuleAndLiteralRemainder[]
## dest-правило --dry-run -> dry_run; литерал nargs[...] равен remainder.
  ^self.parser.addArgument[--dry-run]
  ^self.parser.addArgument[--rest;$.nargs[...]]

  $lNamespace[^self.parser.parseArgs[^A[--dry-run;x;--rest;a;--foo]]]

  ^self.assertEq[$lNamespace.dry_run;x]
  ^self.assertEq[^self.joinArray[$lNamespace.rest;,];a,--foo]

@testDoubleDashAfterOptionNargs[]
## "--" после опции с nargs + не попадает в значения: остаток уходит в unrecognized arguments.
  ^self.parser.addArgument[--items;$.nargs[+]]

  $lResult[^self.parseExit[^A[--items;a;--;b]]]

  ^self.assertEq[$lResult.type;apus.argparse.exit]
  ^self.assertEq[$lResult.source;2]
  ^self.assertEq[$lResult.comment;usage: prog [--items ITEMS [ITEMS ...]]
prog: error: unrecognized arguments: -- b
]

@testProgExpansionInTexts[]
## Подстановка %(prog)s в description, epilog и help действия.
  $lParser[^apusArgparse::create[$.prog[prog] $.addHelp(false) $.description[desc %(prog)s] $.epilog[epi %(prog)s]]]
  ^lParser.addArgument[--foo;$.help[help for %(prog)s]]

  ^self.assertEq[^lParser.formatHelp[];usage: prog [--foo FOO]

desc prog

options:
  --foo FOO  help for prog

epi prog
]

@testNumericUnderscores[]
## int/double с подчёркиваниями как в Python и ошибка invalid int value для 1__0.
  ^self.parser.addArgument[--num;$.type[int]]
  ^self.parser.addArgument[--ratio;$.type[double]]

  $lNamespace[^self.parser.parseArgs[^A[--num;1_000;--ratio;1_000.5_0]]]

  ^self.assertNumEq[$lNamespace.num;1000]
  ^self.assertNumEq[$lNamespace.ratio;1000.5]

  $lResult[^self.parseExit[^A[--num;1__0]]]

  ^self.assertEq[$lResult.type;apus.argparse.exit]
  ^self.assertEq[$lResult.comment;usage: prog [--num NUM] [--ratio RATIO]
prog: error: argument --num: invalid int value: '1__0'
]

@testOptionalPositionalBeforeRequired[]
## Backtracking позиционных: a?/a* перед обязательным b отдают значение b.
  $lParser[^apusArgparse::create[$.prog[prog] $.addHelp(false)]]
  ^lParser.addArgument[a;$.nargs[?]]
  ^lParser.addArgument[b]

  $lNamespace[^lParser.parseArgs[^A[x]]]

  ^self.assertNotDef[$lNamespace.a]
  ^self.assertEq[$lNamespace.b;x]

  $lParser2[^apusArgparse::create[$.prog[prog] $.addHelp(false)]]
  ^lParser2.addArgument[a;$.nargs[*]]
  ^lParser2.addArgument[b]

  $lNamespace2[^lParser2.parseArgs[^A[x]]]

  ^self.assertTrue($lNamespace2.a is array)
  ^self.assertTrue(!$lNamespace2.a)
  ^self.assertEq[$lNamespace2.b;x]

@testUnknownClusterWithKnownOption[]
## Кластер -vx: известный -v применяется, неизвестный -x попадает в extras.
  ^self.parser.addArgument[-v;$.action[storeTrue]]
  ^self.parser.addArgument[file;$.nargs[?]]

  $lResult[^self.parser.parseKnownArgs[^A[-vx;file]]]

  ^self.assertTrue($lResult.0.v)
  ^self.assertEq[$lResult.0.file;file]
  ^self.assertEq[^self.joinArray[$lResult.1;,];-x]

@testExplicitDestAndMetavar[]
## Явные dest и metavar перекрывают значения по умолчанию в Namespace и help.
  ^self.parser.addArgument[--dry-run;$.dest[custom] $.metavar[DRY] $.help[run without writing]]

  $lNamespace[^self.parser.parseArgs[^A[--dry-run;yes]]]

  ^self.assertEq[$lNamespace.custom;yes]
  ^self.assertFalse(^lNamespace.contains[dry_run])
  ^self.assertEq[^self.parser.formatHelp[];usage: prog [--dry-run DRY]

options:
  --dry-run DRY  run without writing
]

@testInvalidDoubleError[]
## Ошибка типа double: нечисловое значение даёт apus.argparse.exit с usage-телом.
  ^self.parser.addArgument[--ratio;$.type[double]]
  $lResult[^self.parseExit[^array::create[--ratio;x]]]
  ^self.assertEq[$lResult.type;apus.argparse.exit]
  ^self.assertEq[$lResult.comment;usage: prog [--ratio RATIO]
prog: error: argument --ratio: invalid float value: 'x'
]

@testEmptyChoicesAndExplicitEmptyValue[]
## Пустой choices и явное пустое значение: пустая строка принимается, не-choice падает.
  ^self.parser.addArgument[--name]
  ^self.parser.addArgument[--color;$.choices[^A[]]]
  $lNamespace[^self.parser.parseArgs[^A[--name=]]]
  ^self.assertTrue($lNamespace.name eq "")
  $lResult[^self.parseExit[^A[--color;red]]]
  ^self.assertEq[$lResult.type;apus.argparse.exit]
  ^self.assertEq[$lResult.comment;usage: prog [--name NAME] [--color {}]
prog: error: argument --color: invalid choice: 'red' (choose from )
]

@testChoicesArrayValueToString[]
## Массив в choices: formatHelp показывает metavar {a,b,c} и {red,green,blue}; ветка массивов _valueToString склеивает значения через "," (как metavar списка choices).
  $lParser[^apusArgparse::create[$.prog[prog]]]
  ^lParser.addArgument[--color;$.choices[^A[red;green;blue]]]
  ^lParser.addArgument[--names;$.nargs[*] $.choices[^A[a;b;c]]]

  $lHelp[^lParser.formatHelp[]]
  ^self.assertTrue(^lHelp.pos[{red,green,blue}] >= 0)
  ^self.assertTrue(^lHelp.pos[{a,b,c}] >= 0)

  ^self.assertEq[^lParser._valueToString[^A[a;b]];a,b]

@testCreateWithoutOptions[]
## create[] без опций: prog из $request:argv.0, -h/--help добавляется по умолчанию.
  $lParser[^apusArgparse::create[]]
  $lUsage[^lParser.formatUsage[]]

  ^self.assertEq[$lParser.prog;^file:basename[$request:argv.0]]
  ^self.assertTrue(^lUsage.match[-h])

@testParseArgsMutatesNamespace[]
## parseArgs дополняет переданный Namespace и возвращает его же.
  ^self.parser.addArgument[--name]

  $lNamespace[$.preset[keep]]
  $lResult[^self.parser.parseArgs[^A[--name;bob];$lNamespace]]

  ^self.assertEq[$lResult.name;bob]
  ^self.assertEq[$lResult.preset;keep]
  ^self.assertEq[$lNamespace.name;bob]

@testConflictingOptionStringGolden[]
## Повторный option-string — ошибка времени объявления с телом как в CPython.
  ^self.parser.addArgument[-v;$.action[storeTrue]]

  $lResult[^hash::create[]]
  ^try{
    ^self.parser.addArgument[-v;$.action[storeTrue]]
  }{
    $exception.handled(true)
    $lResult.type[$exception.type]
    $lResult.source[$exception.source]
    $lResult.comment[$exception.comment]
  }

  ^self.assertEq[$lResult.type;apus.argparse.exit]
  ^self.assertEq[$lResult.source;2]
  ^self.assertEq[$lResult.comment;usage: prog [-v]
prog: error: argument -v: conflicting option string: -v
]

@testSameDestDifferentStringsOk[]
## Разные option-string с общим dest не конфликтуют.
  ^self.parser.addArgument[--foo;$.dest[shared]]
  ^self.parser.addArgument[--bar;$.dest[shared]]

  $lNamespace[^self.parser.parseArgs[^A[--foo;one]]]

  ^self.assertEq[$lNamespace.shared;one]

  $lNamespace2[^self.parser.parseArgs[^A[--bar;two]]]

  ^self.assertEq[$lNamespace2.shared;two]

#--------------------------------------------------------------------------------------------------

@CLASS
apusArgparseTestHelper

@OPTIONS
locals

@create[]

@parsePort[aValue]
## Тестовый тип-преобразователь: int(aValue)+1 (для error-callback пути type).
  $lValue(^aValue.int(0))
  $result($lValue + 1)

@reject[aValue]
## Тестовый error-callback: бросает apus.argparse.type.invalid с "custom bad".
  ^throw[apus.argparse.type.invalid;custom bad]

@rejectWithComment[aValue]
## Тестовый error-callback: бросает apus.argparse.type.invalid с сообщением только в comment.
  ^throw[$.type[apus.argparse.type.invalid] $.comment[comment only]]

@rejectLegacy[aValue]
## Тестовый error-callback: бросает старый тип apus.argparse.argumentTypeError.
  ^throw[apus.argparse.argumentTypeError;legacy bad]

@explode[aValue]
## Тестовый error-callback: бросает "boom" для exception-пути error[].
  ^throw[boom;bad value]
