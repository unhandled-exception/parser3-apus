@CLASS
Demo

@OPTIONS
locals

@collect[aKey;aValue]
## Собирает значения.
  $result[]

@combined[aFirst;aSecond]
## Объединяет аргументы.
  $result[]

@static:build[aItem;aOptions]
## Создаёт объект.
  $result[]

@create[aOptions]
## Конструктор.
  $result[]

@calls[]
  ^self.collect[first;second]
  ^self.collect[]
  ^self.combined[first][$.opts]
  ^Demo:build[item][$.opts]
  ^Demo::create[]
  ^if(condition){then}
  ^apus/crypto:aesEncrypt[data;secret]
  ^string.match[pattern;gi]
  ^file::cgi[filename]
  ^self.combined[a^;b;second]
  ^self.combined[^[a^]b^];second]
  ^self.combined[^@^"^:^#41;second]
  ^self.combined[a^(b^)c;second]
  ^self.combined[^^($prefix|^string.mid($i;1))+^$;second]
  ^self.combined[^regex::create[\s*,\s*;g];;v]
  ^self.combined[first;;v]
  ^self.combined["a;b";second]
  ^if("hello ;" eq x){}
# ^self.collect[
