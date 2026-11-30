import { expect, test } from 'vitest';
import {
  createCallResolver,
  pathsMatch,
  resolveCall,
  serviceNameFromEnv,
  type CallCandidate,
} from '../src/call-resolution.js';

test('serviceNameFromEnv drops a framework prefix and the longest URL suffix', () => {
  expect(serviceNameFromEnv('NEXT_PUBLIC_API_URL')).toBe('api');
  expect(serviceNameFromEnv('VITE_ORDERS_SERVICE_BASE_URL')).toBe('orders-service');
  expect(serviceNameFromEnv('REACT_APP_BILLING_API_URL')).toBe('billing');
  expect(serviceNameFromEnv('API')).toBe('api');
  expect(serviceNameFromEnv('URL')).toBe('url');
  expect(serviceNameFromEnv('PAYMENTS_HOST')).toBe('payments');
  expect(serviceNameFromEnv('PUBLIC_')).toBeNull();
  expect(serviceNameFromEnv('')).toBeNull();
});

test('pathsMatch compares segments, with :param matching any one segment', () => {
  expect(pathsMatch('/orders/:param', '/orders/:param')).toBe(true);
  expect(pathsMatch('/orders/42', '/orders/:param')).toBe(true);
  expect(pathsMatch('/orders/:param', '/orders/latest')).toBe(true);
  expect(pathsMatch('/orders', '/orders/:param')).toBe(false);
  expect(pathsMatch('/orders', '/orders')).toBe(true);
  expect(pathsMatch('/', '/')).toBe(true);
  expect(pathsMatch('/orders', '/users')).toBe(false);
});

test('a path of parameters only matches nothing', () => {
  // `fetch(`/${x}`)` normalizes to `/:param`: a computed URL, never an arbitrary route.
  expect(pathsMatch('/:param', '/health')).toBe(false);
  expect(pathsMatch('/:param/:param', '/api/users')).toBe(false);
  expect(pathsMatch('/:param', '/:param')).toBe(false);
  expect(pathsMatch('/api/:param', '/api/users')).toBe(true);
  expect(pathsMatch('/', '/orders')).toBe(false);
});

const candidate = (id: string, paths: string[], method = 'GET'): CallCandidate => ({
  id,
  label: `@shop/${id}`,
  aliases: new Set(),
  routes: paths.map((path) => ({ method, path })),
});
const relative = (path: string) => ({
  method: null,
  target: { kind: 'relative' as const, host: null, env: null, path },
});

test('a relative call the caller serves itself is dropped, even when another package matches', () => {
  // Two Next.js apps with `/api/auth/[...nextauth]`: web's own route answers web's call.
  const both = [
    candidate('web', ['/api/auth/:param'], 'ANY'),
    candidate('admin', ['/api/auth/:param'], 'ANY'),
  ];
  expect(resolveCall(relative('/api/auth/session'), 'web', both)).toEqual({ kind: 'self' });
});

test('resolution stays fast on a large monorepo', () => {
  const packages = Array.from({ length: 400 }, (_, i) =>
    candidate(
      `p${i}`,
      Array.from({ length: 20 }, (__, j) => `/svc${i}/r${j}/:param`),
    ),
  );
  const resolve = createCallResolver(packages);
  const started = performance.now();
  for (let i = 0; i < 8000; i += 1) {
    const result = resolve(relative(`/svc${i % 400}/r${i % 20}/42`), 'caller');
    expect(result.kind).toBe('resolved');
  }
  expect(performance.now() - started).toBeLessThan(2000);
});
