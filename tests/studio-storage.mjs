import test from 'node:test';
import assert from 'node:assert/strict';
import { createProject } from '../site/studio/studio-model.js';
import { createProjectStorage, STORAGE_KEY, RECOVERY_KEY } from '../site/studio/studio-storage.js';

function fixture() {
  const entries = new Map();
  let failWrites = false;
  const storage = {
    getItem: key => entries.get(key) ?? null,
    setItem(key, value) {
      if (failWrites) throw new Error('QuotaExceededError');
      entries.set(key, value);
    },
    removeItem(key) {
      if (failWrites) throw new Error('Storage disabled');
      entries.delete(key);
    },
  };
  const api = createProjectStorage(storage, { now: () => 1000 });
  api.readSaved();
  api.readRecovery();
  const project = createProject('Workshop');
  const store = { version: 1, activeId: project.id, projects: [project] };
  return { api, storage, entries, store, fail: value => { failWrites = value; } };
}

test('saved libraries remain v1 compatible and recovery requires an explicit choice', () => {
  const { api, storage, entries, store } = fixture();
  // Existing v1 libraries have no metadata and continue to load unchanged.
  entries.set(STORAGE_KEY, JSON.stringify(store));
  assert.deepEqual(api.readSaved(), store);
  const edited = structuredClone(store);
  edited.projects[0].name = 'Draft workshop';
  api.saveRecovery(edited);
  assert.deepEqual(api.readSaved(), store, 'a draft never replaces the manual checkpoint');

  const reopened = createProjectStorage(storage);
  assert.deepEqual(reopened.readSaved(), store);
  const recovery = reopened.readRecovery();
  assert.equal(recovery.savedAt, 1000);
  assert.deepEqual(recovery.store, edited);
  recovery.store.projects[0].name = 'Mutated return value';
  assert.equal(reopened.readRecovery().store.projects[0].name, 'Draft workshop');
});

test('failed writes preserve both previous checkpoints and permit retry', () => {
  const { api, entries, store, fail } = fixture();
  api.save(store);
  const draft = structuredClone(store);
  draft.projects[0].name = 'Prior draft';
  api.saveRecovery(draft);
  const saved = entries.get(STORAGE_KEY);
  const recovery = entries.get(RECOVERY_KEY);
  draft.projects[0].name = 'Later draft';
  fail(true);
  assert.throws(() => api.save(draft), /Quota/);
  assert.throws(() => api.saveRecovery(draft), /Quota/);
  assert.throws(() => api.clearRecovery(), /disabled/);
  assert.equal(entries.get(STORAGE_KEY), saved);
  assert.equal(entries.get(RECOVERY_KEY), recovery);
  fail(false);
  api.saveRecovery(draft);
  assert.equal(api.readRecovery().store.projects[0].name, 'Later draft');
});

test('validation failures never mutate stored data', () => {
  const { api, entries, store } = fixture();
  api.save(store);
  const before = [...entries];
  const invalid = structuredClone(store);
  invalid.projects[0].objects[0].position[0] = Infinity;
  assert.throws(() => api.save(invalid), /finite/);
  assert.throws(() => api.saveRecovery(invalid), /finite/);
  assert.deepEqual([...entries], before);
});

test('a manual save suppresses an older draft without requiring cleanup', () => {
  const { api, entries, store } = fixture();
  api.save(store);
  const draft = structuredClone(store);
  draft.projects[0].name = 'Recovered scene';
  api.saveRecovery(draft);
  api.save(draft);
  assert.ok(entries.has(RECOVERY_KEY));
  assert.equal(api.readRecovery(), null);
  draft.projects[0].name = 'New unsaved edit';
  api.saveRecovery(draft);
  assert.equal(api.readRecovery().store.projects[0].name, 'New unsaved edit');
  api.clearRecovery();
  assert.equal(api.readRecovery(), null);
});

test('corrupt saved data remains intact and a valid recovery is still available', () => {
  const { api, entries, store } = fixture();
  const draft = api.saveRecovery(store);
  entries.set(STORAGE_KEY, '{broken');
  assert.throws(() => api.readSaved(), /JSON/);
  assert.deepEqual(api.readRecovery(), draft);
  assert.throws(() => api.save(store), /valid saved project library/);
  assert.equal(entries.get(STORAGE_KEY), '{broken');

  entries.set(RECOVERY_KEY, '{also broken');
  assert.throws(() => api.readRecovery(), /JSON/);
  assert.throws(() => api.saveRecovery(store), /discard/);
  assert.equal(entries.get(RECOVERY_KEY), '{also broken');
  api.clearRecovery();
  assert.equal(entries.has(RECOVERY_KEY), false);
});

test('another tab cannot overwrite a saved checkpoint or a recovery draft', () => {
  const { api, storage, entries, store } = fixture();
  api.save(store);
  const other = createProjectStorage(storage, { now: () => 1000 });
  other.readSaved();
  other.readRecovery();
  const edited = structuredClone(store);
  edited.projects[0].name = 'Other tab';
  other.save(edited);
  const saved = entries.get(STORAGE_KEY);
  assert.throws(() => api.save(store), /another tab/);
  assert.throws(() => api.saveRecovery(store), /another tab/);
  assert.equal(entries.get(STORAGE_KEY), saved);

  api.readSaved();
  other.saveRecovery(store);
  const draft = entries.get(RECOVERY_KEY);
  assert.throws(() => api.saveRecovery(edited), /another tab/);
  assert.throws(() => api.clearRecovery(), /another tab/);
  assert.equal(entries.get(RECOVERY_KEY), draft);
});

test('malformed recovery metadata is rejected without implicit deletion', () => {
  const { api, entries, store } = fixture();
  for (const savedAt of [-1, null, 'today', 1.5]) {
    const raw = JSON.stringify({ version: 1, savedAt, store });
    entries.set(RECOVERY_KEY, raw);
    assert.throws(() => api.readRecovery(), /metadata/);
    assert.equal(entries.get(RECOVERY_KEY), raw);
  }
});
