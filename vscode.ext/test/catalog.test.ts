import * as cp from 'child_process';
import * as fs from 'fs';
import * as os from 'os';
import * as path from 'path';
import { afterEach, describe, expect, it } from 'vitest';
import {
  CatalogManager,
  generateBuiltinCatalog,
  generateBuiltinSource,
  loadCatalog,
  mergeLayers,
  validateCatalog,
  validateLayer,
} from '@parser3-apus/catalog';

const root = path.resolve(__dirname, '..');
const tmpDirs: string[] = [];
function tmpDir(): string {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'p3-catalog-'));
  tmpDirs.push(dir);
  return dir;
}
afterEach(() => {
  for (const dir of tmpDirs.splice(0)) fs.rmSync(dir, { recursive: true, force: true });
});

const userCatalogDir = (): string => path.join(root, 'packages', 'catalog', 'src');

describe('catalog schema and validation', () => {
  it('generates a valid builtin catalog with expected classes and presets', () => {
    const builtin = JSON.parse(fs.readFileSync(path.join(userCatalogDir(), 'builtin.json'), 'utf8'));
    expect(validateLayer(builtin).ok).toBe(true);
    const crypto = builtin.classes.find((c: { name: string }) => c.name === 'apus/crypto');
    const cryptoMethodNames = crypto.methods.map((m: { name: string }) => m.name);
    for (const oldName of [
      'aes-encrypt',
      'aes-decrypt',
      'aes-genkey',
      'genpassword',
      'argon2id-crypt',
      'argon2id-verify',
      'openssl-version',
      'p3c-info',
      'aesGenKey',
      'p3cInfo',
      'argon2idCrypt',
      'argon2idVerify',
      'opensslVersion',
      'versions',
      'gostAvailable',
    ]) {
      expect(cryptoMethodNames).not.toContain(oldName);
    }
    expect(crypto.methods).toEqual(
      expect.arrayContaining([
        expect.objectContaining({ name: 'aesEncrypt', callSyntax: 'static', arity: { min: 2, max: 3 } }),
        expect.objectContaining({ name: 'genKey', callSyntax: 'static', arity: { min: 0, max: 1 } }),
        expect.objectContaining({ name: 'digest', callSyntax: 'static', arity: { min: 2, max: 3 } }),
        expect.objectContaining({ name: 'tokenInfo', callSyntax: 'static', arity: { min: 1, max: 1 } }),
        expect.objectContaining({ name: 'argonCrypt', callSyntax: 'static', arity: { min: 1, max: 2 } }),
        expect.objectContaining({ name: 'argonVerify', callSyntax: 'static', arity: { min: 2, max: 2 } }),
        expect.objectContaining({ name: 'gostEncrypt', callSyntax: 'static', arity: { min: 2, max: 3 } }),
        expect.objectContaining({ name: 'gostDecrypt', callSyntax: 'static', arity: { min: 2, max: 3 } }),
      ]),
    );
    const legacy = builtin.classes.find((c: { name: string }) => c.name === 'apus/legacy');
    expect(legacy.methods.map((m: { name: string }) => m.name)).toEqual(
      expect.arrayContaining(['pgAESEncrypt', 'pgAESDecrypt', 'pg-aes-encrypt', 'pg-aes-decrypt']),
    );
    expect(legacy.methods.length).toBe(4);
    const intClass = builtin.classes.find((c: { name: string }) => c.name === 'int');
    expect(intClass.methods.find((m: { name: string }) => m.name === '++')).toMatchObject({
      callSyntax: 'dynamic',
      arity: { min: 0, max: 0 },
    });
    expect(intClass.methods.find((m: { name: string }) => m.name === 'inc')).toMatchObject({
      arity: { min: 0, max: 1 },
    });
    const table = builtin.classes.find((c: { name: string }) => c.name === 'table');
    expect(table.methods.find((m: { name: string }) => m.name === 'set')).toMatchObject({
      aliasOf: 'create',
    });
    expect(builtin.classes.find((c: { name: string }) => c.name === 'MAIN').methods.find(
      (m: { name: string }) => m.name === 'rem',
    )).toMatchObject({ flags: ['withoutFrame'] });
    expect(builtin.classes.find((c: { name: string }) => c.name === 'void')).toMatchObject({ base: 'string' });
    expect(builtin.classes.find((c: { name: string }) => c.name === 'form')).toMatchObject({
      id: 'class.form',
      methods: [],
    });
    expect(builtin.sqlRules.map((r: { id: string }) => r.id)).toEqual(
      expect.arrayContaining([
        'parser3.builtin.sql',
        'parser-ru.sql-library',
        'pf2.sql-connection',
        'pf2.sql-orm-options',
        'pf2.sql-orm-options-string',
        'pf2.sql-orm-aggregate',
        'pf2.sql-orm-select',
        'pf2.sql-as-context',
        'parser3.apply-taint-sql',
        'pf2.sql-method-bodies',
      ]),
    );
    expect(builtin.settings.sql).toMatchObject({
      defaultDialect: 'any',
      heuristic: { enabled: true },
    });
    const meta = JSON.parse(fs.readFileSync(path.join(userCatalogDir(), 'builtin-meta.json'), 'utf8'));
    expect(meta.parser3Version).toBeTruthy();
    expect(meta.apusVersion).toBeTruthy();
  });

  it('committed builtin methods match C++ registrations without phantom methods', () => {
    const builtin = JSON.parse(fs.readFileSync(path.join(userCatalogDir(), 'builtin.json'), 'utf8'));
    const cppOnly = generateBuiltinCatalog(path.resolve(root, '..'), {
      includeDocumentation: false,
    }).layer;
    type StructuralClass = {
      name: string;
      base?: string;
      methods: Array<{
        name: string;
        callSyntax: string;
        arity?: { min: number; max: number };
        flags?: string[];
        aliasOf?: string;
      }>;
    };
    const structure = (classes: StructuralClass[] | undefined) =>
      new Map(
        (classes ?? []).map((cls) => [
          cls.name,
          {
            base: cls.base,
            methods: cls.methods.map((method) => ({
              name: method.name,
              callSyntax: method.callSyntax,
              arity: method.arity,
              flags: method.flags,
              aliasOf: method.aliasOf,
            })),
          },
        ]),
      );
    const expected = structure(cppOnly.classes as StructuralClass[] | undefined);
    const actual = structure(builtin.classes as StructuralClass[]);
    const extraClasses = [...actual.keys()].filter((name) => !expected.has(name)).sort();
    expect([...actual.keys()].filter((name) => expected.has(name)).sort()).toEqual(
      [...expected.keys()].sort(),
    );
    expect(extraClasses).toEqual(['console', 'cookie', 'env', 'request', 'status']);
    for (const [className, classShape] of actual) {
      if (extraClasses.includes(className)) {
        expect(classShape.methods, className).toEqual([]);
        continue;
      }
      expect(classShape, className).toEqual(expected.get(className));
    }
  });

  it('documents static fields, hash keys and fieldsOpen from all doc sources', () => {
    const builtin = JSON.parse(fs.readFileSync(path.join(userCatalogDir(), 'builtin.json'), 'utf8'));
    const crypto = builtin.classes.find((c: { name: string }) => c.name === 'apus/crypto');
    expect(crypto.fields).toEqual([
      expect.objectContaining({
        name: 'versions',
        type: 'hash',
        keys: [
          { name: 'gostAvailable', type: 'bool' },
          { name: 'gostEngine', type: 'string' },
          { name: 'openssl', type: 'string' },
        ],
        description: expect.stringContaining('static field'),
      }),
    ]);
    expect(crypto.fields[0].description.startsWith('static field')).toBe(true);
    expect(crypto.fields[0].description).not.toContain('}');
    const math = builtin.classes.find((c: { name: string }) => c.name === 'math');
    expect(math.fields.map((f: { name: string }) => f.name)).toEqual(['PI']);
    const status = builtin.classes.find((c: { name: string }) => c.name === 'status');
    expect(status.fields.map((f: { name: string }) => f.name)).toEqual([
      'log-filename',
      'memory',
      'mode',
      'pid',
      'rusage',
      'sql',
      'stylesheet',
      'tid',
    ]);
    const form = builtin.classes.find((c: { name: string }) => c.name === 'form');
    expect(form.fieldsOpen).toBe(true);
    const formNames = form.fields.map((f: { name: string }) => f.name);
    expect(formNames).toEqual(['elements', 'fields', 'files', 'imap', 'nameless', 'qtail', 'tables']);
    const cookie = builtin.classes.find((c: { name: string }) => c.name === 'cookie');
    expect(cookie.fieldsOpen).toBe(true);
    expect(cookie.fields.map((f: { name: string }) => f.name)).toEqual(['fields']);
    const response = builtin.classes.find((c: { name: string }) => c.name === 'response');
    expect(response.fieldsOpen).toBe(true);
    expect(response.fields.map((f: { name: string }) => f.name)).not.toContain('field');
    const env = builtin.classes.find((c: { name: string }) => c.name === 'env');
    expect(env.fieldsOpen).toBe(true);
    expect(env.fields.map((f: { name: string }) => f.name)).toEqual(['PARSER_VERSION', 'fields']);
  });

  it('extracts field metadata markers and creates classes present only in docs', () => {
    const dir = tmpDir();
    fs.mkdirSync(path.join(dir, 'parser3', 'src', 'classes'), { recursive: true });
    fs.mkdirSync(path.join(dir, 'parser3', 'src', 'types'), { recursive: true });
    fs.mkdirSync(path.join(dir, 'docs'), { recursive: true });
    fs.writeFileSync(
      path.join(dir, 'parser3', 'src', 'classes', 'demo.C'),
      `class MDemo: public Methoded {\npublic:\n\tMDemo();\n};\n\nDECLARE_CLASS_VAR(demo, new MDemo);\n\nMDemo::MDemo(): Methoded("demo") {\n}\n\nclass MTable: public Methoded {\npublic:\n\tMTable();\n};\n\nDECLARE_CLASS_VAR(table, new MTable);\n\nMTable::MTable(): Methoded("table") {\n\tadd_native_method("set", Method::CT_DYNAMIC, _set, 1, 3);\n\tadd_native_method("create", Method::CT_DYNAMIC, _create, 1, 3);\n}\n`,
    );
    const upstreamDocs = `demo\n    $demo:plain\n        plain description\n    $form:field\n    $form:fields\n        hash with all fields\n`;
    const additionsDocs = `demo\n    $demo:plain\n        type hash\n        key count int\n        key name string\ndocs_only\n    fields open\n    $docs_only:value\n        type string\nform\n    fields open\n`;
    fs.writeFileSync(path.join(dir, 'parser3', 'operators.txt'), upstreamDocs);
    fs.writeFileSync(path.join(dir, 'docs', 'operators_additions.txt'), additionsDocs);
    fs.writeFileSync(
      path.join(dir, 'docs', 'apus_operators.txt'),
      'demo\n    $demo:extra\n        type bool\n',
    );
    const layer = JSON.parse(generateBuiltinSource(dir));
    const demo = layer.classes.find((c: { name: string }) => c.name === 'demo');
    expect(demo.fields).toEqual([
      {
        name: 'extra',
        type: 'bool',
      },
      {
        name: 'plain',
        description: 'plain description',
        type: 'hash',
        keys: [
          { name: 'count', type: 'int' },
          { name: 'name', type: 'string' },
        ],
      },
    ]);
    const docsOnly = layer.classes.find((c: { name: string }) => c.name === 'docs_only');
    expect(docsOnly).toMatchObject({
      methods: [],
      fieldsOpen: true,
      fields: [{ name: 'value', type: 'string' }],
    });
    expect(docsOnly.fields[0].description).toBeUndefined();
    const form = layer.classes.find((c: { name: string }) => c.name === 'form');
    expect(form).toMatchObject({
      methods: [],
      fieldsOpen: true,
      fields: [{ name: 'fields', description: 'hash with all fields' }],
    });
  });

  it('validates static field metadata in catalog layers', () => {
    const valid = validateLayer({
      schemaVersion: 1,
      classes: [
        {
          id: 'class.demo',
          name: 'demo',
          methods: [],
          fieldsOpen: true,
          fields: [{ name: 'versions', type: 'hash', keys: [{ name: 'ok', type: 'bool' }] }],
        },
      ],
    });
    expect(valid.ok).toBe(true);
    const invalid = validateLayer({
      schemaVersion: 1,
      classes: [
        {
          id: 'class.demo',
          name: 'demo',
          methods: [],
          fields: [{ name: 'versions', type: 'invalid' }],
        },
      ],
    });
    expect(invalid.ok).toBe(false);
  });

  it('enriches builtin and apus methods with documented signatures, descriptions and options', () => {
    const builtin = JSON.parse(fs.readFileSync(path.join(userCatalogDir(), 'builtin.json'), 'utf8'));
    const crypto = builtin.classes.find((c: { name: string }) => c.name === 'apus/crypto');
    const aesEncrypt = crypto.methods.find((m: { name: string }) => m.name === 'aesEncrypt');
    expect(aesEncrypt.signature).toBe('^apus/crypto:aesEncrypt[data;secret[;options]]');
    expect(aesEncrypt.parameters).toEqual([
      { name: 'data' },
      { name: 'secret' },
      { name: 'options', optional: true },
    ]);
    expect(aesEncrypt.description).toContain('encrypts string');
    expect(aesEncrypt.description).not.toContain('$.mode');
    expect(aesEncrypt.options).toEqual(
      expect.arrayContaining([
        expect.objectContaining({ name: 'mode', defaultValue: 'gcm' }),
        expect.objectContaining({ name: 'bits', defaultValue: '256' }),
        expect.objectContaining({ name: 'format', defaultValue: 'base64url' }),
        expect.objectContaining({ name: 'charset', defaultValue: 'UTF-8' }),
      ]),
    );
    expect(aesEncrypt.optionsOpen).toBe(false);

    const genKey = crypto.methods.find((m: { name: string }) => m.name === 'genKey');
    expect(genKey.signature).toBe('^apus/crypto:genKey[[bits]]');
    expect(genKey.parameters).toEqual([{ name: 'bits', optional: true }]);
    expect(genKey.optionsOpen).toBe(true);

    const legacy = builtin.classes.find((c: { name: string }) => c.name === 'apus/legacy');
    const pgEncrypt = legacy.methods.find((m: { name: string }) => m.name === 'pgAESEncrypt');
    expect(pgEncrypt.signature).toBe('^apus/legacy:pgAESEncrypt[data;key]');
    expect(pgEncrypt.parameters).toEqual([{ name: 'data' }, { name: 'key' }]);
    expect(pgEncrypt.description).toContain('legacy ciphertext');

    const table = builtin.classes.find((c: { name: string }) => c.name === 'table');
    const join = table.methods.find((m: { name: string }) => m.name === 'join');
    expect(join.signature).toContain('^table.join[table]');
    expect(join.parameters).toEqual([{ name: 'table' }]);
    expect(join.options.map((o: { name: string }) => o.name)).toEqual(
      expect.arrayContaining(['limit', 'offset']),
    );
    expect(join.optionsOpen).toBe(false);
    const locate = table.methods.find((m: { name: string }) => m.name === 'locate');
    expect(locate.options.map((o: { name: string }) => o.name)).toEqual(
      expect.arrayContaining(['limit', 'offset', 'reverse']),
    );
    expect(table.methods.find((m: { name: string }) => m.name === 'rename').optionsOpen).toBe(true);
    const fileClass = builtin.classes.find((c: { name: string }) => c.name === 'file');
    expect(fileClass.methods.find((m: { name: string }) => m.name === 'exec')).toMatchObject({
      optionsOpen: true,
      options: expect.arrayContaining([
        expect.objectContaining({ name: 'stdin' }),
        expect.objectContaining({ name: 'charset' }),
      ]),
    });
    const hashClass = builtin.classes.find((c: { name: string }) => c.name === 'hash');
    expect(hashClass.methods.find((m: { name: string }) => m.name === 'rename').optionsOpen).toBe(
      true,
    );
    const amqpClass = builtin.classes.find((c: { name: string }) => c.name === 'amqp');
    expect(amqpClass.methods.find((m: { name: string }) => m.name === 'consume').optionsOpen).toBe(
      false,
    );

    const jsonClass = builtin.classes.find((c: { name: string }) => c.name === 'json');
    const jsonString = jsonClass.methods.find((m: { name: string }) => m.name === 'string');
    expect(jsonString.optionsOpen).toBe(true);
    expect(jsonString.options.find((o: { name: string }) => o.name === 'date')).toEqual(
      expect.objectContaining({ defaultValue: 'sql-string' }),
    );
    expect(jsonString.options.find((o: { name: string }) => o.name === 'table')).toEqual(
      expect.objectContaining({ defaultValue: 'object' }),
    );
    expect(jsonString.options.find((o: { name: string }) => o.name === 'file')).not.toHaveProperty(
      'defaultValue',
    );
    expect(jsonString.options.map((o: { name: string }) => o.name)).toEqual(
      expect.arrayContaining(['one-line', 'array']),
    );
    expect(jsonString.description).toContain('custom type handler');
    const jsonParse = jsonClass.methods.find((m: { name: string }) => m.name === 'parse');
    expect(jsonParse.optionsOpen).toBe(false);

    const arrayClass = builtin.classes.find((c: { name: string }) => c.name === 'array');
    const arraySql = arrayClass.methods.find((m: { name: string }) => m.name === 'sql');
    expect(arraySql.options.find((o: { name: string }) => o.name === 'limit')).not.toHaveProperty(
      'defaultValue',
    );
    const arrayAppend = arrayClass.methods.find((m: { name: string }) => m.name === 'append');
    expect(arrayAppend.parameters).toEqual([{ name: 'value', variadic: true }]);

    const intClass = builtin.classes.find((c: { name: string }) => c.name === 'int');
    expect(intClass.methods.find((m: { name: string }) => m.name === 'inc').signature).toBe(
      '^int.inc(how much +)',
    );
    expect(intClass.methods.find((m: { name: string }) => m.name === 'sql').signature).toMatch(
      /^\^int:sql\{query\}/,
    );
    const xnodeClass = builtin.classes.find((c: { name: string }) => c.name === 'xnode');
    const xnodeSelect = xnodeClass.methods.find((m: { name: string }) => m.name === 'select');
    expect(xnodeSelect.signature).toBe('^xnode.select[xpath/query/expression]');
    expect(xnodeSelect.parameters).toEqual([{ name: 'xpath' }]);
    const mainClass = builtin.classes.find((c: { name: string }) => c.name === 'MAIN');
    expect(mainClass.methods.find((m: { name: string }) => m.name === 'rem').signature).toBe('^rem{}');
    expect(mainClass.methods.find((m: { name: string }) => m.name === 'syslog').signature).toMatch(
      /^\^syslog\[ident;message/,
    );
    const mainProcess = mainClass.methods.find((m: { name: string }) => m.name === 'process');
    expect(mainProcess.signature).toBe('^process[value]');
    expect(mainProcess.parameters).toEqual([{ name: 'value' }]);
    expect(mainClass.methods.find((m: { name: string }) => m.name === 'untaint').parameters).toEqual(
      [{ name: 'as-is', optional: true }, { name: 'code' }],
    );
    const dateClass = builtin.classes.find((c: { name: string }) => c.name === 'date');
    const dateRoll = dateClass.methods.find((m: { name: string }) => m.name === 'roll');
    expect(dateRoll.parameters).toEqual(
      expect.arrayContaining([expect.objectContaining({ name: 'year' })]),
    );
    const regexClass = builtin.classes.find((c: { name: string }) => c.name === 'regex');
    expect(regexClass.methods.find((m: { name: string }) => m.name === 'size').signature).toBe(
      '^regex.size[]',
    );

    const dateCreate = dateClass.methods.find((m: { name: string }) => m.name === 'create');
    expect(dateCreate.parameters).toEqual([{ name: 'days since epoch' }]);
    expect(dateClass.methods.find((m: { name: string }) => m.name === 'int').signature).toBe(
      '^date.int[]',
    );
    expect(dateClass.methods.find((m: { name: string }) => m.name === 'double').signature).toBe(
      '^date.double[]',
    );
    const count = table.methods.find((m: { name: string }) => m.name === 'count');
    expect(count.signature).toBe('^table.count[]');
    expect(count.parameters).toEqual([]);

    for (const cls of builtin.classes as Array<{
      methods: Array<{ name: string; signature?: string; description?: string }>;
    }>) {
      for (const method of cls.methods) {
        if (method.signature) {
          for (const [open, close] of [
            ['[', ']'],
            ['{', '}'],
            ['(', ')'],
          ] as const) {
            expect(method.signature.split(open).length, method.name).toBe(
              method.signature.split(close).length,
            );
          }
        }
        if (method.description !== undefined) {
          expect(method.description).not.toMatch(/[А-Яа-яЁё]/);
        }
      }
    }
  });

  it('documents corrected signatures and defaults for options-only builtin methods', () => {
    const builtin = JSON.parse(fs.readFileSync(path.join(userCatalogDir(), 'builtin.json'), 'utf8'));
    const method = (className: string, methodName: string) =>
      builtin.classes
        .find((c: { name: string }) => c.name === className)
        .methods.find((m: { name: string }) => m.name === methodName);
    const option = (entry: { options?: Array<{ name: string }> }, name: string) =>
      entry.options?.find((item) => item.name === name);

    expect(method('MAIN', 'use')).toMatchObject({
      signature: '^use[filename]',
      parameters: [{ name: 'filename' }],
      optionsOpen: false,
    });
    expect(method('file', 'load')).toMatchObject({
      signature: '^file::load[text|binary;filename[;name][;options]]',
      parameters: [
        { name: 'text' },
        { name: 'filename' },
        { name: 'name', optional: true },
        { name: 'options', optional: true },
      ],
    });
    expect(method('array', 'select')).toMatchObject({
      signature: '^array.select[key;value](expression)',
      parameters: [{ name: 'key' }, { name: 'value' }, { name: 'expression' }],
    });
    expect(method('hash', 'select')).toMatchObject({
      signature: '^hash.select[key;value](expression)',
      parameters: [{ name: 'key' }, { name: 'value' }, { name: 'expression' }],
    });
    expect(option(method('hash', 'select'), 'default')).not.toHaveProperty('defaultValue');
    expect(method('curl', 'load')).toMatchObject({
      signature: '^curl:load[options]',
      parameters: [{ name: 'options' }],
    });
    expect(method('amqp', 'publish')).toMatchObject({
      signature: '^amqp.publish[message]',
      parameters: [{ name: 'message' }],
    });
    expect(method('table', 'select')).toMatchObject({
      signature: '^table.select(expression)',
      parameters: [{ name: 'expression' }],
    });
    expect(option(method('table', 'save'), 'separator')).toEqual(
      expect.objectContaining({ defaultValue: 'TAB' }),
    );
    expect(option(method('table', 'csv-string'), 'separator')).toEqual(
      expect.objectContaining({ defaultValue: 'TAB' }),
    );
    expect(option(method('json', 'string'), 'array')).toEqual(
      expect.objectContaining({ defaultValue: 'object' }),
    );
    expect(method('xdoc', 'save')).toMatchObject({
      signature: '^xdoc.save[filename]',
      parameters: [{ name: 'filename' }],
    });
    expect(method('xdoc', 'create')).toMatchObject({
      signature: '^xdoc::create{qualifiedName}',
      parameters: [{ name: 'qualifiedName' }],
    });
    expect(method('MAIN', 'connect').parameters).toEqual([
      { name: 'protocol' },
      { name: 'connection-string' },
    ]);
    expect(builtin.classes.find((c: { name: string }) => c.name === 'man')).toBeUndefined();
    const imageFont = method('image', 'font');
    expect(imageFont.signature).toBe(
      '^image.font[set_of_letters;font_file.gif][(space_width[;char_width])]',
    );
    expect(imageFont.parameters).toEqual([{ name: 'set_of_letters' }]);
    expect(option(imageFont, 'space')).not.toHaveProperty('defaultValue');
    expect(option(imageFont, 'width')).not.toHaveProperty('defaultValue');
    expect(option(imageFont, 'spacing')).toEqual(expect.objectContaining({ defaultValue: '1' }));
    expect(method('array', 'join')).toMatchObject({
      signature: '^array.join[join_from[;options]]',
      parameters: [{ name: 'join_from' }, { name: 'options', optional: true }],
    });
    expect(method('json', 'string').signature).toBe(
      '^json:string[system or user object[;\n$.skip-unknown(false)\n$.indent(true)\n$.date[sql-string|gmt-string|iso-string|unix-timestamp]\n$.table[object|array|compact]\n$.file[text|base64|stat]\n$.xdoc[hash]\n$.type[method-junction]\n$._default[method]\n$._default[method name]\n$.void[null|string]\n]]',
    );
    expect(method('image', 'measure')).toMatchObject({
      signature: '^image:measure[DATA]',
      parameters: [{ name: 'DATA' }],
    });
    expect(method('file', 'basename').parameters).toEqual([{ name: 'file' }]);
    expect(method('file', 'dirname').parameters).toEqual([{ name: 'file' }]);
  });

  it('keeps the catalog option audit complete for built-in classes', () => {
    const builtin = JSON.parse(fs.readFileSync(path.join(userCatalogDir(), 'builtin.json'), 'utf8'));
    const method = (className: string, methodName: string) =>
      builtin.classes
        .find((cls: { name: string }) => cls.name === className)
        .methods.find((m: { name: string }) => m.name === methodName);
    const expectations: Array<[string, string, boolean, string[]]> = [
      ['json', 'string', true, ['one-line', 'array']],
      ['json', 'parse', false, []],
      ['array', 'sql', false, ['bind']],
      ['hash', 'sql', false, ['bind']],
      ['file', 'sql', false, ['limit', 'offset']],
      ['file', 'list', false, ['exception']],
      ['MAIN', 'process', false, ['replace']],
      ['amqp', 'publish', false, ['content_type', 'content_encoding', 'delivery_mode', 'priority', 'correlation_id', 'reply_to']],
      ['amqp', 'consume', false, []],
      ['curl', 'load', false, ['url', 'http_version', 'ssl_verifypeer', 'response-charset']],
      ['curl', 'options', false, ['url', 'library', 'charset', 'http_version', 'name', 'mode']],
      ['date', 'iso-string', false, ['ms', 'colon', 'z']],
      ['file', 'create', false, ['to-charset', 'from-charset']],
      ['file', 'delete', false, ['keep-empty-dirs', 'exception']],
      ['file', 'move', false, ['keep-empty-dirs']],
      ['file', 'exec', true, ['stdin', 'charset']],
      ['file', 'cgi', true, ['stdin', 'charset']],
      ['file', 'load', false, ['method', 'form', 'headers', 'any-status', 'response-charset', 'password']],
      ['array', 'join', false, ['limit', 'offset']],
      ['array', 'select', false, ['limit', 'reverse']],
      ['hash', 'select', false, ['limit', 'reverse', 'default']],
      ['image', 'measure', false, ['exif', 'xmp', 'xmp-charset', 'video']],
      ['MAIN', 'use', false, ['origin', 'replace', 'main']],
      ['reflection', 'methods', false, ['reverse']],
      ['table', 'save', false, ['separator', 'encloser', 'bom']],
      ['table', 'join', false, ['limit', 'offset', 'reverse']],
      ['table', 'select', false, ['limit', 'offset', 'reverse']],
      ['table', 'csv-string', false, ['separator', 'encloser']],
      ['xdoc', 'file', false, ['name', 'media-type', 'charset']],
      ['xdoc', 'save', false, ['media-type', 'encoding']],
      ['xdoc', 'string', false, ['method', 'omit-xml-declaration']],
      ['mail', 'send', true, ['from', 'to', 'subject', 'body']],
    ];
    for (const [className, methodName, optionsOpen, keys] of expectations) {
      const entry = method(className, methodName);
      expect(entry, `${className}:${methodName}`).toBeDefined();
      expect(entry.optionsOpen, `${className}:${methodName}`).toBe(optionsOpen);
      const actual = (entry.options ?? []).map((o: { name: string }) => o.name);
      for (const key of keys) {
        expect(actual, `${className}:${methodName}`).toContain(key);
      }
    }
    const curlLoad = method('curl', 'load');
    const curlOptions = method('curl', 'options');
    expect(curlLoad.options).toHaveLength(76);
    expect(curlOptions.options).toHaveLength(76);
    expect(curlLoad.description).not.toContain('any libcurl option');
    expect(curlOptions.optionsOpen).toBe(false);
  });

  it('generates documented metadata from fixture docs, uses comment fallback and ignores phantom methods', () => {
    const dir = tmpDir();
    fs.mkdirSync(path.join(dir, 'parser3', 'src', 'classes'), { recursive: true });
    fs.mkdirSync(path.join(dir, 'parser3', 'src', 'types'), { recursive: true });
    fs.mkdirSync(path.join(dir, 'docs'), { recursive: true });
    fs.writeFileSync(
      path.join(dir, 'parser3', 'src', 'classes', 'foo.C'),
      `class MFoo: public Methoded {\npublic:\n\tMFoo();\n};\n\nDECLARE_CLASS_VAR(foo, new MFoo);\n\nMFoo::MFoo(): Methoded("foo") {\n\t// ^foo.bar[a;b]\n\tadd_native_method("bar", Method::CT_DYNAMIC, _bar, 1, 2);\n\t// ^foo.baz[[x]] описание baz\n\tadd_native_method("baz", Method::CT_DYNAMIC, _baz, 0, 1);\n\t// ^foo.commentonly[a;b]\n\tadd_native_method("commentonly", Method::CT_DYNAMIC, _commentonly, 1, 2);\n\tadd_native_method("vararg", Method::CT_DYNAMIC, _vararg, 1, 10000);\n\tadd_native_method("multi", Method::CT_DYNAMIC, _multi, 0, 1);\n\tadd_native_method("repeat", Method::CT_DYNAMIC, _repeat, 1, 10000);\n\tadd_native_method("apusdoc", Method::CT_DYNAMIC, _apusdoc, 1, 1);\n\tadd_native_method("openopt", Method::CT_DYNAMIC, _openopt, 0, 0);\n\tadd_native_method("qux", Method::CT_DYNAMIC, _qux, 0, 0);\n}\n\nclass MTable: public Methoded {\npublic:\n\tMTable();\n};\n\nDECLARE_CLASS_VAR(table, new MTable);\n\nMTable::MTable(): Methoded("table") {\n\tadd_native_method("create", Method::CT_DYNAMIC, _create, 1, 3);\n\tadd_native_method("set", Method::CT_DYNAMIC, _set, 1, 3);\n}\n\nclass MApusDemo: public Methoded {\npublic:\n\tMApusDemo();\n};\n\nDECLARE_CLASS_VAR(apus_demo, new MApusDemo);\n\nMApusDemo::MApusDemo(): Methoded("apus/demo") {\n\tadd_native_method("ping", Method::CT_STATIC, _ping, 0, 0);\n}\n`,
    );
    const upstreamDocs = `operators\n    ^ghost[] не должно попасть в каталог\n\nfoo\n    ^foo.bar[a;b][[$.limit(1)]]\n        описание bar\n        $.limit[value] default=1 ограничение\n            подробнее о лимите\n        etc\n    ^foo.vararg[a;*rest]\n        вариадический метод\n    ^foo.repeat[a;value...]\n        вариадический метод из документации\n    ^foo.multi[\n        $.first(true)  первый флаг\n                       вторая строка флага\n    ]\n        многострочный метод\n    ^other.qux[]\n        чужой класс не должен привязаться\n    ^foo.ghost[]\n        фантомный метод\n`;
    const additionsDocs = `foo\n    ^foo.bar[a;b]\n        apus bar\n        $.extra[value] default=x\n    ^foo.apusdoc[value]\n        apus описание\n        $.mode[gcm|cbc] default=gcm\n    ^foo.openopt[]\n        открытая опция\n        $.mode[] и т. д.\n`;
    const apusOperatorsDocs = `apus/demo\n    ^apus/demo:ping[]\n        apus demo ping\n`;
    fs.writeFileSync(path.join(dir, 'parser3', 'operators.txt'), upstreamDocs);
    fs.writeFileSync(path.join(dir, 'docs', 'operators_additions.txt'), additionsDocs);
    fs.writeFileSync(path.join(dir, 'docs', 'apus_operators.txt'), apusOperatorsDocs);
    const generated = generateBuiltinSource(dir);
    const layer = JSON.parse(generated);
    const foo = layer.classes.find((c: { name: string }) => c.name === 'foo');
    expect(foo).toBeDefined();
    const bar = foo.methods.find((m: { name: string }) => m.name === 'bar');
    expect(bar).toMatchObject({
      signature: '^foo.bar[a;b][[$.limit(1)]]',
      parameters: [{ name: 'a' }, { name: 'b' }],
      description: expect.stringContaining('описание bar'),
      optionsOpen: true,
    });
    expect(bar.description).toContain('apus bar');
    expect(bar.options).toEqual(
      expect.arrayContaining([
        expect.objectContaining({
          name: 'limit',
          description: expect.stringContaining('ограничение подробнее о лимите'),
          defaultValue: '1',
        }),
        expect.objectContaining({ name: 'extra', defaultValue: 'x' }),
      ]),
    );
    const baz = foo.methods.find((m: { name: string }) => m.name === 'baz');
    expect(baz).toMatchObject({
      signature: '^foo.baz[[x]]',
      parameters: [{ name: 'x', optional: true }],
      optionsOpen: true,
    });
    expect(baz.description).toBeUndefined();
    const commentonly = foo.methods.find((m: { name: string }) => m.name === 'commentonly');
    expect(commentonly).toMatchObject({
      signature: '^foo.commentonly[a;b]',
      parameters: [{ name: 'a' }, { name: 'b' }],
      optionsOpen: true,
    });
    expect(commentonly.description).toBeUndefined();
    const vararg = foo.methods.find((m: { name: string }) => m.name === 'vararg');
    expect(vararg.parameters).toEqual([{ name: 'a' }, { name: 'rest', variadic: true }]);
    const repeat = foo.methods.find((m: { name: string }) => m.name === 'repeat');
    expect(repeat.parameters).toEqual([{ name: 'a' }, { name: 'value', variadic: true }]);
    const multi = foo.methods.find((m: { name: string }) => m.name === 'multi');
    expect(multi.signature).toBe('^foo.multi[\n$.first(true)\n]');
    expect(multi.description).toBe('многострочный метод');
    expect(multi.options).toEqual([expect.objectContaining({ name: 'first' })]);
    expect(multi.options?.[0]).not.toHaveProperty('defaultValue');
    expect(multi.options?.[0]?.description).toContain('первый флаг');
    expect(multi.options?.[0]?.description).toContain('вторая строка флага');
    const apusdoc = foo.methods.find((m: { name: string }) => m.name === 'apusdoc');
    expect(apusdoc).toMatchObject({
      signature: '^foo.apusdoc[value]',
      parameters: [{ name: 'value' }],
      description: 'apus описание',
      options: [expect.objectContaining({ name: 'mode', defaultValue: 'gcm' })],
      optionsOpen: false,
    });
    const openopt = foo.methods.find((m: { name: string }) => m.name === 'openopt');
    expect(openopt.optionsOpen).toBe(true);
    const qux = foo.methods.find((m: { name: string }) => m.name === 'qux');
    expect(qux.signature).toBeUndefined();
    expect(qux.optionsOpen).toBe(true);
    expect(foo.methods.map((m: { name: string }) => m.name)).not.toContain('ghost');
    const apusDemo = layer.classes.find((c: { name: string }) => c.name === 'apus/demo');
    expect(apusDemo.methods.find((m: { name: string }) => m.name === 'ping')).toMatchObject({
      description: 'apus demo ping',
      callSyntax: 'static',
    });
  });

  it('uses only explicit prose examples and preserves comment/addition signature priority', () => {
    const dir = tmpDir();
    fs.mkdirSync(path.join(dir, 'parser3', 'src', 'classes'), { recursive: true });
    fs.mkdirSync(path.join(dir, 'parser3', 'src', 'types'), { recursive: true });
    fs.mkdirSync(path.join(dir, 'docs'), { recursive: true });
    fs.writeFileSync(
      path.join(dir, 'parser3', 'src', 'classes', 'foo.C'),
      `class MFoo: public Methoded {
public:
	MFoo();
};

DECLARE_CLASS_VAR(foo, new MFoo);

MFoo::MFoo(): Methoded("foo") {
	// ^foo.withcomment[from-comment]
	add_native_method("withcomment", Method::CT_DYNAMIC, _withcomment, 1, 1);
	// ^foo.both[from-comment]
	add_native_method("both", Method::CT_DYNAMIC, _both, 1, 1);
	// ^foo.optionshash[value](expression)[options hash]
	add_native_method("optionshash", Method::CT_DYNAMIC, _optionshash, 1, 2);
	add_native_method("reverse", Method::CT_DYNAMIC, _reverse, 0, 0);
	add_native_method("digits", Method::CT_DYNAMIC, _digits, 1, 1);
	add_native_method("braces", Method::CT_DYNAMIC, _braces, 1, 1);
	add_native_method("fromaddition", Method::CT_DYNAMIC, _fromaddition, 1, 1);
	add_native_method("header", Method::CT_DYNAMIC, _header, 1, 1);
	add_native_method("load", Method::CT_DYNAMIC, _load, 2, 4);
	add_native_method("create", Method::CT_DYNAMIC, _create, 1, 2);
	add_native_method("measure", Method::CT_DYNAMIC, _measure, 1, 2);
	add_native_method("badplace", Method::CT_DYNAMIC, _badplace, 1, 1);
}

class MTable: public Methoded {
public:
	MTable();
};

DECLARE_CLASS_VAR(table, new MTable);

MTable::MTable(): Methoded("table") {
	add_native_method("create", Method::CT_DYNAMIC, _create, 1, 3);
	add_native_method("set", Method::CT_DYNAMIC, _set, 1, 3);
}
`,
    );
    fs.writeFileSync(
      path.join(dir, 'parser3', 'operators.txt'),
      `foo
    ^foo.header[canonical]
        canonical method
    $reversed[^foo.reverse[]]
        reverses
    $digits[^foo.digits[123]]
        digits
    $braces[^foo.braces{literal}]
        braces
    $commented[^foo.withcomment[from-example]]
        comment
    $added[^foo.fromaddition[from-example]]
        addition
    ^foo.badplace[upstream]
        upstream signature
    $z[^foo.header[example]]
        must not override header
    $f[^foo.load[binary;http://;some HTTP options here...]]
        url example
    $x[^foo.create[$f]]
        variable example
    $adults[^man.select($man.age>=18)]
        unknown method
    $img[^foo.measure[DATA]]
        placeholder
    $p[^foo.create[some.xml]]
        dotted filename
    $q[^foo.measure[/a/b]]
        path example
    $r[^foo.measure[hash]]
        reserved placeholder
    $d[^foo.measure[ALL_CAPS]]
        all caps
    $e[^foo.measure[X]]
        single uppercase
`,
    );
    fs.writeFileSync(
      path.join(dir, 'docs', 'operators_additions.txt'),
      `foo
    ^foo.fromaddition[from-addition]
        options only
    ^foo.badplace[hash]
        options only
    ^foo.both[from-addition]
        options only
`,
    );
    const layer = JSON.parse(generateBuiltinSource(dir));
    const foo = layer.classes.find((c: { name: string }) => c.name === 'foo');
    const method = (name: string) => foo.methods.find((m: { name: string }) => m.name === name);
    expect(method('reverse').signature).toBe('^foo.reverse[]');
    expect(method('digits').signature).toBe('^foo.digits[123]');
    expect(method('braces').signature).toBe('^foo.braces{literal}');
    expect(method('withcomment').signature).toBe('^foo.withcomment[from-comment]');
    expect(method('fromaddition').signature).toBe('^foo.fromaddition[from-addition]');
    expect(method('header').signature).toBe('^foo.header[canonical]');
    expect(method('badplace').signature).toBe('^foo.badplace[upstream]');
    expect(method('both').signature).toBe('^foo.both[from-addition]');
    expect(method('optionshash').parameters).toEqual([
      { name: 'value' },
      { name: 'expression' },
    ]);
    expect(method('load').signature).toBeUndefined();
    expect(method('create').signature).toBeUndefined();
    expect(method('measure').signature).toBeUndefined();
    expect(layer.classes.find((c: { name: string }) => c.name === 'man')).toBeUndefined();
  });

  it('extracts only explicit single-literal defaults and rejects prose', () => {
    const dir = tmpDir();
    fs.mkdirSync(path.join(dir, 'parser3', 'src', 'classes'), { recursive: true });
    fs.mkdirSync(path.join(dir, 'parser3', 'src', 'types'), { recursive: true });
    fs.mkdirSync(path.join(dir, 'docs'), { recursive: true });
    fs.writeFileSync(
      path.join(dir, 'parser3', 'src', 'classes', 'foo.C'),
      `class MFoo: public Methoded {
public:
	MFoo();
};

DECLARE_CLASS_VAR(foo, new MFoo);

MFoo::MFoo(): Methoded("foo") {
	add_native_method("opts", Method::CT_DYNAMIC, _opts, 0, 1);
}

class MTable: public Methoded {
public:
	MTable();
};

DECLARE_CLASS_VAR(table, new MTable);

MTable::MTable(): Methoded("table") {
	add_native_method("create", Method::CT_DYNAMIC, _create, 1, 3);
	add_native_method("set", Method::CT_DYNAMIC, _set, 1, 3);
}
`,
    );
    fs.writeFileSync(
      path.join(dir, 'parser3', 'operators.txt'),
      `foo
    ^foo.opts[]
        $.numeric[value] default=1
        $.decimal[value] default=1.5
        $.colon[value] default: 10
        $.quoted[value] default="a b"
        $.tab[value] default TAB
        $.badMulti[value] default = gif width
        $.badProportional[value] default proportional
        $.badValue[value] copy the default value
        $.badRu[value] по умолчанию 5
        $.legacy[value] default 256
        $.legacyExplicit[value] default=256
        $.badTrailing[value] default=1.
        $.badTrailingWord[value] default = gif.
`,
    );
    const layer = JSON.parse(generateBuiltinSource(dir));
    const opts = layer.classes
      .find((c: { name: string }) => c.name === 'foo')
      .methods.find((m: { name: string }) => m.name === 'opts');
    const defaults = new Map(
      opts.options.map((o: { name: string; defaultValue?: string }) => [o.name, o.defaultValue]),
    );
    expect(defaults.get('numeric')).toBe('1');
    expect(defaults.get('decimal')).toBe('1.5');
    expect(defaults.get('colon')).toBe('10');
    expect(defaults.get('quoted')).toBe('a b');
    expect(defaults.get('tab')).toBe('TAB');
    expect(defaults.get('badMulti')).toBeUndefined();
    expect(defaults.get('badProportional')).toBeUndefined();
    expect(defaults.get('badValue')).toBeUndefined();
    expect(defaults.get('badRu')).toBeUndefined();
    expect(defaults.get('legacy')).toBeUndefined();
    expect(defaults.get('legacyExplicit')).toBe('256');
    expect(defaults.get('badTrailing')).toBeUndefined();
    expect(defaults.get('badTrailingWord')).toBeUndefined();
  });

  it('closes upstream open option sets and overrides descriptions from the fork overlay', () => {
    const dir = tmpDir();
    fs.mkdirSync(path.join(dir, 'parser3', 'src', 'classes'), { recursive: true });
    fs.mkdirSync(path.join(dir, 'parser3', 'src', 'types'), { recursive: true });
    fs.mkdirSync(path.join(dir, 'docs'), { recursive: true });
    fs.writeFileSync(
      path.join(dir, 'parser3', 'src', 'classes', 'demo.C'),
      `class MDemo: public Methoded {\npublic:\n\tMDemo();\n};\n\nDECLARE_CLASS_VAR(demo, new MDemo);\n\nMDemo::MDemo(): Methoded("demo") {\n\tadd_native_method("run", Method::CT_DYNAMIC, _run, 0, 1);\n}\n\nclass MTable: public Methoded {\npublic:\n\tMTable();\n};\n\nDECLARE_CLASS_VAR(table, new MTable);\n\nMTable::MTable(): Methoded("table") {\n\tadd_native_method("create", Method::CT_DYNAMIC, _create, 1, 3);\n\tadd_native_method("set", Method::CT_DYNAMIC, _set, 1, 3);\n}\n`,
    );
    const upstreamDocs = `demo\n    ^demo.run[options]\n        old description\n        $.first[]\n        ...\n`;
    const additionsDocs = `demo\n    ^demo.run[]\n        options only\n        description override\n        new description\n        $.second[] second option\n        $.first[] first option\n        options closed\n`;
    fs.writeFileSync(path.join(dir, 'parser3', 'operators.txt'), upstreamDocs);
    fs.writeFileSync(path.join(dir, 'docs', 'operators_additions.txt'), additionsDocs);
    const layer = JSON.parse(generateBuiltinSource(dir));
    const demo = layer.classes.find((c: { name: string }) => c.name === 'demo');
    const run = demo.methods.find((m: { name: string }) => m.name === 'run');
    expect(run.signature).toBe('^demo.run[]');
    expect(run.description).toBe('new description');
    expect(run.options).toEqual(
      expect.arrayContaining([
        expect.objectContaining({ name: 'first', description: 'first option' }),
        expect.objectContaining({ name: 'second', description: 'second option' }),
      ]),
    );
    expect(run.optionsOpen).toBe(false);
  });

  it('validates method metadata in overlays and freezes it on merge', () => {
    const valid = validateLayer({
      schemaVersion: 1,
      classes: [
        {
          id: 'class.foo',
          name: 'foo',
          methods: [
            {
              name: 'bar',
              callSyntax: 'dynamic',
              signature: '^foo.bar[a]',
              parameters: [{ name: 'a', optional: true }],
              description: 'текст',
              options: [{ name: 'limit', defaultValue: '1', description: 'лимит' }],
              optionArgumentIndexes: [1, 3],
              optionsOpen: false,
            },
          ],
        },
      ],
    });
    expect(valid.ok).toBe(true);
    const invalid = validateLayer({
      schemaVersion: 1,
      classes: [
        {
          id: 'class.foo',
          name: 'foo',
          methods: [{ name: 'bar', callSyntax: 'dynamic', options: [{ name: 'x', extra: true }] }],
        },
      ],
    });
    expect(invalid.ok).toBe(false);
    expect(invalid.errors[0].pointer).toContain('/options/0/extra');

    const parameters = [{ name: 'a' }];
    const options = [{ name: 'limit' }];
    const optionArgumentIndexes = [1, 3];
    const snapshot = mergeLayers([
      {
        origin: 'builtin',
        layer: {
          schemaVersion: 1,
          classes: [
            {
              id: 'class.foo',
              name: 'foo',
              methods: [
                {
                  name: 'bar',
                  callSyntax: 'dynamic',
                  parameters,
                  options,
                  optionArgumentIndexes,
                },
              ],
            },
          ],
        },
      },
    ]);
    const method = snapshot.classByName.get('foo')!.methods[0]!;
    expect(method.parameters).toEqual(parameters);
    expect(method.options).toEqual(options);
    expect(method.optionArgumentIndexes).toEqual(optionArgumentIndexes);
    expect(method.parameters).not.toBe(parameters);
    expect(method.options).not.toBe(options);
    expect(method.optionArgumentIndexes).not.toBe(optionArgumentIndexes);
    expect(Object.isFrozen(method.parameters)).toBe(true);
    expect(Object.isFrozen(method.options)).toBe(true);
    expect(Object.isFrozen(method.parameters![0])).toBe(true);
    expect(Object.isFrozen(method.optionArgumentIndexes)).toBe(true);
  });

  it('rejects invalid optionArgumentIndexes metadata', () => {
    const cases: Array<{ indexes: unknown; pointer: string }> = [
      { indexes: [], pointer: '/optionArgumentIndexes' },
      { indexes: ['1'], pointer: '/optionArgumentIndexes/0' },
      { indexes: [-1], pointer: '/optionArgumentIndexes/0' },
      { indexes: [1, 1], pointer: '/optionArgumentIndexes' },
      { indexes: [2, 1], pointer: '/optionArgumentIndexes' },
    ];
    for (const { indexes, pointer } of cases) {
      const result = validateLayer({
        schemaVersion: 1,
        classes: [
          {
            id: 'class.foo',
            name: 'foo',
            methods: [
              {
                name: 'bar',
                callSyntax: 'dynamic',
                optionArgumentIndexes: indexes,
              },
            ],
          },
        ],
      });
      expect(result.ok, JSON.stringify(indexes)).toBe(false);
      expect(
        result.errors.some((error) => error.pointer.endsWith(pointer)),
        JSON.stringify(result.errors),
      ).toBe(true);
    }
  });

  it('publishes curated optionArgumentIndexes for overloaded builtin methods', () => {
    const builtin = JSON.parse(fs.readFileSync(path.join(userCatalogDir(), 'builtin.json'), 'utf8'));
    const method = (className: string, methodName: string) =>
      builtin.classes
        .find((cls: { name: string }) => cls.name === className)
        .methods.find((entry: { name: string }) => entry.name === methodName);
    expect(method('MAIN', 'use').optionArgumentIndexes).toEqual([1]);
    expect(method('file', 'create').optionArgumentIndexes).toEqual([1, 3]);
    expect(method('file', 'load').optionArgumentIndexes).toEqual([2, 3]);
    expect(method('table', 'create').optionArgumentIndexes).toEqual([1, 2]);
    expect(method('table', 'load').optionArgumentIndexes).toEqual([1, 2]);
    expect(method('table', 'save').optionArgumentIndexes).toEqual([1, 2]);
    expect(method('string', 'save').optionArgumentIndexes).toEqual([1, 2]);
    expect(method('table', 'append').optionArgumentIndexes).toBeUndefined();
    expect(method('json', 'parse').optionArgumentIndexes).toBeUndefined();
  });

  it('generator is deterministic', () => {
    expect(generateBuiltinSource(path.resolve(root, '..'))).toBe(
      generateBuiltinSource(path.resolve(root, '..')),
    );
  });

  it('reports schema errors with JSON pointers and rejects unknown fields, duplicates and bad regex', () => {
    const unknown = validateLayer(
      { schemaVersion: 1, classes: [{ id: 'a', name: 'A', methods: [], extra: 1 }] },
      'file.json',
    );
    expect(unknown.ok).toBe(false);
    expect(unknown.errors[0].file).toBe('file.json');
    expect(unknown.errors[0].pointer).toBe('/classes/0/extra');

    const duplicate = validateLayer(
      {
        schemaVersion: 1,
        classes: [
          { id: 'same', name: 'A', methods: [] },
          { id: 'same', name: 'B', methods: [] },
        ],
      },
      'dup.json',
    );
    expect(duplicate.ok).toBe(false);
    expect(duplicate.errors[0].pointer).toBe('/classes/1/id');

    const badRegex = validateLayer(
      {
        schemaVersion: 1,
        sqlRules: [
          {
            id: 'r',
            match: {
              kind: 'call',
              receiver: { kind: 'object', pattern: '(' },
              methods: ['x'],
              body: { argumentIndex: 0, syntax: 'code-block' },
            },
            sql: { mode: 'statement', interpolation: 'parser3' },
          },
        ],
      },
      'regex.json',
    );
    expect(badRegex.ok).toBe(false);
    expect(badRegex.errors[0].pointer).toBe('/sqlRules/0/match/receiver/pattern');
    expect(badRegex.errors[0].message).toContain('invalid regex');

    const enabledRule = validateLayer(
      {
        schemaVersion: 1,
        sqlRules: [
          {
            id: 'r',
            enabled: true,
            match: {
              kind: 'call',
              receiver: { kind: 'any' },
              methods: ['x'],
              body: { argumentIndex: 0, syntax: 'code-block' },
            },
            sql: { mode: 'statement', interpolation: 'parser3' },
          },
        ],
      },
    );
    expect(enabledRule.ok).toBe(false);
  });

  it('supports main receivers, argument literal guards and SQL-like body guards', () => {
    const valid = validateLayer({
      schemaVersion: 1,
      sqlRules: [
        {
          id: 'r.main',
          match: {
            kind: 'call',
            receiver: { kind: 'main' },
            methods: ['apply-taint'],
            callSyntax: ['main'],
            body: {
              argumentIndex: 1,
              syntax: 'string',
              guard: { argumentIndex: 0, values: ['sql'] },
            },
          },
          sql: { mode: 'statement', interpolation: 'parser3' },
        },
        {
          id: 'r.select',
          match: {
            kind: 'call',
            receiver: { kind: 'any' },
            methods: ['select'],
            body: { argumentIndex: 0, syntax: 'square', requireSqlLike: true },
          },
          sql: { mode: 'expression', interpolation: 'parser3' },
        },
      ],
    });
    expect(valid.ok).toBe(true);

    const emptyGuard = validateLayer({
      schemaVersion: 1,
      sqlRules: [
        {
          id: 'r.bad',
          match: {
            kind: 'call',
            receiver: { kind: 'main' },
            methods: ['apply-taint'],
            body: {
              argumentIndex: 0,
              syntax: 'string',
              guard: { argumentIndex: 0, values: [] },
            },
          },
          sql: { mode: 'statement', interpolation: 'parser3' },
        },
      ],
    });
    expect(emptyGuard.ok).toBe(false);
    expect(emptyGuard.errors[0].pointer).toContain('/match/body/guard/values');

    const unknownGuardField = validateLayer({
      schemaVersion: 1,
      sqlRules: [
        {
          id: 'r.bad-extra',
          match: {
            kind: 'call',
            receiver: { kind: 'any' },
            methods: ['x'],
            body: {
              argumentIndex: 0,
              syntax: 'code-block',
              guard: { argumentIndex: 0, values: ['x'], extra: true },
            },
          },
          sql: { mode: 'statement', interpolation: 'parser3' },
        },
      ],
    });
    expect(unknownGuardField.ok).toBe(false);
    expect(unknownGuardField.errors[0].pointer).toContain('/match/body/guard');
  });

  it('supports method-body rules with methods/namePattern validation', () => {
    const valid = validateLayer({
      schemaVersion: 1,
      sqlRules: [
        {
          id: 'mb.methods',
          match: { kind: 'method-body', methods: ['_allJoin'] },
          sql: { mode: 'expression', interpolation: 'parser3' },
        },
        {
          id: 'mb.pattern',
          match: { kind: 'method-body', namePattern: '^_all[A-Z]\\w*$' },
          sql: { mode: 'expression', interpolation: 'parser3' },
        },
      ],
    });
    expect(valid.ok).toBe(true);

    const missingMatcher = validateLayer({
      schemaVersion: 1,
      sqlRules: [
        {
          id: 'mb.empty',
          match: { kind: 'method-body' },
          sql: { mode: 'expression', interpolation: 'parser3' },
        },
      ],
    });
    expect(missingMatcher.ok).toBe(false);
    expect(missingMatcher.errors[0].pointer).toBe('/sqlRules/0/match');

    const badRegex = validateLayer({
      schemaVersion: 1,
      sqlRules: [
        {
          id: 'mb.bad-regex',
          match: { kind: 'method-body', namePattern: '(' },
          sql: { mode: 'expression', interpolation: 'parser3' },
        },
      ],
    });
    expect(badRegex.ok).toBe(false);
    expect(badRegex.errors[0].pointer).toBe('/sqlRules/0/match/namePattern');
    expect(badRegex.errors[0].message).toContain('invalid regex');
  });

  it('builtin presets include square PF2 ORM options and guarded apply-taint/asContext rules', () => {
    const builtin = JSON.parse(fs.readFileSync(path.join(userCatalogDir(), 'builtin.json'), 'utf8'));
    const byId = new Map<string, any>(builtin.sqlRules.map((r: any) => [r.id, r]));
    expect(byId.get('pf2.sql-orm-options').match.valueSyntax).toEqual([
      'code-block',
      'string',
    ]);
    expect(byId.get('pf2.sql-orm-options').match.callMethods).toEqual(
      expect.arrayContaining(['aggregateSQL', 'allSQL']),
    );
    expect(byId.get('pf2.sql-orm-aggregate').match).toMatchObject({
      kind: 'call',
      methods: ['aggregate', 'aggregateSQL'],
      body: { argumentIndex: 0, syntax: 'square' },
    });
    expect(byId.get('pf2.sql-orm-select').match).toMatchObject({
      kind: 'call',
      methods: ['select'],
      body: { argumentIndex: 0, syntax: 'square', requireSqlLike: true },
    });
    expect(byId.get('pf2.sql-as-context').match).toMatchObject({
      kind: 'call',
      receiver: { kind: 'object', identifiers: ['self'] },
      methods: ['asContext'],
      body: {
        argumentIndex: 1,
        syntax: 'code-block',
        guard: { argumentIndex: 0, values: ['where', 'update', 'group', 'select'] },
      },
    });
    expect(byId.get('parser3.apply-taint-sql').match).toMatchObject({
      kind: 'call',
      receiver: { kind: 'main' },
      methods: ['apply-taint'],
      body: {
        argumentIndex: 1,
        syntax: 'square',
        guard: { argumentIndex: 0, values: ['sql'] },
      },
    });
    const methodBodies = byId.get('pf2.sql-method-bodies').match;
    expect(methodBodies.kind).toBe('method-body');
    const pattern = new RegExp(methodBodies.namePattern);
    expect(pattern.test('_allJoin')).toBe(true);
    expect(pattern.test('_allWhere')).toBe(true);
    expect(pattern.test('joinHousesModel')).toBe(true);
    expect(pattern.test('_selectExpression')).toBe(true);
    expect(pattern.test('updateStatement')).toBe(true);
    expect(pattern.test('create')).toBe(false);
    expect(methodBodies.resultVariables).toEqual(['result', 'lQuery']);
  });
});

describe('catalog merging', () => {
  it('merges builtin < user < project with origins, replacements, tombstones and field overrides', () => {
    const snapshot = mergeLayers([
      {
        origin: 'builtin',
        layer: {
          schemaVersion: 1,
          classes: [
            { id: 'class.apus/crypto', name: 'apus/crypto', methods: [{ name: 'genKey', callSyntax: 'static' }] },
            { id: 'class.hash', name: 'hash', base: 'base', methods: [{ name: 'create', callSyntax: 'dynamic' }] },
          ],
          sqlRules: [
            {
              id: 'parser3.builtin.sql',
              match: {
                kind: 'call',
                receiver: { kind: 'class', classes: ['void'] },
                methods: ['sql'],
                body: { argumentIndex: 0, syntax: 'code-block' },
              },
              sql: { mode: 'statement', interpolation: 'parser3' },
            },
            {
              id: 'pf2.sql-connection',
              match: {
                kind: 'call',
                receiver: { kind: 'any' },
                methods: ['void'],
                body: { argumentIndex: 0, syntax: 'code-block' },
              },
              sql: { mode: 'statement', interpolation: 'parser3' },
            },
          ],
          settings: { sql: { defaultDialect: 'any', heuristic: { enabled: true }, include: [], exclude: [] } },
          project: { classPathRoots: [], include: [], exclude: [] },
        },
      },
      {
        origin: 'user',
        layer: {
          schemaVersion: 1,
          classes: [
            { id: 'class.hash', name: 'hash', methods: [{ name: 'my', callSyntax: 'any' }] },
            { id: 'user.other', name: 'Other', methods: [] },
            { id: 'class.apus/crypto', name: 'apus/crypto', disabled: true, methods: [] },
          ],
          sqlRules: [
            {
              id: 'pf2.sql-connection',
              disabled: true,
              match: {
                kind: 'call',
                receiver: { kind: 'any' },
                methods: ['void'],
                body: { argumentIndex: 0, syntax: 'code-block' },
              },
              sql: { mode: 'statement', interpolation: 'parser3' },
            },
          ],
          settings: { sql: { heuristic: { enabled: false } } },
        },
      },
      {
        origin: 'project',
        layer: {
          schemaVersion: 1,
          sqlRules: [
            {
              id: 'project.csl',
              match: {
                kind: 'call',
                receiver: { kind: 'object', identifiers: ['CSL'] },
                methods: ['query'],
                body: { argumentIndex: 0, syntax: 'code-block' },
              },
              sql: { mode: 'statement', interpolation: 'parser3' },
            },
          ],
          settings: { sql: { defaultDialect: 'postgres', include: ['*.p'] } },
          project: { documentRoot: 'site', classPathRoots: ['/../vendor'], include: ['**/*.p'], exclude: ['vendor/**'] },
        },
      },
    ]);
    // Запись класса с disabled действует как tombstone и убирается из активных поисков.
    expect(snapshot.classByName.get('apus/crypto')).toBeUndefined();
    expect(snapshot.classById.get('class.apus/crypto')).toMatchObject({ disabled: true, origin: 'user' });
    const hash = snapshot.classByName.get('hash')!;
    expect(hash.origin).toBe('user');
    // Замена полная, без глубокого слияния.
    expect(hash.methods.map((m) => m.name)).toEqual(['my']);
    expect(snapshot.sqlRuleById.get('parser3.builtin.sql')!.origin).toBe('builtin');
    expect(snapshot.sqlRuleById.get('pf2.sql-connection')).toMatchObject({ disabled: true, origin: 'user' });
    expect(snapshot.settings.sql.defaultDialect).toBe('postgres');
    expect(snapshot.settings.sql.heuristic.enabled).toBe(false);
    expect(snapshot.settings.sql.include).toEqual(['*.p']);
    expect(snapshot.project.documentRoot).toBe('site');
    expect(snapshot.project.classPathRoots).toEqual(['/../vendor']);
    expect(snapshot.project.include).toEqual(['**/*.p']);
  });

  it('accepts project.useGitignore with default true and overrides per layer', () => {
    const valid = validateLayer({ schemaVersion: 1, project: { useGitignore: false } });
    expect(valid.ok).toBe(true);
    expect(valid.value?.project?.useGitignore).toBe(false);
    const invalid = validateLayer({ schemaVersion: 1, project: { useGitignore: 'no' } });
    expect(invalid.ok).toBe(false);
    expect(invalid.errors[0].pointer).toBe('/project/useGitignore');
    const defaults = mergeLayers([{ origin: 'builtin', layer: { schemaVersion: 1 } }]);
    expect(defaults.project.useGitignore).toBe(true);
    const overridden = mergeLayers([
      { origin: 'builtin', layer: { schemaVersion: 1, project: { useGitignore: true } } },
      { origin: 'user', layer: { schemaVersion: 1, project: { useGitignore: false } } },
    ]);
    expect(overridden.project.useGitignore).toBe(false);
  });

  it('treats disabled as a per-id tombstone without prefix cascading', () => {
    const rule = (id: string, extra: Record<string, unknown> = {}) => ({
      id,
      match: {
        kind: 'call' as const,
        receiver: { kind: 'any' as const },
        methods: ['sql'],
        body: { argumentIndex: 0, syntax: 'code-block' as const },
      },
      sql: { mode: 'statement' as const, interpolation: 'parser3' as const },
      ...extra,
    });
    const snapshot = mergeLayers([
      {
        origin: 'builtin',
        layer: {
          schemaVersion: 1,
          sqlRules: [
            rule('preset.base'),
            rule('preset.base-aux'),
            rule('preset.keep'),
            rule('preset.keep-aux'),
          ],
        },
      },
      {
        origin: 'user',
        layer: {
          schemaVersion: 1,
          sqlRules: [rule('preset.base', { disabled: true })],
        },
      },
      {
        origin: 'project',
        layer: {
          schemaVersion: 1,
          sqlRules: [
            rule('project.foo', { disabled: true }),
            rule('project.foo-extra'),
            rule('preset.keep', { disabled: true }),
            rule('preset.keep-aux', { disabled: false }),
          ],
        },
      },
    ]);
    expect(snapshot.sqlRuleById.get('preset.base')?.disabled).toBe(true);
    // Отдельные id никогда не меняются при отключении другого id.
    expect(snapshot.sqlRuleById.get('preset.base-aux')?.disabled).toBeUndefined();
    expect(snapshot.sqlRuleById.get('preset.keep')?.disabled).toBe(true);
    expect(snapshot.sqlRuleById.get('preset.keep-aux')?.disabled).toBe(false);
    expect(snapshot.sqlRuleById.get('preset.keep-aux')?.origin).toBe('project');
    expect(snapshot.sqlRuleById.get('project.foo')?.disabled).toBe(true);
    expect(snapshot.sqlRuleById.get('project.foo-extra')?.disabled).toBeUndefined();
  });

  it('preserves and freezes call guards and requireSqlLike during merge', () => {
    const snapshot = mergeLayers([
      {
        origin: 'builtin',
        layer: {
          schemaVersion: 1,
          sqlRules: [
            {
              id: 'r.guard',
              match: {
                kind: 'call',
                receiver: { kind: 'main' },
                methods: ['apply-taint'],
                body: {
                  argumentIndex: 1,
                  syntax: 'square',
                  guard: { argumentIndex: 0, values: ['sql'] },
                },
              },
              sql: { mode: 'statement', interpolation: 'parser3' },
            },
            {
              id: 'r.select',
              match: {
                kind: 'call',
                receiver: { kind: 'any' },
                methods: ['select'],
                body: { argumentIndex: 0, syntax: 'square', requireSqlLike: true },
              },
              sql: { mode: 'expression', interpolation: 'parser3' },
            },
            {
              id: 'r.method-body',
              match: {
                kind: 'method-body',
                methods: ['_allJoin'],
                resultVariables: ['result'],
              },
              sql: { mode: 'expression', interpolation: 'parser3' },
            },
          ],
        },
      },
    ]);
    const guardRule = snapshot.sqlRuleById.get('r.guard')!;
    expect(guardRule.match.kind).toBe('call');
    if (guardRule.match.kind !== 'call') throw new Error('unexpected match kind');
    expect(guardRule.match.body.guard?.values).toEqual(['sql']);
    expect(Object.isFrozen(guardRule.match.body.guard)).toBe(true);
    expect(Object.isFrozen(guardRule.match.body.guard?.values)).toBe(true);
    expect(guardRule.match.body.syntax).toBe('square');
    const selectRule = snapshot.sqlRuleById.get('r.select')!;
    expect(selectRule.match.kind).toBe('call');
    if (selectRule.match.kind !== 'call') throw new Error('unexpected match kind');
    expect(selectRule.match.body.requireSqlLike).toBe(true);
    const methodBodyRule = snapshot.sqlRuleById.get('r.method-body')!;
    expect(methodBodyRule.match.kind).toBe('method-body');
    if (methodBodyRule.match.kind !== 'method-body') throw new Error('unexpected match kind');
    expect(methodBodyRule.match.methods).toEqual(['_allJoin']);
    expect(methodBodyRule.match.resultVariables).toEqual(['result']);
    expect(Object.isFrozen(methodBodyRule.match.methods)).toBe(true);
    expect(Object.isFrozen(methodBodyRule.match.resultVariables)).toBe(true);
  });

  it('rejects invalid overlay layer as a whole and keeps the last valid snapshot', async () => {
    const dir = tmpDir();
    const cfg = path.join(dir, 'cfg');
    const project = path.join(dir, 'project');
    fs.mkdirSync(cfg, { recursive: true });
    fs.mkdirSync(path.join(project, '.parser3-apus'), { recursive: true });
    const userFile = path.join(cfg, 'catalog.json');
    fs.writeFileSync(
      userFile,
      JSON.stringify({
        schemaVersion: 1,
        classes: [{ id: 'user.good', name: 'Good', methods: [] }],
      }),
    );
    const manager = new CatalogManager({
      configDir: cfg,
      projectRoots: [project],
      watch: true,
      debounceMs: 20,
    });
    await new Promise((r) => setTimeout(r, 50));
    try {
      expect(manager.getSnapshot().classByName.get('Good')?.origin).toBe('user');
      const projectFile = path.join(project, '.parser3-apus', 'catalog.json');
      fs.writeFileSync(
        projectFile,
        JSON.stringify({
          schemaVersion: 1,
          classes: [{ id: 'project.bad', name: 'Bad', methods: [], unknown: true }],
        }),
      );
      await new Promise((r) => setTimeout(r, 100));
      manager.reload();
      expect(manager.getSnapshot().classByName.get('Bad')).toBeUndefined();
      expect(manager.getSnapshot().classByName.get('Good')).toBeDefined();
      expect(manager.getErrors().length).toBeGreaterThan(0);
      expect(manager.getErrors()[0].file).toBe(projectFile);
      expect(manager.getErrors()[0].pointer).toContain('/classes/0');
    } finally {
      manager.dispose();
    }
  });

  it('reloads catalog reactively through watcher and keeps old snapshot on invalid write', async () => {
    const dir = tmpDir();
    const cfg = path.join(dir, 'cfg');
    fs.mkdirSync(cfg, { recursive: true });
    const userFile = path.join(cfg, 'catalog.json');
    fs.writeFileSync(userFile, JSON.stringify({ schemaVersion: 1, classes: [] }));
    const manager = new CatalogManager({ configDir: cfg, projectRoots: [], watch: true, debounceMs: 20 });
    await new Promise((r) => setTimeout(r, 50));
    try {
      const notifications: number[] = [];
      manager.subscribe((snapshot) => notifications.push(snapshot.classes.length));
      fs.writeFileSync(
        userFile,
        JSON.stringify({
          schemaVersion: 1,
          classes: [{ id: 'user.added', name: 'Added', methods: [] }],
        }),
      );
      for (let i = 0; i < 120 && !manager.getSnapshot().classByName.get('Added'); i++) {
        await new Promise((r) => setTimeout(r, 25));
      }
      expect(manager.getSnapshot().classByName.get('Added')).toBeDefined();
      expect(notifications.length).toBeGreaterThan(0);
      const before = manager.getSnapshot();
      fs.writeFileSync(userFile, '{ not json');
      await new Promise((r) => setTimeout(r, 250));
      expect(manager.getSnapshot()).toBe(before);
      expect(manager.getErrors().length).toBeGreaterThan(0);
    } finally {
      manager.dispose();
    }
  });

  it('isolates project catalog layers per workspace root in multi-root mode', () => {
    const parent = tmpDir();
    const rootA = path.join(parent, 'rootA');
    const rootB = path.join(parent, 'rootB');
    const cfg = path.join(parent, 'cfg');
    fs.mkdirSync(path.join(rootA, '.parser3-apus'), { recursive: true });
    fs.mkdirSync(path.join(rootB, '.parser3-apus'), { recursive: true });
    fs.mkdirSync(cfg, { recursive: true });
    fs.writeFileSync(
      path.join(rootA, '.parser3-apus', 'catalog.json'),
      JSON.stringify({
        schemaVersion: 1,
        classes: [{ id: 'project.a', name: 'OnlyA', methods: [] }],
        settings: { sql: { defaultDialect: 'postgres', heuristic: { enabled: true }, include: [], exclude: [] } },
        project: { documentRoot: 'a-site', classPathRoots: [], include: [], exclude: [] },
      }),
    );
    fs.writeFileSync(
      path.join(rootB, '.parser3-apus', 'catalog.json'),
      JSON.stringify({
        schemaVersion: 1,
        classes: [{ id: 'project.b', name: 'OnlyB', methods: [] }],
        settings: { sql: { defaultDialect: 'mysql', heuristic: { enabled: false }, include: [], exclude: [] } },
        project: { documentRoot: 'b-site', classPathRoots: [], include: [], exclude: [] },
      }),
    );
    const manager = new CatalogManager({ configDir: cfg, projectRoots: [rootA, rootB], watch: false });
    try {
      const snapA = manager.getSnapshotForRoot(rootA);
      const snapB = manager.getSnapshotForRoot(rootB);
      expect(snapA.classByName.get('OnlyA')?.origin).toBe('project');
      expect(snapA.classByName.get('OnlyB')).toBeUndefined();
      expect(snapB.classByName.get('OnlyB')?.origin).toBe('project');
      expect(snapB.classByName.get('OnlyA')).toBeUndefined();
      expect(snapA.settings.sql.defaultDialect).toBe('postgres');
      expect(snapB.settings.sql.defaultDialect).toBe('mysql');
      expect(snapA.settings.sql.heuristic.enabled).toBe(true);
      expect(snapB.settings.sql.heuristic.enabled).toBe(false);
      expect(snapA.project.documentRoot).toBe('a-site');
      expect(snapB.project.documentRoot).toBe('b-site');
    } finally {
      manager.dispose();
    }
  });

  it('loads user and project layers from real paths and reports validateCatalog output', () => {
    const dir = tmpDir();
    const cfg = path.join(dir, 'cfg');
    fs.mkdirSync(cfg, { recursive: true });
    fs.writeFileSync(
      path.join(cfg, 'catalog.json'),
      JSON.stringify({ schemaVersion: 1, classes: [{ id: 'u', name: 'UserClass', methods: [] }] }),
    );
    const project = path.join(dir, 'proj');
    fs.mkdirSync(path.join(project, '.parser3-apus'), { recursive: true });
    fs.writeFileSync(
      path.join(project, '.parser3-apus', 'catalog.json'),
      JSON.stringify({ schemaVersion: 1, classes: [{ id: 'p', name: 'ProjectClass', methods: [] }] }),
    );
    const loaded = loadCatalog({ configDir: cfg, projectRoots: [project] });
    expect(loaded.errors).toEqual([]);
    expect(loaded.snapshot.classByName.get('UserClass')?.origin).toBe('user');
    expect(loaded.snapshot.classByName.get('ProjectClass')?.origin).toBe('project');
    const ok = validateCatalog({ configDir: cfg, projectRoots: [project] });
    expect(ok.ok).toBe(true);
    expect(ok.text).toContain('Catalog OK');
  });
});

describe('CLI', () => {
  it('validate-catalog reports success and failure with exit codes', () => {
    const cli = path.join(root, 'packages', 'server', 'dist', 'parser3-apus-lsp.js');
    const version = cp.spawnSync(process.execPath, [cli, '--version'], { encoding: 'utf8' });
    expect(version.status).toBe(0);
    const serverPkg = JSON.parse(
      fs.readFileSync(path.join(root, 'packages', 'server', 'package.json'), 'utf8'),
    ) as { version: string };
    expect(version.stdout.trim()).toBe(serverPkg.version);

    const dir = tmpDir();
    fs.mkdirSync(path.join(dir, '.parser3-apus'), { recursive: true });
    const good = cp.spawnSync(
      process.execPath,
      [cli, 'validate-catalog', '--workspace', dir],
      { encoding: 'utf8' },
    );
    expect(good.status).toBe(0);
    expect(good.stdout).toContain('Catalog OK');
    fs.writeFileSync(
      path.join(dir, '.parser3-apus', 'catalog.json'),
      JSON.stringify({ schemaVersion: 1, classes: [{ id: 'x', name: 'X', methods: [], extra: true }] }),
    );
    const bad = cp.spawnSync(
      process.execPath,
      [cli, 'validate-catalog', '--workspace', dir],
      { encoding: 'utf8' },
    );
    expect(bad.status).toBe(1);
    expect(bad.stdout).toContain('catalog.json');
    expect(bad.stdout).toContain('/classes/0/extra');
  });
});
