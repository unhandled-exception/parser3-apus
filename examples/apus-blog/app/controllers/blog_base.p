@USE
pf2/lib/web/controllers.p

@CLASS
BlogBaseController

## Базовый контроллер блога с аквиловским autoRoutes: маршруты задаются в именах методов.

@BASE
pfController

@OPTIONS
locals

@create[aOptions]
  ^BASE:create[$aOptions]
  $self.autoRoutes(false)
  $self.__autoRoutesProcessed(false)

@processRequest[aAction;aRequest;aOptions] -> [$.action[] $.request[] $.prefix[] $.response[] $.processor[]]
  ^if($self.autoRoutes && !$self.__autoRoutesProcessed){
    ^self.__detectRoutes[]
  }
  $result[^BASE:processRequest[$aAction;$aRequest;$aOptions]]

@__detectRoutes[]
## Разбирает имена методов вида @/route/{var}<method> ~ alias и регистрирует маршруты.
  $result[]
  $self.__autoRoutesProcessed(true)

  $lRouterMethodRe[^regex::create[^^(/\S*?)\s*(?:<(\S+?)>)?\s*(?:~\s*(\S+?))?^$][x]]
  $lFixRoutesVarRe[^regex::create[({.+?})][g]]

  $lMethods[^reflection:methods[$self.CLASS_NAME;$.reverse(false)]]
  ^lMethods.foreach[m;]{
    $lMethodDef[^m.match[$lRouterMethodRe]]
    $lRoute[$lMethodDef.1]
    $lName[$lMethodDef.3]
    $lHTTPMethod[^lMethodDef.2.trim[]]

    ^if($lMethodDef){
      ^self.router.assign[^lRoute.match[$lFixRoutesVarRe][]{:$match.1};
        $.call[$m]
      ][
        $.as[^ifdef[$lName]{$lRoute}]
        ^if(def $lHTTPMethod){
          $.httpMethod[$lHTTPMethod]
        }
      ]
    }
  }
