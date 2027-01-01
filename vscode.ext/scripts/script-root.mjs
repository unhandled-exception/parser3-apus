import path from 'path';
import { fileURLToPath } from 'url';

/**
 * Вычисляет корень `vscode.ext` по URL модуля из `scripts/`.
 * Поддерживает `%20`, кириллицу и Windows-пути без ведущего `/`.
 */
export function scriptRoot(moduleUrl, platform = process.platform) {
  const windows = platform === 'win32';
  const pathImpl = windows ? path.win32 : path.posix;
  return pathImpl.resolve(
    pathImpl.dirname(fileURLToPath(moduleUrl, { windows })),
    '..',
  );
}
