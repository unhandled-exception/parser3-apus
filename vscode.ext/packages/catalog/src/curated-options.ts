/**
 * Явные индексы option-аргументов встроенных методов каталога.
 *
 * Индекс — позиция аргумента в плоском списке параметров вызова (`call.parameters`),
 * а не номер параметра в единственной сигнатуре: у перегруженных методов и
 * групповых форм (`[nameless]{data}[options]`) option-хеш стоит на разных
 * позициях. Без явных индексов используется прежнее правило: именованный
 * option-параметр, иначе `parameters.length`.
 */
export const CURATED_OPTION_ARGUMENT_INDEXES: Readonly<
  Record<string, Readonly<Record<string, readonly number[]>>>
> = {
  MAIN: {
    use: [1],
  },
  file: {
    create: [1, 3],
    load: [2, 3],
  },
  string: {
    save: [1, 2],
  },
  table: {
    create: [1, 2],
    load: [1, 2],
    save: [1, 2],
  },
};
