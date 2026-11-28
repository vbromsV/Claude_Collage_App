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
      req.onsuccess = () => resolve(req.result);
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

function run(storeName, mode, work) {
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

export async function setMeta(key, value) {
  try { await run('meta', 'readwrite', (s) => s.put(value, key)); } catch (err) {
    if (memory) memory.meta.set(key, value);
  }
}

/** Removes stored items that no collection refers to any more. */
export async function pruneItems(keepIds) {
  const keep = new Set(keepIds);
  try {
    const all = await run('items', 'readonly', (s) => s.getAllKeys());
    const drop = (all || []).filter((id) => !keep.has(id));
    await deleteItems(drop);
  } catch { /* ignore */ }
}

export function requestPersistentStorage() {
  try {
    if (navigator.storage && navigator.storage.persist) navigator.storage.persist().catch(() => {});
  } catch { /* ignore */ }
}
