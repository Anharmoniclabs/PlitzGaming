import { validateProjectStore } from './studio-model.js';
import { createProjectStorage, STORAGE_KEY, RECOVERY_KEY } from './studio-storage.js';

const DATABASE_NAME = 'plitz-studio-projects-v1';
const RECORDS = 'records';
const MISSING = Symbol('missing record');
const UNREAD = Symbol('unread record');

// IndexedDB can hold imported scenes beyond localStorage's small quota. The
// public payload remains the v1 project library; revisions belong to storage.
export async function createBrowserProjectStorage(options = {}) {
  const indexedDB = Object.hasOwn(options, 'indexedDB') ? options.indexedDB : globalThis.indexedDB;
  const now = options.now ?? Date.now;
  const legacyStorage = () => Object.hasOwn(options, 'localStorage')
    ? options.localStorage : globalThis.localStorage;
  if (!indexedDB) {
    const storage = createProjectStorage(legacyStorage(), { now });
    return {
      kind: 'localstorage',
      ...Object.fromEntries(Object.entries(storage).map(([name, method]) =>
        [name, async (...args) => method(...args)])),
      close() {},
    };
  }

  const database = await openDatabase(indexedDB);
  try {
    await migrateLegacy(database, legacyStorage);
  } catch (error) {
    database.close();
    throw error;
  }

  let savedRecord = UNREAD;
  let recoveryRecord = UNREAD;
  let savedReadable = false;
  let recoveryReadable = false;
  let lastTimestamp = 0;
  let pending = Promise.resolve();
  let closed = false;

  // A manual save and a debounced draft may arrive together. Serialize this
  // tab's calls, while transactions protect against changes from other tabs.
  function enqueue(action) {
    const result = pending.then(() => {
      if (closed) throw new Error('Project storage is closed. Reload the editor to reopen it.');
      return action();
    });
    pending = result.catch(() => {});
    return result;
  }

  function nextTimestamp() {
    const value = now();
    if (!Number.isSafeInteger(value) || value < 0) {
      throw new TypeError('The save clock must return a non-negative integer timestamp.');
    }
    const next = Math.max(value, lastTimestamp + 1);
    if (!Number.isSafeInteger(next)) throw new RangeError('The save timestamp is out of range.');
    return next;
  }

  function writeRecord(key, raw, { checkSaved = false, checkRecovery = false } = {}) {
    return transact(database, 'readwrite', (store, finish, abort) => {
      getRecords(store, ['saved', 'recovery', 'meta'], records => {
        if (checkSaved) expectUnchanged(records.saved, savedRecord, 'Saved project library');
        if (checkRecovery) expectUnchanged(records.recovery, recoveryRecord, 'Recovery draft');
        const revision = nextRevision(records.meta);
        const record = { revision, raw };
        store.put(record, key);
        store.put({ version: 1, revision }, 'meta');
        finish(record);
      }, abort);
    });
  }

  return {
    kind: 'indexeddb',

    readSaved() {
      return enqueue(async () => {
        savedReadable = false;
        const records = await readRecords(database, ['saved']);
        savedRecord = records.saved;
        if (savedRecord === MISSING) {
          savedReadable = true;
          return null;
        }
        const record = parseRecord(savedRecord, 'Saved project library');
        const store = validateProjectStore(record);
        lastTimestamp = Math.max(lastTimestamp, timestamp(record.savedAt));
        savedReadable = true;
        return store;
      });
    },

    readRecovery() {
      return enqueue(async () => {
        recoveryReadable = false;
        const records = await readRecords(database, ['saved', 'recovery']);
        recoveryRecord = records.recovery;
        if (recoveryRecord === MISSING) {
          recoveryReadable = true;
          return null;
        }
        const record = parseRecord(recoveryRecord, 'Recovery draft');
        if (!record || record.version !== 1 || !Number.isSafeInteger(record.savedAt) || record.savedAt < 0) {
          throw new TypeError('Recovery draft metadata is invalid.');
        }
        const store = validateProjectStore(record.store);
        lastTimestamp = Math.max(lastTimestamp, record.savedAt);
        recoveryReadable = true;
        if (records.saved !== MISSING) {
          let saved;
          try {
            const parsed = parseRecord(records.saved, 'Saved project library');
            saved = { store: validateProjectStore(parsed), savedAt: timestamp(parsed.savedAt) };
          } catch {
            // A valid draft can still recover a damaged manual checkpoint.
          }
          if (saved) {
            lastTimestamp = Math.max(lastTimestamp, saved.savedAt);
            if (saved.savedAt >= record.savedAt || sameValue(saved.store, store)) return null;
          }
        }
        return { savedAt: record.savedAt, store };
      });
    },

    async save(value) {
      // Capture the caller's data now, before waiting for another queued save.
      const store = validateProjectStore(value);
      return enqueue(async () => {
        if (!savedReadable) throw new Error('Read a valid saved project library before saving. Export your work to keep it.');
        const savedAt = nextTimestamp();
        const record = await writeRecord('saved', JSON.stringify({ ...store, savedAt }), {
          checkSaved: true, checkRecovery: true,
        });
        savedRecord = record;
        lastTimestamp = savedAt;
        return store;
      });
    },

    async saveRecovery(value) {
      const store = validateProjectStore(value);
      return enqueue(async () => {
        if (!recoveryReadable) throw new Error('Read or discard the existing recovery draft before autosaving.');
        const savedAt = nextTimestamp();
        const payload = { version: 1, savedAt, store };
        const record = await writeRecord('recovery', JSON.stringify(payload), {
          checkSaved: true, checkRecovery: true,
        });
        recoveryRecord = record;
        lastTimestamp = savedAt;
        return { savedAt, store };
      });
    },

    clearRecovery() {
      return enqueue(async () => {
        await transact(database, 'readwrite', (store, finish, abort) => {
          getRecords(store, ['recovery', 'meta'], records => {
            expectUnchanged(records.recovery, recoveryRecord, 'Recovery draft');
            const revision = nextRevision(records.meta);
            store.delete('recovery');
            store.put({ version: 1, revision }, 'meta');
            finish();
          }, abort);
        });
        recoveryRecord = MISSING;
        recoveryReadable = true;
      });
    },

    close() {
      closed = true;
      database.close();
    },
  };
}

function openDatabase(indexedDB) {
  return new Promise((resolve, reject) => {
    const request = indexedDB.open(DATABASE_NAME, 1);
    let blocked = false;
    request.onupgradeneeded = () => {
      if (!request.result.objectStoreNames.contains(RECORDS)) request.result.createObjectStore(RECORDS);
    };
    request.onerror = () => reject(request.error ?? new Error('Could not open project storage.'));
    request.onblocked = () => {
      blocked = true;
      reject(new Error('Close other Plitz Studio tabs, then reload to update project storage.'));
    };
    request.onsuccess = () => {
      if (blocked) {
        request.result.close();
        return;
      }
      const database = request.result;
      database.onversionchange = () => database.close();
      resolve(database);
    };
  });
}

async function migrateLegacy(database, getLegacyStorage) {
  const count = await transact(database, 'readonly', (store, finish) => {
    const request = store.count();
    request.onsuccess = () => finish(request.result);
  });
  if (count) return;
  const storage = getLegacyStorage();
  const saved = storage?.getItem(STORAGE_KEY) ?? null;
  const recovery = storage?.getItem(RECOVERY_KEY) ?? null;
  await transact(database, 'readwrite', (store, finish, abort) => {
    const request = store.count();
    request.onsuccess = () => {
      try {
        // A second tab may have initialized the database since the first read.
        if (request.result) return finish();
        if ((storage?.getItem(STORAGE_KEY) ?? null) !== saved ||
            (storage?.getItem(RECOVERY_KEY) ?? null) !== recovery) {
          throw new Error('Existing projects changed during migration. Reload the editor to try again.');
        }
        let revision = 0;
        if (saved !== null) store.put({ revision: ++revision, raw: saved }, 'saved');
        if (recovery !== null) store.put({ revision: ++revision, raw: recovery }, 'recovery');
        store.put({ version: 1, revision }, 'meta');
        finish();
      } catch (error) { abort(error); }
    };
  });
}

function readRecords(database, keys) {
  return transact(database, 'readonly', (store, finish, abort) => {
    getRecords(store, keys, finish, abort);
  });
}

function getRecords(store, keys, done, abort) {
  const records = {};
  let remaining = keys.length;
  for (const key of keys) {
    // A cursor distinguishes an absent key from stored null/undefined data.
    // Malformed records must remain visible to validation, not become defaults.
    const request = store.openCursor(key);
    request.onsuccess = () => {
      records[key] = request.result ? request.result.value : MISSING;
      if (--remaining === 0) {
        try { done(records); } catch (error) { abort(error); }
      }
    };
  }
}

function transact(database, mode, work) {
  return new Promise((resolve, reject) => {
    const transaction = database.transaction(RECORDS, mode);
    let result;
    let failure;
    transaction.oncomplete = () => resolve(result);
    transaction.onabort = () => reject(failure ?? transaction.error ?? new Error('Project storage transaction was interrupted.'));
    const abort = error => {
      failure = error;
      try { transaction.abort(); } catch { reject(error); }
    };
    try { work(transaction.objectStore(RECORDS), value => { result = value; }, abort); }
    catch (error) { abort(error); }
  });
}

function parseRecord(record, label) {
  if (!record || !Number.isSafeInteger(record.revision) || record.revision < 1 || typeof record.raw !== 'string') {
    throw new TypeError(`${label} storage metadata is invalid.`);
  }
  try { return JSON.parse(record.raw); }
  catch { throw new TypeError(`${label} could not be read as JSON. Export your work before replacing it.`); }
}

function expectUnchanged(actual, expected, label) {
  if (expected === UNREAD) throw new Error(`Read the ${label.toLowerCase()} before writing it.`);
  if (!sameValue(actual, expected)) {
    throw new Error(`${label} changed in another tab. Export your work, then reload before saving.`);
  }
}

function nextRevision(meta) {
  if (!meta || meta.version !== 1 || !Number.isSafeInteger(meta.revision) || meta.revision < 0 ||
      !Number.isSafeInteger(meta.revision + 1)) {
    throw new TypeError('Project storage revision is invalid. Export your work before replacing it.');
  }
  return meta.revision + 1;
}

function timestamp(value) {
  return Number.isSafeInteger(value) && value >= 0 ? value : 0;
}

function sameValue(a, b) {
  if (a === b) return true;
  if (!a || !b || typeof a !== 'object' || typeof b !== 'object') return false;
  const keys = Object.keys(a);
  return keys.length === Object.keys(b).length &&
    keys.every(key => Object.hasOwn(b, key) && sameValue(a[key], b[key]));
}
