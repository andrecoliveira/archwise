import { expect, test } from 'vitest';
import { isFact, type AnalyzerOutput, type Fact, type PackageFact } from '@archwise/application';
import { dockerfile, parseDockerfile } from '../src/dockerfile.js';

const pkg = (name: string, directory: string, dependencies: string[] = []): PackageFact => ({
  path: directory === '' ? 'package.json' : `${directory}/package.json`,
  directory,
  name,
  dependencies,
  devDependencies: [],
  workspaces: null,
});
const API = pkg('@shop/api', 'apps/api');
const ROOT = pkg('shop', '');

const run = (
  files: Record<string, string>,
  packages: PackageFact[] = [ROOT, API],
): AnalyzerOutput =>
  dockerfile.analyze({
    repository: { id: 'repo-root', label: 'shop' },
    files: Object.entries(files).map(([path, text]) => ({ path, text })),
    packages,
    deadline: Number.MAX_SAFE_INTEGER,
    signal: new AbortController().signal,
    now: () => 0,
  });
const ofType = <T extends Fact['type']>(output: AnalyzerOutput, type: T) =>
  output.facts.filter((fact): fact is Extract<Fact, { type: T }> => fact.type === type);

test('descriptor reads Dockerfiles by name', () => {
  expect(dockerfile.descriptor).toEqual({
    id: 'dockerfile',
    version: '1.0.0',
    inputs: {
      fileNames: ['*.Dockerfile', 'Containerfile', 'Dockerfile', 'Dockerfile.*'],
      extensions: [],
    },
    budget: { timeMs: 3000, maxFiles: 500 },
  });
});

test('final stage image follows stage names', () => {
  const parsed = parseDockerfile(
    [
      '# syntax=docker/dockerfile:1',
      'FROM --platform=$BUILDPLATFORM node:22-alpine AS build',
      'EXPOSE 9229',
      'from build as runtime',
      'EXPOSE 3000',
      '',
    ].join('\n'),
  );
  expect(parsed?.image).toBe('node:22-alpine');
  expect(parsed?.ports).toEqual([3000, 9229]);
  expect(parseDockerfile('ARG BASE=node:22\nFROM ${BASE}\n')?.image).toBe('${BASE}');
});

test('only the final stage and the stages it builds on expose ports', () => {
  const parsed = parseDockerfile(
    ['FROM node:22 AS tools', 'EXPOSE 9000', 'FROM nginx:1.27', 'EXPOSE 80 443/tcp', ''].join('\n'),
  );
  expect(parsed).toMatchObject({ image: 'nginx:1.27', ports: [80, 443], dynamicPorts: 0 });
  expect(parseDockerfile('FROM node:22\nEXPOSE $PORT 8080\n')).toMatchObject({
    ports: [8080],
    dynamicPorts: 1,
  });
});

test('continuations, comments and heredocs', () => {
  const parsed = parseDockerfile(
    [
      'FROM node:22',
      'RUN <<EOF',
      'FROM evil:latest',
      'EXPOSE 1',
      'EOF',
      '# FROM commented:1',
      'EXPOSE \\',
      '  3000',
      '',
    ].join('\n'),
  );
  expect(parsed).toMatchObject({ image: 'node:22', ports: [3000] });
  expect(parseDockerfile('# nothing here\nRUN echo\n')).toBeNull();
});

test('a Dockerfile links only to the package in its directory', () => {
  const output = run({
    'apps/api/Dockerfile': 'FROM node:22\nEXPOSE 3000\n',
    'docker/api/Dockerfile': 'FROM node:22\n',
    'apps/api/broken.Dockerfile': 'RUN echo\n',
  });
  expect(ofType(output, 'deployment')).toEqual([
    {
      type: 'deployment',
      package: 'apps/api/package.json',
      file: 'apps/api/Dockerfile',
      kind: 'dockerfile',
      name: 'Dockerfile',
      namespace: null,
      image: 'node:22',
      resource: null,
      ports: [3000],
      replicas: null,
      schedule: null,
      labels: {},
      evidence: [
        { path: 'apps/api/Dockerfile', lines: { start: 1, end: 1 }, ruleId: 'dockerfile' },
      ],
    },
  ]);
  expect(ofType(output, 'package-role')).toEqual([
    {
      type: 'package-role',
      package: 'apps/api/package.json',
      role: 'service',
      // The base image is not a framework: the resolver keeps the framework's technology.
      technology: '',
      confidence: 'observed',
      reason: 'dockerfile:node:22',
      evidence: [
        { path: 'apps/api/Dockerfile', lines: { start: 1, end: 1 }, ruleId: 'dockerfile' },
      ],
    },
  ]);
  expect(output.gaps).toEqual([
    { path: 'apps/api/broken.Dockerfile', reason: 'invalid-syntax' },
    { path: 'docker/api/Dockerfile', reason: 'unmatched-build-context' },
  ]);
  for (const fact of output.facts) expect(isFact(fact)).toBe(true);
});

test("a workspace root's Dockerfile adds no role", () => {
  const output = run({ Dockerfile: 'FROM node:22\n' });
  expect(ofType(output, 'deployment').map((f) => f.package)).toEqual(['package.json']);
  expect(ofType(output, 'package-role')).toEqual([]);
  // A lone package at the root is not a workspace root: it is the deployable.
  const single = run({ Dockerfile: 'FROM node:22\n' }, [ROOT]);
  expect(ofType(single, 'package-role')).toHaveLength(1);
});

test('never stores ENV, ARG or RUN text, and masks the image', () => {
  const token = ['ghp', 'A1b2C3d4E5f6G7h8I9j0K1l2M3n4O5p6Q7r8'].join('_');
  const output = run({
    'apps/api/Dockerfile': [
      'ARG NPM_TOKEN=hunter2',
      `FROM registry.example.com/node:22`,
      'ENV DATABASE_URL=postgres://u:pw@db/x',
      `RUN echo ${token}`,
      `LABEL secret=${token}`,
      'CMD ["node", "server.js"]',
      '',
    ].join('\n'),
  });
  const text = JSON.stringify(output);
  for (const forbidden of ['hunter2', 'postgres://', token, 'server.js']) {
    expect(text).not.toContain(forbidden);
  }
  expect(ofType(output, 'deployment')[0]!.image).toBe('registry.example.com/node:22');
});

test('heredocs open only on RUN, COPY and ADD, outside quotes, one body per marker', () => {
  expect(parseDockerfile('FROM node:20\nRUN echo "x <<EOF"\nFROM nginx:1\n')?.image).toBe(
    'nginx:1',
  );
  expect(
    parseDockerfile(
      ['FROM nginx:1', 'RUN <<A <<B', 'a', 'A', 'FROM evil:1', 'B', 'EXPOSE 8080', ''].join('\n'),
    ),
  ).toMatchObject({ image: 'nginx:1', ports: [8080] });
  expect(parseDockerfile('FROM node:22\nLABEL x="<<EOF"\nEXPOSE 1\n')?.ports).toEqual([1]);
});

test('the escape directive changes the continuation character', () => {
  const windows = [
    '# escape=`',
    'FROM mcr.microsoft.com/windows:ltsc2022 AS build',
    'WORKDIR C:\\',
    'FROM mcr.microsoft.com/dotnet/runtime:8.0',
    'EXPOSE `',
    '  8080',
    '',
  ].join('\n');
  expect(parseDockerfile(windows)).toMatchObject({
    image: 'mcr.microsoft.com/dotnet/runtime:8.0',
    ports: [8080],
  });
});

test('credentials in an image reference are masked', () => {
  const output = run({ 'apps/api/Dockerfile': 'FROM myuser:mypassword@reg.io/node:22\n' });
  expect(JSON.stringify(output)).not.toContain('mypassword');
});

test('an unterminated quote full of escapes parses in linear time', () => {
  const started = performance.now();
  parseDockerfile(`FROM node:22\nRUN echo "${'\\"'.repeat(200_000)}\n`);
  expect(performance.now() - started).toBeLessThan(1000);
});
