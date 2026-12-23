## Сервисный класс
## Вторая строка класса
@CLASS
HashServices
@OPTIONS
locals

@baseFields[]
  $self.baseFields[
    $.hvs[$.name[ХВС] $.shortName[ХВС] $.post[hvs] $.nested[$.deep[1]]]
    $.gvs[$.name[ГВС] $.shortName[ГВС] $.post[gvs] $.nested[$.deep[2]]]
  ]

## Основной метод
## Вторая строка метода
@run[] ## хвостовой комментарий
  ^self.baseFields.foreach[k;v]{
    $v.post
    $v.shortName
    $v.nested.deep
    $k
    ^self.baseFields.foreach[k;inner]{
      $inner.name
      $v.name
      $k
    }
  }

@hashRun[]
  $h[^hash::create[$.alpha[$.x[1]] $.beta[$.x[2]]]]
  ^h.foreach[k;v]{
    $v.x
  }

## Документированный метод
## Вторая строка documented
@documented[aParam] ## хвост метода
  $result[$aParam]

@caller[]
  $result[^self.documented[1]]

@main[]
  $x(^apus/crypto:aesGenKey[])

@objectRun[]
  $items[$.first[^HashItem::create[]]]
  ^items.foreach[k;v]{
    $v.value
  }

@unknownRun[]
  $u[$aOptions.unknown]
  ^u.foreach[k;v]{
    $v.field
  }

@tableRun[]
  $t[^table::create{col
1}]
  ^t.foreach[k;v]{
    $v.col
  }

@opsRun[]
  $cond[^if(1){1}{2}]
