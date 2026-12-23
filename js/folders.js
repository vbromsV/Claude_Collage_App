// Folder access for the PC version: link a collection to a folder on disk
// (File System Access API, Chrome/Edge) and read files dropped from Explorer.

export const folderSupported = typeof window.showDirectoryPicker === 'function';

const IMG_EXT = /\.(jpe?g|jfif|png|webp|gif|avif|bmp|heic|heif)$/i;
const MAX_FILES = 20000;
const MAX_DEPTH = 8;

export function isImageName(name) {
  return IMG_EXT.test(name || '');
}

export function pickFolder(id, mode = 'read') {
  return window.showDirectoryPicker({ id, mode });
}

/** True if the folder can be used now. With ask = true the browser may show a permission prompt. */
export async function ensureAccess(handle, ask, mode = 'read') {
  try {
    const opts = { mode };
    if ((await handle.queryPermission(opts)) === 'granted') return true;
    if (!ask) return false;
    return (await handle.requestPermission(opts)) === 'granted';
  } catch {
    return false;
  }
}

/** Lists the image files in a folder as { name, path }, sorted by path. */
export async function scanFolder(root, { recursive = false } = {}) {
  const out = [];
  async function walk(dir, prefix, depth) {
    for await (const [name, handle] of dir.entries()) {
      if (out.length >= MAX_FILES) return;
      if (handle.kind === 'file') {
        if (IMG_EXT.test(name)) out.push({ name, path: [...prefix, name] });
      } else if (recursive && depth < MAX_DEPTH && !name.startsWith('.')) {
        await walk(handle, [...prefix, name], depth + 1);
      }
    }
  }
  await walk(root, [], 0);
  out.sort((a, b) => a.path.join('/').localeCompare(b.path.join('/'), undefined, { numeric: true }));
  return out;
}

/** Opens one file of a linked folder, given its path inside the folder. */
export async function fileFromPath(root, path) {
  let dir = root;
  for (let i = 0; i < path.length - 1; i++) dir = await dir.getDirectoryHandle(path[i]);
  const fileHandle = await dir.getFileHandle(path[path.length - 1]);
  return fileHandle.getFile();
}

/** Writes a finished collage into a folder. */
export async function writeToFolder(dir, name, blob) {
  const fileHandle = await dir.getFileHandle(name, { create: true });
  const w = await fileHandle.createWritable();
  await w.write(blob);
  await w.close();
}

/* ---------- drag and drop ---------- */

/**
 * Must be called synchronously inside the drop event: the browser invalidates the
 * dropped items as soon as the handler returns.
 */
export function captureDrop(dt) {
  const files = dt && dt.files ? [...dt.files] : [];
  const entries = [];
  const handles = [];
  const items = dt && dt.items ? [...dt.items] : [];
  for (const item of items) {
    if (item.kind !== 'file') continue;
    try {
      const entry = item.webkitGetAsEntry ? item.webkitGetAsEntry() : null;
      if (entry) entries.push(entry);
    } catch { /* ignore */ }
    try {
      if (item.getAsFileSystemHandle) handles.push(item.getAsFileSystemHandle().catch(() => null));
    } catch { /* ignore */ }
  }
  return { files, entries, handles };
}

/** Directory handles among the dropped items (these can be linked as a collection). */
export async function droppedDirectoryHandles(captured) {
  const all = await Promise.all(captured.handles);
  return all.filter((h) => h && h.kind === 'directory');
}

function readEntries(reader) {
  return new Promise((resolve, reject) => reader.readEntries(resolve, reject));
}

function entryFile(entry) {
  return new Promise((resolve) => entry.file(resolve, () => resolve(null)));
}

async function walkEntry(entry, recursive, depth, out) {
  if (out.length >= MAX_FILES) return;
  if (entry.isFile) {
    if (depth === 0 || IMG_EXT.test(entry.name)) {
      const f = await entryFile(entry);
      if (f) out.push(f);
    }
    return;
  }
  if (!entry.isDirectory) return;
  if (depth > 0 && (!recursive || depth > MAX_DEPTH)) return;
  const reader = entry.createReader();
  for (;;) {
    const batch = await readEntries(reader);
    if (!batch.length) break;
    for (const child of batch) {
      await walkEntry(child, recursive, depth + 1, out);
    }
  }
}

/** All files from a drop. Dropped folders are expanded to the images inside them. */
export async function filesFromCapturedDrop(captured, { recursive = false } = {}) {
  if (!captured.entries.length) return captured.files;
  const out = [];
  for (const entry of captured.entries) {
    if (entry.isDirectory) {
      // top-level folder: always read its own files; subfolders only if asked
      const reader = entry.createReader();
      for (;;) {
        const batch = await readEntries(reader);
        if (!batch.length) break;
        for (const child of batch) await walkEntry(child, recursive, 1, out);
      }
    } else {
      await walkEntry(entry, recursive, 0, out);
    }
  }
  return out;
}

export function dropHasFiles(dt) {
  if (!dt) return false;
  const types = dt.types ? [...dt.types] : [];
  return types.includes('Files');
}
