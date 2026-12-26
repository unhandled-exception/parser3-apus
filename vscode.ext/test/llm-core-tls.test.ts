import { execFile, execFileSync, spawnSync } from 'node:child_process';
import * as fs from 'node:fs';
import * as https from 'node:https';
import * as os from 'node:os';
import * as path from 'node:path';
import { promisify } from 'node:util';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { build } from 'esbuild';
import type { ConnectionProfile } from '@parser3-apus/llm-contract';
import { describeConnection, resolveEndpoint } from '../packages/extension/src/llm/core';
import { httpJson } from '../packages/extension/src/llm/core/transport';

const hasOpenssl = spawnSync('openssl', ['version'], { stdio: 'ignore' }).status === 0;

function generateCert(
  dir: string,
  name: string,
  notBefore?: string,
  notAfter?: string,
): { cert: string; key: string; certPath: string } {
  const keyPath = path.join(dir, `${name}-key.pem`);
  const certPath = path.join(dir, `${name}-cert.pem`);
  const args = [
    'req',
    '-x509',
    '-newkey',
    'rsa:2048',
    '-nodes',
    '-keyout',
    keyPath,
    '-out',
    certPath,
    '-subj',
    '/CN=127.0.0.1',
    '-addext',
    'subjectAltName=IP:127.0.0.1,DNS:localhost',
  ];
  if (notBefore && notAfter) {
    args.push('-not_before', notBefore, '-not_after', notAfter);
  } else {
    args.push('-days', '1');
  }
  execFileSync('openssl', args, { stdio: 'ignore' });
  return {
    cert: fs.readFileSync(certPath, 'utf8'),
    key: fs.readFileSync(keyPath, 'utf8'),
    certPath,
  };
}

interface TlsServer {
  server: https.Server;
  port: number;
  close: () => Promise<void>;
}

async function startTlsServer(pair: { cert: string; key: string }): Promise<TlsServer> {
  const server = https.createServer({ key: pair.key, cert: pair.cert }, (_req, res) => {
    res.writeHead(200, { 'Content-Type': 'application/json' });
    res.end('{"secure":true}');
  });
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
  const address = server.address();
  if (!address || typeof address === 'string') throw new Error('no TLS address');
  return {
    server,
    port: address.port,
    close: async () => {
      server.closeAllConnections();
      await new Promise<void>((resolve) => server.close(() => resolve()));
    },
  };
}

const execFileAsync = promisify(execFile);

async function runTrustedHttpsChild(port: number, certPath: string, dir: string): Promise<unknown> {
  const coreDir = path.resolve(__dirname, '../packages/extension/src/llm/core');
  const entry = `
import { describeConnection, resolveEndpoint } from ${JSON.stringify(path.join(coreDir, 'index'))};
import { httpJson } from ${JSON.stringify(path.join(coreDir, 'transport'))};
(async () => {
  const port = Number(process.argv[2]);
  const connection = describeConnection({
    connectionId: 'tls-child',
    label: 'TLS child',
    protocol: 'openaiChatCompletions',
    baseUrl: \`https://127.0.0.1:\${port}/\`,
    model: 'm',
  });
  if (!connection.ok) {
    console.log(JSON.stringify({ failed: 'descriptor' }));
    return;
  }
  const resolved = resolveEndpoint(connection.descriptor, 'chat');
  if (!resolved.ok) {
    console.log(JSON.stringify({ failed: 'endpoint' }));
    return;
  }
  const result = await httpJson({
    endpoint: resolved.endpoint,
    operation: 'chat',
    requestClass: 'docs_fix',
    serializedBody: '{"a":1}',
    auth: { kind: 'none' },
  });
  console.log(JSON.stringify(result));
})();
`;
  const built = await build({
    stdin: {
      contents: entry,
      resolveDir: path.resolve(__dirname, '..'),
      loader: 'ts',
    },
    bundle: true,
    platform: 'node',
    format: 'cjs',
    target: 'node20',
    write: false,
    logLevel: 'silent',
  });
  const bundlePath = path.join(dir, 'tls-child.cjs');
  fs.writeFileSync(bundlePath, built.outputFiles[0]!.text, 'utf8');
  const env = { ...process.env, NODE_EXTRA_CA_CERTS: certPath };
  delete env.NODE_TLS_REJECT_UNAUTHORIZED;
  delete env.NODE_USE_ENV_PROXY;
  const { stdout } = await execFileAsync(process.execPath, [bundlePath, String(port)], {
    env,
    timeout: 10000,
  });
  return JSON.parse(stdout.trim());
}

describe.skipIf(!hasOpenssl)('llm core: TLS verification', () => {
  let dir: string;
  let validServer: TlsServer;
  let expiredServer: TlsServer;
  let validCertPath = '';

  beforeAll(async () => {
    dir = fs.mkdtempSync(path.join(os.tmpdir(), 'p3-llm-tls-'));
    const valid = generateCert(dir, 'valid');
    const expired = generateCert(
      dir,
      'expired',
      '20200101000000Z',
      '20200102000000Z',
    );
    validCertPath = valid.certPath;
    validServer = await startTlsServer(valid);
    expiredServer = await startTlsServer(expired);
  });

  afterAll(async () => {
    if (validServer) await validServer.close();
    if (expiredServer) await expiredServer.close();
    if (dir) fs.rmSync(dir, { recursive: true, force: true });
  });

  function chatEndpoint(port: number) {
    const profile: ConnectionProfile = {
      connectionId: 'tls-test',
      label: 'TLS test',
      protocol: 'openaiChatCompletions',
      baseUrl: `https://127.0.0.1:${port}/`,
      model: 'm',
    };
    const connection = describeConnection(profile);
    if (!connection.ok) throw new Error('descriptor failed');
    const resolved = resolveEndpoint(connection.descriptor, 'chat');
    if (!resolved.ok) throw new Error('endpoint failed');
    return resolved.endpoint;
  }

  it('rejects a self-signed certificate and an expired certificate before parsing a response', async () => {
    for (const port of [validServer.port, expiredServer.port]) {
      const endpoint = chatEndpoint(port);
      const result = await httpJson({
        endpoint,
        operation: 'chat',
        requestClass: 'docs_fix',
        serializedBody: '{"a":1}',
        auth: { kind: 'none' },
      });
      expect(result).toMatchObject({
        ok: false,
        responseStarted: false,
        error: { kind: 'tls' },
      });
    }
  });

  it('accepts HTTPS in a subprocess that trusts the test CA via NODE_EXTRA_CA_CERTS', async () => {
    const result = await runTrustedHttpsChild(validServer.port, validCertPath, dir);
    expect(result).toMatchObject({
      ok: true,
      status: 200,
      body: { secure: true },
      responseStarted: true,
    });
  });
});
