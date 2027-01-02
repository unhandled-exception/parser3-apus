import { describe, expect, it } from 'vitest';
import { ClientUriMapper, fileUrlCodec, pathCodec } from '../packages/server/src/client-uris';

function posixMapper(): ClientUriMapper {
  return new ClientUriMapper({
    platform: 'linux',
    path: pathCodec('linux'),
    url: fileUrlCodec('linux'),
  });
}

function winMapper(): ClientUriMapper {
  return new ClientUriMapper({
    platform: 'win32',
    path: pathCodec('win32'),
    url: fileUrlCodec('win32'),
  });
}

const fileUri = (path: string): string => fileUrlCodec('linux').pathToFileURL(path);

describe('ClientUriMapper', () => {
  it('maps workspace files to the client root and prefers request context alias', () => {
    const mapper = posixMapper();
    const rootA = fileUri('/link/a');
    const rootB = fileUri('/link/b');
    mapper.setClientRoots([
      { uri: rootA, canonicalPath: '/real/a' },
      { uri: rootB, canonicalPath: '/real/b' },
    ]);
    expect(mapper.toClientUri({ canonicalPath: '/real/a/src/x.p' })).toBe(
      fileUri('/link/a/src/x.p'),
    );
    expect(mapper.primaryUriFor('/real/a/src/x.p')).toBe(fileUri('/link/a/src/x.p'));
    expect(
      mapper.toClientUri(
        { canonicalPath: '/real/a/src/x.p' },
        { uri: fileUri('/link/b/other.p'), canonicalPath: '/real/b/other.p' },
      ),
    ).toBe(fileUri('/link/a/src/x.p'));
    const root = mapper.rootFor('/real/a/src/x.p', fileUri('/link/b/other.p'));
    expect(root).toMatchObject({
      canonicalRoot: '/real/a',
      clientRootPath: '/link/a',
      clientRootUri: rootA,
    });
    expect(mapper.toClientUri({ canonicalPath: '/real/a/src/x.p' }, {
      uri: fileUri('/link/a/src/x.p'),
      canonicalPath: '/real/a/src/x.p',
    })).toBe(fileUri('/link/a/src/x.p'));
  });

  it('orders open aliases by open/change recency and resolves external files', () => {
    const mapper = posixMapper();
    const canonical = '/real/root/used.p';
    const link = fileUri('/link/root/used.p');
    const other = fileUri('/other/used.p');
    mapper.noteOpen(link, canonical);
    mapper.noteOpen(other, canonical);
    expect(mapper.openUrisFor(canonical)).toEqual([other, link]);
    mapper.noteChange(link);
    expect(mapper.openUrisFor(canonical)).toEqual([link, other]);
    expect(mapper.primaryOpenUriFor(canonical)).toBe(link);
    expect(mapper.toClientUri({ canonicalPath: canonical })).toBe(link);
    expect(mapper.primaryUriFor(canonical)).toBe(link);
    mapper.noteOpen(fileUri(canonical), canonical);
    expect(mapper.primaryOpenUriFor(canonical)).toBe(fileUri(canonical));
    expect(mapper.primaryUriFor(canonical)).toBe(fileUri(canonical));
    mapper.noteClose(fileUri(canonical));
    expect(mapper.primaryUriFor(canonical)).toBe(link);
    mapper.noteClose(link);
    mapper.noteClose(other);
    expect(mapper.toClientUri({ canonicalPath: canonical })).toBe(fileUri(canonical));
    expect(mapper.primaryUriFor(canonical)).toBe(fileUri(canonical));
  });

  it('picks the request root alias for same canonical root in both registration orders', () => {
    const dir = fileUri('/real/project');
    const link = fileUri('/link/project');
    for (const roots of [
      [
        { uri: link, canonicalPath: '/real/project' },
        { uri: dir, canonicalPath: '/real/project' },
      ],
      [
        { uri: dir, canonicalPath: '/real/project' },
        { uri: link, canonicalPath: '/real/project' },
      ],
    ]) {
      const mapper = posixMapper();
      mapper.setClientRoots(roots);
      expect(
        mapper.toClientUri(
          { canonicalPath: '/real/project/src/file.p' },
          { uri: fileUri('/link/project/src/file.p'), canonicalPath: '/real/project/src/file.p' },
        ),
      ).toBe(fileUri('/link/project/src/file.p'));
      expect(
        mapper.toClientUri(
          { canonicalPath: '/real/project/src/file.p' },
          { uri: fileUri('/real/project/src/other.p'), canonicalPath: '/real/project/src/other.p' },
        ),
      ).toBe(fileUri('/real/project/src/file.p'));
    }
  });

  it('uses nested roots with the longest canonical root and keeps request self', () => {
    const mapper = posixMapper();
    mapper.setClientRoots([
      { uri: fileUri('/link'), canonicalPath: '/real' },
      { uri: fileUri('/nested-link'), canonicalPath: '/real/sub' },
    ]);
    expect(mapper.toClientUri({ canonicalPath: '/real/sub/file.p' })).toBe(
      fileUri('/nested-link/file.p'),
    );
    expect(mapper.toClientUri({ canonicalPath: '/real/other.p' })).toBe(
      fileUri('/link/other.p'),
    );
    expect(
      mapper.toClientUri(
        { canonicalPath: '/real/sub/file.p' },
        { uri: 'untitled:1', canonicalPath: null },
      ),
    ).toBe(fileUri('/nested-link/file.p'));
  });

  it('keeps canonical identity for internal symlink files and untitled URIs', () => {
    const mapper = posixMapper();
    mapper.setClientRoots([{ uri: fileUri('/link'), canonicalPath: '/real' }]);
    const internalAlias = fileUri('/link/link.p');
    mapper.noteOpen(internalAlias, '/real/used.p');
    expect(
      mapper.toClientUri(
        { canonicalPath: '/real/used.p' },
        { uri: internalAlias, canonicalPath: '/real/used.p' },
      ),
    ).toBe(internalAlias);
    expect(mapper.toClientUri({ canonicalPath: '/real/used.p' })).toBe(
      fileUri('/link/used.p'),
    );
    const external = '/external/used.p';
    mapper.noteOpen(fileUri('/other/used.p'), external);
    mapper.noteOpen(fileUri('/third/used.p'), external);
    expect(mapper.toClientUri({ canonicalPath: external })).toBe(
      fileUri('/third/used.p'),
    );
    mapper.noteChange(fileUri('/other/used.p'));
    expect(mapper.toClientUri({ canonicalPath: external })).toBe(
      fileUri('/other/used.p'),
    );
    expect(mapper.toClientUri({ uri: 'untitled:Doc.p' })).toBe('untitled:Doc.p');
    expect(
      mapper.toClientUri(
        { canonicalPath: external },
        { uri: 'untitled:Doc.p', canonicalPath: null },
      ),
    ).toBe(fileUri('/other/used.p'));
  });

  it('handles symlink root, percent encoding and cyrillic paths', () => {
    const mapper = posixMapper();
    const clientRoot = '/tmp/link root';
    const canonicalRoot = '/private/tmp/real';
    mapper.setClientRoots([
      { uri: fileUri(clientRoot), canonicalPath: canonicalRoot },
    ]);
    const canonicalFile = '/private/tmp/real/папка/a #?%.p';
    const clientUri = mapper.toClientUri({ canonicalPath: canonicalFile });
    expect(clientUri).toBe(fileUri('/tmp/link root/папка/a #?%.p'));
    expect(clientUri).toContain('%20');
    expect(clientUri).toContain('%23');
    expect(clientUri).toContain('%3F');
    expect(clientUri).toContain('%25');
    expect(
      mapper.toClientUri({ canonicalPath: canonicalFile }, {
        uri: clientUri,
        canonicalPath: canonicalFile,
      }),
    ).toBe(clientUri);
    expect(mapper.toClientUri({ uri: clientUri })).toBe(clientUri);
  });

  it('supports Windows drive and UNC roots with case-insensitive comparison', () => {
    const mapper = winMapper();
    mapper.setClientRoots([
      { uri: 'file:///C:/Link', canonicalPath: 'C:\\Real' },
      { uri: 'file://server/share/Link', canonicalPath: '\\\\server\\share\\Real' },
    ]);
    expect(mapper.toClientUri({ canonicalPath: 'C:\\real\\src\\file.p' })).toBe(
      'file:///C:/Link/src/file.p',
    );
    expect(mapper.rootFor('c:/REAL/src/file.p')?.clientRootPath).toBe('C:\\Link');
    expect(
      mapper.toClientUri({ canonicalPath: '\\\\SERVER\\SHARE\\real\\a.p' }),
    ).toBe('file://server/share/Link/a.p');
    expect(
      mapper.toClientUri(
        { canonicalPath: 'C:\\Real\\a.p' },
        { uri: 'file:///C:/Link/a.p', canonicalPath: 'C:\\Real\\a.p' },
      ),
    ).toBe('file:///C:/Link/a.p');
    const codec = fileUrlCodec('win32');
    expect(codec.fileURLToPath('file:///C:/Link/a.p')).toBe('C:\\Link\\a.p');
    expect(codec.pathToFileURL('C:\\Link\\a.p')).toBe('file:///C:/Link/a.p');
    expect(codec.fileURLToPath('file://Server/Share/a.p')).toBe('\\\\Server\\Share\\a.p');
  });

  it('decodes canonical file URIs without realpath and handles root boundaries', () => {
    const mapper = posixMapper();
    expect(mapper.toClientUri({ uri: '/local/file.p' })).toBe('/local/file.p');
    mapper.setClientRoots([{ uri: fileUri('/link/a'), canonicalPath: '/real/a' }]);
    expect(
      mapper.toClientUri({ uri: fileUri('/real/abc/file.p') }),
    ).toBe(fileUri('/real/abc/file.p'));
    expect(mapper.rootFor('/real/ab/file.p')).toBeUndefined();
    expect(
      mapper.toClientUri({ canonicalPath: '/real/a/file.p' }),
    ).toBe(fileUri('/link/a/file.p'));
  });
});
