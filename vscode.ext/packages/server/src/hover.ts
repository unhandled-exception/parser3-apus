import {
  CallSite,
  ClassDeclaration,
  MethodDeclaration,
  VariableOccurrence,
  positionToOffset,
} from '@parser3-apus/parser';
import { findMethod as findCatalogMethod } from '@parser3-apus/catalog';
import { Hover, MarkupContent } from 'vscode-languageserver/node';
import {
  ChainSegmentResolution,
  ForeachBindingInfo,
  IndexedFile,
  ProjectIndex,
  ProjectMethodDeclaration,
  StaticValue,
  WorkspaceManager,
  staticValueClasses,
} from './project';
import { buildVariableIndex, classNameAt, findVariableTargetAt } from './variables';
import {
  RouteTargetHit,
  findRouteTargetAt,
  resolveRouteMethodDeclarations,
} from './route-targets';
import { classDocsInHeader, methodDocsAfterSignature } from './doc-comments';
import { CancellationCheck } from './util';
import { renderDocMarkdown } from './doc-render';

function markdownHover(
  code: string,
  docs: string | undefined,
  meta: string[],
): Hover & { contents: MarkupContent } {
  const sections = [`\`\`\`parser3\n${code}\n\`\`\``];
  if (docs) sections.push(renderDocMarkdown(docs));
  if (meta.length > 0) sections.push(meta.join('  \n'));
  const contents: MarkupContent = { kind: 'markdown', value: sections.join('\n\n') };
  return { contents };
}

function typeSummary(types: StaticValue[] | undefined): string | undefined {
  if (!types || types.length === 0) return undefined;
  const classes: string[] = [];
  const primitives: string[] = [];
  let hashCount = 0;
  for (const value of types) {
    if (value.kind === 'class') {
      if (!classes.includes(value.className)) classes.push(value.className);
    } else if (value.kind === 'primitive') {
      if (!primitives.includes(value.name)) primitives.push(value.name);
    } else {
      hashCount++;
    }
  }
  const parts = [...classes, ...primitives];
  if (hashCount > 0) {
    parts.push(hashCount > 1 ? `hash (вариантов: ${hashCount})` : 'hash');
  }
  return parts.length > 0 ? parts.join(' | ') : undefined;
}

function metaLine(label: string, value: string | undefined): string[] {
  return value ? [`${label}: ${value}`] : [];
}

function docsAbove(file: IndexedFile, offset: number): string | undefined {
  const before = file.text.slice(0, offset);
  const lineIndex = before.split(/\r?\n/).length - 1;
  const lines = file.text.split(/\r?\n/);
  const collected: string[] = [];
  let index = lineIndex - 1;
  while (index >= 0) {
    const trimmed = lines[index]!.trim();
    if (!trimmed.startsWith('##')) break;
    collected.unshift(trimmed.replace(/^##\s?/, ''));
    index--;
  }
  return collected.length > 0 ? collected.join('\n') : undefined;
}

function trailingMethodComment(file: IndexedFile, method: MethodDeclaration): string | undefined {
  if (!method.headerCommentRange) return undefined;
  const raw = file.text
    .slice(method.headerCommentRange.start, method.headerCommentRange.end)
    .trim()
    .replace(/^#+\s?/, '')
    .trim();
  return raw || undefined;
}

export function methodDocs(file: IndexedFile, method: MethodDeclaration): string | undefined {
  const above = docsAbove(file, method.range.start);
  const after = methodDocsAfterSignature(file, method);
  const trailing = trailingMethodComment(file, method);
  return [above, after, trailing].filter((part): part is string => !!part).join('\n') || undefined;
}

function classDocs(file: IndexedFile, decl: ClassDeclaration): string | undefined {
  const above = docsAbove(file, decl.range.start);
  const inHeader = classDocsInHeader(file, decl);
  return [above, inHeader].filter((part): part is string => !!part).join('\n') || undefined;
}

export function methodSignature(method: MethodDeclaration, includeLocals = true): string {
  const parameters = method.parameters
    .map((parameter) => (parameter.raw || parameter.name).trim())
    .join(';');
  const prefix = method.isStatic ? 'static:' : '';
  let signature = `@${prefix}${method.rawName || method.name}[${parameters}]`;
  if (includeLocals && method.locals.length > 0) {
    const locals = method.locals
      .map((local) => (local.raw || local.name).trim())
      .join(';');
    signature += `[${locals}]`;
  }
  return signature;
}

function classSignature(decl: ClassDeclaration): string {
  const lines = [`@CLASS ${decl.name}`];
  if (decl.baseName) lines.push(`@BASE ${decl.baseName}`);
  return lines.join('\n');
}

function describeClass(project: ProjectIndex, name: string): Hover | undefined {
  const decls = project.findClassDeclarations(name);
  if (decls.length > 0) {
    const first = decls[0]!;
    return markdownHover(classSignature(first.decl), classDocs(first.file, first.decl), [
      `Класс: ${first.decl.name}`,
      'Происхождение: проект',
    ]);
  }
  const catalogClass = project.getSnapshot().classByName.get(name);
  if (!catalogClass) return undefined;
  const origin = catalogClass.origin ?? 'catalog';
  const code = [`@CLASS ${catalogClass.name}`];
  if (catalogClass.base) code.push(`@BASE ${catalogClass.base}`);
  return markdownHover(code.join('\n'), undefined, [
    `Класс: ${catalogClass.name}`,
    `Происхождение: каталог (${origin})`,
  ]);
}

function describeMethodDeclaration(
  project: ProjectIndex,
  file: IndexedFile,
  method: MethodDeclaration,
): Hover & { contents: MarkupContent } {
  return markdownHover(methodSignature(method), methodDocs(file, method), [
    ...metaLine('Класс', method.className),
    'Происхождение: проект',
  ]);
}

function describeMethodDeclarations(
  project: ProjectIndex,
  declarations: ProjectMethodDeclaration[],
): Hover | undefined {
  if (declarations.length === 0) return undefined;
  const hovers = declarations.map((declaration) =>
    describeMethodDeclaration(project, declaration.file, declaration.method),
  );
  if (hovers.length === 1) return hovers[0];
  return {
    contents: {
      kind: 'markdown',
      value: hovers.map((hover) => hover.contents.value).join('\n\n---\n\n'),
    },
  };
}

function describeRouteTarget(
  project: ProjectIndex,
  file: IndexedFile,
  hit: RouteTargetHit,
): Hover | undefined {
  return describeMethodDeclarations(
    project,
    resolveRouteMethodDeclarations(project, file, hit),
  );
}

function describeCatalogMethod(
  project: ProjectIndex,
  className: string,
  methodName: string,
  callSyntax?: string,
): Hover | undefined {
  const found = findCatalogMethod(project.getSnapshot(), className, methodName);
  if (!found) return undefined;
  const cls = found.cls;
  const method = found.method;
  const kind =
    callSyntax === 'constructor'
      ? 'constructor'
      : callSyntax === 'static' || method.callSyntax === 'static'
        ? 'static'
        : 'dynamic';
  const sep = kind === 'constructor' ? '::' : kind === 'static' ? ':' : '.';
  const meta = [
    `Класс: ${cls.name}`,
    `Вид: ${kind}`,
    ...(method.arity
      ? [`Аргументы: ${method.arity.min}–${method.arity.max}`]
      : []),
    `Происхождение: каталог (${cls.origin ?? 'builtin'})`,
  ];
  const signature = method.signature ?? `${cls.name}${sep}${method.name}`;
  return markdownHover(signature, method.description, meta);
}

function describeModuleBinding(
  project: ProjectIndex,
  modules: ChainSegmentResolution['modules'],
): Hover | undefined {
  const target = modules[0];
  if (!target) return undefined;
  const binding = target.binding;
  const ownerClass = classNameAt(binding.file.parse, binding.range.start);
  const classDef = binding.classDef?.raw ?? binding.className;
  return markdownHover(`assignModule[${binding.name};${classDef}]`, undefined, [
    `Тип: ${binding.className}`,
    ...metaLine('Владелец', ownerClass),
    'Вид: свойство модуля',
  ]);
}

function describeExplicitProperty(
  project: ProjectIndex,
  resolution: ChainSegmentResolution,
): Hover | undefined {
  const declaration = resolution.getters[0] ?? resolution.setters[0];
  if (!declaration) return undefined;
  const signatures = [
    ...resolution.getters.map((getter) => methodSignature(getter.method)),
    ...resolution.setters.map((setter) => methodSignature(setter.method)),
  ];
  const docs = [
    ...resolution.getters.map((getter) => methodDocs(getter.file, getter.method)),
    ...resolution.setters.map((setter) => methodDocs(setter.file, setter.method)),
  ]
    .filter((part): part is string => !!part)
    .join('\n');
  return markdownHover(signatures.join('\n'), docs || undefined, [
    ...metaLine('Владелец', declaration.method.className),
    'Вид: свойство',
  ]);
}

function describeHashKeys(
  resolution: ChainSegmentResolution,
): Hover | undefined {
  const first = resolution.hashKeys[0];
  if (!first) return undefined;
  const valueTypes = resolution.hashKeys.flatMap((entry) => entry.valueTypes ?? []);
  const meta = [
    ...metaLine('Тип', typeSummary(valueTypes)),
    'Область: ключ hash',
    ...(resolution.hashKeys.length > 1
      ? [`Определений: ${resolution.hashKeys.length}`]
      : []),
  ];
  return markdownHover(`$.${first.name}`, undefined, meta);
}

function describeField(
  project: ProjectIndex,
  className: string,
  fieldName: string,
  code = `$self.${fieldName}`,
): Hover | undefined {
  const ormDeclarations = project.findOrmFieldDeclarations(className, fieldName);
  const fieldTypes = project.getFieldStaticTypes(className, fieldName);
  const explicit = project.findExplicitProperty(className, fieldName);
  if (explicit) {
    const getters = explicit.getters;
    const setters = explicit.setters;
    return describeExplicitProperty(project, {
      core: false,
      modules: [],
      getters,
      setters,
      exportedFields: [],
      fields: [],
      unresolvedFields: [],
      hashKeys: [],
      methods: [],
      explicit: true,
      explicitName: fieldName,
      types: fieldTypes,
    });
  }
  const declaration = ormDeclarations[0];
  if (!declaration && fieldTypes.length === 0) return undefined;
  const docs = declaration
    ? docsAbove(declaration.file, declaration.range.start)
    : undefined;
  return markdownHover(code, docs, [
    ...metaLine('Тип', typeSummary(fieldTypes)),
    `Владелец: ${className}`,
    declaration ? 'Вид: ORM-поле' : 'Область: поле',
  ]);
}

function describeCoreHover(types: StaticValue[] | undefined): Hover | undefined {
  const summary = typeSummary(types);
  if (!summary) return undefined;
  return markdownHover('core', undefined, [`Тип: ${summary}`]);
}

function describeResolution(
  project: ProjectIndex,
  resolution: ChainSegmentResolution,
): Hover | undefined {
  if (resolution.explicit) return describeExplicitProperty(project, resolution);
  if (resolution.core) {
    return markdownHover('$self.core', undefined, [
      ...metaLine('Тип', typeSummary(resolution.types)),
      'Вид: поле core модели',
    ]);
  }
  if (resolution.modules.length > 0) return describeModuleBinding(project, resolution.modules);
  if (resolution.fields.length > 0) {
    const described: Array<{ hover: Hover; className: string }> = [];
    for (const field of resolution.fields) {
      const hover = describeField(project, field.className, field.fieldName);
      if (hover) described.push({ hover, className: field.className });
    }
    if (described.length === 1) return described[0]!.hover;
    if (described.length > 1) {
      const fieldName = resolution.fields[0]!.fieldName;
      const meta = [
        ...metaLine('Тип', typeSummary(resolution.types)),
        `Владелец: ${described.map((entry) => entry.className).join(', ')}`,
        'Область: поле',
      ];
      return markdownHover(`$self.${fieldName}`, undefined, meta);
    }
  }
  if (resolution.hashKeys.length > 0) return describeHashKeys(resolution);
  if (resolution.methods.length > 0) {
    return describeMethodDeclarations(project, resolution.methods);
  }
  if (resolution.catalogMethod) {
    return describeCatalogMethod(
      project,
      resolution.catalogMethod.className,
      resolution.catalogMethod.methodName,
    );
  }
  return undefined;
}

function describeStaticFieldHover(
  project: ProjectIndex,
  target: NonNullable<ReturnType<ProjectIndex['resolveStaticField']>>,
  code: string,
): Hover {
  if (target.origin === 'project') {
    if (target.explicit) {
      return describeExplicitProperty(project, {
        core: false,
        modules: [],
        getters: target.getters,
        setters: target.setters,
        exportedFields: target.exportedFields,
        fields: [],
        unresolvedFields: [],
        hashKeys: [],
        methods: [],
        explicit: true,
        explicitName: target.fieldName,
        types: target.types,
      })!;
    }
    const first = target.assignments[0] ?? target.exportedFields[0];
    const docs = first ? docsAbove(first.file, first.range.start) : undefined;
    return markdownHover(code, docs, [
      ...metaLine('Тип', typeSummary(target.types)),
      `Владелец: ${target.className}`,
      'Область: статическое поле',
    ]);
  }
  const field = target.catalogField;
  return markdownHover(code, field?.description, [
    ...metaLine('Тип', typeSummary(target.types)),
    `Класс: ${target.className}`,
    `Происхождение: каталог (${target.catalogClass?.origin ?? 'builtin'})`,
  ]);
}

function describeResolutionHover(
  project: ProjectIndex,
  resolution: ChainSegmentResolution,
  code: string,
): Hover | null {
  const described = describeResolution(project, resolution);
  if (described) return described;
  const classNames = staticValueClasses(resolution.types).map(
    (value) => value.className,
  );
  if (classNames.length > 0) {
    return markdownHover(code, undefined, [`Тип: ${classNames.join(' | ')}`]);
  }
  return null;
}

function describeForeachVariable(
  project: ProjectIndex,
  binding: ForeachBindingInfo,
  variable: ForeachBindingInfo['scope']['key'],
): Hover | undefined {
  if (!variable) return undefined;
  const types: StaticValue[] =
    variable.kind === 'key'
      ? [{ kind: 'primitive', name: 'string' }]
      : binding.valueTypes;
  return markdownHover(`$${variable.name}`, undefined, [
    ...metaLine('Тип', typeSummary(types)),
    'Область: переменная foreach',
  ]);
}

function describeAlias(project: ProjectIndex, name: string, classes: string[]): Hover | undefined {
  if (classes.length === 0) return undefined;
  return markdownHover(`$${name}`, undefined, [
    `Тип: ${classes.join(' | ')}`,
    'Вид: алиас модели',
  ]);
}

function describeOccurrence(
  project: ProjectIndex,
  file: IndexedFile,
  occurrence: VariableOccurrence,
  isCancelled?: CancellationCheck,
  useVariableIndex = true,
): Hover | undefined {
  if (isCancelled?.()) return undefined;
  const name = occurrence.rawName || occurrence.name;
  if (occurrence.rawName === 'self') return undefined;
  const foreachBinding = project.findForeachBindingForName(
    file,
    occurrence.range.start,
    name,
  );
  if (foreachBinding) {
    return describeForeachVariable(
      project,
      foreachBinding.binding,
      foreachBinding.variable,
    );
  }
  if (useVariableIndex) {
    const aliasClasses = project.getAliasTargetClasses(file, occurrence, isCancelled);
    if (aliasClasses.length > 0) return describeAlias(project, name, aliasClasses);
  }
  const index = useVariableIndex ? buildVariableIndex(project, isCancelled) : undefined;
  if (isCancelled?.()) return undefined;
  const target = index ? findVariableTargetAt(index, file, occurrence.range.start) : undefined;
  const method = file.parse.enclosingMethod(occurrence.range.start);
  const ownerClass = classNameAt(file.parse, occurrence.range.start);
  if (target?.kind === 'field') {
    const prefix = 'field:';
    const rest = target.key.slice(prefix.length);
    const separator = rest.indexOf('|');
    if (separator >= 0) {
      const className = rest.slice(0, separator);
      const fieldName = rest.slice(separator + 1);
      const resolution = project.resolveClassProperty(className, fieldName);
      const hover = describeResolution(project, resolution);
      if (hover) return hover;
      return describeField(project, className, fieldName, `$${name}`);
    }
  }
  const types = project.getOccurrenceStaticTypes(file, occurrence);
  let scope = 'локальная переменная';
  if (name === 'result') scope = 'результат';
  else if (method?.parameters.some((parameter) => parameter.name === name)) {
    scope = 'параметр';
  }
  return markdownHover(`$${name}`, undefined, [
    ...metaLine('Тип', typeSummary(types)),
    `Область: ${scope}`,
    ...metaLine('Владелец', ownerClass === 'MAIN' ? undefined : ownerClass),
  ]);
}

function describeCall(
  project: ProjectIndex,
  file: IndexedFile,
  call: CallSite,
): Hover | undefined {
  const resolved = project.resolveCall(file, call);
  if (resolved.projectDeclarations.length > 0) {
    const declaration = resolved.projectDeclarations[0]!;
    return describeMethodDeclaration(project, declaration.file, declaration.method);
  }
  if (resolved.catalogClass && resolved.catalogMethod) {
    return describeCatalogMethod(
      project,
      resolved.catalogClass,
      resolved.catalogMethod,
      call.callSyntax,
    );
  }
  return undefined;
}

export interface HoverOptions {
  isCancelled?: CancellationCheck;
  useVariableIndex?: boolean;
}

export function getHover(
  workspace: WorkspaceManager,
  uri: string,
  position: { line: number; character: number },
  isCancelled?: CancellationCheck,
): Hover | null {
  const { file, project } = workspace.locate(uri);
  if (!file || !project) return null;
  return getHoverForFile(project, file, position, { isCancelled });
}

export function getHoverForFile(
  project: ProjectIndex,
  file: IndexedFile,
  position: { line: number; character: number },
  options: HoverOptions = {},
): Hover | null {
  const hover = hoverForFile(project, file, position, options);
  return options.isCancelled?.() ? null : hover;
}

function hoverForFile(
  project: ProjectIndex,
  file: IndexedFile,
  position: { line: number; character: number },
  options: HoverOptions = {},
): Hover | null {
  const { isCancelled, useVariableIndex = true } = options;
  if (isCancelled?.()) return null;
  const offset = positionToOffset(file.text, position);
  if (project.isDynamicOffset(file, offset)) return null;

  const routeTarget = findRouteTargetAt(file, offset);
  if (routeTarget) return describeRouteTarget(project, file, routeTarget) ?? null;

  const templateSymbol = project.findTemplateSymbolAt(file, offset);
  if (templateSymbol) {
    if (templateSymbol.kind === 'path-ref') {
      const targetFile = templateSymbol.ref.targetPath
        ? project.getFile(templateSymbol.ref.targetPath)
        : undefined;
      return markdownHover(templateSymbol.ref.rawPath, undefined, [
        ...metaLine('Путь шаблона', templateSymbol.ref.path),
        ...(targetFile ? [`Файл: ${targetFile.path}`] : []),
      ]);
    }
    if (templateSymbol.kind === 'context-usage') {
      return markdownHover(`$${templateSymbol.usage.name}`, undefined, [
        'Область: контекстная переменная шаблона',
      ]);
    }
    return markdownHover(`$.${templateSymbol.key.name}`, undefined, [
      'Область: контекстная переменная шаблона',
    ]);
  }

  const moduleDef = project.findModuleClassDefAt(file, offset);
  if (moduleDef) {
    if (moduleDef.part === 'class') {
      return describeClass(project, moduleDef.binding.className) ?? null;
    }
    return markdownHover(moduleDef.binding.classDef?.raw ?? moduleDef.binding.className, undefined, [
      ...metaLine('Класс', moduleDef.binding.className),
      'Вид: модуль assignModule',
    ]);
  }

  const literalHit = project.findClassDefLiteralAt(file, offset);
  if (literalHit) {
    const declaration = literalHit.literal.declarations[0];
    if (!declaration) return null;
    return markdownHover(
      classSignature(declaration.decl),
      classDocs(declaration.file, declaration.decl),
      [
        `Класс: ${declaration.decl.name}`,
        `Файл: ${literalHit.literal.targetFile.path}`,
        'Происхождение: проект',
      ],
    );
  }

  const staticHit = project.findStaticFieldHitAt(file, offset);
  if (staticHit) {
    const { occurrence, part } = staticHit;
    if (part === 'class') {
      const className =
        project.getStaticFieldClassNames(file, occurrence.className, occurrence.range.start)[0] ??
        occurrence.className;
      return describeClass(project, className) ?? null;
    }
    if (part === 'field') {
      const target = project.resolveStaticField(file, occurrence);
      if (!target) return null;
      const code =
        occurrence.className === 'BASE'
          ? `BASE:${occurrence.fieldName}`
          : `${occurrence.className}:${occurrence.fieldName}`;
      return describeStaticFieldHover(project, target, code);
    }
    const segmentIndex = staticHit.segmentIndex ?? 0;
    const resolution = project.resolveStaticFieldPathSegment(file, occurrence, segmentIndex);
    const segment = occurrence.propertyChain[segmentIndex] ?? '';
    const code =
      occurrence.className === 'BASE'
        ? `BASE:${occurrence.fieldName}.${segment}`
        : `${occurrence.className}:${occurrence.fieldName}.${segment}`;
    const described =
      describeResolution(project, resolution) ??
      describeResolutionHover(project, resolution, code);
    if (described) return described;
    return markdownHover(code, undefined, [
      ...metaLine('Тип', typeSummary(resolution.types)),
    ]);
  }

  const ormDeclaration = project.findOrmFieldDeclarationAt(file, offset);
  if (ormDeclaration) {
    return (
      describeField(project, ormDeclaration.className, ormDeclaration.name, `$.${ormDeclaration.name}`) ??
      null
    );
  }

  const hashDeclaration = project.findHashKeyDeclarationAt(file, offset);
  if (hashDeclaration) {
    const types = hashDeclaration.valueTypes ?? [];
    return markdownHover(`$.${hashDeclaration.name}`, undefined, [
      ...metaLine('Тип', typeSummary(types)),
      'Область: ключ hash',
    ]);
  }

  const foreachDeclaration = project.getForeachDeclarationAt(file, offset);
  if (foreachDeclaration) {
    return (
      describeForeachVariable(project, foreachDeclaration.binding, foreachDeclaration.variable) ??
      null
    );
  }

  for (const method of file.parse.symbols.methods) {
    for (const parameter of method.parameters) {
      if (offset >= parameter.nameRange.start && offset <= parameter.nameRange.end) {
        return markdownHover(`$${parameter.name}`, undefined, [
          'Область: параметр',
          `Владелец: ${method.className}`,
        ]);
      }
    }
    for (const local of method.locals) {
      if (offset >= local.nameRange.start && offset <= local.nameRange.end) {
        return markdownHover(`$${local.name}`, undefined, [
          'Область: локальная переменная',
          `Владелец: ${method.className}`,
        ]);
      }
    }
  }

  for (const occurrence of file.parse.symbols.variables) {
    for (let index = 0; index < occurrence.propertyNameRanges.length; index++) {
      const range = occurrence.propertyNameRanges[index]!;
      if (offset < range.start || offset > range.end) continue;
      if (index === 0 && occurrence.propertyChain[0] === 'core') {
        const coreHover = describeCoreHover(
          project.getCoreTypesForOccurrence(file, occurrence),
        );
        if (coreHover) return coreHover;
      }
      const resolution = project.resolveVariablePropertySegment(file, occurrence, index);
      const hover = describeResolution(project, resolution);
      if (hover) return hover;
    }
  }

  for (const occurrence of file.parse.symbols.variables) {
    const range = occurrence.nameRange;
    if (range.start === range.end) continue;
    if (offset < range.start || offset > range.end) continue;
    if (occurrence.rawName === 'core') {
      const coreHover = describeCoreHover(
        project.getCoreTypesForOccurrence(file, occurrence),
      );
      if (coreHover) return coreHover;
    }
    if (occurrence.rawName === 'CLASS' && occurrence.propertyChain.length > 0) {
      const owner = classNameAt(file.parse, occurrence.range.start);
      return owner ? (describeClass(project, owner) ?? null) : null;
    }
    if (isCancelled?.()) return null;
    const hover = describeOccurrence(
      project,
      file,
      occurrence,
      isCancelled,
      useVariableIndex,
    );
    if (hover) return hover;
  }

  const callHit = project.findCallAt(file, offset);
  if (callHit) {
    if (callHit.part === 'class' && callHit.call.className) {
      if (callHit.call.className === 'BASE') {
        const owner = callHit.call.enclosingMethod?.className;
        const baseName = owner ? project.getClassBases(owner)[0] : undefined;
        return baseName ? (describeClass(project, baseName) ?? null) : null;
      }
      return describeClass(project, callHit.call.className) ?? null;
    }
    if (callHit.part === 'method') {
      return describeCall(project, file, callHit.call) ?? null;
    }
    if (callHit.part === 'receiver') {
      if (callHit.call.receiverSegments && callHit.call.receiverSegments.length >= 2) {
        const segment = project.findChainSegmentAt(file, callHit.call, offset);
        if (segment !== undefined) {
          const segmentName = callHit.call.receiverSegments[segment] ?? '';
          const normalized = segmentName.startsWith('$') ? segmentName.slice(1) : segmentName;
          if (normalized === 'core') {
            const coreHover = describeCoreHover(
              project.getCoreTypesForCallSegment(file, callHit.call, segment),
            );
            if (coreHover) return coreHover;
          }
          const resolution = project.resolveCallChainSegment(file, callHit.call, segment);
          return describeResolutionHover(
            project,
            resolution,
            callHit.call.receiverSegments[segment] ?? '',
          );
        }
      }
      if (callHit.call.receiverSegments?.length === 1) {
        const receiver = callHit.call.receiverSegments[0]!;
        const normalized = receiver.startsWith('$') ? receiver.slice(1) : receiver;
        const propertyResolution = project.resolveBareReceiverProperty(
          file,
          callHit.call,
        );
        if (propertyResolution) {
          const propertyHover = describeResolutionHover(
            project,
            propertyResolution,
            normalized,
          );
          if (propertyHover) return propertyHover;
        }
        const classes = project.getCallReceiverClasses(file, callHit.call);
        if (classes.length > 0) {
          return markdownHover(normalized, undefined, [`Тип: ${classes.join(' | ')}`]);
        }
      }
    }
  }

  for (const method of file.parse.symbols.methods) {
    if (offset >= method.nameRange.start && offset <= method.nameRange.end) {
      return describeMethodDeclaration(project, file, method);
    }
  }
  for (const decl of file.parse.symbols.classes) {
    if (offset >= decl.nameRange.start && offset <= decl.nameRange.end) {
      return describeClass(project, decl.name) ?? null;
    }
  }
  for (const ref of file.parse.symbols.classReferences) {
    if (offset >= ref.nameRange.start && offset <= ref.nameRange.end) {
      if (ref.kind === 'call' && ref.callSite) {
        const resolved = project.resolveCall(file, ref.callSite);
        if (resolved.projectDeclarations.length > 0) {
          const declaration = resolved.projectDeclarations[0]!;
          return describeMethodDeclaration(project, declaration.file, declaration.method);
        }
        if (resolved.catalogClass && resolved.catalogMethod) {
          return (
            describeCatalogMethod(
              project,
              resolved.catalogClass,
              resolved.catalogMethod,
              ref.callSite.callSyntax,
            ) ?? null
          );
        }
      }
      return describeClass(project, ref.name) ?? null;
    }
  }
  return null;
}
