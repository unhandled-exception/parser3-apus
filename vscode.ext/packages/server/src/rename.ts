import {
  MethodDeclaration,
  Range,
  StaticFieldOccurrence,
  positionToOffset,
} from '@parser3-apus/parser';
import {
  ChainModuleBinding,
  ChainSegmentResolution,
  ExportedFieldBinding,
  IndexedFile,
  ProjectIndex,
  ProjectMethodDeclaration,
  TextRangeLocation,
  WorkspaceManager,
  exportedFieldBindingKey,
  exportedFieldNameRange,
  exportedFieldWinner,
  rangeToLsp,
} from './project';
import {
  VariableIndex,
  VariableTarget,
  buildVariableIndex,
  classNameAt,
  findVariableTargetAt,
  mayHaveVariableAt,
  parseFieldKey,
} from './variables';
import {
  callSegmentRangeAt,
  variableNameOccurrenceAt,
  variablePropertyAt,
} from './positions';
import type { WorkspaceEdit } from 'vscode-languageserver/node';
import { foreachScopeVariable } from './foreach';
import { RawEdit, toWorkspaceEdit } from './text-edits';
import { CancellationCheck } from './util';

export interface PrepareRenameResult {
  range: TextRangeLocation['range'];
  placeholder: string;
}

export type RenameResult = { edit: WorkspaceEdit } | { error: string };

type RenameDetection =
  | {
      kind: 'local';
      file: IndexedFile;
      range: Range;
      placeholder: string;
      key: string;
      index: VariableIndex;
    }
  | {
      kind: 'field';
      file: IndexedFile;
      range: Range;
      placeholder: string;
      className: string;
      fieldName: string;
    }
  | {
      kind: 'exported-field';
      file: IndexedFile;
      range: Range;
      placeholder: string;
      className: string;
      fieldName: string;
    }
  | {
      kind: 'property';
      file: IndexedFile;
      range: Range;
      placeholder: string;
      className: string;
      propertyName: string;
    }
  | {
      kind: 'static-field';
      file: IndexedFile;
      range: Range;
      placeholder: string;
      className: string;
      fieldName: string;
    }
  | {
      kind: 'module';
      file: IndexedFile;
      range: Range;
      placeholder: string;
      binding: ChainModuleBinding;
    }
  | {
      kind: 'method';
      file: IndexedFile;
      range: Range;
      placeholder: string;
      methodName: string;
      startClasses: string[];
    }
  | {
      kind: 'class';
      file: IndexedFile;
      range: Range;
      placeholder: string;
      className: string;
    };

const IDENTIFIER = /^[A-Za-z_\u0080-\uFFFF][A-Za-z0-9_\u0080-\uFFFF-]*$/;

function cancelledRename(): RenameResult {
  return { error: 'Операция отменена' };
}

function renameEdit(edits: RawEdit[], isCancelled?: CancellationCheck): RenameResult {
  if (isCancelled?.()) return cancelledRename();
  return { edit: toWorkspaceEdit(edits) };
}

export function isValidIdentifier(name: string): boolean {
  return IDENTIFIER.test(name);
}

function variableTargetAt(
  project: ProjectIndex,
  file: IndexedFile,
  offset: number,
  isCancelled?: CancellationCheck,
): { index: VariableIndex; target: VariableTarget } | undefined {
  if (!mayHaveVariableAt(file, offset)) return undefined;
  const index = buildVariableIndex(project, isCancelled);
  if (!index) return undefined;
  const target = findVariableTargetAt(index, file, offset);
  return target ? { index, target } : undefined;
}

function declarationRangeAt(
  file: IndexedFile,
  offset: number,
): { range: Range; name: string } | undefined {
  for (const method of file.parse.symbols.methods) {
    for (const parameter of method.parameters) {
      if (offset >= parameter.nameRange.start && offset <= parameter.nameRange.end) {
        return { range: parameter.nameRange, name: parameter.name };
      }
    }
    for (const local of method.locals) {
      if (offset >= local.nameRange.start && offset <= local.nameRange.end) {
        return { range: local.nameRange, name: local.name };
      }
    }
  }
  return undefined;
}

function propertyFromResolution(
  resolution: ChainSegmentResolution,
): { className: string; propertyName: string } | undefined {
  if (!resolution.explicit || !resolution.explicitName) return undefined;
  const declaration = resolution.getters[0] ?? resolution.setters[0];
  if (!declaration) return undefined;
  return {
    className: declaration.method.className,
    propertyName: resolution.explicitName,
  };
}

function exportedFieldDetection(
  file: IndexedFile,
  range: Range,
  target: Pick<ExportedFieldBinding, 'className' | 'fieldName'>,
): RenameDetection {
  return {
    kind: 'exported-field',
    file,
    range,
    placeholder: target.fieldName,
    className: target.className,
    fieldName: target.fieldName,
  };
}

function exportedFieldFromResolution(
  file: IndexedFile,
  range: Range,
  resolution: ChainSegmentResolution,
): RenameDetection | undefined {
  const target = resolution.exportedFields[0];
  return target ? exportedFieldDetection(file, range, target) : undefined;
}

function detectRename(
  workspace: WorkspaceManager,
  uri: string,
  position: { line: number; character: number },
  isCancelled?: CancellationCheck,
  freshFile?: IndexedFile,
): RenameDetection | undefined {
  if (isCancelled?.()) return undefined;
  const located = workspace.locate(uri);
  const file = freshFile ?? located.file;
  const project = located.project;
  if (!file || !project) return undefined;
  const offset = positionToOffset(file.text, position);
  if (project.isDynamicOffset(file, offset)) return undefined;
  if (isCancelled?.()) return undefined;
  if (project.findTemplateSymbolAt(file, offset)) {
    return undefined;
  }

  const moduleDef = project.findModuleClassDefAt(file, offset);
  if (moduleDef) {
    const binding = moduleDef.binding;
    if (moduleDef.part === 'name') {
      return {
        kind: 'module',
        file,
        range: binding.range,
        placeholder: binding.name,
        binding,
      };
    }
    if (moduleDef.part === 'class' && binding.classDef?.classNameRange) {
      return {
        kind: 'class',
        file,
        range: binding.classDef.classNameRange,
        placeholder: binding.className,
        className: binding.className,
      };
    }
    return undefined;
  }
  const literalHit = project.findClassDefLiteralAt(file, offset);
  if (literalHit) {
    const classDef = literalHit.literal.classDef;
    if (literalHit.part === 'class' && classDef.classNameRange) {
      return {
        kind: 'class',
        file,
        range: classDef.classNameRange,
        placeholder: classDef.className,
        className: classDef.className,
      };
    }
    return undefined;
  }

  const exportedDeclaration = project.findExportedFieldDeclarationAt(file, offset);
  if (exportedDeclaration) {
    return exportedFieldDetection(
      file,
      exportedFieldNameRange(exportedDeclaration),
      exportedDeclaration,
    );
  }

  const ormDeclaration = project.findOrmFieldDeclarationAt(file, offset);
  if (ormDeclaration) {
    return {
      kind: 'field',
      file,
      range: ormDeclaration.range,
      placeholder: ormDeclaration.name,
      className: ormDeclaration.className,
      fieldName: ormDeclaration.name,
    };
  }

  const foreachDeclaration = project.getForeachDeclarationAt(file, offset);
  if (foreachDeclaration) {
    const key = foreachScopeVariable(
      foreachDeclaration.binding.scope,
      foreachDeclaration.variable,
    );
    const index = buildVariableIndex(project, isCancelled);
    if (!index) return undefined;
    return {
      kind: 'local',
      file,
      range: foreachDeclaration.variable.range,
      placeholder: foreachDeclaration.variable.name,
      key,
      index,
    };
  }

  const staticHit = project.findStaticFieldHitAt(file, offset);
  if (staticHit) {
    const { occurrence, part } = staticHit;
    if (part === 'class') {
      const className =
        project.getStaticFieldClassNames(file, occurrence.className, occurrence.range.start)[0] ??
        occurrence.className;
      if (project.findClassDeclarations(className).length > 0) {
        return {
          kind: 'class',
          file,
          range: occurrence.classRange,
          placeholder: className,
          className,
        };
      }
      return undefined;
    }
    if (part === 'field') {
      if (occurrence.dynamic || !occurrence.fieldRange) return undefined;
      const fieldRange = occurrence.fieldRange;
      const target = project.resolveStaticField(file, occurrence);
      if (!target || target.origin !== 'project') return undefined;
      if (target.explicit) {
        const declaration = target.getters[0] ?? target.setters[0];
        return {
          kind: 'property',
          file,
          range: fieldRange,
          placeholder: target.fieldName,
          className: declaration?.method.className ?? target.className,
          propertyName: target.fieldName,
        };
      }
      const exported = exportedFieldWinner(target);
      if (exported) {
        return exportedFieldDetection(file, fieldRange, exported);
      }
      return {
        kind: 'static-field',
        file,
        range: fieldRange,
        placeholder: target.fieldName,
        className: target.className,
        fieldName: target.fieldName,
      };
    }
    const segmentIndex = staticHit.segmentIndex ?? 0;
    const range = occurrence.propertyNameRanges[segmentIndex];
    if (!range) return undefined;
    const resolution = project.resolveStaticFieldPathSegment(file, occurrence, segmentIndex);
    const property = propertyFromResolution(resolution);
    if (property) {
      return {
        kind: 'property',
        file,
        range,
        placeholder: property.propertyName,
        className: property.className,
        propertyName: property.propertyName,
      };
    }
    if (resolution.fields.length > 0) {
      const target = resolution.fields[0]!;
      return {
        kind: 'field',
        file,
        range,
        placeholder: target.fieldName,
        className: target.className,
        fieldName: target.fieldName,
      };
    }
    const exported = exportedFieldFromResolution(file, range, resolution);
    if (exported) return exported;
    return undefined;
  }

  const propertyHit = variablePropertyAt(file, offset);
  if (propertyHit) {
    const { occurrence, index: segmentIndex } = propertyHit;
    const isDollarDot =
      file.text.slice(occurrence.range.start, occurrence.range.start + 2) === '$.';
    const range = occurrence.propertyNameRanges[segmentIndex]!;
    const fieldText = file.text.slice(range.start, range.end);
    const resolution = project.resolveVariablePropertySegment(
      file,
      occurrence,
      segmentIndex,
    );
    if (!isDollarDot) {
      const property = propertyFromResolution(resolution);
      if (property) {
        return {
          kind: 'property',
          file,
          range,
          placeholder: property.propertyName,
          className: property.className,
          propertyName: property.propertyName,
        };
      }
      if (resolution.modules.length > 0) {
        const target = resolution.modules[0]!;
        return {
          kind: 'module',
          file,
          range,
          placeholder: target.binding.name,
          binding: target.binding,
        };
      }
      if (resolution.fields.length > 0) {
        const target = resolution.fields[0]!;
        return {
          kind: 'field',
          file,
          range,
          placeholder: target.fieldName,
          className: target.className,
          fieldName: target.fieldName,
        };
      }
      const exported = exportedFieldFromResolution(file, range, resolution);
      if (exported) return exported;
    }
    if (resolution.methods.length > 0) {
      return {
        kind: 'method',
        file,
        range,
        placeholder: fieldText,
        methodName: occurrence.propertyChain[segmentIndex]!,
        startClasses: resolution.methods.map((declaration) => declaration.method.className),
      };
    }
    if (resolution.catalogMethod) return undefined;
    if (!isDollarDot && resolution.unresolvedFields.length > 0) {
      const target = resolution.unresolvedFields[0]!;
      return {
        kind: 'field',
        file,
        range,
        placeholder: target.fieldName,
        className: target.className,
        fieldName: target.fieldName,
      };
    }
    if (fieldText) return undefined;
  }

  const nameOccurrence = variableNameOccurrenceAt(file, offset);
  if (nameOccurrence) {
    if (nameOccurrence.rawName === 'CLASS' && nameOccurrence.propertyChain.length > 0) {
      return undefined;
    }
    const occurrenceName = nameOccurrence.rawName || nameOccurrence.name;
    if (nameOccurrence.rawName !== 'self' && occurrenceName) {
      const variable = variableTargetAt(project, file, offset, isCancelled);
      if (variable?.target.kind === 'local') {
        return {
          kind: 'local',
          file,
          range: nameOccurrence.nameRange,
          placeholder: occurrenceName,
          key: variable.target.key,
          index: variable.index,
        };
      }
      if (variable?.target.kind === 'field') {
        const parsed = parseFieldKey(variable.target.key);
        if (parsed) {
          const explicit = project.findExplicitProperty(parsed.className, parsed.name);
          if (explicit) {
            const declaration = explicit.getters[0] ?? explicit.setters[0];
            if (declaration) {
              return {
                kind: 'property',
                file,
                range: nameOccurrence.nameRange,
                placeholder: parsed.name,
                className: declaration.method.className,
                propertyName: parsed.name,
              };
            }
          }
          const binding = project.findModuleBinding(parsed.className, parsed.name);
          if (binding) {
            return {
              kind: 'module',
              file,
              range: nameOccurrence.nameRange,
              placeholder: parsed.name,
              binding,
            };
          }
          return {
            kind: 'field',
            file,
            range: nameOccurrence.nameRange,
            placeholder: parsed.name,
            className: parsed.className,
            fieldName: parsed.name,
          };
        }
      }
      const foreachHit = project.findForeachBindingForName(
        file,
        nameOccurrence.range.start,
        occurrenceName,
      );
      if (foreachHit) {
        const index = buildVariableIndex(project, isCancelled);
        if (!index) return undefined;
        return {
          kind: 'local',
          file,
          range: nameOccurrence.nameRange,
          placeholder: occurrenceName,
          key: foreachScopeVariable(foreachHit.binding.scope, foreachHit.variable),
          index,
        };
      }
    }
  }

  const declaration = declarationRangeAt(file, offset);
  if (declaration) {
    const variable = variableTargetAt(project, file, offset, isCancelled);
    if (variable?.target.kind === 'local') {
      return {
        kind: 'local',
        file,
        range: declaration.range,
        placeholder: declaration.name,
        key: variable.target.key,
        index: variable.index,
      };
    }
  }

  for (const method of file.parse.symbols.methods) {
    if (offset < method.nameRange.start || offset > method.nameRange.end) continue;
    if ((method.name.startsWith('GET_') || method.name.startsWith('SET_')) && method.name.length > 4) {
      const propertyName = method.name.slice(4);
      const explicit = project.findExplicitProperty(method.className, propertyName);
      if (explicit) {
        const declaration = explicit.getters[0] ?? explicit.setters[0];
        const range = {
          start: method.nameRange.start + 4,
          end: method.nameRange.end,
        };
        return {
          kind: 'property',
          file,
          range,
          placeholder: propertyName,
          className: declaration?.method.className ?? method.className,
          propertyName,
        };
      }
    }
    return {
      kind: 'method',
      file,
      range: method.nameRange,
      placeholder: method.name,
      methodName: method.name,
      startClasses: [method.className],
    };
  }

  const classReferences: Array<{ name: string; range: Range }> = [];
  for (const decl of file.parse.symbols.classes) {
    if (
      decl.baseName &&
      decl.baseRange &&
      offset >= decl.baseRange.start &&
      offset <= decl.baseRange.end
    ) {
      classReferences.push({ name: decl.baseName, range: decl.baseRange });
    }
    if (offset >= decl.nameRange.start && offset <= decl.nameRange.end) {
      return {
        kind: 'class',
        file,
        range: decl.nameRange,
        placeholder: decl.name,
        className: decl.name,
      };
    }
  }
  for (const ref of file.parse.symbols.classReferences) {
    if (offset >= ref.nameRange.start && offset <= ref.nameRange.end) {
      classReferences.push({ name: ref.name, range: ref.nameRange });
    }
  }
  for (const reference of classReferences) {
    if (reference.name === 'BASE') continue;
    if (project.findClassDeclarations(reference.name).length === 0) continue;
    return {
      kind: 'class',
      file,
      range: reference.range,
      placeholder: reference.name,
      className: reference.name,
    };
  }

  const callHit = project.findCallAt(file, offset);
  if (callHit) {
    if (callHit.part === 'class' && callHit.call.className && callHit.call.className !== 'BASE') {
      if (project.findClassDeclarations(callHit.call.className).length > 0) {
        return {
          kind: 'class',
          file,
          range: callHit.call.classRange ?? callHit.call.methodRange,
          placeholder: callHit.call.className,
          className: callHit.call.className,
        };
      }
    }
    if (callHit.part === 'method' && callHit.call.methodRange) {
      const resolved = project.resolveCall(file, callHit.call);
      if (resolved.projectDeclarations.length > 0) {
        return {
          kind: 'method',
          file,
          range: callHit.call.methodRange,
          placeholder: callHit.call.methodName,
          methodName: callHit.call.methodName,
          startClasses: resolved.projectDeclarations.map(
            (declaration) => declaration.method.className,
          ),
        };
      }
    }
    if (callHit.part === 'receiver') {
      const call = callHit.call;
      if (call.receiverSegments && call.receiverSegments.length >= 2) {
        const segment = project.findChainSegmentAt(file, call, offset);
        if (segment !== undefined && segment >= 1) {
          const range = callSegmentRangeAt(file, call, segment);
          const resolution = project.resolveCallChainSegment(file, call, segment);
          const property = propertyFromResolution(resolution);
          if (property && range) {
            return {
              kind: 'property',
              file,
              range,
              placeholder: property.propertyName,
              className: property.className,
              propertyName: property.propertyName,
            };
          }
          if (resolution.modules.length > 0 && range) {
            return {
              kind: 'module',
              file,
              range,
              placeholder: resolution.modules[0]!.binding.name,
              binding: resolution.modules[0]!.binding,
            };
          }
          if (resolution.fields.length > 0 && range) {
            const target = resolution.fields[0]!;
            return {
              kind: 'field',
              file,
              range,
              placeholder: target.fieldName,
              className: target.className,
              fieldName: target.fieldName,
            };
          }
          if (range) {
            const exported = exportedFieldFromResolution(file, range, resolution);
            if (exported) return exported;
          }
        }
      }
      if (call.receiverSegments?.length === 1 && call.receiverRange) {
        const receiver = call.receiverSegments[0]!;
        const normalized = receiver.startsWith('$') ? receiver.slice(1) : receiver;
        if (normalized !== 'self' && normalized !== 'this' && normalized !== 'core') {
          const resolution = project.resolveBareReceiverProperty(file, call);
          if (resolution) {
            const property = propertyFromResolution(resolution);
            if (property) {
              return {
                kind: 'property',
                file,
                range: call.receiverRange,
                placeholder: property.propertyName,
                className: property.className,
                propertyName: property.propertyName,
              };
            }
            if (resolution.modules.length > 0) {
              const target = resolution.modules[0]!;
              return {
                kind: 'module',
                file,
                range: call.receiverRange,
                placeholder: target.binding.name,
                binding: target.binding,
              };
            }
            const exported = exportedFieldFromResolution(
              file,
              call.receiverRange,
              resolution,
            );
            if (exported) return exported;
            const fieldTarget =
              resolution.fields[0] ?? resolution.unresolvedFields[0];
            if (fieldTarget) {
              return {
                kind: 'field',
                file,
                range: call.receiverRange,
                placeholder: fieldTarget.fieldName,
                className: fieldTarget.className,
                fieldName: fieldTarget.fieldName,
              };
            }
            return undefined;
          }
          const variable = variableTargetAt(
            project,
            file,
            call.receiverRange.start,
            isCancelled,
          );
          if (variable?.target.kind === 'local') {
            return {
              kind: 'local',
              file,
              range: call.receiverRange,
              placeholder: normalized,
              key: variable.target.key,
              index: variable.index,
            };
          }
          if (variable?.target.kind === 'field') {
            const parsed = parseFieldKey(variable.target.key);
            if (parsed) {
              const explicit = project.findExplicitProperty(parsed.className, parsed.name);
              if (explicit) {
                const declaration = explicit.getters[0] ?? explicit.setters[0];
                return {
                  kind: 'property',
                  file,
                  range: call.receiverRange,
                  placeholder: parsed.name,
                  className: declaration?.method.className ?? parsed.className,
                  propertyName: parsed.name,
                };
              }
              const binding = project.findModuleBinding(parsed.className, parsed.name);
              if (binding) {
                return {
                  kind: 'module',
                  file,
                  range: call.receiverRange,
                  placeholder: parsed.name,
                  binding,
                };
              }
              return {
                kind: 'field',
                file,
                range: call.receiverRange,
                placeholder: parsed.name,
                className: parsed.className,
                fieldName: parsed.name,
              };
            }
          }
        }
      }
    }
  }
  return undefined;
}

function allClassNames(project: ProjectIndex, isCancelled?: CancellationCheck): string[] {
  const names = new Set<string>();
  for (const file of project.getFiles()) {
    if (isCancelled?.()) return [];
    for (const decl of file.parse.symbols.classes) names.add(decl.name);
  }
  return [...names];
}

function classFamily(
  project: ProjectIndex,
  startClasses: string[],
  isCancelled?: CancellationCheck,
): Set<string> {
  const allClasses = allClassNames(project, isCancelled);
  const descendants = new Map<string, Set<string>>();
  for (const cls of allClasses) {
    for (const ancestor of project.getClassAncestors(cls)) {
      let set = descendants.get(ancestor);
      if (!set) {
        set = new Set();
        descendants.set(ancestor, set);
      }
      set.add(cls);
    }
  }
  const mixinUsers = new Map<string, Set<string>>();
  const mixinsByClass = new Map<string, string[]>();
  for (const cls of allClasses) {
    const mixins = project.getClassMixins(cls);
    mixinsByClass.set(cls, mixins);
    for (const mixin of mixins) {
      let users = mixinUsers.get(mixin);
      if (!users) {
        users = new Set();
        mixinUsers.set(mixin, users);
      }
      users.add(cls);
    }
  }
  const family = new Set<string>();
  const templateFamily = new Set<string>();
  for (const cls of startClasses) {
    for (const related of project.getTemplateRelatedClassNames(cls)) {
      templateFamily.add(related);
    }
  }
  const queue = [...startClasses, ...templateFamily];
  if (templateFamily.size > 0 && project.hasTemplateParserWrapper()) {
    queue.push('pfTemplateParserWrapper');
  }
  while (queue.length > 0) {
    const cls = queue.shift()!;
    if (family.has(cls)) continue;
    family.add(cls);
    for (const ancestor of project.getClassAncestors(cls)) queue.push(ancestor);
    for (const descendant of descendants.get(cls) ?? []) queue.push(descendant);
    for (const mixin of mixinsByClass.get(cls) ?? []) {
      queue.push(mixin);
      for (const user of mixinUsers.get(mixin) ?? []) queue.push(user);
    }
    for (const user of mixinUsers.get(cls) ?? []) queue.push(user);
  }
  return family;
}

function methodKeysForFamily(
  project: ProjectIndex,
  methodName: string,
  family: Set<string>,
  isCancelled?: CancellationCheck,
): {
  declarations: ProjectMethodDeclaration[];
  keys: Set<string>;
} {
  const declarations: ProjectMethodDeclaration[] = [];
  const keys = new Set<string>();
  for (const file of project.getFiles()) {
    if (isCancelled?.()) return { declarations: [], keys };
    for (const method of file.parse.symbols.methods) {
      if (method.name !== methodName || !family.has(method.className)) continue;
      declarations.push({ file, method });
      keys.add(`${file.path}|${method.nameRange.start}|${method.nameRange.end}`);
    }
  }
  return { declarations, keys };
}

function familyHasName(
  project: ProjectIndex,
  index: VariableIndex,
  family: Set<string>,
  name: string,
  exceptName?: string,
): boolean {
  if (name === exceptName) return false;
  for (const cls of family) {
    if (project.findExplicitProperty(cls, name)) return true;
    if (project.findModuleBinding(cls, name)) return true;
    if (project.getExportedFieldBindings(cls).has(name)) return true;
    if (project.getCompletionMethodNames(cls).includes(name)) return true;
    if (project.findOrmFieldDeclarations(cls, name).length > 0) return true;
    if (
      [...index.fields.keys()].some((key) => {
        const parsed = parseFieldKey(key);
        return parsed?.className === cls && parsed.name === name;
      })
    ) {
      return true;
    }
  }
  return false;
}

/** Проверяет конфликт имени метода, свойства или поля в классе и его предках. */
export function hasClassNameMemberConflict(
  project: ProjectIndex,
  className: string,
  name: string,
  isCancelled?: CancellationCheck,
): boolean {
  if (project.getCompletionMethodNames(className).includes(name)) return true;
  if (project.getKnownFieldNames(className).has(name)) return true;
  for (const info of project.getCompletionClassOrder(className)) {
    const catalogClass = project.getSnapshot().classByName.get(info.className);
    if (catalogClass?.methods.some((method) => method.name === name)) return true;
  }
  const index = buildVariableIndex(project, isCancelled);
  if (!index) return false;
  const family = new Set<string>([
    className,
    ...project.getClassAncestors(className),
    ...project.getClassMixins(className),
  ]);
  return familyHasName(project, index, family, name);
}

/** Проверяет конфликт нового локального имени с переменными метода. */
export function hasMethodLocalNameConflict(
  project: ProjectIndex,
  file: IndexedFile,
  method: MethodDeclaration,
  name: string,
  isCancelled?: CancellationCheck,
): boolean {
  if (name === 'result') return true;
  if (method.parameters.some((parameter) => parameter.name === name)) return true;
  if (method.locals.some((local) => local.name === name)) return true;
  const index = buildVariableIndex(project, isCancelled);
  if (!index) return false;
  const key = `${method.range.start}:${method.range.end}:${method.className}:${method.name}`;
  for (const sites of index.locals.values()) {
    if (
      sites.some(
        (site) =>
          site.file.path === file.path && site.methodKey === key && site.name === name,
      )
    ) {
      return true;
    }
  }
  return false;
}

function collectLocalEdits(
  detection: Extract<RenameDetection, { kind: 'local' }>,
  newName: string,
  isCancelled?: CancellationCheck,
): RawEdit[] {
  const sites = detection.index.locals.get(detection.key) ?? [];
  const edits: RawEdit[] = [];
  const seen = new Set<string>();
  for (const site of sites) {
    if (isCancelled?.()) return [];
    const start = site.range.end - site.name.length;
    const key = `${site.file.path}|${start}|${site.range.end}`;
    if (seen.has(key)) continue;
    seen.add(key);
    edits.push({
      file: site.file,
      range: { start, end: site.range.end },
      newText: newName,
    });
  }
  if (edits.length === 0) {
    edits.push({ file: detection.file, range: detection.range, newText: newName });
  }
  return edits;
}

function collectFieldEdits(
  project: ProjectIndex,
  index: VariableIndex,
  className: string,
  fieldName: string,
  newName: string,
  mode: 'field' | 'exported-field',
  isCancelled?: CancellationCheck,
): RawEdit[] {
  const exportedTarget = mode === 'exported-field';
  const family = exportedTarget
    ? new Set<string>()
    : classFamily(project, [className], isCancelled);
  const edits: RawEdit[] = [];
  const seen = new Set<string>();
  const add = (file: IndexedFile, range: Range): void => {
    const key = exportedFieldBindingKey({ file, range });
    if (seen.has(key)) return;
    seen.add(key);
    edits.push({ file, range, newText: newName });
  };
  const exportedDeclarations = exportedTarget
    ? project.getExportedFieldDeclarations(className, fieldName)
    : [];
  const exportedKeys = new Set(exportedDeclarations.map(exportedFieldBindingKey));
  if (exportedTarget) {
    for (const binding of exportedDeclarations) {
      add(binding.file, exportedFieldNameRange(binding));
    }
  } else {
    for (const declaration of project.getOrmFieldDeclarations(isCancelled)) {
      if (isCancelled?.()) return [];
      if (declaration.name === fieldName && family.has(declaration.className)) {
        add(declaration.file, declaration.range);
      }
    }
  }
  const exportedMatch = (resolution: ChainSegmentResolution): boolean =>
    resolution.exportedFields.some((field) =>
      exportedKeys.has(exportedFieldBindingKey(field)),
    );
  const fieldMatch = (resolution: ChainSegmentResolution): boolean =>
    exportedTarget
      ? exportedMatch(resolution)
      : resolution.fields.some(
          (target) => target.fieldName === fieldName && family.has(target.className),
        ) ||
        (resolution.methods.length === 0 &&
          !resolution.catalogMethod &&
          resolution.unresolvedFields.some(
            (target) => target.fieldName === fieldName && family.has(target.className),
          ));
  for (const file of project.getFiles()) {
    if (isCancelled?.()) return [];
    for (const occurrence of file.parse.symbols.variables) {
      if (project.isDynamicOffset(file, occurrence.range.start)) continue;
      if (file.text.slice(occurrence.range.start, occurrence.range.start + 2) === '$.') {
        continue;
      }
      if (occurrence.rawName === 'self') {
        if (exportedTarget) {
          for (let i = 0; i < occurrence.propertyChain.length; i++) {
            const resolution = project.resolveVariablePropertySegment(file, occurrence, i);
            if (!exportedMatch(resolution)) continue;
            const range = occurrence.propertyNameRanges[i];
            if (range) add(file, range);
          }
          continue;
        }
        if (occurrence.propertyChain[0] !== fieldName) continue;
        const occurrenceClass = classNameAt(file.parse, occurrence.range.start);
        if (!family.has(occurrenceClass)) continue;
        const range = occurrence.propertyNameRanges[0];
        if (range) add(file, range);
        continue;
      }
      if (occurrence.propertyChain.length > 0) {
        for (let i = 0; i < occurrence.propertyChain.length; i++) {
          const resolution = project.resolveVariablePropertySegment(file, occurrence, i);
          if (!fieldMatch(resolution)) continue;
          const range = occurrence.propertyNameRanges[i];
          if (range) add(file, range);
        }
        continue;
      }
      const variable = findVariableTargetAt(index, file, occurrence.range.start);
      if (variable?.kind === 'field') {
        const parsed = parseFieldKey(variable.key);
        if (
          parsed &&
          parsed.name === fieldName &&
          family.has(parsed.className)
        ) {
          add(file, occurrence.nameRange);
        }
      }
    }
    for (const call of file.parse.symbols.calls) {
      if (project.isDynamicOffset(file, call.range.start)) continue;
      if (call.receiverSegments && call.receiverSegments.length >= 2) {
        for (let i = 1; i < call.receiverSegments.length; i++) {
          const resolution = project.resolveCallChainSegment(file, call, i);
          if (!fieldMatch(resolution)) continue;
          const range = callSegmentRangeAt(file, call, i);
          if (range) add(file, range);
        }
      } else if (!call.staticField && call.receiverSegments?.length === 1 && call.receiverRange) {
        const resolution = project.resolveBareReceiverProperty(file, call);
        if (resolution) {
          if (fieldMatch(resolution)) add(file, call.receiverRange);
        } else {
          const variable = findVariableTargetAt(index, file, call.receiverRange.start);
          if (variable?.kind === 'field') {
            const parsed = parseFieldKey(variable.key);
            if (parsed && parsed.name === fieldName && family.has(parsed.className)) {
              add(file, call.receiverRange);
            }
          }
        }
      }
    }
    if (exportedTarget) {
      visitStaticFieldUses(project, file, (name, target, range) => {
        if (name !== fieldName) return;
        if (!target || target.origin !== 'project') return;
        const winner = exportedFieldWinner(target);
        if (!winner || !exportedKeys.has(exportedFieldBindingKey(winner))) {
          return;
        }
        add(file, range);
      });
    }
  }
  return edits;
}

function visitStaticFieldUses(
  project: ProjectIndex,
  file: IndexedFile,
  visit: (
    fieldName: string,
    target: ReturnType<ProjectIndex['resolveStaticField']>,
    range: Range,
  ) => void,
): void {
  const handle = (occurrence: StaticFieldOccurrence, range: Range): void => {
    if (occurrence.dynamic || !occurrence.fieldName || !occurrence.fieldRange) return;
    if (project.isDynamicOffset(file, occurrence.range.start)) return;
    visit(
      occurrence.fieldName,
      project.resolveStaticField(file, occurrence),
      range,
    );
  };
  for (const occurrence of file.parse.symbols.staticFields) {
    if (!occurrence.fieldRange) continue;
    handle(occurrence, occurrence.fieldRange);
  }
  for (const occurrence of file.parse.symbols.variables) {
    const synthetic = project.staticFieldFromClassVariable(file, occurrence);
    if (synthetic?.fieldRange) handle(synthetic, synthetic.fieldRange);
  }
}

function collectStaticFieldEdits(
  project: ProjectIndex,
  family: Set<string>,
  fieldName: string,
  newName: string,
  isCancelled?: CancellationCheck,
): RawEdit[] {
  const edits: RawEdit[] = [];
  const seen = new Set<string>();
  const add = (file: IndexedFile, range: Range): void => {
    const key = `${file.path}|${range.start}|${range.end}`;
    if (seen.has(key)) return;
    seen.add(key);
    edits.push({ file, range, newText: newName });
  };
  for (const file of project.getFiles()) {
    if (isCancelled?.()) return [];
    visitStaticFieldUses(project, file, (name, target, range) => {
      if (name !== fieldName) return;
      if (!target || target.origin !== 'project' || !family.has(target.className)) return;
      add(file, range);
    });
  }
  return edits;
}

function methodDeclMatchesFamily(
  family: Set<string>,
  propName: string,
  resolution: ChainSegmentResolution,
): boolean {
  if (!resolution.explicit || resolution.explicitName !== propName) return false;
  return [...resolution.getters, ...resolution.setters].some((declaration) => {
    const method = declaration.method;
    return (
      family.has(method.className) &&
      (method.name === `GET_${propName}` || method.name === `SET_${propName}`)
    );
  });
}

function collectPropertyEdits(
  project: ProjectIndex,
  index: VariableIndex,
  className: string,
  propertyName: string,
  newName: string,
  isCancelled?: CancellationCheck,
): RawEdit[] {
  const family = classFamily(project, [className], isCancelled);
  const edits: RawEdit[] = [];
  const add = (file: IndexedFile, range: Range, text = newName): void => {
    edits.push({ file, range, newText: text });
  };
  for (const file of project.getFiles()) {
    if (isCancelled?.()) return [];
    for (const method of file.parse.symbols.methods) {
      if (!family.has(method.className)) continue;
      if (method.name === `GET_${propertyName}`) {
        add(file, method.nameRange, `GET_${newName}`);
      } else if (method.name === `SET_${propertyName}`) {
        add(file, method.nameRange, `SET_${newName}`);
      }
    }
    visitStaticFieldUses(project, file, (name, target, range) => {
      if (name !== propertyName) return;
      if (!target || target.origin !== 'project' || !target.explicit) return;
      if (!family.has(target.className)) return;
      add(file, range);
    });
  }
  for (const file of project.getFiles()) {
    if (isCancelled?.()) return [];
    for (const occurrence of file.parse.symbols.variables) {
      if (project.isDynamicOffset(file, occurrence.range.start)) continue;
      if (file.text.slice(occurrence.range.start, occurrence.range.start + 2) === '$.') {
        continue;
      }
      if (occurrence.rawName === 'self') {
        if (occurrence.propertyChain[0] !== propertyName) continue;
        const classNameAtOffset = classNameAt(file.parse, occurrence.range.start);
        if (!family.has(classNameAtOffset)) continue;
        const explicit = project.findExplicitProperty(classNameAtOffset, propertyName);
        const declaration = explicit?.getters[0] ?? explicit?.setters[0];
        if (!declaration || !family.has(declaration.method.className)) continue;
        const range = occurrence.propertyNameRanges[0];
        if (range) add(file, range);
        continue;
      }
      if (occurrence.propertyChain.length > 0) {
        for (let i = 0; i < occurrence.propertyChain.length; i++) {
          const resolution = project.resolveVariablePropertySegment(file, occurrence, i);
          if (!methodDeclMatchesFamily(family, propertyName, resolution)) continue;
          const range = occurrence.propertyNameRanges[i];
          if (range) add(file, range);
        }
        continue;
      }
      if (occurrence.rawName === propertyName) {
        const variable = findVariableTargetAt(index, file, occurrence.range.start);
        if (variable?.kind !== 'field') continue;
        const classNameAtOffset = classNameAt(file.parse, occurrence.range.start);
        if (!family.has(classNameAtOffset)) continue;
        const explicit = project.findExplicitProperty(classNameAtOffset, propertyName);
        const declaration = explicit?.getters[0] ?? explicit?.setters[0];
        if (!declaration || !family.has(declaration.method.className)) continue;
        add(file, occurrence.nameRange);
      }
    }
    for (const call of file.parse.symbols.calls) {
      if (project.isDynamicOffset(file, call.range.start)) continue;
      if (call.receiverSegments && call.receiverSegments.length >= 2) {
        for (let i = 1; i < call.receiverSegments.length; i++) {
          const resolution = project.resolveCallChainSegment(file, call, i);
          if (!methodDeclMatchesFamily(family, propertyName, resolution)) continue;
          const range = callSegmentRangeAt(file, call, i);
          if (range) add(file, range);
        }
      } else if (!call.staticField && call.receiverSegments?.length === 1 && call.receiverRange) {
        const resolution = project.resolveBareReceiverProperty(file, call);
        if (resolution && methodDeclMatchesFamily(family, propertyName, resolution)) {
          add(file, call.receiverRange);
        }
      }
    }
  }
  return edits;
}

function bindingId(binding: ChainModuleBinding): string {
  return `${binding.file.path}|${binding.range.start}|${binding.range.end}`;
}

function collectModuleEdits(
  project: ProjectIndex,
  index: VariableIndex,
  binding: ChainModuleBinding,
  newName: string,
  isCancelled?: CancellationCheck,
): RawEdit[] {
  const ownerClass = classNameAt(binding.file.parse, binding.range.start);
  const family = classFamily(project, [ownerClass], isCancelled);
  const targetId = bindingId(binding);
  const edits: RawEdit[] = [{ file: binding.file, range: binding.range, newText: newName }];
  const add = (file: IndexedFile, range: Range): void => {
    edits.push({ file, range, newText: newName });
  };
  for (const file of project.getFiles()) {
    if (isCancelled?.()) return [];
    for (const occurrence of file.parse.symbols.variables) {
      if (project.isDynamicOffset(file, occurrence.range.start)) continue;
      if (file.text.slice(occurrence.range.start, occurrence.range.start + 2) === '$.') {
        continue;
      }
      if (occurrence.propertyChain.length > 0) {
        for (let i = 0; i < occurrence.propertyChain.length; i++) {
          const resolution = project.resolveVariablePropertySegment(file, occurrence, i);
          if (resolution.modules.some((target) => bindingId(target.binding) === targetId)) {
            const range = occurrence.propertyNameRanges[i];
            if (range) add(file, range);
          }
        }
        continue;
      }
      if (occurrence.rawName === binding.name && occurrence.rawName !== 'self') {
        const variable = findVariableTargetAt(index, file, occurrence.range.start);
        if (variable?.kind !== 'field') continue;
        const parsed = parseFieldKey(variable.key);
        if (!parsed || !family.has(parsed.className)) continue;
        const candidate = project.findModuleBinding(parsed.className, parsed.name);
        if (candidate && bindingId(candidate) === targetId) {
          add(file, occurrence.nameRange);
        }
      }
    }
    for (const call of file.parse.symbols.calls) {
      if (project.isDynamicOffset(file, call.range.start)) continue;
      if (call.receiverSegments && call.receiverSegments.length >= 2) {
        for (let i = 1; i < call.receiverSegments.length; i++) {
          const resolution = project.resolveCallChainSegment(file, call, i);
          if (!resolution.modules.some((target) => bindingId(target.binding) === targetId)) {
            continue;
          }
          const range = callSegmentRangeAt(file, call, i);
          if (range) add(file, range);
        }
      } else if (!call.staticField && call.receiverSegments?.length === 1 && call.receiverRange) {
        const resolution = project.resolveBareReceiverProperty(file, call);
        if (
          resolution?.modules.some((entry) => bindingId(entry.binding) === targetId)
        ) {
          add(file, call.receiverRange);
        }
      }
    }
  }
  return edits;
}

function collectMethodEdits(
  project: ProjectIndex,
  methodName: string,
  startClasses: string[],
  newName: string,
  isCancelled?: CancellationCheck,
): RawEdit[] {
  const family = classFamily(project, startClasses, isCancelled);
  const { declarations, keys } = methodKeysForFamily(project, methodName, family, isCancelled);
  const edits: RawEdit[] = declarations.map((declaration) => ({
    file: declaration.file,
    range: declaration.method.nameRange,
    newText: newName,
  }));
  for (const file of project.getFiles()) {
    if (isCancelled?.()) return [];
    for (const call of file.parse.symbols.calls) {
      if (project.isDynamicOffset(file, call.range.start)) continue;
      if (call.methodName !== methodName) continue;
      const resolved = project.resolveCall(file, call);
      if (
        resolved.projectDeclarations.some((declaration) =>
          keys.has(
            `${declaration.file.path}|${declaration.method.nameRange.start}|${declaration.method.nameRange.end}`,
          ),
        )
      ) {
        edits.push({ file, range: call.methodRange, newText: newName });
      }
    }
  }
  for (const occurrence of project.getMethodReadOccurrences(methodName, keys, isCancelled)) {
    if (isCancelled?.()) return [];
    edits.push({ file: occurrence.file, range: occurrence.range, newText: newName });
  }
  return edits;
}

function collectClassEdits(
  project: ProjectIndex,
  className: string,
  newName: string,
  isCancelled?: CancellationCheck,
): RawEdit[] {
  const edits: RawEdit[] = [];
  const add = (file: IndexedFile, range: Range, text = newName): void => {
    edits.push({ file, range, newText: text });
  };
  for (const declaration of project.findVisibleClassDeclarations(className)) {
    if (isCancelled?.()) return [];
    add(declaration.file, declaration.decl.nameRange);
    if (declaration.decl.baseName === className && declaration.decl.baseRange) {
      add(declaration.file, declaration.decl.baseRange);
    }
  }
  for (const { file, ref } of project.getAllClassReferences(className, isCancelled)) {
    if (isCancelled?.()) return [];
    add(file, ref.nameRange);
  }
  for (const { file, range } of project.getStaticFieldClassReferenceRanges(
    className,
    isCancelled,
  )) {
    if (isCancelled?.()) return [];
    add(file, range);
  }
  for (const binding of project.getModuleBindings(isCancelled)) {
    if (isCancelled?.()) return [];
    if (binding.className !== className || !binding.classDef) continue;
    const classDef = binding.classDef;
    if (classDef.classNameRange) {
      add(binding.file, classDef.classNameRange);
    } else if (classDef.path && classDef.pathRange) {
      add(binding.file, classDef.pathRange, `${classDef.path}@${newName}`);
    }
  }
  for (const literal of project.getClassDefLiterals(isCancelled)) {
    if (isCancelled?.()) return [];
    if (literal.classDef.className !== className) continue;
    const classNameRange = literal.classDef.classNameRange;
    if (classNameRange) add(literal.file, classNameRange);
  }
  return edits;
}

export function getPrepareRename(
  workspace: WorkspaceManager,
  uri: string,
  position: { line: number; character: number },
  isCancelled?: CancellationCheck,
  freshFile?: IndexedFile,
): PrepareRenameResult | null {
  const detection = detectRename(workspace, uri, position, isCancelled, freshFile);
  if (!detection || isCancelled?.()) return null;
  return {
    range: rangeToLsp(detection.file, detection.range),
    placeholder: detection.placeholder,
  };
}

export function getRenameEdits(
  workspace: WorkspaceManager,
  uri: string,
  position: { line: number; character: number },
  newName: string,
  isCancelled?: CancellationCheck,
  freshFile?: IndexedFile,
): RenameResult {
  if (isCancelled?.()) return cancelledRename();
  const detection = detectRename(workspace, uri, position, isCancelled, freshFile);
  if (!detection) return { error: 'Символ не поддерживает переименование' };
  if (isCancelled?.()) return cancelledRename();
  if (!isValidIdentifier(newName)) {
    return { error: 'Недопустимое имя идентификатора Parser3' };
  }
  const located = workspace.locate(uri);
  const file = freshFile ?? located.file;
  const project = located.project;
  if (!file || !project) return { error: 'Файл не найден в проекте' };
  if (detection.kind === 'local') {
    const sites = detection.index.locals.get(detection.key) ?? [];
    const methodKey = sites.find((site) => site.methodKey)?.methodKey;
    if (methodKey) {
      let conflict = false;
      for (const list of detection.index.locals.values()) {
        if (isCancelled?.()) return cancelledRename();
        if (
          list.some(
            (site) =>
              site.file.path === detection.file.path &&
              site.methodKey === methodKey &&
              site.name === newName &&
              `${site.file.path}|${site.methodKey}|${site.name}` !== detection.key,
          )
        ) {
          conflict = true;
          break;
        }
      }
      if (conflict && newName !== detection.placeholder) {
        return { error: 'Имя уже занято в области видимости' };
      }
    }
    return renameEdit(collectLocalEdits(detection, newName, isCancelled), isCancelled);
  }
  if (detection.kind === 'field' || detection.kind === 'exported-field') {
    const index = buildVariableIndex(project, isCancelled);
    if (!index) return cancelledRename();
    const family = classFamily(project, [detection.className], isCancelled);
    if (
      familyHasName(project, index, family, newName, detection.fieldName) ||
      (detection.kind === 'exported-field' &&
        newName !== detection.fieldName &&
        [...family].some((cls) =>
          project.getStaticFieldNames(cls).includes(newName),
        ))
    ) {
      return { error: 'Имя уже занято в области видимости' };
    }
    return renameEdit(
      collectFieldEdits(
        project,
        index,
        detection.className,
        detection.fieldName,
        newName,
        detection.kind,
        isCancelled,
      ),
      isCancelled,
    );
  }
  if (detection.kind === 'property') {
    const index = buildVariableIndex(project, isCancelled);
    if (!index) return cancelledRename();
    const family = classFamily(project, [detection.className], isCancelled);
    if (
      familyHasName(project, index, family, newName, detection.propertyName) ||
      (newName !== detection.propertyName &&
        [...family].some((cls) =>
          project
            .getStaticFieldNames(cls)
            .includes(newName),
        ))
    ) {
      return { error: 'Имя уже занято в области видимости' };
    }
    return renameEdit(
      collectPropertyEdits(
        project,
        index,
        detection.className,
        detection.propertyName,
        newName,
        isCancelled,
      ),
      isCancelled,
    );
  }
  if (detection.kind === 'static-field') {
    const family = classFamily(project, [detection.className], isCancelled);
    if (
      newName !== detection.fieldName &&
      [...family].some(
        (cls) =>
          project.getStaticFieldNames(cls).includes(newName) ||
          project.getKnownFieldNames(cls).has(newName),
      )
    ) {
      return { error: 'Имя уже занято в области видимости' };
    }
    return renameEdit(
      collectStaticFieldEdits(
        project,
        family,
        detection.fieldName,
        newName,
        isCancelled,
      ),
      isCancelled,
    );
  }
  if (detection.kind === 'module') {
    const index = buildVariableIndex(project, isCancelled);
    if (!index) return cancelledRename();
    const ownerClass = classNameAt(detection.binding.file.parse, detection.binding.range.start);
    const family = classFamily(project, [ownerClass], isCancelled);
    if (newName !== detection.binding.name) {
      for (const cls of family) {
        const existing = project.findModuleBinding(cls, newName);
        if (existing && bindingId(existing) !== bindingId(detection.binding)) {
          return { error: 'Имя уже занято в области видимости' };
        }
        if (familyHasName(project, index, new Set([cls]), newName)) {
          return { error: 'Имя уже занято в области видимости' };
        }
      }
    }
    return renameEdit(
      collectModuleEdits(project, index, detection.binding, newName, isCancelled),
      isCancelled,
    );
  }
  if (detection.kind === 'method') {
    const family = classFamily(project, detection.startClasses, isCancelled);
    const conflict = [...family].some((cls) =>
      project
        .findMethodDeclarations(cls, newName)
        .some((declaration) => family.has(declaration.method.className)),
    );
    if (conflict && newName !== detection.methodName) {
      return { error: 'Имя уже занято в области видимости' };
    }
    return renameEdit(
      collectMethodEdits(
        project,
        detection.methodName,
        detection.startClasses,
        newName,
        isCancelled,
      ),
      isCancelled,
    );
  }
  if (detection.kind === 'class') {
    if (
      newName !== detection.className &&
      project.findClassDeclarations(newName).length > 0
    ) {
      return { error: 'Имя уже занято в области видимости' };
    }
    return renameEdit(
      collectClassEdits(project, detection.className, newName, isCancelled),
      isCancelled,
    );
  }
  return { error: 'Символ не поддерживает переименование' };
}
