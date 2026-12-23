// Local storage for collection images (IndexedDB), so collections survive
// app restarts and don't depend on the phone keeping file access alive.
// Falls back to memory if IndexedDB is unavailable.

const DB_NAME = 'collage';
const DB_VERSION = 1;
let dbPromise = null;
let memory = null; // fallback: Map of items + meta

function openDb() {
  if (memory) return Promise.reject(new Error('memory mode'));
  if (!dbPromise) {
    dbPromise = new Promise((resolve, reject) => {
      let req;
      try { req = indexedDB.open(DB_NAME, DB_VERSION); } catch (err) { reject(err); return; }
      req.onupgradeneeded = () => {
        const db = req.result;
        if (!db.objectStoreNames.contains('items')) db.createObjectStore('items', { keyPath: 'id' });
        if (!db.objectStoreNames.contains('meta')) db.createObjectStore('meta');
      };
      req.onsuccess = () => {
        const db = req.result;
        // The browser can close the connection by itself (common on phones). Open a new one next time.
        db.onclose = () => { dbPromise = null; };
        db.onversionchange = () => { db.close(); dbPromise = null; };
        resolve(db);
      };
      req.onerror = () => reject(req.error);
      req.onblocked = () => reject(new Error('blocked'));
    }).catch((err) => {
      console.warn('IndexedDB unavailable, using memory', err);
      memory = { items: new Map(), meta: new Map() };
      throw err;
    });
  }
  return dbPromise;
}

async function run(storeName, mode, work) {
  try {
    return await runOnce(storeName, mode, work);
  } catch (err) {
    if (!err || err.name !== 'InvalidStateError' || memory) throw err;
    dbPromise = null; // the connection was closed: reconnect and try once more
    return runOnce(storeName, mode, work);
  }
}

function runOnce(storeName, mode, work) {
  return openDb().then((db) => new Promise((resolve, reject) => {
    const tx = db.transaction(storeName, mode);
    const store = tx.objectStore(storeName);
    let result;
    const req = work(store);
    if (req) req.onsuccess = () => { result = req.result; };
    tx.oncomplete = () => resolve(result);
    tx.onerror = () => reject(tx.error);
    tx.onabort = () => reject(tx.error || new Error('aborted'));
  }));
}

export async function putItem(item) {
  try { await run('items', 'readwrite', (s) => s.put(item)); } catch (err) {
    if (!memory) throw err;
    memory.items.set(item.id, item);
  }
}

export async function getItem(id) {
  try { return await run('items', 'readonly', (s) => s.get(id)); } catch (err) {
    if (!memory) throw err;
    return memory.items.get(id);
  }
}

export async function deleteItems(ids) {
  if (!ids || !ids.length) return;
  try {
    await run('items', 'readwrite', (s) => { ids.forEach((id) => s.delete(id)); return null; });
  } catch (err) {
    if (memory) ids.forEach((id) => memory.items.delete(id));
  }
}

export async function getMeta(key) {
  try { return await run('meta', 'readonly', (s) => s.get(key)); } catch (err) {
    return memory ? memory.meta.get(key) : undefined;
  }
}

/** Returns true if the value was stored on disk. */
export async function setMeta(key, value) {
  try { await run('meta', 'readwrite', (s) => s.put(value, key)); return true; } catch (err) {
    if (memory) memory.meta.set(key, value);
    else console.warn('could not save', key, err);
    return false;
  }
}

/** Removes every stored picture. */
export async function clearItems() {
  try { await run('items', 'readwrite', (s) => s.clear()); } catch (err) {
    if (memory) memory.items.clear();
  }
}

/**
 * Removes stored items that nothing refers to any more. getKeep is called after the
 * stored ids have been listed, so items added in the meantime are never at risk.
 */
export async function pruneItems(getKeep) {
  try {
    const all = await run('items', 'readonly', (s) => s.getAllKeys());
    const keep = getKeep();
    const drop = (all || []).filter((id) => !keep.has(id));
    await deleteItems(drop);
  } catch { /* ignore */ }
}

export function requestPersistentStorage() {
  try {
    if (navigator.storage && navigator.storage.persist) navigator.storage.persist().catch(() => {});
  } catch { /* ignore */ }
}
