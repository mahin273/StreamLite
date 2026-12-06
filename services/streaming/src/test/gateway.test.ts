import { describe, it, before, after } from 'node:test';
import assert from 'node:assert/strict';
import { createServer, type Server } from 'node:http';

interface UpstreamHit {
  service: string;
  url: string;
  method: string;
}

function startUpstreamStub(service: string, port: number): Promise<Server> {
  return new Promise((resolve, reject) => {
    const server = createServer((req, res) => {
      const payload: UpstreamHit = {
        service,
        url: req.url ?? '/',
        method: req.method ?? 'GET',
      };
      res.writeHead(200, { 'content-type': 'application/json' });
      res.end(JSON.stringify(payload));
    });

    server.once('error', reject);
    // Bind 0.0.0.0 so Docker bridge traffic via host.docker.internal reaches the stub.
    server.listen(port, '0.0.0.0', () => resolve(server));
  });
}

function closeServer(server: Server): Promise<void> {
  return new Promise((resolve) => {
    server.closeAllConnections?.();
    server.close(() => resolve());
  });
}

describe('API Gateway Traefik v3 (Live Integration)', () => {
  const gatewayUrl = process.env['GATEWAY_URL'] || 'http://localhost:8080';
  const servers: Server[] = [];

  before(async () => {
    const bindings: Array<[string, number]> = [
      ['auth', 3001],
      ['catalog', 3002],
      ['streaming', 3004],
      ['watch-history', 3005],
      ['recommendation', 3006],
    ];

    for (const [service, port] of bindings) {
      servers.push(await startUpstreamStub(service, port));
    }
  });

  after(async () => {
    await Promise.all(servers.map(closeServer));
  });

  it('responds 200 OK on /ping healthcheck', async () => {
    const res = await fetch(`${gatewayUrl}/ping`);
    assert.equal(res.status, 200);
    assert.equal(await res.text(), 'OK');
  });

  it('strips /api/v1 prefix and forwards requests to matching microservices', async () => {
    const cases: Array<[string, string, string]> = [
      ['/api/v1/playback/healthz', 'streaming', '/playback/healthz'],
      ['/api/v1/titles?limit=10', 'catalog', '/titles?limit=10'],
      ['/api/v1/recs/trending', 'recommendation', '/recs/trending'],
      ['/api/v1/auth/login', 'auth', '/auth/login'],
    ];

    for (const [path, expectedService, expectedUrl] of cases) {
      const res = await fetch(`${gatewayUrl}${path}`);
      assert.equal(res.status, 200, `Expected 200 for ${path}`);
      const body = (await res.json()) as UpstreamHit;
      assert.equal(body.service, expectedService);
      assert.equal(body.url, expectedUrl);
    }
  });

  it('applies explicit route priorities for overlapping /me and /admin prefixes', async () => {
    const cases: Array<[string, string, string]> = [
      ['/api/v1/me/continue-watching', 'watch-history', '/me/continue-watching'],
      ['/api/v1/me/history', 'watch-history', '/me/history'],
      ['/api/v1/me/list', 'watch-history', '/me/list'],
      ['/api/v1/me/ratings', 'watch-history', '/me/ratings'],
      ['/api/v1/me/profile', 'auth', '/me/profile'],
      ['/api/v1/admin/titles/abc', 'catalog', '/admin/titles/abc'],
      ['/api/v1/admin/users/xyz', 'auth', '/admin/users/xyz'],
    ];

    for (const [path, expectedService, expectedUrl] of cases) {
      const res = await fetch(`${gatewayUrl}${path}`);
      assert.equal(res.status, 200, `Expected 200 for ${path}`);
      const body = (await res.json()) as UpstreamHit;
      assert.equal(body.service, expectedService);
      assert.equal(body.url, expectedUrl);
    }
  });

  it('enforces credentialed CORS allow-list and emits CSP and security headers', async () => {
    const allowedRes = await fetch(`${gatewayUrl}/api/v1/titles`, {
      headers: { Origin: 'http://localhost:5173' },
    });
    assert.equal(allowedRes.status, 200);
    assert.equal(allowedRes.headers.get('access-control-allow-origin'), 'http://localhost:5173');
    assert.equal(allowedRes.headers.get('access-control-allow-credentials'), 'true');
    assert.equal(allowedRes.headers.get('x-content-type-options'), 'nosniff');
    assert.equal(allowedRes.headers.get('x-frame-options'), 'DENY');
    assert.equal(allowedRes.headers.get('referrer-policy'), 'strict-origin-when-cross-origin');

    const csp = allowedRes.headers.get('content-security-policy') ?? '';
    assert.match(csp, /frame-ancestors 'none'/);
    assert.match(csp, /http:\/\/localhost:8090/);
    assert.match(csp, /http:\/\/localhost:8333/);
    assert.match(csp, /worker-src 'self' blob:/);

    const preflightRes = await fetch(`${gatewayUrl}/api/v1/auth/login`, {
      method: 'OPTIONS',
      headers: {
        Origin: 'http://localhost:8080',
        'Access-Control-Request-Method': 'POST',
        'Access-Control-Request-Headers': 'Authorization, Content-Type, X-Request-Id',
      },
    });
    assert.ok(preflightRes.status === 200 || preflightRes.status === 204);
    assert.equal(preflightRes.headers.get('access-control-allow-origin'), 'http://localhost:8080');
    assert.equal(preflightRes.headers.get('access-control-allow-credentials'), 'true');

    const deniedRes = await fetch(`${gatewayUrl}/api/v1/titles`, {
      headers: { Origin: 'https://evil.example' },
    });
    assert.equal(deniedRes.headers.get('access-control-allow-origin'), null);
  });

  it('rejects control-plane request bodies over 1 MiB with 413 Payload Too Large', async () => {
    const oversizedBody = 'x'.repeat(1048576 + 256);
    const res = await fetch(`${gatewayUrl}/api/v1/playback/sessions`, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: oversizedBody,
    });
    assert.equal(res.status, 413);
  });

  it('throttles burst floods exceeding Traefik rateLimit with 429 Too Many Requests', async () => {
    const responses = await Promise.all(
      Array.from({ length: 260 }, () => fetch(`${gatewayUrl}/api/v1/playback/healthz`))
    );
    const statuses = responses.map((res) => res.status);
    assert.ok(
      statuses.some((status) => status === 429),
      `Expected at least one 429 status in burst responses, got: ${[...new Set(statuses)].join(', ')}`
    );
  });
});
