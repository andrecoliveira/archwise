import { expect, test } from 'vitest';
import {
  createMemoryStore,
  RevisionInvalidError,
  SessionService,
  type Store,
} from '../src/index.js';
import { buildRevision, fakeClock, identityDigest, sandboxDoc, sequentialIds } from './fixtures.js';

const deps = (store: Store = createMemoryStore()) => ({
  store,
  clock: fakeClock(),
  ids: sequentialIds(),
  digest: identityDigest,
});

const open = (d: ReturnType<typeof deps>, modules = 1, rootPath = '/fixture/root') => {
  const result = SessionService.open(d, {
    rootPath,
    view: '{"version":1}',
    viewIdentity: 'v1',
    build: buildRevision(modules),
  });
  if (!result.ok) throw new Error(result.error);
  return result.value;
};

test('an unchanged discovery reuses the latest revision', () => {
  const d = deps();
  const first = open(d);
  const second = open(d);
  expect(second.currentRevisionId).toBe(first.currentRevisionId);
});

test('a changed discovery creates a child revision', () => {
  const d = deps();
  const first = open(d, 1);
  const second = open(d, 2);
  expect(second.currentRevisionId).not.toBe(first.currentRevisionId);
  const stored = d.store.revisions.get(second.workspaceId, second.currentRevisionId);
  expect(stored?.revision.parentRevisionId).toBe(first.currentRevisionId);
});

test('sessions are persisted only after the first save', () => {
  const service = open(deps());
  const reserved = service.current();
  expect(reserved.persisted).toBe(false);
  expect(service.list()).toEqual([]);
  expect(service.get(reserved.id)).toEqual({ ok: false, error: 'not-found' });

  const saved = service.saveSandbox(reserved.id, sandboxDoc(1));
  expect(saved.ok && saved.value.label).toBe('Sandbox · 1 component');
  expect(service.current()).toEqual({ id: reserved.id, persisted: true });
  expect(service.list().map((s) => s.id)).toEqual([reserved.id]);
});

test('labels pluralize component counts', () => {
  const service = open(deps());
  const saved = service.saveSandbox(service.current().id, sandboxDoc(3, true));
  expect(saved.ok && saved.value).toMatchObject({
    label: 'Sandbox · 3 components',
    componentCount: 3,
    hasSnapshots: true,
  });
});

test('a resumed session keeps its base revision after newer discoveries', () => {
  const d = deps();
  const before = open(d, 1);
  const sessionId = before.current().id;
  before.saveSandbox(sessionId, sandboxDoc(1));

  const after = open(d, 2);
  const resumed = after.resume(sessionId);
  expect(resumed.ok && resumed.value.baseIsCurrent).toBe(false);
  expect(after.current()).toEqual({ id: sessionId, persisted: true });

  after.saveSandbox(sessionId, sandboxDoc(2));
  const stored = d.store.sessions.get(after.workspaceId, sessionId);
  expect(stored?.baseRevisionId).toBe(before.currentRevisionId);
  const detail = after.get(sessionId);
  expect(detail.ok && detail.value).toMatchObject({ componentCount: 2, baseIsCurrent: false });
});

test('resumed details carry the sandbox and the base revision view', () => {
  const service = open(deps());
  const id = service.current().id;
  service.saveSandbox(id, sandboxDoc(1));
  const detail = service.resume(id);
  expect(detail.ok && detail.value).toMatchObject({
    sandbox: sandboxDoc(1),
    view: '{"version":1}',
    baseIsCurrent: true,
  });
});

test('rename validates labels', () => {
  const service = open(deps());
  const id = service.current().id;
  service.saveSandbox(id, sandboxDoc(1));
  expect(service.rename(id, '')).toEqual({ ok: false, error: 'invalid-label' });
  expect(service.rename(id, 'AKIA' + 'ABCDEFGHIJKLMNOP')).toEqual({
    ok: false,
    error: 'invalid-label',
  });
  const renamed = service.rename(id, 'Cache experiment');
  expect(renamed.ok && renamed.value.label).toBe('Cache experiment');
});

test('invalid sandbox text is rejected and nothing is persisted', () => {
  const service = open(deps());
  expect(service.saveSandbox(service.current().id, '{}')).toEqual({
    ok: false,
    error: 'invalid-sandbox',
  });
  expect(service.list()).toEqual([]);
});

test('deleting the current session reserves a fresh one', () => {
  const service = open(deps());
  const id = service.current().id;
  service.saveSandbox(id, sandboxDoc(1));
  expect(service.delete(id)).toEqual({ ok: true, value: null });
  expect(service.current().id).not.toBe(id);
  expect(service.current().persisted).toBe(false);
  expect(service.list()).toEqual([]);
});

test.each(['get', 'resume', 'delete'] as const)('%s of an unknown id is not-found', (method) => {
  const service = open(deps());
  expect(service[method]('ses-unknown')).toEqual({ ok: false, error: 'not-found' });
});

test('saving to an unknown, non-current id is not-found', () => {
  const service = open(deps());
  expect(service.saveSandbox('ses-unknown', sandboxDoc(1))).toEqual({
    ok: false,
    error: 'not-found',
  });
  expect(service.rename('ses-unknown', 'x')).toEqual({ ok: false, error: 'not-found' });
});

test('sessions are isolated per workspace', () => {
  const d = deps();
  const a = open(d, 1, '/fixture/a');
  a.saveSandbox(a.current().id, sandboxDoc(1));
  const b = open(d, 1, '/fixture/b');
  expect(b.list()).toEqual([]);
  expect(b.get(a.current().id)).toEqual({ ok: false, error: 'not-found' });
});

test('an invalid discovered revision throws RevisionInvalidError', () => {
  const d = deps();
  expect(() =>
    SessionService.open(d, {
      rootPath: '/fixture',
      view: '{}',
      viewIdentity: '{}',
      build: (ids) => ({ ...buildRevision(1)(ids), createdAt: 'yesterday' }),
    }),
  ).toThrow(RevisionInvalidError);
});

test('a changed view with an unchanged revision records a new revision', () => {
  const d = deps();
  const openWith = (viewIdentity: string) => {
    const result = SessionService.open(d, {
      rootPath: '/fixture/root',
      view: `{"framework":"${viewIdentity}"}`,
      viewIdentity,
      build: buildRevision(1),
    });
    if (!result.ok) throw new Error(result.error);
    return result.value;
  };
  const before = openWith('none');
  const same = openWith('none');
  const after = openWith('react');
  expect(same.currentRevisionId).toBe(before.currentRevisionId);
  expect(after.currentRevisionId).not.toBe(before.currentRevisionId);
  expect(d.store.revisions.get(after.workspaceId, after.currentRevisionId)?.view).toBe(
    '{"framework":"react"}',
  );
});

test('startNew reserves a fresh session and keeps saved ones listed', () => {
  const service = open(deps());
  const first = service.current().id;
  service.saveSandbox(first, sandboxDoc(1));
  const next = service.startNew();
  expect(next).toEqual({ id: next.id, persisted: false });
  expect(next.id).not.toBe(first);
  expect(service.current()).toEqual(next);
  expect(service.list().map((s) => s.id)).toEqual([first]);
});

test('resuming discards the reserved, never-persisted session id', () => {
  const service = open(deps());
  const saved = service.current().id;
  service.saveSandbox(saved, sandboxDoc(1));
  const reserved = service.startNew().id;
  service.resume(saved);
  expect(service.saveSandbox(reserved, sandboxDoc(1))).toEqual({ ok: false, error: 'not-found' });
});

const scanInput = {
  startedAt: '2026-11-16T00:00:00.000Z',
  finishedAt: '2026-11-16T00:00:01.000Z',
  listedEntries: 12,
  bytesRead: 300,
  skipped: { 'ignored-builtin': 2 },
  truncated: null,
  analyzers: [{ id: 'node-manifest', version: '1.0.0' }],
} as const;

test('a scan is recorded against the resolved revision, new or reused', () => {
  const d = deps();
  expect(open(d).lastScan()).toBeNull();
  const opened = SessionService.open(d, {
    rootPath: '/fixture/root',
    view: '{"version":1}',
    viewIdentity: 'v1',
    build: buildRevision(1),
    scan: scanInput,
  });
  if (!opened.ok) throw new Error(opened.error);
  const service = opened.value;
  expect(service.lastScan()).toEqual({
    ...scanInput,
    id: expect.stringMatching(/^scan-/),
    workspaceId: service.workspaceId,
    revisionId: service.currentRevisionId,
  });
});

test('a new service continues the previous current session, reserved or stored', () => {
  const d = deps();
  const first = open(d, 1);
  const reserved = first.current();
  const second = open(d, 2);
  second.continueFrom(first);
  expect(second.current()).toEqual(reserved);
  const third = open(d, 3);
  third.continueFrom(second);
  // A reserved session keeps the revision it was edited on, across several rescans.
  expect(third.saveSandbox(reserved.id, sandboxDoc(1)).ok).toBe(true);
  const stored = d.store.sessions.get(third.workspaceId, reserved.id)!;
  expect(stored.baseRevisionId).toBe(first.currentRevisionId);
  const fourth = open(d, 4);
  fourth.continueFrom(third);
  expect(fourth.current()).toEqual({ id: reserved.id, persisted: true });
  expect(fourth.get(reserved.id).ok && fourth.get(reserved.id)).toMatchObject({
    value: { baseIsCurrent: false },
  });
  fourth.startNew();
  const fresh = fourth.current();
  expect(fourth.saveSandbox(fresh.id, sandboxDoc(1)).ok).toBe(true);
  expect(d.store.sessions.get(fourth.workspaceId, fresh.id)!.baseRevisionId).toBe(
    fourth.currentRevisionId,
  );
});

test('attestations are kept apart from the graph, validated, and survive a rescan', () => {
  const d = deps();
  const first = open(d, 1);
  const edge = 'dependency:package:a->package:b';
  const confirmed = first.attest('edge', edge, { verdict: 'confirmed', note: '  checked  ' });
  expect(confirmed).toMatchObject({ ok: true, value: { verdict: 'confirmed', note: 'checked' } });
  const revisionsBefore = d.store.revisions.latest(first.workspaceId);
  const second = open(d, 2);
  expect(second.attestations()).toEqual([confirmed.ok && confirmed.value]);
  const rejected = second.attest('edge', edge, { verdict: 'rejected' });
  expect(rejected.ok && rejected.value.createdAt).toBe(confirmed.ok && confirmed.value.createdAt);
  expect(rejected.ok && rejected.value.note).toBeNull();
  expect(d.store.revisions.get(first.workspaceId, revisionsBefore!.id)).toEqual(revisionsBefore);
  for (const input of [
    { verdict: 'maybe' },
    { verdict: 'confirmed', note: 'x'.repeat(501) },
    { verdict: 'confirmed', note: 42 },
    { verdict: 'confirmed', note: 'bad\u0007bell' },
    { verdict: 'confirmed', note: `token ghp_${'a'.repeat(36)}` },
  ]) {
    expect(second.attest('edge', edge, input)).toEqual({ ok: false, error: 'invalid-attestation' });
  }
  expect(second.attest('node', 'x'.repeat(513), { verdict: 'confirmed' }).ok).toBe(false);
  expect(second.attest('node', '', { verdict: 'confirmed' }).ok).toBe(false);
  expect(second.unattest('edge', edge)).toBe(true);
  expect(second.unattest('edge', edge)).toBe(false);
  expect(second.attestations()).toEqual([]);
});

test('a session duplicates with its base and Sandbox, under a new id and label', () => {
  const d = deps();
  const first = open(d, 1);
  const id = first.current().id;
  expect(first.saveSandbox(id, sandboxDoc(2)).ok).toBe(true);
  first.rename(id, 'Queue proposal');
  const second = open(d, 2);
  const copy = second.duplicate(id);
  expect(copy).toMatchObject({
    ok: true,
    value: { label: 'Queue proposal (copy)', componentCount: 2 },
  });
  const copyId = copy.ok ? copy.value.id : '';
  expect(copyId).not.toBe(id);
  const stored = d.store.sessions.get(second.workspaceId, copyId)!;
  expect(stored.baseRevisionId).toBe(first.currentRevisionId);
  expect(stored.sandbox).toBe(d.store.sessions.get(second.workspaceId, id)!.sandbox);
  expect(second.current().id).not.toBe(copyId);
  expect(second.duplicate('ses-missing')).toEqual({ ok: false, error: 'not-found' });
  first.rename(id, 'x'.repeat(256));
  const long = second.duplicate(id);
  expect(long.ok && Array.from(long.value.label).length).toBe(256);
});

test('the timeline labels each revision from the scan that produced it', () => {
  const d = deps();
  const first = open(d, 1);
  const second = SessionService.open(d, {
    rootPath: '/fixture/root',
    view: '{"version":1}',
    viewIdentity: 'v2',
    build: buildRevision(2),
    scan: {
      startedAt: '2026-11-30T00:00:00.000Z',
      finishedAt: '2026-11-30T00:00:01.000Z',
      listedEntries: 1,
      bytesRead: 0,
      skipped: {},
      truncated: null,
      analyzers: [],
      analyses: {
        total: 7,
        reused: 6,
        reran: [{ repositoryId: 'repo-root', analyzerId: 'ts-source' }],
      },
      changes: { added: 1, changed: 2, removed: 0 },
    },
  });
  if (!second.ok) throw new Error(second.error);
  const timeline = second.value.timeline();
  expect(timeline.map((entry) => [entry.label, entry.current])).toEqual([
    ['1 added · 2 changed · reanalyzed 1 of 7', true],
    ['First revision', false],
  ]);
  expect(timeline[0]!.parentRevisionId).toBe(first.currentRevisionId);
});

test('a rebase stores the new proposal on the current revision and makes it current', () => {
  const d = deps();
  const first = open(d, 1);
  const id = first.current().id;
  first.saveSandbox(id, sandboxDoc(1));
  const second = open(d, 2);
  expect(second.get(id).ok && second.get(id)).toMatchObject({ value: { baseIsCurrent: false } });
  const rebased = second.rebase(id, sandboxDoc(3), second.currentRevisionId);
  expect(rebased).toMatchObject({ ok: true, value: { componentCount: 3, baseIsCurrent: true } });
  expect(second.current()).toEqual({ id, persisted: true });
  expect(second.currentBase()).toBe(second.currentRevisionId);
  expect(second.rebase(id, '{}', second.currentRevisionId)).toEqual({
    ok: false,
    error: 'invalid-sandbox',
  });
  expect(second.rebase(id, sandboxDoc(1), first.currentRevisionId)).toEqual({
    ok: false,
    error: 'stale-base',
  });
  expect(second.rebase('ses-missing', sandboxDoc(1), second.currentRevisionId)).toEqual({
    ok: false,
    error: 'not-found',
  });
  // The stored session moved, so every service of this workspace sees its new base.
  expect(first.currentBase()).toBe(second.currentRevisionId);
});
