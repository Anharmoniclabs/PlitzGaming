import { validateProjectStore } from './studio-model.js';

export const STORAGE_KEY = 'plitz.studio.projects.v1';
export const RECOVERY_KEY = 'plitz.studio.recovery.v1';

// Storage writes replace one key atomically. Keep the manual checkpoint and the
// recovery draft separate so a failed autosave cannot damage the saved project.
export function createProjectStorage(storage, { now = Date.now } = {}) {
  let savedRaw;
  let recoveryRaw;
  let savedReadable = false;
  let recoveryReadable = false;
  let lastTimestamp = 0;

  function parse(raw, label) {
    try {
      return JSON.parse(raw);
    } catch {
      throw new TypeError(`${label} could not be read as JSON. Export your work before replacing it.`);
    }
  }

  function timestamp(value) {
    return Number.isSafeInteger(value) && value >= 0 ? value : 0;
  }

  function nextTimestamp() {
    const current = now();
    if (!Number.isSafeInteger(current) || current < 0) {
      throw new TypeError('The save clock must return a non-negative integer timestamp.');
    }
    const value = Math.max(current, lastTimestamp + 1);
    if (!Number.isSafeInteger(value)) throw new RangeError('The save timestamp is out of range.');
    return value;
  }

  function expectUnchanged(key, expected, label) {
    if (expected === undefined) throw new Error(`Read the ${label.toLowerCase()} before writing it.`);
    if (storage.getItem(key) !== expected) {
      throw new Error(`${label} changed in another tab. Export your work, then reload before saving.`);
    }
  }

  function readSaved() {
    savedReadable = false;
    savedRaw = storage.getItem(STORAGE_KEY);
    if (savedRaw === null) {
      savedReadable = true;
      return null;
    }
    const record = parse(savedRaw, 'Saved project library');
    const store = validateProjectStore(record);
    lastTimestamp = Math.max(lastTimestamp, timestamp(record.savedAt));
    savedReadable = true;
    return store;
  }

  function readRecovery() {
    recoveryReadable = false;
    recoveryRaw = storage.getItem(RECOVERY_KEY);
    if (recoveryRaw === null) {
      recoveryReadable = true;
      return null;
    }
    const record = parse(recoveryRaw, 'Recovery draft');
    if (!record || record.version !== 1 || !Number.isSafeInteger(record.savedAt) || record.savedAt < 0) {
      throw new TypeError('Recovery draft metadata is invalid.');
    }
    const store = validateProjectStore(record.store);
    lastTimestamp = Math.max(lastTimestamp, record.savedAt);
    recoveryReadable = true;

    // A successful manual save supersedes its older draft, even when draft
    // removal was interrupted. Legacy saved libraries have no timestamp.
    const currentSaved = storage.getItem(STORAGE_KEY);
    if (currentSaved !== null) {
      let saved;
      try {
        const parsed = JSON.parse(currentSaved);
        saved = { store: validateProjectStore(parsed), savedAt: timestamp(parsed.savedAt) };
      } catch {
        // A valid recovery can still be offered when the manual copy is corrupt.
      }
      if (saved && (saved.savedAt >= record.savedAt || JSON.stringify(saved.store) === JSON.stringify(store))) {
        lastTimestamp = Math.max(lastTimestamp, saved.savedAt);
        return null;
      }
    }
    return { savedAt: record.savedAt, store };
  }

  function save(value) {
    const store = validateProjectStore(value);
    if (!savedReadable) throw new Error('Read a valid saved project library before saving. Export your work to keep it.');
    expectUnchanged(STORAGE_KEY, savedRaw, 'Saved project library');
    const savedAt = nextTimestamp();
    const raw = JSON.stringify({ ...store, savedAt });
    storage.setItem(STORAGE_KEY, raw);
    savedRaw = raw;
    lastTimestamp = savedAt;
    return store;
  }

  function saveRecovery(value) {
    const store = validateProjectStore(value);
    if (!recoveryReadable) throw new Error('Read or discard the existing recovery draft before autosaving.');
    // A draft from an old tab must not supersede a newer manual checkpoint.
    expectUnchanged(STORAGE_KEY, savedRaw, 'Saved project library');
    expectUnchanged(RECOVERY_KEY, recoveryRaw, 'Recovery draft');
    const savedAt = nextTimestamp();
    const record = { version: 1, savedAt, store };
    const raw = JSON.stringify(record);
    storage.setItem(RECOVERY_KEY, raw);
    recoveryRaw = raw;
    lastTimestamp = savedAt;
    return { savedAt, store };
  }

  function clearRecovery() {
    expectUnchanged(RECOVERY_KEY, recoveryRaw, 'Recovery draft');
    storage.removeItem(RECOVERY_KEY);
    recoveryRaw = null;
    recoveryReadable = true;
  }

  return { readSaved, readRecovery, save, saveRecovery, clearRecovery };
}
