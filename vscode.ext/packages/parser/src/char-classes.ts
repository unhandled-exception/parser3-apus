export function isAsciiDigitCode(code: number): boolean {
  return code >= 48 && code <= 57;
}

export function isAsciiHexCode(code: number): boolean {
  return (
    isAsciiDigitCode(code) ||
    (code >= 65 && code <= 70) ||
    (code >= 97 && code <= 102)
  );
}

export function isAsciiLetterCode(code: number): boolean {
  return (code >= 65 && code <= 90) || (code >= 97 && code <= 122);
}

export function isUnicodeWhitespaceCode(code: number): boolean {
  return (
    code === 0x20 ||
    (code >= 0x09 && code <= 0x0d) ||
    code === 0xa0 ||
    code === 0x1680 ||
    (code >= 0x2000 && code <= 0x200a) ||
    code === 0x2028 ||
    code === 0x2029 ||
    code === 0x202f ||
    code === 0x205f ||
    code === 0x3000 ||
    code === 0xfeff
  );
}

export function isDigitChar(ch: string | undefined): boolean {
  return !!ch && isAsciiDigitCode(ch.charCodeAt(0));
}

export function isHexDigitChar(ch: string | undefined): boolean {
  return !!ch && isAsciiHexCode(ch.charCodeAt(0));
}

export function isWhitespaceChar(ch: string | undefined): boolean {
  return !!ch && isUnicodeWhitespaceCode(ch.charCodeAt(0));
}
