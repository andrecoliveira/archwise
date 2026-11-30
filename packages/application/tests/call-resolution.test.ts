import { expect, test } from 'vitest';
import { pathsMatch, serviceNameFromEnv } from '../src/call-resolution.js';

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
