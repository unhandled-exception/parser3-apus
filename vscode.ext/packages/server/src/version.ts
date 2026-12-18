declare const __PACKAGE_VERSION__: string | undefined;

export function packageVersion(): string {
  if (typeof __PACKAGE_VERSION__ !== 'undefined') return __PACKAGE_VERSION__;
  return '0.0.0-dev';
}
