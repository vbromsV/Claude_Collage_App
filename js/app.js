import { loadGifLibs, GifClip, decodeGifFirstFrame } from './gif.js';
import { videoSupported, encodeMp4 } from './video.js';
import * as store from './store.js';
import { looksLikeHeic, decodeHeicToCanvas } from './heic.js';
import * as folders from './folders.js';
import { initDesktop } from './desktop.js';

const APP_VERSION = '3.2.0';

/* ============================================================
   Constants
   ============================================================ */
const BASE = 1080;                 // logical long side of the composition
const JPEG_LONG = 2048;            // exported JPEG long side (px), standard quality
const JPEG_LONG_HIGH = 4096;       // exported JPEG long side (px), high quality
const VIDEO_LONG = 1080;           // exported MP4 long side (px)
const VIDEO_FPS = 30;
const VIDEO_MIN_MS = 5000;         // short GIFs are repeated until the video is this long
const GIF_LONG = 720;              // exported GIF long side (px)
const COLLECTION_MAX = 2048;       // size of collection copies when storage space is short
const HEIC_MAX = 4096;             // HEIC photos are converted once, at most this size
const ZOOM_MIN = 0.5, ZOOM_MAX = 5;
const MIN_SLOT = 0.12;             // smallest slot as fraction of the collage
const DIVIDER_HIT_PX = 22;         // touch radius for dividers, in screen px
const TAP_MOVE_PX = 10;
const DOUBLE_TAP_MS = 350;

const RATIOS = [
  ['1:1', 1, 1], ['16:9', 16, 9], ['9:16', 9, 16], ['4:5', 4, 5], ['21:9', 21, 9],
  ['4:3', 4, 3], ['3:4', 3, 4], ['2:3', 2, 3], ['3:2', 3, 2], ['5:4', 5, 4],
];
const FONT_SIZES = [16, 24, 32, 40, 48, 64, 80, 120, 160, 200];
const FONT_STACK = 'system-ui, -apple-system, "Segoe UI", Roboto, Helvetica, Arial, sans-serif';
const ACCEPT_EXT = /\.(jpe?g|jfif|png|webp|gif|avif|bmp|heic|heif)$/i;
const NON_IMAGE_EXT = /\.(mp4|mov|m4v|3gp|webm|mkv|avi|pdf|txt|zip|dng|raw)$/i;

const MSG = {
  unsupported: 'Unsupported file type.',
  tooMany: 'You can add up to 3 images.',
  collectionEmpty: 'No images in this collection.',
  saveFailed: 'Could not save. Try again.',
};

// Wide screen with a mouse: the PC version of the layout and the texts.
const desktopMedia = window.matchMedia('(min-width: 900px) and (hover: hover) and (pointer: fine)');
const isDesktop = () => desktopMedia.matches;
// Max long side of the decoded pictures kept in memory for the editor. Exports read the originals.
const previewMax = () => (isDesktop() ? 2560 : 2048);

const NATIVE = typeof window.AndroidBridge !== 'undefined';
const IS_IOS = /iPad|iPhone|iPod/.test(navigator.userAgent) ||
  (navigator.platform === 'MacIntel' && navigator.maxTouchPoints > 1);

/* ============================================================
   State
   ============================================================ */
// next: the already decoded picture for the coming shuffle. locked: skipped by "Randomize all".
const newSlot = () => ({ img: null, collection: [], bag: [], lastPick: -1, folder: null, next: null, locked: false });
const newTransform = () => ({ zoom: 1, px: 0, py: 0, rot: 0, flip: false });

const blankState = () => ({
  orientation: 'h',
  ratio: '1:1',
  freeW: 1,
  freeH: 1,
  slots: [newSlot(), newSlot()],
  dividers: [0.5],
  texts: [],
  nextTextId: 1,
  sel: { type: 'slot', index: 0 },
  lastSlot: 0,
  back: [],          // earlier shuffles, for the Back button (never changed in place)
});

const state = {
  ...blankState(),
  rotateGesture: loadSetting('rotateGesture', true),
  exportFormat: loadSetting('exportFormat', 'auto'), // auto, jpg, png, gif or mp4
};

// Undo history and saved session (see the sections below).
const UNDO_MAX = 60;
const BACK_MAX = 30;
const history = { undo: [], redo: [], cur: null, sig: '', timer: 0 };
const session = { ready: false, primary: true, saving: false, again: false, timer: 0, epoch: 0, written: 0, takeOver: null };
let saveDir = null; // { handle, name }: folder that Quick Save writes to (PC)

const ui = { hoverDivider: -1, dragDivider: -1, tab: 'images', dropSlot: -1 };

function loadSetting(key, fallback) {
  try {
    const v = localStorage.getItem('collage.' + key);
    return v === null ? fallback : JSON.parse(v);
  } catch { return fallback; }
}
function saveSetting(key, value) {
  try { localStorage.setItem('collage.' + key, JSON.stringify(value)); } catch { /* ignore */ }
}

/* ============================================================
   Helpers
   ============================================================ */
const $ = (id) => document.getElementById(id);
const clamp = (v, lo, hi) => Math.min(hi, Math.max(lo, v));
const wrapDeg = (d) => ((d % 360) + 360) % 360;
const nextFrame = () => new Promise((r) => requestAnimationFrame(() => r()));
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

function slotLabels(count = state.slots.length, orient = state.orientation) {
  if (orient === 'h') return count === 3 ? ['Left', 'Middle', 'Right'] : ['Left', 'Right'];
  return count === 3 ? ['Top', 'Middle', 'Bottom'] : ['Top', 'Bottom'];
}

function ratioValue() {
  if (state.ratio === 'free') return clamp(state.freeW / state.freeH, 0.1, 10);
  const r = RATIOS.find((x) => x[0] === state.ratio);
  return r[1] / r[2];
}

function compSize() {
  const r = ratioValue();
  return r >= 1 ? { W: BASE, H: Math.round(BASE / r) } : { W: Math.round(BASE * r), H: BASE };
}

function slotRects(W, H) {
  const edges = [0, ...state.dividers, 1];
  return state.slots.map((_, i) => state.orientation === 'h'
    ? { x: edges[i] * W, y: 0, w: (edges[i + 1] - edges[i]) * W, h: H }
    : { x: 0, y: edges[i] * H, w: W, h: (edges[i + 1] - edges[i]) * H });
}

function evenDividers(n) {
  return n === 3 ? [1 / 3, 2 / 3] : [0.5];
}

function hexToRgba(hex, a) {
  const h = hex.replace('#', '');
  const n = parseInt(h.length === 3 ? h.split('').map((c) => c + c).join('') : h, 16);
  return `rgba(${(n >> 16) & 255},${(n >> 8) & 255},${n & 255},${a})`;
}

// Lenient check: anything that looks like an image the browser may decode is accepted.
// Files that turn out not to decode are skipped later with a clear message.
function isSupportedFile(file) {
  const t = (file.type || '').toLowerCase();
  const name = file.name || '';
  if (ACCEPT_EXT.test(name)) return true;
  if (NON_IMAGE_EXT.test(name)) return false;
  if (t.startsWith('image/')) return true;
  return t === '' || t === 'application/octet-stream'; // unknown: try to decode it
}

function describeType(file) {
  const ext = ((file.name || '').match(/\.([a-z0-9]+)$/i) || [])[1];
  if (ext) return ext.toUpperCase();
  if (file.type) return file.type.replace(/^\w+\//, '').toUpperCase();
  return 'unknown';
}

function summarizeRejected(files) {
  const counts = {};
  files.forEach((f) => { const k = describeType(f); counts[k] = (counts[k] || 0) + 1; });
  return Object.entries(counts).map(([k, n]) => `${k} ×${n}`).join(', ');
}
function isGifFile(file) {
  return (file.type || '').toLowerCase() === 'image/gif' || /\.gif$/i.test(file.name || '');
}

function selectedSlotIndex() {
  return state.sel.type === 'slot' ? state.sel.index : clamp(state.lastSlot, 0, state.slots.length - 1);
}
function selectedText() {
  return state.sel.type === 'text' ? state.texts.find((t) => t.id === state.sel.id) || null : null;
}

/* ============================================================
   Image loading
   ============================================================ */
class UnsupportedError extends Error {}

function downscaleToCanvas(source, w, h) {
  const s = Math.min(1, previewMax() / Math.max(w, h));
  const c = document.createElement('canvas');
  c.width = Math.max(1, Math.round(w * s));
  c.height = Math.max(1, Math.round(h * s));
  const ctx = c.getContext('2d');
  ctx.imageSmoothingQuality = 'high';
  ctx.drawImage(source, 0, 0, c.width, c.height);
  return c;
}

function loadHtmlImage(file) {
  return new Promise((resolve, reject) => {
    const url = URL.createObjectURL(file);
    const img = new Image();
    img.onload = () => { resolve({ img, url }); };
    img.onerror = () => { URL.revokeObjectURL(url); reject(new UnsupportedError('the image could not be decoded')); };
    img.src = url;
  });
}

// Decodes a picture and returns a drawable source plus a function that frees its memory.
// Reads only the picture's size (orientation applied), without a full decode.
function readImageSize(file) {
  return new Promise((resolve, reject) => {
    const url = URL.createObjectURL(file);
    const img = new Image();
    img.onload = () => { const r = [img.naturalWidth, img.naturalHeight]; URL.revokeObjectURL(url); img.src = ''; resolve(r); };
    img.onerror = () => { URL.revokeObjectURL(url); reject(new UnsupportedError('the image could not be decoded')); };
    img.src = url;
  });
}

// maxSide: decode directly at a smaller size (much less memory for big photos).
// The returned w/h are always the picture's full size; source may be smaller.
async function decodeToSource(file, maxSide = 0) {
  const heic = await looksLikeHeic(file);
  if (heic) {
    // Use the browser if it can (Safari), otherwise the bundled HEIC decoder.
    try {
      const bmp = await createImageBitmap(file, { imageOrientation: 'from-image' });
      return { source: bmp, w: bmp.width, h: bmp.height, release: () => bmp.close() };
    } catch { /* not supported natively */ }
    const canvas = await decodeHeicToCanvas(file);
    return { source: canvas, w: canvas.width, h: canvas.height, release: () => { canvas.width = 0; canvas.height = 0; } };
  }
  if (window.createImageBitmap) {
    if (maxSide) {
      try {
        const [w, h] = await readImageSize(file);
        const s = Math.min(1, maxSide / Math.max(w, h));
        if (w && h && s < 1) {
          const bmp = await createImageBitmap(file, {
            imageOrientation: 'from-image',
            resizeWidth: Math.max(1, Math.round(w * s)),
            resizeHeight: Math.max(1, Math.round(h * s)),
            resizeQuality: 'high',
          });
          return { source: bmp, w, h, release: () => bmp.close() };
        }
      } catch (err) {
        console.warn('scaled decode failed, trying full decode', err);
      }
    }
    try {
      const bmp = await createImageBitmap(file, { imageOrientation: 'from-image' });
      return { source: bmp, w: bmp.width, h: bmp.height, release: () => bmp.close() };
    } catch (err) {
      console.warn('createImageBitmap failed, trying <img>', err);
    }
  }
  const { img, url } = await loadHtmlImage(file);
  return {
    source: img, w: img.naturalWidth, h: img.naturalHeight,
    release: () => { URL.revokeObjectURL(url); img.src = ''; },
  };
}

/* An image in the collage is { name, type, natW, natH, isGif, gifBuffer, tf, preview, src }.
   preview (a canvas) is only kept for the images in use and the most recent ones; the others
   (undo steps, earlier shuffles) are decoded again from src when they are needed.
   src: { id } = stored in the app, { blob } = in memory, { handle, path } = in a linked folder. */
const loadedImgs = new Set(); // least recently used first
let holdPreviews = 0;         // > 0 while an export is reading the previews

function touchImg(img) { loadedImgs.delete(img); loadedImgs.add(img); }

function unloadImg(img) {
  loadedImgs.delete(img);
  if (img.preview) { img.preview.width = 0; img.preview.height = 0; }
  img.preview = null;
  img.gifBuffer = null;
  img.clip = null;
  img.live = null;
}

function trimLoaded() {
  if (holdPreviews) return;
  const inUse = new Set();
  state.slots.forEach((sl) => { if (sl.img) inUse.add(sl.img); if (sl.next && sl.next.img) inUse.add(sl.next.img); });
  const idle = [...loadedImgs].filter((i) => !inUse.has(i));
  const keep = isDesktop() ? 10 : 3;
  idle.slice(0, Math.max(0, idle.length - keep)).forEach(unloadImg);
}

function setSlotImg(slot, img) {
  slot.img = img;
  trimLoaded();
}

/** Opens the original file behind an image. */
async function openSource({ src, name, type }) {
  if (src.id) {
    const item = await store.getItem(src.id);
    if (!item || (!item.blob && !item.data)) throw new Error('missing');
    const t = item.type || type || 'image/jpeg';
    // HEIC photos are stored as JPEG: don't let the old name send them to the HEIC decoder
    const n = t === 'image/heic' ? name : (name || 'image').replace(/\.hei[cf]$/i, '.jpg');
    return new File([item.data || item.blob], n || 'image', { type: t });
  }
  if (src.blob) return src.blob;
  return folders.fileFromPath(src.handle, src.path);
}

/** Decodes a picture file into an image for the collage. */
async function loadImageFile(file, src = { blob: file }) {
  const img = await decodeImageFile(file);
  img.src = src;
  img.type = file.type;
  touchImg(img);
  return img;
}

/** Makes sure an image taken back from the history (or from the last session) can be drawn. */
function ensureLoaded(img) {
  if (img.preview) { touchImg(img); return Promise.resolve(); }
  if (!img.loading) {
    img.loading = (async () => {
      const d = await decodeImageFile(await openSource(img));
      img.preview = d.preview;
      img.gifBuffer = d.gifBuffer;
      img.natW = d.natW;
      img.natH = d.natH;
      touchImg(img);
    })().finally(() => { img.loading = null; });
  }
  return img.loading;
}

/** Decodes the images in the slots that are not in memory, one at a time. */
async function loadSlotImages() {
  for (const slot of [...state.slots]) {
    const img = slot.img;
    if (!img || img.preview) continue;
    try {
      await ensureLoaded(img);
    } catch (err) {
      console.warn('could not reopen', img.name, err);
      if (slot.img === img) {
        slot.img = null;
        syncUI();
        toast(`Could not reopen ${img.name || 'an image'}.`, true);
      }
    }
    requestRender();
  }
  trimLoaded();
}

async function decodeImageFile(file) {
  if (!isSupportedFile(file)) throw new UnsupportedError('not an image type the app knows');
  if (isGifFile(file)) {
    const buffer = await file.arrayBuffer();
    try {
      const first = await decodeGifFirstFrame(buffer);
      return {
        name: file.name, isGif: true, gifBuffer: buffer, gifFrames: first.frames,
        natW: first.width, natH: first.height,
        preview: downscaleToCanvas(first.canvas, first.width, first.height),
        tf: newTransform(),
      };
    } catch (err) {
      // GIF decoder unavailable or file odd: fall back to the browser's decoder (first frame).
      console.warn('GIF decode fallback', err);
      const { img, url } = await loadHtmlImage(file);
      const out = {
        name: file.name, isGif: true, gifBuffer: buffer, gifFrames: 0,
        natW: img.naturalWidth, natH: img.naturalHeight,
        preview: downscaleToCanvas(img, img.naturalWidth, img.naturalHeight),
        tf: newTransform(),
      };
      URL.revokeObjectURL(url);
      return out;
    }
  }
  const dec = await decodeToSource(file, previewMax());
  try {
    if (!dec.w || !dec.h) throw new UnsupportedError('the image is empty');
    return {
      name: file.name, isGif: false, gifBuffer: null,
      natW: dec.w, natH: dec.h,
      preview: downscaleToCanvas(dec.source, dec.w, dec.h),
      tf: newTransform(),
    };
  } finally {
    dec.release();
  }
}

function withTimeout(promise, ms, message) {
  let timer;
  return Promise.race([
    promise,
    new Promise((_, reject) => { timer = setTimeout(() => reject(new Error(message)), ms); }),
  ]).finally(() => clearTimeout(timer));
}

const HEIF_AVIF_BRANDS = ['heic', 'heix', 'hevc', 'hevx', 'heim', 'heis', 'hevm', 'hevs', 'mif1', 'msf1', 'avif', 'avis'];

// Recognises a picture from its first bytes (no decoding, so it costs no memory).
function sniffImageType(head) {
  const s = (a, b) => String.fromCharCode(...head.slice(a, b));
  if (head[0] === 0xff && head[1] === 0xd8) return 'image/jpeg';
  if (head[0] === 0x89 && s(1, 4) === 'PNG') return 'image/png';
  if (s(0, 4) === 'GIF8') return 'image/gif';
  if (s(0, 4) === 'RIFF' && s(8, 12) === 'WEBP') return 'image/webp';
  if (s(4, 8) === 'ftyp' && HEIF_AVIF_BRANDS.includes(s(8, 12))) return s(8, 12).startsWith('av') ? 'image/avif' : 'image/heic';
  if (s(0, 2) === 'BM') return 'image/bmp';
  return '';
}

function readWithFileReader(file) {
  return new Promise((resolve, reject) => {
    const r = new FileReader();
    r.onload = () => resolve(r.result);
    r.onerror = () => reject(r.error || new Error('FileReader failed'));
    r.readAsArrayBuffer(file);
  });
}

async function readInChunks(file) {
  const out = new Uint8Array(file.size);
  const CHUNK = 1024 * 1024;
  for (let o = 0; o < file.size; o += CHUNK) {
    const part = await file.slice(o, Math.min(file.size, o + CHUNK)).arrayBuffer();
    out.set(new Uint8Array(part), o);
  }
  return out.buffer;
}

const readStats = { rescued: 0 };

/**
 * Reads a picked file's bytes. Android sometimes refuses single reads ("NotReadableError"),
 * so a failed read is tried again with other reading methods before giving up.
 */
async function readFileBytes(file, rounds = 3, pause = 150) {
  const methods = [() => file.arrayBuffer(), () => readWithFileReader(file), () => readInChunks(file)];
  let lastErr;
  for (let round = 0; round < rounds; round++) {
    for (let m = 0; m < methods.length; m++) {
      try {
        const data = await withTimeout(methods[m](), 30000, 'timed out while reading the file');
        if (round > 0 || m > 0) readStats.rescued++;
        return data;
      } catch (err) {
        lastErr = err;
      }
    }
    if (round < rounds - 1) await sleep(pause * (round + 1));
  }
  throw lastErr;
}

/** Prepares a picked file for storage in a collection (downscaled JPEG, or the original GIF). */
async function prepareForCollection(file, maxSide = COLLECTION_MAX) {
  if (isGifFile(file)) {
    return { data: await file.arrayBuffer(), type: 'image/gif' };
  }
  const dec = await decodeToSource(file, maxSide);
  try {
    if (!dec.w || !dec.h) throw new UnsupportedError('the image is empty');
    const s = Math.min(1, maxSide / Math.max(dec.w, dec.h));
    const c = document.createElement('canvas');
    c.width = Math.max(1, Math.round(dec.w * s));
    c.height = Math.max(1, Math.round(dec.h * s));
    const ctx = c.getContext('2d');
    if (!ctx) throw new Error('no canvas');
    ctx.fillStyle = '#000';
    ctx.fillRect(0, 0, c.width, c.height);
    ctx.imageSmoothingQuality = 'high';
    ctx.drawImage(dec.source, 0, 0, c.width, c.height);
    let blob = await canvasToBlob(c, 'image/jpeg', 0.9);
    c.width = c.height = 0;
    // Keep raw bytes rather than a Blob: on Android, many Blobs in a row can
    // exhaust Chrome's blob memory before they are cleaned up.
    const data = await blob.arrayBuffer();
    blob = null;
    return { data, type: 'image/jpeg' };
  } finally {
    dec.release();
  }
}

function errorReason(err) {
  if (!err) return 'unknown error';
  const name = err.name && err.name !== 'Error' ? err.name : '';
  const msg = err.message || String(err);
  return (name ? name + ': ' : '') + msg;
}

/* ============================================================
   Drawing
   ============================================================ */
const measureCtx = document.createElement('canvas').getContext('2d');

function fontFor(size) { return `700 ${size}px ${FONT_STACK}`; }

function textLayout(t, W, H) {
  measureCtx.font = fontFor(t.size);
  const lines = (t.text && t.text.length ? t.text : ' ').split('\n');
  const lh = t.size * 1.2;
  const tw = Math.max(1, ...lines.map((l) => measureCtx.measureText(l).width));
  const th = lh * lines.length;
  const pad = t.size * 0.3;
  const cx = t.fullWidth ? W / 2 : t.x * W;
  const cy = t.y * H;
  const box = t.fullWidth
    ? { x: 0, y: cy - th / 2 - pad, w: W, h: th + pad * 2 }
    : { x: cx - tw / 2 - pad, y: cy - th / 2 - pad, w: tw + pad * 2, h: th + pad * 2 };
  return { lines, lh, cx, cy, th, box };
}

function drawText(ctx, t, W, H) {
  const L = textLayout(t, W, H);
  if (t.bg && t.bgOpacity > 0) {
    ctx.fillStyle = hexToRgba(t.bgColor, t.bgOpacity / 100);
    ctx.fillRect(L.box.x, L.box.y, L.box.w, L.box.h);
  }
  ctx.font = fontFor(t.size);
  ctx.textAlign = 'center';
  ctx.textBaseline = 'middle';
  ctx.fillStyle = t.color;
  if (!t.bg || t.bgOpacity < 30) {
    ctx.shadowColor = 'rgba(0,0,0,0.55)';
    ctx.shadowBlur = t.size * 0.12;
  }
  L.lines.forEach((line, i) => {
    ctx.fillText(line, L.cx, L.cy - L.th / 2 + L.lh * (i + 0.5));
  });
  ctx.shadowColor = 'transparent';
  ctx.shadowBlur = 0;
}

function drawSlotImage(ctx, img, src, r) {
  const fit = Math.max(r.w / img.natW, r.h / img.natH);
  const s = fit * img.tf.zoom;
  ctx.translate(r.x + r.w / 2 + img.tf.px * r.w, r.y + r.h / 2 + img.tf.py * r.h);
  ctx.rotate(img.tf.rot * Math.PI / 180);
  ctx.scale(img.tf.flip ? -s : s, s);
  ctx.imageSmoothingQuality = 'high';
  ctx.drawImage(src, -img.natW / 2, -img.natH / 2, img.natW, img.natH);
}

function drawPlaceholder(ctx, r, unit, loading = false) {
  const cx = r.x + r.w / 2, cy = r.y + r.h / 2;
  const m = Math.min(r.w, r.h);
  const rad = clamp(m * 0.12, 18 * unit, 60 * unit);
  ctx.strokeStyle = 'rgba(255,255,255,0.35)';
  ctx.lineWidth = 2 * unit;
  ctx.beginPath();
  ctx.arc(cx, cy - rad * 0.4, rad, 0, Math.PI * 2);
  if (!loading) {
    ctx.moveTo(cx - rad * 0.45, cy - rad * 0.4);
    ctx.lineTo(cx + rad * 0.45, cy - rad * 0.4);
    ctx.moveTo(cx, cy - rad * 0.85);
    ctx.lineTo(cx, cy + rad * 0.05);
  }
  ctx.stroke();
  ctx.fillStyle = 'rgba(255,255,255,0.5)';
  ctx.font = `600 ${13 * unit}px ${FONT_STACK}`;
  ctx.textAlign = 'center';
  ctx.textBaseline = 'top';
  const label = loading ? 'Loading…' : (isDesktop() ? 'Click or drop an image' : 'Tap to add image');
  ctx.fillText(label, cx, cy + rad * 0.85);
}

function clipToSlot(ctx, r, draw) {
  ctx.save();
  ctx.beginPath();
  ctx.rect(r.x, r.y, r.w, r.h);
  ctx.clip();
  draw();
  ctx.restore();
}

/**
 * Draws the whole collage in logical coordinates (W x H).
 * opts.preview: draw editor chrome (borders, dividers, selection).
 * opts.unit: logical units per screen px (for chrome line widths).
 */
function drawComposition(ctx, W, H, opts = {}) {
  ctx.fillStyle = '#000';
  ctx.fillRect(0, 0, W, H);
  const rects = slotRects(W, H);
  const unit = opts.unit || 1;

  state.slots.forEach((slot, i) => {
    const r = rects[i];
    ctx.save();
    ctx.beginPath();
    ctx.rect(r.x, r.y, r.w, r.h);
    ctx.clip();
    if (opts.preview) {
      ctx.fillStyle = '#0b0b0d';
      ctx.fillRect(r.x, r.y, r.w, r.h);
    }
    if (slot.img && slot.img.preview) {
      drawSlotImage(ctx, slot.img, slot.img.live || slot.img.preview, r);
    } else if (opts.preview) {
      drawPlaceholder(ctx, r, unit, !!slot.img);
    }
    ctx.restore();
  });

  for (const t of state.texts) if (t.visible) drawText(ctx, t, W, H);

  if (!opts.preview) return;

  // slot borders
  ctx.lineWidth = unit;
  ctx.strokeStyle = 'rgba(255,255,255,0.14)';
  rects.forEach((r) => ctx.strokeRect(r.x + unit / 2, r.y + unit / 2, r.w - unit, r.h - unit));

  // dividers
  const edges = state.dividers;
  edges.forEach((e, i) => {
    let color = 'rgba(255,255,255,0.45)', width = 2 * unit;
    if (ui.dragDivider === i) { color = getAccent(); width = 4 * unit; }
    else if (ui.hoverDivider === i) { color = 'rgba(255,255,255,0.9)'; width = 4 * unit; }
    ctx.fillStyle = color;
    if (state.orientation === 'h') {
      ctx.fillRect(e * W - width / 2, 0, width, H);
      drawDividerKnob(ctx, e * W, H / 2, unit, color, true);
    } else {
      ctx.fillRect(0, e * H - width / 2, W, width);
      drawDividerKnob(ctx, W / 2, e * H, unit, color, false);
    }
  });

  // drop target (drag and drop from the file manager)
  if (ui.dropSlot >= 0 && rects[ui.dropSlot]) {
    const r = rects[ui.dropSlot];
    ctx.fillStyle = 'rgba(63,162,255,0.22)';
    ctx.fillRect(r.x, r.y, r.w, r.h);
    ctx.lineWidth = 4 * unit;
    ctx.strokeStyle = getAccent();
    ctx.strokeRect(r.x + 2 * unit, r.y + 2 * unit, r.w - 4 * unit, r.h - 4 * unit);
  }

  // active slot
  if (state.sel.type === 'slot' && rects[state.sel.index]) {
    const r = rects[state.sel.index];
    ctx.lineWidth = 2 * unit;
    ctx.strokeStyle = getAccent();
    ctx.strokeRect(r.x + unit, r.y + unit, r.w - 2 * unit, r.h - 2 * unit);
  }

  // active text
  const st = selectedText();
  if (st) {
    const b = textLayout(st, W, H).box;
    ctx.lineWidth = 2 * unit;
    ctx.strokeStyle = getAccent();
    ctx.setLineDash([6 * unit, 4 * unit]);
    ctx.strokeRect(b.x + unit, b.y, b.w - 2 * unit, b.h);
    ctx.setLineDash([]);
    if (!st.visible) {
      ctx.fillStyle = 'rgba(255,255,255,0.08)';
      ctx.fillRect(b.x, b.y, b.w, b.h);
    }
  }
}

function drawDividerKnob(ctx, x, y, unit, color, vertical) {
  const long = 28 * unit, short = 8 * unit;
  const w = vertical ? short : long, h = vertical ? long : short;
  ctx.fillStyle = color;
  ctx.beginPath();
  if (ctx.roundRect) ctx.roundRect(x - w / 2, y - h / 2, w, h, short / 2);
  else ctx.rect(x - w / 2, y - h / 2, w, h);
  ctx.fill();
}

let accentCache = null;
function getAccent() {
  if (!accentCache) accentCache = getComputedStyle(document.documentElement).getPropertyValue('--accent').trim() || '#3fa2ff';
  return accentCache;
}

/* ============================================================
   Preview canvas
   ============================================================ */
const stage = $('stage');
const stageCtx = stage.getContext('2d');
const pv = { scale: 1, W: BASE, H: BASE };
let renderQueued = false;

function layoutStage() {
  const area = $('canvasArea').getBoundingClientRect();
  const { W, H } = compSize();
  const pad = 12;
  const aw = Math.max(40, area.width - pad * 2);
  const ah = Math.max(40, area.height - pad * 2);
  const s = Math.min(aw / W, ah / H);
  const cssW = Math.max(1, Math.floor(W * s));
  const cssH = Math.max(1, Math.floor(H * s));
  const dpr = Math.min(window.devicePixelRatio || 1, 3);
  stage.style.width = cssW + 'px';
  stage.style.height = cssH + 'px';
  const bw = Math.round(cssW * dpr), bh = Math.round(cssH * dpr);
  if (stage.width !== bw) stage.width = bw;
  if (stage.height !== bh) stage.height = bh;
  pv.scale = cssW / W;
  pv.W = W;
  pv.H = H;
  renderNow(); // render in the same frame as the resize, so no blank frame is shown
}

function renderNow() {
  renderQueued = false;
  stageCtx.setTransform(stage.width / pv.W, 0, 0, stage.height / pv.H, 0, 0);
  drawComposition(stageCtx, pv.W, pv.H, { preview: true, unit: 1 / pv.scale });
}

function requestRender() {
  scheduleCommit();
  startPlayback();
  if (renderQueued) return;
  renderQueued = true;
  requestAnimationFrame(renderNow);
}

/* ---------- moving GIFs in the editor ----------
   img.clip plays the GIF, img.live is the canvas with its present frame. All GIFs follow one
   clock that starts at 0 together, just like in the exported file. */
const playback = { on: loadSetting('playGifs', true), timer: 0, clock: 0, last: 0, key: '', libs: null, holdUntil: 0 };

/** The GIFs in the collage that can move, with their clips created. */
function movingImages() {
  const imgs = [...new Set(state.slots.map((sl) => sl.img))].filter((img) => isMoving(img) && img.preview && img.gifBuffer && img.clip !== false);
  if (!imgs.length) return imgs;
  if (!playback.libs) {
    loadGifLibs().then((libs) => { playback.libs = libs; startPlayback(); }).catch(() => {});
    return [];
  }
  return imgs.filter((img) => {
    if (img.clip) return true;
    try {
      const clip = new GifClip(playback.libs, img.gifBuffer);
      img.clip = clip.player.count > 1 && clip.player.width === img.natW && clip.player.height === img.natH ? clip : false;
    } catch (err) {
      console.warn('this GIF is shown as a still picture', img.name, err);
      img.clip = false;
    }
    return !!img.clip;
  });
}

function startPlayback() {
  if (!playback.timer && playback.on && hasGif() && document.visibilityState === 'visible') {
    playback.last = performance.now();
    playback.timer = setTimeout(playTick, 0);
  }
}

function playTick() {
  playback.timer = 0;
  if (!playback.on || document.visibilityState !== 'visible') return;
  const imgs = movingImages();
  if (!imgs.length) return; // started again by the next change in the collage
  const now = performance.now();
  // A slow device plays slower instead of falling further and further behind.
  const passed = Math.min(200, now - playback.last);
  playback.last = now;
  // Stand still while the user moves something, a dialog is open or an export is running.
  if (gesture || now < playback.holdUntil || holdPreviews || exporting || !$('modal').hidden || !$('progress').hidden) {
    playback.timer = setTimeout(playTick, 120);
    return;
  }
  const key = imgs.map((img) => objectId(img.clip)).join();
  playback.clock = key === playback.key ? playback.clock + passed : 0;
  playback.key = key;
  let changed = false;
  for (const img of imgs) {
    const before = img.live ? img.clip.player.index : -1;
    img.live = img.clip.at(playback.clock);
    if (img.clip.player.index !== before) changed = true;
  }
  if (changed) renderNow();
  const wait = Math.min(...imgs.map((img) => img.clip.untilChange(playback.clock)));
  playback.timer = setTimeout(playTick, Math.max(4, wait - (performance.now() - now)));
}

function togglePlayback() {
  if (!hasGif()) return;
  playback.on = !playback.on;
  saveSetting('playGifs', playback.on);
  clearTimeout(playback.timer);
  playback.timer = 0;
  startPlayback();
  syncUI();
}
document.addEventListener('visibilitychange', () => startPlayback());

new ResizeObserver(() => layoutStage()).observe($('canvasArea'));
window.addEventListener('orientationchange', () => setTimeout(layoutStage, 200));

/* ============================================================
   Hit testing
   ============================================================ */
function toLogical(e) {
  const r = stage.getBoundingClientRect();
  return {
    x: (e.clientX - r.left) * pv.W / r.width,
    y: (e.clientY - r.top) * pv.H / r.height,
  };
}

function hitText(p) {
  const pad = 8 / pv.scale;
  for (let i = state.texts.length - 1; i >= 0; i--) {
    const t = state.texts[i];
    if (!t.visible) continue;
    const b = textLayout(t, pv.W, pv.H).box;
    if (p.x >= b.x - pad && p.x <= b.x + b.w + pad && p.y >= b.y - pad && p.y <= b.y + b.h + pad) return t;
  }
  return null;
}

function hitDivider(p) {
  const tol = DIVIDER_HIT_PX / pv.scale;
  let best = -1, bestD = Infinity;
  state.dividers.forEach((e, i) => {
    const d = state.orientation === 'h' ? Math.abs(p.x - e * pv.W) : Math.abs(p.y - e * pv.H);
    if (d <= tol && d < bestD) { best = i; bestD = d; }
  });
  return best;
}

function hitSlot(p) {
  const rects = slotRects(pv.W, pv.H);
  for (let i = 0; i < rects.length; i++) {
    const r = rects[i];
    if (p.x >= r.x && p.x <= r.x + r.w && p.y >= r.y && p.y <= r.y + r.h) return i;
  }
  return -1;
}

/* ============================================================
   Selection
   ============================================================ */
function selectSlot(i) {
  state.sel = { type: 'slot', index: i };
  state.lastSlot = i;
  if (ui.tab === 'text') setTab('images');
  syncUI();
  requestRender();
}

function selectText(id) {
  state.sel = { type: 'text', id };
  if (ui.tab === 'images') setTab('text');
  syncUI();
  requestRender();
}

/* ============================================================
   Transform operations
   ============================================================ */
function zoomRotateAround(index, m0, m1, k, dRad) {
  const slot = state.slots[index];
  if (!slot || !slot.img) return;
  const tf = slot.img.tf;
  const r = slotRects(pv.W, pv.H)[index];
  const newZoom = clamp(tf.zoom * k, ZOOM_MIN, ZOOM_MAX);
  k = newZoom / tf.zoom;
  const C = { x: r.x + r.w / 2, y: r.y + r.h / 2 };
  const P = { x: tf.px * r.w, y: tf.py * r.h };
  const M0 = { x: m0.x - C.x, y: m0.y - C.y };
  const M1 = { x: m1.x - C.x, y: m1.y - C.y };
  const vx = P.x - M0.x, vy = P.y - M0.y;
  const cos = Math.cos(dRad), sin = Math.sin(dRad);
  tf.px = (M1.x + k * (vx * cos - vy * sin)) / r.w;
  tf.py = (M1.y + k * (vx * sin + vy * cos)) / r.h;
  tf.zoom = newZoom;
  tf.rot = wrapDeg(tf.rot + dRad * 180 / Math.PI);
}

function resetSlot(index) {
  const slot = state.slots[index];
  if (!slot || !slot.img) return;
  slot.img.tf = newTransform();
  syncUI();
  requestRender();
}

function slotCenter(index) {
  const r = slotRects(pv.W, pv.H)[index];
  return { x: r.x + r.w / 2, y: r.y + r.h / 2 };
}

function zoomSlotBy(index, k) {
  const slot = state.slots[index];
  if (!slot || !slot.img) return;
  const c = slotCenter(index);
  zoomRotateAround(index, c, c, k, 0);
  requestRender();
}

function rotateSlotBy(index, deg) {
  const slot = state.slots[index];
  if (!slot || !slot.img) return;
  const c = slotCenter(index);
  zoomRotateAround(index, c, c, 1, deg * Math.PI / 180);
  syncRotation();
  requestRender();
}

function flipSlot(index) {
  const s = state.slots[index];
  if (!s || !s.img) return;
  s.img.tf.flip = !s.img.tf.flip;
  syncUI();
  requestRender();
}

function removeSlotImage(index) {
  const slot = state.slots[index];
  if (!slot || !slot.img) return;
  setSlotImg(slot, null);
  syncUI();
  requestRender();
}

/** Arrow keys: move the selected image (fraction of the slot) or text (fraction of the collage). */
function nudgeSelected(dx, dy) {
  const t = selectedText();
  if (t) {
    if (!t.fullWidth) t.x = clamp(t.x + dx * 0.01, 0, 1);
    t.y = clamp(t.y + dy * 0.01, 0, 1);
    requestRender();
    return;
  }
  const slot = state.slots[selectedSlotIndex()];
  if (!slot || !slot.img) return;
  slot.img.tf.px += dx * 0.01;
  slot.img.tf.py += dy * 0.01;
  requestRender();
}

/** + / - keys and similar: zoom the selected image, or resize the selected text. */
function resizeSelected(k) {
  const t = selectedText();
  if (t) {
    t.size = Math.round(clamp(t.size * k, 8, 400));
    syncTextControls();
    requestRender();
    return;
  }
  zoomSlotBy(selectedSlotIndex(), k);
}

function duplicateText(id) {
  const t = state.texts.find((x) => x.id === id);
  if (!t) return;
  const copy = { ...t, id: state.nextTextId++, x: clamp(t.x + 0.04, 0, 1), y: clamp(t.y + 0.04, 0, 1) };
  state.texts.push(copy);
  selectText(copy.id);
}

function moveDivider(i, p) {
  const f = state.orientation === 'h' ? p.x / pv.W : p.y / pv.H;
  const lo = (i === 0 ? 0 : state.dividers[i - 1]) + MIN_SLOT;
  const hi = (i === state.dividers.length - 1 ? 1 : state.dividers[i + 1]) - MIN_SLOT;
  state.dividers[i] = clamp(f, lo, hi);
}

/* ============================================================
   Pointer gestures on the canvas
   ============================================================ */
const pointers = new Map();
let gesture = null;
let tapInfo = null;
let lastTap = { time: 0, key: '' };

function twoPointerSnapshot() {
  const [a, b] = [...pointers.values()];
  return {
    mid: { x: (a.x + b.x) / 2, y: (a.y + b.y) / 2 },
    dist: Math.max(1e-3, Math.hypot(b.x - a.x, b.y - a.y)),
    ang: Math.atan2(b.y - a.y, b.x - a.x),
  };
}

stage.addEventListener('pointerdown', (e) => {
  if (e.pointerType === 'mouse' && e.button !== 0) return;
  e.preventDefault();
  if (document.activeElement && document.activeElement !== document.body) document.activeElement.blur();
  try { stage.setPointerCapture(e.pointerId); } catch { /* ignore */ }
  const p = toLogical(e);
  pointers.set(e.pointerId, p);

  if (pointers.size === 1) {
    tapInfo = { sx: e.clientX, sy: e.clientY, t: performance.now(), moved: false, target: null };
    const t = hitText(p);
    if (t) {
      selectText(t.id);
      gesture = { kind: 'text', id: t.id };
      tapInfo.target = { type: 'text', id: t.id };
      return;
    }
    const d = hitDivider(p);
    if (d >= 0) {
      gesture = { kind: 'divider', index: d };
      ui.dragDivider = d;
      requestRender();
      return;
    }
    const si = hitSlot(p);
    if (si >= 0) {
      const wasSelected = state.sel.type === 'slot' && state.sel.index === si;
      selectSlot(si);
      gesture = { kind: 'pan', index: si };
      tapInfo.target = { type: 'slot', index: si, wasSelected };
    }
  } else if (pointers.size === 2) {
    tapInfo = null;
    if (!gesture || gesture.kind === 'divider') return;
    const snap = twoPointerSnapshot();
    if (gesture.kind === 'text' || gesture.kind === 'textpinch') {
      const t = state.texts.find((x) => x.id === gesture.id);
      if (t) gesture = { kind: 'textpinch', id: t.id, startSize: t.size, startDist: snap.dist };
      return;
    }
    const idx = gesture.index ?? selectedSlotIndex();
    gesture = { kind: 'pinch', index: idx, ...snap };
  }
});

stage.addEventListener('pointermove', (e) => {
  const p = toLogical(e);
  if (!pointers.has(e.pointerId)) {
    if (e.pointerType === 'mouse') {
      const d = hitDivider(p);
      if (d !== ui.hoverDivider) {
        ui.hoverDivider = d;
        requestRender();
      }
      const si = hitSlot(p);
      stage.style.cursor = d >= 0 ? (state.orientation === 'h' ? 'col-resize' : 'row-resize')
        : (hitText(p) ? 'move' : (si >= 0 && state.slots[si].img ? 'grab' : (si >= 0 ? 'pointer' : 'default')));
    }
    return;
  }
  if (e.pointerType === 'mouse' && gesture && (gesture.kind === 'pan' || gesture.kind === 'text')) stage.style.cursor = 'grabbing';
  const prev = pointers.get(e.pointerId);
  pointers.set(e.pointerId, p);
  if (tapInfo && Math.hypot(e.clientX - tapInfo.sx, e.clientY - tapInfo.sy) > TAP_MOVE_PX) tapInfo.moved = true;
  if (!gesture) return;

  switch (gesture.kind) {
    case 'divider':
      moveDivider(gesture.index, p);
      break;
    case 'pan': {
      if (pointers.size !== 1) break;
      const slot = state.slots[gesture.index];
      if (!slot || !slot.img) break;
      const r = slotRects(pv.W, pv.H)[gesture.index];
      slot.img.tf.px += (p.x - prev.x) / r.w;
      slot.img.tf.py += (p.y - prev.y) / r.h;
      break;
    }
    case 'text': {
      if (pointers.size !== 1) break;
      const t = state.texts.find((x) => x.id === gesture.id);
      if (!t) break;
      if (!t.fullWidth) t.x = clamp(t.x + (p.x - prev.x) / pv.W, 0, 1);
      t.y = clamp(t.y + (p.y - prev.y) / pv.H, 0, 1);
      break;
    }
    case 'textpinch': {
      if (pointers.size !== 2) break;
      const t = state.texts.find((x) => x.id === gesture.id);
      if (!t) break;
      const snap = twoPointerSnapshot();
      t.size = Math.round(clamp(gesture.startSize * snap.dist / gesture.startDist, 8, 400));
      syncTextControls();
      break;
    }
    case 'pinch': {
      if (pointers.size !== 2) break;
      const snap = twoPointerSnapshot();
      let dA = snap.ang - gesture.ang;
      if (dA > Math.PI) dA -= Math.PI * 2;
      if (dA < -Math.PI) dA += Math.PI * 2;
      if (!state.rotateGesture) dA = 0;
      zoomRotateAround(gesture.index, gesture.mid, snap.mid, snap.dist / gesture.dist, dA);
      Object.assign(gesture, snap);
      syncRotation();
      break;
    }
  }
  requestRender();
});

function endPointer(e) {
  if (!pointers.has(e.pointerId)) return;
  pointers.delete(e.pointerId);
  if (pointers.size === 0) {
    if (e.type === 'pointerup' && tapInfo && !tapInfo.moved && performance.now() - tapInfo.t < 600) {
      handleTap(tapInfo.target);
    }
    if (gesture && gesture.kind === 'divider') ui.dragDivider = -1;
    gesture = null;
    tapInfo = null;
    syncUI();
    requestRender();
  } else if (pointers.size === 1 && gesture) {
    if (gesture.kind === 'pinch') gesture = { kind: 'pan', index: gesture.index };
    else if (gesture.kind === 'textpinch') gesture = { kind: 'text', id: gesture.id };
  }
}
stage.addEventListener('pointerup', endPointer);
stage.addEventListener('pointercancel', endPointer);
stage.addEventListener('pointerleave', (e) => {
  if (e.pointerType === 'mouse' && ui.hoverDivider !== -1 && !pointers.has(e.pointerId)) {
    ui.hoverDivider = -1;
    requestRender();
  }
});

function handleTap(target) {
  if (!target) return;
  const now = performance.now();
  const key = target.type === 'text' ? 'text:' + target.id : 'slot:' + target.index;
  const isDouble = lastTap.key === key && now - lastTap.time < DOUBLE_TAP_MS;
  lastTap = { time: isDouble ? 0 : now, key };

  if (target.type === 'text') {
    if (isDouble) editText(target.id);
    return;
  }
  if (!state.slots[target.index].img) openChangePicker(target.index);
}

// Mouse wheel zoom (optional for devices with a mouse)
stage.addEventListener('wheel', (e) => {
  e.preventDefault();
  playback.holdUntil = performance.now() + 300;
  const p = toLogical(e);
  let dy = e.deltaY;
  if (e.deltaMode === 1) dy *= 33; // lines -> pixels
  let dx = e.deltaX;
  if (e.deltaMode === 1) dx *= 33;
  const amount = Math.abs(dy) >= Math.abs(dx) ? dy : dx;
  const t = hitText(p);
  if (t) {
    if (!(state.sel.type === 'text' && state.sel.id === t.id)) selectText(t.id);
    t.size = Math.round(clamp(t.size * Math.exp(-amount * 0.0015), 8, 400));
    syncTextControls();
    requestRender();
    return;
  }
  const si = hitSlot(p);
  if (si < 0) return;
  if (!(state.sel.type === 'slot' && state.sel.index === si)) selectSlot(si);
  if (e.shiftKey) {
    rotateSlotBy(si, -amount * 0.1);   // Shift + wheel: rotate
  } else {
    zoomRotateAround(si, p, p, Math.exp(-amount * 0.0015), 0);
  }
  requestRender();
}, { passive: false });

// Stop iOS page pinch-zoom
document.addEventListener('gesturestart', (e) => e.preventDefault());
document.addEventListener('dblclick', (e) => e.preventDefault(), { passive: false });

/* ============================================================
   Adding / changing images
   ============================================================ */
let changeTarget = 0;

function openChangePicker(index) {
  changeTarget = index;
  const input = $('fileChange');
  input.value = '';
  input.click();
}

$('fileChange').addEventListener('change', async (e) => {
  const file = e.target.files && e.target.files[0];
  if (!file) return;
  await setSlotImageFromFile(changeTarget, file);
});

async function setSlotImageFromFile(index, file) {
  const slot = state.slots[index];
  if (!slot) return false;
  try {
    // Read the file once, as robustly as possible, and keep the bytes: phones may refuse
    // to read the same picked file again later.
    let copy = file;
    if (file.size) {
      const data = await readFileBytes(file);
      copy = new File([data], file.name || 'image', { type: sniffImageType(new Uint8Array(data, 0, Math.min(16, data.byteLength))) || file.type });
    }
    const img = await loadImageFile(copy);
    if (!state.slots.includes(slot)) { unloadImg(img); return false; } // layout changed meanwhile
    commitNow();
    index = state.slots.indexOf(slot);
    setSlotImg(slot, img);
    state.sel = { type: 'slot', index };
    state.lastSlot = index;
    syncUI();
    requestRender();
    commitNow();
    return true;
  } catch (err) {
    console.warn(err);
    toast(err && err.name === 'NotReadableError' ? 'The image could not be read. Try selecting it again.' : MSG.unsupported, true);
    return false;
  }
}

$('btnAddImages').addEventListener('click', () => {
  const input = $('fileAdd');
  input.value = '';
  input.click();
});

$('fileAdd').addEventListener('change', (e) => addImages([...(e.target.files || [])]));

async function addImages(files) {
  if (!files.length) return;
  const supported = files.filter(isSupportedFile);
  if (supported.length < files.length) {
    toast(`${MSG.unsupported} Skipped: ${summarizeRejected(files.filter((f) => !isSupportedFile(f)))}`, true);
  }
  files = supported;
  if (!files.length) return;

  const filledCount = state.slots.filter((s) => s.img).length;
  if (state.slots.length === 2 && filledCount + files.length > 2) setSlotCount(3, { silent: true });

  const empty = state.slots.map((s, i) => (s.img ? -1 : i)).filter((i) => i >= 0);
  if (files.length > empty.length) {
    toast(MSG.tooMany, true);
    files = files.slice(0, empty.length);
  }
  let first = -1;
  for (let k = 0; k < files.length; k++) {
    const ok = await setSlotImageFromFile(empty[k], files[k]);
    if (ok && first < 0) first = empty[k];
  }
  if (first >= 0) selectSlot(first);
}

/** Files dropped from the file manager: onto a slot (replaces it), or anywhere else (fills empty slots). */
async function dropImages(si, files) {
  if (!files.length) { toast(MSG.unsupported, true); return; }
  if (si < 0 || !state.slots[si]) { await addImages(files); return; }
  const first = files.filter(isSupportedFile);
  if (!first.length) { toast(`${MSG.unsupported} Skipped: ${summarizeRejected(files)}`, true); return; }
  await setSlotImageFromFile(si, first[0]);
  const rest = files.filter((f) => f !== first[0]);
  if (rest.length) await addImages(rest);
  if (state.slots[si]) selectSlot(si);
}

/** Pasted pictures go to the selected slot if it is empty, else to an empty slot, else they replace the selected one. */
function pasteImages(files) {
  let si = selectedSlotIndex();
  if (state.slots[si].img) {
    const empty = state.slots.findIndex((sl) => !sl.img);
    if (empty >= 0) si = empty;
  }
  return dropImages(si, files);
}

/* ============================================================
   Layout changes
   ============================================================ */
async function setSlotCount(n, { silent = false } = {}) {
  if (n === state.slots.length) return;
  commitNow();
  if (n === 3) {
    state.slots.splice(1, 0, newSlot());
    state.dividers = evenDividers(3);
    if (state.sel.type === 'slot' && state.sel.index >= 1) state.sel.index++;
  } else {
    const middle = state.slots[1];
    const count = middle.collection.length;
    if ((middle.img || count) && !silent) {
      const labels = slotLabels(3);
      const targets = { left: state.slots[0], right: state.slots[2] };
      const has = [middle.img ? 'an image' : '', count ? `a collection of ${count} image${count === 1 ? '' : 's'}` : ''].filter(Boolean).join(' and ');
      const name = (t, i) => (middle.img && t.img ? 'Replace ' : 'Move to ') + labels[i];
      const clash = count && [targets.left, targets.right].some((t) => t.collection.length && (t.folder || middle.folder));
      const choice = await showDialog({
        title: 'Remove middle slot?',
        body: `<p>The middle slot has ${has}. What should happen to it?</p>`
          + (count ? '<p>If you move it, its collection is added to the other side’s collection.</p>' : '')
          + (clash ? '<p>A linked folder can’t be combined with another collection. In that case the other side keeps its own.</p>' : ''),
        buttons: [
          { label: 'Discard', value: 'discard', danger: true },
          { label: name(targets.left, 0), value: 'left' },
          { label: name(targets.right, 2), value: 'right' },
          { label: 'Cancel', value: 'cancel' },
        ],
      });
      if (choice === 'cancel' || choice == null || state.slots[1] !== middle || state.slots.length !== 3) { syncUI(); return; }
      commitNow();
      const target = targets[choice];
      if (target) {
        if (middle.img) { middle.img.tf = newTransform(); setSlotImg(target, middle.img); }
        if (count && !target.collection.length) setCollection(target, middle.collection, middle.folder);
        else if (count && !target.folder && !middle.folder) setCollection(target, target.collection.concat(middle.collection), null);
      }
    }
    state.slots.splice(1, 1);
    state.dividers = evenDividers(2);
    if (state.sel.type === 'slot') state.sel.index = Math.max(0, state.sel.index - (state.sel.index >= 1 ? 1 : 0));
  }
  state.lastSlot = clamp(state.lastSlot, 0, state.slots.length - 1);
  trimLoaded();
  saveCollections();
  syncUI();
  layoutStage();
  if (!silent) commitNow();
}

function setOrientation(o) {
  if (state.orientation === o) return;
  state.orientation = o;
  syncUI();
  layoutStage();
}

function setRatio(key) {
  state.ratio = key;
  syncUI();
  layoutStage();
}

/* ============================================================
   Text overlays
   ============================================================ */
function addText() {
  const t = {
    id: state.nextTextId++,
    text: 'Your text',
    x: 0.5, y: 0.5,
    size: 64,
    color: '#ffffff',
    bg: true, bgColor: '#000000', bgOpacity: 50,
    fullWidth: false,
    visible: true,
  };
  state.texts.push(t);
  selectText(t.id);
  editText(t.id, true);
}

function removeSelectedText() {
  const t = selectedText();
  if (!t) return;
  state.texts = state.texts.filter((x) => x.id !== t.id);
  const last = state.texts[state.texts.length - 1];
  if (last) state.sel = { type: 'text', id: last.id };
  else state.sel = { type: 'slot', index: clamp(state.lastSlot, 0, state.slots.length - 1) };
  syncUI();
  requestRender();
}

async function editText(id, isNew = false) {
  const t = state.texts.find((x) => x.id === id);
  if (!t) return;
  const ta = document.createElement('textarea');
  ta.value = t.text;
  ta.rows = 3;
  ta.setAttribute('aria-label', 'Text');
  const res = await showDialog({
    title: isNew ? 'Add text' : 'Edit text',
    bodyEl: ta,
    buttons: [{ label: 'Cancel', value: 'cancel' }, { label: 'Done', value: 'ok', primary: true }],
    onOpen: () => { ta.focus(); if (isNew) ta.select(); },
  });
  if (res === 'ok') {
    t.text = ta.value.replace(/\r/g, '');
    if (!t.text.trim()) t.text = isNew ? 'Your text' : t.text;
  } else if (isNew) {
    selectText(id);
    removeSelectedText(); // cancelled: don't leave an unwanted text behind
    return;
  }
  syncUI();
  requestRender();
}

/* ============================================================
   Undo and redo
   A step is saved automatically shortly after something changed (scheduleCommit), or at
   once after a distinct action (commitNow). Steps refer to images, they don't copy them.
   ============================================================ */
function takeSnapshot() {
  return {
    orientation: state.orientation, ratio: state.ratio, freeW: state.freeW, freeH: state.freeH,
    dividers: [...state.dividers],
    texts: state.texts.map((t) => ({ ...t })),
    nextTextId: state.nextTextId,
    sel: { ...state.sel }, lastSlot: state.lastSlot,
    back: state.back,
    slots: state.slots.map((ref) => ({
      ref, img: ref.img, tf: ref.img ? { ...ref.img.tf } : null, collection: ref.collection, folder: ref.folder,
    })),
  };
}

const objectIds = new WeakMap();
let objectCounter = 0;
function objectId(o) {
  if (!o) return 0;
  if (!objectIds.has(o)) objectIds.set(o, ++objectCounter);
  return objectIds.get(o);
}

// What counts as a change (selecting something does not).
function signature(sn) {
  return JSON.stringify([sn.orientation, sn.ratio, sn.freeW, sn.freeH, sn.dividers, sn.texts,
    sn.slots.map((x) => [objectId(x.ref), objectId(x.img), x.tf, objectId(x.collection), objectId(x.folder)])]);
}

function commitNow() {
  clearTimeout(history.timer);
  if (!history.cur) return;
  if (gesture || !$('modal').hidden) { scheduleCommit(); return; }
  const snap = takeSnapshot();
  const sig = signature(snap);
  if (sig === history.sig) { history.cur = snap; return; }
  history.undo.push(history.cur);
  if (history.undo.length > UNDO_MAX) history.undo.shift();
  history.redo = [];
  history.cur = snap;
  history.sig = sig;
  syncHistoryButtons();
  scheduleSave();
}

function scheduleCommit() {
  if (!history.cur) return;
  clearTimeout(history.timer);
  history.timer = setTimeout(commitNow, 400);
}

/** Makes the present state the current one without adding an undo step. */
function rebaseHistory() {
  if (!history.cur) return;
  history.cur = takeSnapshot();
  history.sig = signature(history.cur);
}

function applySnapshot(sn) {
  Object.assign(state, {
    orientation: sn.orientation, ratio: sn.ratio, freeW: sn.freeW, freeH: sn.freeH,
    dividers: [...sn.dividers], texts: sn.texts.map((t) => ({ ...t })), nextTextId: sn.nextTextId,
    sel: { ...sn.sel }, lastSlot: sn.lastSlot, back: sn.back,
  });
  state.slots = sn.slots.map((x) => {
    const slot = x.ref;
    slot.img = x.img;
    if (x.img) x.img.tf = { ...x.tf };
    // A linked folder may have been read again since then: keep its newest file list.
    const sameFolder = x.folder && x.folder === slot.folder;
    if (!sameFolder && slot.collection !== x.collection) setCollection(slot, x.collection, x.folder);
    return slot;
  });
  if (state.sel.type === 'text' && !selectedText()) state.sel = { type: 'slot', index: 0 };
  state.lastSlot = clamp(state.lastSlot, 0, state.slots.length - 1);
  if (state.sel.type === 'slot') state.sel.index = clamp(state.sel.index, 0, state.slots.length - 1);
  if (state.sel.type === 'slot' && ui.tab === 'text') setTab('images');
  $('freeW').value = state.freeW;
  $('freeH').value = state.freeH;
  trimLoaded();
  saveCollections();
  syncUI();
  layoutStage();
  loadSlotImages();
}

function stepHistory(from, to, emptyMessage) {
  if (gesture || randomBusy || exporting || !$('modal').hidden || !$('progress').hidden) return;
  commitNow();
  if (!history[from].length) { toast(emptyMessage); return; }
  history[to].push(history.cur);
  applySnapshot(history[from].pop());
  rebaseHistory();
  syncHistoryButtons();
  scheduleSave();
}
const undo = () => stepHistory('undo', 'redo', 'Nothing to undo');
const redo = () => stepHistory('redo', 'undo', 'Nothing to redo');

function syncHistoryButtons() {
  $('btnUndo').disabled = !history.undo.length;
  $('btnRedo').disabled = !history.redo.length;
}

/* ============================================================
   Collections and randomize
   ============================================================ */
/** Replaces a slot's collection. The array itself is never changed in place (undo refers to it). */
function setCollection(slot, collection, folder = null) {
  slot.collection = collection;
  slot.folder = folder;
  slot.bag = [];
  slot.lastPick = -1;
  slot.next = null;
}

let collectionTarget = 0;

function shuffle(arr) {
  for (let i = arr.length - 1; i > 0; i--) {
    const j = Math.floor(Math.random() * (i + 1));
    [arr[i], arr[j]] = [arr[j], arr[i]];
  }
  return arr;
}

function refillBag(slot) {
  slot.bag = shuffle(slot.collection.map((_, i) => i));
  // avoid showing the same image twice in a row across cycles
  if (slot.bag.length > 1 && slot.bag[slot.bag.length - 1] === slot.lastPick) {
    const last = slot.bag.length - 1;
    [slot.bag[last], slot.bag[0]] = [slot.bag[0], slot.bag[last]];
  }
}

/** Draws the next image from the bag and starts decoding it (after `wait`). */
function startPick(slot, wait = null) {
  if (!slot.bag.length) refillBag(slot);
  const pick = slot.bag.pop();
  const entry = slot.collection[pick];
  const job = { collection: slot.collection, pick, entry, img: null };
  job.promise = (async () => {
    try {
      if (wait) await wait;
      let src = { id: entry.id };
      if (entry.path) {
        if (!slot.folder) throw new Error('folder not linked');
        src = { handle: slot.folder.handle, path: entry.path };
      }
      const file = await openSource({ src, name: entry.name });
      job.img = await loadImageFile(file, src);
      job.img.entryId = entry.id;
      return { img: job.img };
    } catch (err) {
      return { err };
    }
  })();
  return job;
}

let prefetchChain = Promise.resolve();

/** Decodes the image for the coming shuffle in advance, so that it shows at once. */
function prefetchNext(slot) {
  if (slot.next || slot.collection.length < 2) return;
  slot.next = startPick(slot, prefetchChain);
  prefetchChain = slot.next.promise.then(() => { trimLoaded(); return sleep(30); });
}

async function prefetchAll() {
  for (const slot of [...state.slots]) {
    // never triggers a permission question
    if (slot.folder && !(slot.folder.scanned && await folders.ensureAccess(slot.folder.handle, false))) continue;
    if (state.slots.includes(slot)) prefetchNext(slot);
  }
}

async function randomizeSlot(index, { quiet = false } = {}) {
  const slot = state.slots[index];
  if (slot && slot.folder && !(await refreshFolder(index, { ask: true }))) {
    if (!quiet) toast('Allow access to the folder to use it. Then randomize again.', true);
    return false;
  }
  if (!slot || !slot.collection.length) {
    if (!quiet) toast(MSG.collectionEmpty, true);
    return false;
  }
  // If an image can't be opened it is skipped (never removed), and the next one is tried.
  let failures = 0;
  let skipped = 0;
  const maxTries = Math.min(5, slot.collection.length);
  while (failures < maxTries && slot.collection.length) {
    const job = slot.next && slot.next.collection === slot.collection ? slot.next : startPick(slot);
    slot.next = null;
    // Already on screen (after Back, Undo or a restart): save it for later and take another one.
    if (slot.img && slot.img.entryId === job.entry.id && slot.collection.length > 1 && skipped < 5) {
      skipped++;
      slot.bag.unshift(job.pick);
      if (slot.bag.length === 1) { refillBag(slot); slot.bag = [job.pick, ...slot.bag.filter((k) => k !== job.pick)]; }
      continue;
    }
    const { img, err } = await job.promise;
    if (!state.slots.includes(slot) || job.collection !== slot.collection) return false; // changed meanwhile
    if (img) {
      setSlotImg(slot, img);
      if (!img.preview) await ensureLoaded(img);
      slot.lastPick = job.pick;
      return true;
    }
    console.warn('randomize failed for', job.entry.name, err);
    failures++;
    // the file was moved or deleted in the folder: forget it and rescan next time
    if (job.entry.path && err && err.name === 'NotFoundError') {
      if (slot.folder) slot.folder.scanned = false;
      setCollection(slot, slot.collection.filter((e) => e !== job.entry), slot.folder);
      rebaseHistory();
      saveCollections();
      syncCollections();
    }
  }
  if (!quiet || failures) {
    toast(`${slotLabels()[index]}: could not open images from the collection. Try selecting them again.`, true);
  }
  return false;
}

/** Shuffles the given slots, as one undo step and one step for the Back button. */
async function shuffleSlots(indices, opts) {
  commitNow();
  const before = indices.map((i) => {
    const ref = state.slots[i];
    return { ref, img: ref.img, tf: ref.img ? { ...ref.img.tf } : null };
  });
  const results = await Promise.all(indices.map((i) => randomizeSlot(i, opts)));
  const changed = before.filter((_, k) => results[k]);
  if (changed.some((b) => b.img)) state.back = [...state.back.slice(-(BACK_MAX - 1)), changed];
  if (indices.length === 1 && results[0]) { state.sel = { type: 'slot', index: indices[0] }; state.lastSlot = indices[0]; }
  syncUI();
  requestRender();
  commitNow();
  prefetchAll();
  return results.some(Boolean);
}

const randomizeOne = (i) => shuffleSlots([i]);

async function randomizeAll() {
  const withColl = state.slots.map((s, i) => (s.collection.length ? i : -1)).filter((i) => i >= 0);
  if (!withColl.length) { toast(MSG.collectionEmpty, true); return; }
  const targets = withColl.filter((i) => !state.slots[i].locked);
  if (!targets.length) { toast('All slots are locked. Unlock one to randomize it.', true); return; }
  // folder permissions first, one after the other (the browser asks once per folder)
  for (const i of targets) {
    if (state.slots[i].folder && !(await refreshFolder(i, { ask: true }))) {
      toast('Allow access to the folder to use it. Then randomize again.', true);
      return;
    }
  }
  await shuffleSlots(targets, { quiet: true });
}

/** Back button: shows the images from before the latest shuffle. */
function backShuffle() {
  if (gesture || randomBusy || exporting || !$('modal').hidden) return;
  commitNow();
  while (state.back.length) {
    const step = state.back[state.back.length - 1].filter((b) => state.slots.includes(b.ref));
    state.back = state.back.slice(0, -1);
    if (!step.length) continue; // those slots no longer exist
    step.forEach((b) => {
      if (b.img) b.img.tf = { ...b.tf };
      setSlotImg(b.ref, b.img);
    });
    syncUI();
    requestRender();
    commitNow();
    loadSlotImages();
    return;
  }
  toast('No earlier shuffle');
  syncUI();
}

function toggleLock(i) {
  const slot = state.slots[i];
  if (!slot) return;
  slot.locked = !slot.locked;
  toast(slot.locked ? `${slotLabels()[i]} is locked: Randomize all skips it` : `${slotLabels()[i]} is unlocked`);
  syncUI();
  scheduleSave();
}

let entryCounter = 0;
const newEntryId = () => `${Date.now().toString(36)}-${(entryCounter++).toString(36)}-${Math.random().toString(36).slice(2, 7)}`;

function saveCollections() {
  if (!session.ready || !session.primary) return;
  const data = state.slots.map((sl) => sl.collection);
  store.setMeta('collections', data);
  store.setMeta('folders', state.slots.map((sl) => (sl.folder
    ? { handle: sl.folder.handle, name: sl.folder.name, recursive: sl.folder.recursive } : null)));
}

/* ---------- collections linked to a folder on the computer (PC) ---------- */
const folderEntries = (list) => list.map((f) => ({ id: 'F:' + f.path.join('/'), name: f.name, path: f.path }));

/** Makes sure a linked folder can be read, and (re)reads its file list when needed. */
async function refreshFolder(index, { ask = false, force = false } = {}) {
  const slot = state.slots[index];
  const f = slot && slot.folder;
  if (!f) return true;
  if (!(await folders.ensureAccess(f.handle, ask))) return false;
  if (f.scanned && !force) return true;
  try {
    const list = await folders.scanFolder(f.handle, { recursive: f.recursive });
    if (slot.folder !== f) return false; // unlinked meanwhile
    f.scanned = true;
    commitNow();
    // Same files as last time: keep the shuffle order, so nothing repeats too early.
    if (list.length !== slot.collection.length || list.some((e, k) => 'F:' + e.path.join('/') !== slot.collection[k].id)) {
      setCollection(slot, folderEntries(list), f);
    }
    rebaseHistory();
    saveCollections();
    syncUI();
    return true;
  } catch (err) {
    console.warn('folder scan failed', err);
    return false;
  }
}

async function linkFolder(index, handle = null) {
  const slot = state.slots[index];
  if (!slot) return;
  const label = slotLabels()[index];
  try {
    if (!handle) handle = await folders.pickFolder('collage-' + index);
  } catch (err) {
    if (err && err.name !== 'AbortError') toast('Could not open the folder.', true);
    return;
  }
  const recursive = !!loadSetting('includeSubfolders', false);
  if (!(await folders.ensureAccess(handle, true))) { toast('Access to the folder was not allowed.', true); return; }
  toast('Reading folder…');
  let list;
  try { list = await folders.scanFolder(handle, { recursive }); } catch (err) {
    console.warn(err);
    toast('Could not read the folder.', true);
    return;
  }
  if (!list.length) {
    toast(`No images found in “${handle.name}”${recursive ? '' : ' (subfolders are not included)'}.`, true);
    return;
  }
  if (!state.slots.includes(slot)) return;
  commitNow();
  setCollection(slot, folderEntries(list), { handle, name: handle.name, recursive, scanned: true });
  saveCollections();
  syncUI();
  commitNow();
  prefetchAll();
  toast(`${label}: ${list.length} images from “${handle.name}”`);
}

async function importCollection(index, files, merge = false) {
  const slot = state.slots[index];
  if (!slot) return;
  const label = slotLabels()[index];
  if (slot.folder && merge) {
    toast(`${label} is linked to the folder “${slot.folder.name}”. Clear the collection first to add single images.`, true);
    return;
  }
  // In merge mode (used to add the images that were missed), files that are already in the
  // collection are skipped, so you can simply select the same images again.
  let candidates = files;
  let already = 0;
  if (merge) {
    const have = new Set(slot.collection.map((e) => `${e.name}|${e.src ?? e.size}`));
    candidates = files.filter((f) => !have.has(`${f.name}|${f.size}`));
    already = files.length - candidates.length;
  }
  const ok = candidates.filter(isSupportedFile);
  const rejected = candidates.filter((f) => !isSupportedFile(f));
  if (!ok.length) {
    if (merge && already && !rejected.length) toast(`Nothing new to add: all ${already} images are already in ${label}.`);
    else toast(rejected.length ? `${MSG.unsupported} Skipped: ${summarizeRejected(rejected)}` : MSG.collectionEmpty, true);
    return;
  }
  readStats.rescued = 0;
  store.requestPersistentStorage();
  progress.show('Importing images…');
  const entries = [];
  const hadBefore = slot.collection.length;
  let failed = [];
  const reasons = new Map();
  // Normally the original files are kept as they are. If they would not fit in the
  // app's storage, fall back to smaller copies (2048 px).
  let keepOriginals = true;
  try {
    if (navigator.storage && navigator.storage.estimate) {
      const { quota, usage } = await navigator.storage.estimate();
      const need = ok.reduce((n, f) => n + (f.size || 0), 0);
      if (quota && need > (quota - (usage || 0)) * 0.7) keepOriginals = false;
    }
  } catch { /* estimate unavailable: keep originals */ }
  let unreadable = 0; // files that could not be read (as opposed to not being pictures)
  let readRounds = 3;
  let readPause = 150;
  const importOne = async (f) => {
    const data = await readFileBytes(f, readRounds, readPause); // read once, as robustly as possible
    const type = sniffImageType(new Uint8Array(data, 0, Math.min(16, data.byteLength)));
    if (!type) throw new UnsupportedError('the file does not look like a picture');
    let prepared = { data, type };
    // HEIC is converted once here (it is slow to decode); everything else is copied untouched.
    if (!keepOriginals || type === 'image/heic') {
      prepared = await prepareForCollection(new File([data], f.name, { type }), keepOriginals ? HEIC_MAX : COLLECTION_MAX);
    }
    const id = newEntryId();
    pendingIds.add(id);
    await store.putItem({ id, name: f.name, type: prepared.type, data: prepared.data });
    return { id, name: f.name, size: prepared.data.byteLength, src: f.size };
  };
  try {
    for (let i = 0; i < ok.length; i++) {
      if (progress.cancelled) break;
      const f = ok[i];
      try {
        entries.push(await importOne(f));
      } catch (err) {
        console.warn('import failed for', f.name, err);
        failed.push(f);
      }
      progress.update((i + 1) / ok.length, `Image ${i + 1} of ${ok.length}`);
      await sleep(i % 10 === 9 ? 60 : 5); // give the phone time to free memory
    }
    // Second try for the ones that failed, slower, after a pause.
    if (failed.length && !progress.cancelled) {
      const retry = failed;
      failed = [];
      progress.update(0, `Retrying ${retry.length} images…`);
      readRounds = 2;
      readPause = 400;
      await sleep(1500);
      for (let i = 0; i < retry.length; i++) {
        if (progress.cancelled) break;
        const f = retry[i];
        try {
          entries.push(await importOne(f));
        } catch (err) {
          console.warn('retry failed for', f.name, err);
          failed.push(f);
          if (!(err instanceof UnsupportedError)) unreadable++;
          const r = errorReason(err);
          reasons.set(r, (reasons.get(r) || 0) + 1);
        }
        progress.update((i + 1) / retry.length, `Retrying ${i + 1} of ${retry.length}`);
        await sleep(150);
      }
    }
  } finally {
    progress.hide();
  }
  const forget = () => { entries.forEach((e) => pendingIds.delete(e.id)); collectGarbage(); };
  if (progress.cancelled) {
    forget();
    toast('Import cancelled');
    return;
  }
  if (!state.slots.includes(slot)) { forget(); return; }
  if (entries.length) { // if nothing could be read, the old collection stays as it was
    commitNow();
    setCollection(slot, merge ? slot.collection.concat(entries) : entries, null);
    saveCollections();
    syncUI();
    commitNow();
    entries.forEach((e) => pendingIds.delete(e.id));
    prefetchAll();
  }
  const note = keepOriginals ? '' : ' (reduced to save space)';
  const total = merge ? ` (${slot.collection.length} in total)` : '';
  if (!failed.length && !rejected.length) {
    toast(`${label}: ${entries.length} images added${total}${note}`);
    return;
  }
  const esc = (t) => t.replace(/[&<>]/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;' }[c]));
  const lines = [`<p><b>${entries.length}</b> of ${candidates.length} images were added to ${label}${total}${note}.</p>`];
  if (!entries.length && !merge && hadBefore) lines.push(`<p>The collection you already had (${hadBefore} images) is unchanged.</p>`);
  if (readStats.rescued) lines.push(`<p>${readStats.rescued} images needed a second attempt to be read.</p>`);
  if (!keepOriginals) lines.push('<p>This device had too little free space for the original files, so smaller copies were saved.</p>');
  if (rejected.length) lines.push(`<p>Not image files: ${esc(summarizeRejected(rejected))}</p>`);
  if (failed.length) {
    lines.push(`<p>Could not be read: ${esc(summarizeRejected(failed))}</p>`);
    lines.push('<p>Reason:</p><ul>' + [...reasons].slice(0, 3).map(([r, n]) => `<li>${esc(r)} (×${n})</li>`).join('') + '</ul>');
    lines.push(`<p>Example: ${esc(failed.slice(0, 3).map((f) => `${f.name} (${f.type || 'no type'}, ${(f.size / 1e6).toFixed(1)} MB)`).join(', '))}</p>`);
  }
  const buttons = [{ label: 'OK', value: 'ok', primary: !unreadable }];
  if (unreadable) {
    lines.push('<p>Tap <b>Add missing</b>, then select the same images again. Images that are already in the collection are skipped.</p>');
    buttons.push({ label: 'Add missing', value: 'retry', primary: true, onClick: () => openCollectionPicker(index, true) });
  }
  showDialog({ title: 'Some images were skipped', body: lines.join(''), buttons });
}

function clearCollection(index) {
  const slot = state.slots[index];
  if (!slot) return;
  commitNow();
  setCollection(slot, [], null);
  saveCollections();
  syncUI();
  commitNow();
}

/* ============================================================
   Session: everything is saved in the app, so the collage is still there after a restart
   ============================================================ */
const pendingIds = new Set(); // items written by an import that is still running

/** Every stored picture that something still refers to. */
function idsInUse() {
  const keep = new Set(pendingIds);
  const addImg = (img) => { if (img && img.src && img.src.id) keep.add(img.src.id); };
  const addColl = (list) => list.forEach((e) => keep.add(e.id));
  state.slots.forEach((sl) => { addImg(sl.img); addColl(sl.collection); });
  state.back.forEach((step) => step.forEach((b) => addImg(b.img)));
  [...history.undo, ...history.redo].forEach((sn) => {
    sn.slots.forEach((x) => { addImg(x.img); addColl(x.collection); });
    sn.back.forEach((step) => step.forEach((b) => addImg(b.img)));
  });
  return keep;
}

function collectGarbage() {
  if (session.ready && session.primary) store.pruneItems(idsInUse);
}

function scheduleSave() {
  if (!session.ready || !session.primary) return;
  clearTimeout(session.timer);
  session.timer = setTimeout(saveSession, 900);
}

async function saveSession() {
  clearTimeout(session.timer);
  if (!session.ready || !session.primary) return;
  if (session.saving) { session.again = true; return; }
  session.saving = true;
  const epoch = session.epoch;
  try {
    // Pictures that only exist outside the app are copied into it first.
    for (const { img } of [...state.slots]) {
      if (!img || img.src.id) continue;
      try {
        const file = await openSource(img);
        const id = newEntryId();
        pendingIds.add(id);
        await store.putItem({ id, name: img.name, type: file.type, data: await file.arrayBuffer() });
        if (epoch !== session.epoch) return;
        img.src = { id };
        img.type = file.type;
        pendingIds.delete(id);
        session.written++;
      } catch (err) {
        console.warn('could not store', img.name, err); // e.g. storage full: the rest is still saved
      }
    }
    if (epoch !== session.epoch) return;
    await store.setMeta('session', {
      v: 1,
      orientation: state.orientation, ratio: state.ratio, freeW: state.freeW, freeH: state.freeH,
      dividers: [...state.dividers], texts: state.texts.map((t) => ({ ...t })), nextTextId: state.nextTextId,
      lastSlot: selectedSlotIndex(),
      slots: state.slots.map(({ img, locked }) => ({
        locked,
        img: img && img.src.id ? {
          id: img.src.id, name: img.name, type: img.type, isGif: img.isGif, gifFrames: img.gifFrames,
          natW: img.natW, natH: img.natH, tf: { ...img.tf }, entryId: img.entryId,
        } : null,
      })),
    });
    if (session.written > 12) { session.written = 0; collectGarbage(); }
  } finally {
    session.saving = false;
    if (session.again) { session.again = false; scheduleSave(); }
  }
}

document.addEventListener('visibilitychange', () => {
  // Phones may close the app at any time once it is in the background.
  if (document.visibilityState === 'hidden') { commitNow(); saveSession(); }
});

/** Only one window may save at a time; two would overwrite each other's collections. */
async function claimStorage() {
  if (!navigator.locks) return true;
  const request = (options) => new Promise((resolve) => {
    navigator.locks.request('collage-window', options, (lock) => {
      resolve(!!lock);
      return lock ? new Promise(() => {}) : undefined; // held until the window closes
    }).catch(() => { // another window took over
      resolve(false);
      if (session.primary) { session.primary = false; otherWindowDialog(); }
    });
  });
  for (let i = 0; i < 5; i++) {
    if (await request({ ifAvailable: true })) return true;
    await sleep(200); // after a reload the old page may need a moment to let go
  }
  session.takeOver = () => request({ steal: true });
  return false;
}

async function otherWindowDialog() {
  const res = await showDialog({
    title: 'Open in another window',
    body: '<p>Collage is open in more than one window or tab. Only one of them can save your work, so changes made in this window are not kept.</p>',
    buttons: [{ label: 'Continue anyway', value: 'cancel' }, { label: 'Use this window', value: 'ok', primary: true }],
  });
  if (res !== 'ok') return;
  if (session.takeOver) await session.takeOver();
  else await new Promise((r) => { navigator.locks.request('collage-window', { steal: true }, () => { r(); return new Promise(() => {}); }).catch(() => {}); });
  location.reload();
}

async function restoreAll() {
  const [primary, saved, collections, savedFolders, dir] = await Promise.all([
    claimStorage(), store.getMeta('session'), store.getMeta('collections'), store.getMeta('folders'), store.getMeta('saveFolder'),
  ]);
  session.primary = primary;
  saveDir = dir && dir.handle ? dir : null;
  const untouched = !state.texts.length && !state.slots.some((sl) => sl.img || sl.collection.length);
  const useSession = untouched && saved && saved.v === 1 && Array.isArray(saved.slots) && [2, 3].includes(saved.slots.length);
  if (useSession) {
    Object.assign(state, {
      orientation: saved.orientation, ratio: saved.ratio, freeW: saved.freeW, freeH: saved.freeH,
      dividers: saved.dividers, texts: saved.texts, nextTextId: saved.nextTextId, lastSlot: saved.lastSlot,
      sel: { type: 'slot', index: saved.lastSlot },
      slots: saved.slots.map(({ img, locked }) => {
        const slot = newSlot();
        slot.locked = !!locked;
        if (img) {
          const { id, ...rest } = img;
          slot.img = { ...rest, src: { id }, preview: null, gifBuffer: null };
        }
        return slot;
      }),
    });
    $('freeW').value = state.freeW;
    $('freeH').value = state.freeH;
  }
  if (untouched) await restoreCollections(collections, savedFolders);
  session.ready = true;
  history.cur = takeSnapshot();
  history.sig = signature(history.cur);
  if (!untouched) { saveCollections(); scheduleSave(); }
  syncUI();
  layoutStage();
  if (!primary) otherWindowDialog();
  await loadSlotImages();
  collectGarbage();
  await sleep(800);
  for (let i = 0; i < state.slots.length; i++) await refreshFolder(i); // only if already allowed
  prefetchAll();
}

async function restoreCollections(saved, savedFolders) {
  if (!Array.isArray(saved) || !saved.some((c) => Array.isArray(c) && c.length)) return;
  if (!Array.isArray(savedFolders)) savedFolders = [];
  const valid = (c) => (Array.isArray(c) ? c.filter((e) => e && typeof e.id === 'string') : []);
  let lists = saved.map(valid);
  let flds = lists.map((_, i) => savedFolders[i] || null);
  if (lists.length === 3 && state.slots.length === 2) {
    if (lists[1].length) await setSlotCount(3, { silent: true });
    else { lists = [lists[0], lists[2]]; flds = [flds[0], flds[2]]; }
  }
  if (lists.length === 2 && state.slots.length === 3) { lists = [lists[0], [], lists[1]]; flds = [flds[0], null, flds[1]]; }
  state.slots.forEach((sl, i) => {
    const f = flds[i];
    setCollection(sl, lists[i] || [], f && f.handle ? { handle: f.handle, name: f.name, recursive: !!f.recursive, scanned: false } : null);
  });
}

/** Reset everything: back to a blank collage without images, texts or collections. */
async function resetEverything() {
  session.epoch++;
  clearTimeout(session.timer);
  clearTimeout(history.timer);
  [...loadedImgs].forEach(unloadImg);
  Object.assign(state, blankState());
  Object.assign(history, { undo: [], redo: [] });
  rebaseHistory();
  $('freeW').value = state.freeW;
  $('freeH').value = state.freeH;
  syncHistoryButtons();
  syncUI();
  layoutStage();
  if (!session.primary) return;
  await store.clearItems();
  await store.setMeta('session', null);
  saveCollections();
}

async function askResetEverything() {
  if (randomBusy || exporting) return;
  const images = state.slots.filter((sl) => sl.img).length;
  const inColl = state.slots.reduce((n, sl) => n + sl.collection.length, 0);
  const res = await showDialog({
    title: 'Reset everything?',
    body: `<p>This removes all images (${images}) and texts (${state.texts.length}) from the collage and clears all collections (${inColl} images). You start again with a blank collage.</p>
      <p>Your original photos and saved collages are not affected. This can’t be undone.</p>`,
    buttons: [{ label: 'Cancel', value: 'cancel' }, { label: 'Reset everything', value: 'ok', danger: true }],
  });
  if (res !== 'ok') return;
  await resetEverything();
  toast('Everything has been reset');
}

let collectionMerge = false;

function openCollectionPicker(index, merge) {
  collectionTarget = index;
  collectionMerge = merge;
  const input = $('fileCollection');
  input.value = '';
  input.click();
}

$('fileCollection').addEventListener('change', (e) => {
  const files = [...(e.target.files || [])];
  if (!files.length) return;
  importCollection(collectionTarget, files, collectionMerge);
});

/* ============================================================
   Export
   ============================================================ */
class CancelledError extends Error { cancelled = true; }

/** True for a GIF with more than one frame (gifFrames is 0 when the number is unknown). */
function isMoving(img) { return !!img && img.isGif && img.gifFrames !== 1; }
function hasGif() { return state.slots.some((s) => isMoving(s.img)); }

const FILE_TYPES = {
  jpg: { name: 'JPEG', mime: 'image/jpeg', ext: ['.jpg', '.jpeg'] },
  png: { name: 'PNG', mime: 'image/png', ext: ['.png'] },
  gif: { name: 'GIF', mime: 'image/gif', ext: ['.gif'] },
  mp4: { name: 'MP4', mime: 'video/mp4', ext: ['.mp4'] },
};

/** The type the collage is saved as now. GIF and MP4 need something that moves. */
function exportType() {
  const moving = hasGif();
  const wanted = state.exportFormat;
  if (wanted === 'jpg' || wanted === 'png') return wanted;
  if (!moving) return 'jpg';
  return wanted === 'mp4' && videoSupported ? 'mp4' : 'gif';
}

function timestampName(ext) {
  const d = new Date();
  const p = (n) => String(n).padStart(2, '0');
  return `collage-${d.getFullYear()}${p(d.getMonth() + 1)}${p(d.getDate())}-${p(d.getHours())}${p(d.getMinutes())}${p(d.getSeconds())}.${ext}`;
}

function sanitizeName(name, ext) {
  let n = (name || '').trim().replace(/[\\/:*?"<>|\u0000-\u001f]+/g, '-').replace(/\.(jpe?g|gif|png|webp|mp4)$/i, '');
  if (!n) n = timestampName(ext).replace(/\.\w+$/, '');
  return `${n.slice(0, 80)}.${ext}`;
}

function canvasToBlob(canvas, type, quality) {
  return new Promise((resolve, reject) => {
    canvas.toBlob((b) => (b ? resolve(b) : reject(new Error('toBlob failed'))), type, quality);
  });
}

/**
 * Draws the finished collage on a canvas. Images that are shown larger than the editor's
 * preview are read again from the original file, so exports get all the detail there is.
 */
async function renderCollage(maxLong = JPEG_LONG) {
  const { W, H } = compSize();
  const rects = slotRects(W, H);
  const texts = state.texts.map((t) => ({ ...t }));
  const imgs = state.slots.map((sl) => sl.img);
  holdPreviews++;
  try {
    for (const img of imgs) if (img) await ensureLoaded(img);
    const views = imgs.map((img) => (img ? { ...img, tf: { ...img.tf } } : null));
    const drawnScale = (v, r) => Math.max(r.w / v.natW, r.h / v.natH) * v.tf.zoom; // logical px per image px
    // More than the standard size only when some image has the detail for it.
    let long = Math.min(maxLong, JPEG_LONG);
    views.forEach((v, i) => { if (v) long = Math.max(long, Math.min(maxLong, Math.round(BASE / drawnScale(v, rects[i])))); });
    const e = long / Math.max(W, H);
    const c = document.createElement('canvas');
    c.width = Math.round(W * e);
    c.height = Math.round(H * e);
    const ctx = c.getContext('2d');
    if (!ctx) throw new Error('no canvas');
    ctx.setTransform(c.width / W, 0, 0, c.height / H, 0, 0);
    ctx.fillStyle = '#000';
    ctx.fillRect(0, 0, W, H);
    for (let i = 0; i < views.length; i++) {
      const v = views[i];
      if (!v) continue;
      const nat = Math.max(v.natW, v.natH);
      const have = Math.max(v.preview.width, v.preview.height);
      const need = nat * drawnScale(v, rects[i]) * e;
      let dec = null;
      if (!v.isGif && have < nat && need > have * 1.02) {
        try {
          dec = await decodeToSource(await openSource(v), Math.ceil(Math.min(nat, need, isDesktop() ? 8192 : 5000)));
        } catch (err) {
          console.warn('original not available, using the preview', v.name, err);
        }
      }
      clipToSlot(ctx, rects[i], () => drawSlotImage(ctx, v, dec ? dec.source : (v.live || v.preview), rects[i]));
      if (dec) dec.release();
    }
    for (const t of texts) if (t.visible) drawText(ctx, t, W, H);
    return c;
  } finally {
    holdPreviews--;
    trimLoaded();
  }
}

async function exportStill(type = 'image/jpeg') {
  const c = await renderCollage(exportSize);
  const blob = await canvasToBlob(c, type, 0.92); // the quality only matters for JPEG
  c.width = c.height = 0;
  return blob;
}

/** Copies the finished collage to the clipboard, ready to paste into another program. */
async function copyCollage() {
  if (!state.slots.some((s) => s.img) && !state.texts.length) { toast('Add images first.', true); return; }
  if (!window.ClipboardItem || !navigator.clipboard || !navigator.clipboard.write) { toast('Copying is not available in this browser.', true); return; }
  try {
    const png = renderCollage(JPEG_LONG).then((c) => canvasToBlob(c, 'image/png'));
    await navigator.clipboard.write([new ClipboardItem({ 'image/png': png })]);
    toast(hasGif() ? 'Copied as a still picture' : 'Collage copied');
  } catch (err) {
    console.warn('copy failed', err);
    toast('Could not copy the collage.', true);
  }
}

const progress = {
  cancelled: false,
  show(title = 'Creating GIF…') {
    this.cancelled = false;
    $('progressTitle').textContent = title;
    $('progressFill').style.width = '0%';
    $('progressText').textContent = 'Preparing…';
    $('progress').hidden = false;
  },
  update(f, text) {
    $('progressFill').style.width = Math.round(f * 100) + '%';
    $('progressText').textContent = text || Math.round(f * 100) + '%';
  },
  hide() { $('progress').hidden = true; },
};
$('btnCancelExport').addEventListener('click', () => { progress.cancelled = true; });

/**
 * Prepares a collage with moving GIFs for export. Every GIF plays at its own speed and loops.
 * Returns the GIFs, the length of the longest one, and draw(t), which paints moment t (ms).
 */
async function makeMovie(longSide, even) {
  const libs = await loadGifLibs(); // throws if unavailable
  for (const { img } of state.slots) if (img) await ensureLoaded(img);
  const clips = state.slots.map(({ img }) => {
    if (!isMoving(img) || !img.gifBuffer) return null;
    try {
      const clip = new GifClip(libs, img.gifBuffer);
      // the frame size must match the editor's transform
      return clip.player.width === img.natW && clip.player.height === img.natH && clip.player.count > 1 ? clip : null;
    } catch (err) {
      console.warn('this GIF is shown as a still picture', img.name, err);
      return null;
    }
  });
  const moving = clips.filter(Boolean);
  if (!moving.length) throw new Error('no GIF can be played');

  const { W, H } = compSize();
  const e = longSide / Math.max(W, H);
  const size = (v) => (even ? Math.max(2, Math.round(v * e / 2) * 2) : Math.max(1, Math.round(v * e)));
  const ow = size(W), oh = size(H);
  const rects = slotRects(W, H);
  const newCanvas = () => {
    const canvas = document.createElement('canvas');
    canvas.width = ow;
    canvas.height = oh;
    const ctx = canvas.getContext('2d', { willReadFrequently: true });
    ctx.setTransform(ow / W, 0, 0, oh / H, 0, 0);
    return { canvas, ctx };
  };
  // Everything that stands still is drawn once: the other images below, the texts on top.
  const below = newCanvas();
  below.ctx.fillStyle = '#000';
  below.ctx.fillRect(0, 0, W, H);
  state.slots.forEach(({ img }, i) => {
    if (img && !clips[i]) clipToSlot(below.ctx, rects[i], () => drawSlotImage(below.ctx, img, img.preview, rects[i]));
  });
  const visible = state.texts.filter((t) => t.visible);
  const above = visible.length ? newCanvas() : null;
  visible.forEach((t) => drawText(above.ctx, t, W, H));

  const out = newCanvas();
  const plain = (canvas) => {
    out.ctx.save();
    out.ctx.setTransform(1, 0, 0, 1, 0, 0);
    out.ctx.drawImage(canvas, 0, 0);
    out.ctx.restore();
  };
  const draw = (t) => {
    plain(below.canvas);
    clips.forEach((clip, i) => {
      if (clip) clipToSlot(out.ctx, rects[i], () => drawSlotImage(out.ctx, state.slots[i].img, clip.at(t), rects[i]));
    });
    if (above) plain(above.canvas);
  };
  return { libs, clips: moving, duration: Math.max(...moving.map((c) => c.duration)), out, ow, oh, draw };
}

async function exportGif() {
  const m = await makeMovie(GIF_LONG, false);
  // A new frame whenever any GIF changes. With several GIFs, changes that come close
  // together share a frame (at most 25 per second), which keeps the file reasonable.
  const gap = m.clips.length > 1 ? 40 : 0;
  const times = [];
  for (const t of [...new Set(m.clips.flatMap((c) => c.changes(m.duration)))].sort((a, b) => a - b)) {
    if (!times.length || t - times[times.length - 1] >= gap) times.push(t);
  }
  const enc = m.libs.GIFEncoder();
  for (let i = 0; i < times.length; i++) {
    if (progress.cancelled) throw new CancelledError();
    const end = i + 1 < times.length ? times[i + 1] : m.duration;
    // with shared frames, show the state at the end of the gap so that no change is late
    m.draw(gap ? Math.min(times[i] + gap / 2, end - 1) : times[i]);
    const data = m.out.ctx.getImageData(0, 0, m.ow, m.oh).data;
    const palette = m.libs.quantize(data, 256);
    enc.writeFrame(m.libs.applyPalette(data, palette), m.ow, m.oh, { palette, delay: Math.max(20, end - times[i]) });
    progress.update((i + 1) / times.length, `Frame ${i + 1} of ${times.length}`);
    await sleep(0);
  }
  if (progress.cancelled) throw new CancelledError();
  enc.finish();
  return new Blob([enc.bytes()], { type: 'image/gif' });
}

async function exportMp4() {
  const m = await makeMovie(VIDEO_LONG, true);
  // A video doesn't loop by itself everywhere: repeat short GIFs until it is a few seconds long.
  const length = m.duration * Math.max(1, Math.ceil(VIDEO_MIN_MS / m.duration));
  const frames = Math.max(1, Math.round(length * VIDEO_FPS / 1000));
  return encodeMp4({
    canvas: m.out.canvas, frames, fps: VIDEO_FPS,
    draw: (i) => m.draw(i * 1000 / VIDEO_FPS),
    onFrame: (i) => {
      if (progress.cancelled) throw new CancelledError();
      progress.update((i + 1) / frames, `Frame ${i + 1} of ${frames}`);
    },
  });
}

let exporting = false;
let exportSize = loadSetting('jpegLong', isDesktop() ? JPEG_LONG_HIGH : JPEG_LONG);

async function chooseSaveFolder() {
  let handle;
  try {
    handle = await folders.pickFolder('collage-save', 'readwrite');
  } catch (err) {
    if (err && err.name !== 'AbortError') toast('Could not open the folder.', true);
    return;
  }
  saveDir = { handle, name: handle.name };
  store.setMeta('saveFolder', saveDir);
  syncUI();
  toast(`Quick Save now saves to “${handle.name}”`);
}

async function doExport(mode) {
  if (exporting) return;
  if (!state.slots.some((s) => s.img) && !state.texts.length) {
    toast('Add images first.', true);
    return;
  }
  exporting = true;
  try {
    let ext = exportType();
    let name = timestampName(ext);
    let handle = null;
    let dir = null;

    if (mode !== 'saveas' && saveDir) {
      // asked for before the (possibly long) export, while the click still counts
      if (await folders.ensureAccess(saveDir.handle, true, 'readwrite')) dir = saveDir;
      else toast(`No access to “${saveDir.name}”. Saving to Downloads instead.`, true);
    }

    if (mode === 'saveas') {
      if (window.showSaveFilePicker && !IS_IOS) {
        try {
          handle = await window.showSaveFilePicker({
            suggestedName: name,
            types: [{ description: `${FILE_TYPES[ext].name} ${ext === 'mp4' ? 'video' : 'image'}`, accept: { [FILE_TYPES[ext].mime]: FILE_TYPES[ext].ext } }],
          });
        } catch (err) {
          if (err && err.name === 'AbortError') return;
          handle = null;
        }
      }
      if (!handle) {
        const input = document.createElement('input');
        input.type = 'text';
        input.value = name.replace(/\.\w+$/, '');
        input.setAttribute('aria-label', 'File name');
        input.autocapitalize = 'off';
        const res = await showDialog({
          title: 'Save as',
          body: `<p>File name (.${ext} is added automatically)</p>`,
          bodyEl: input,
          buttons: [{ label: 'Cancel', value: 'cancel' }, { label: 'Save', value: 'ok', primary: true }],
          onOpen: () => { input.focus(); input.select(); },
        });
        if (res !== 'ok') return;
        name = sanitizeName(input.value, ext);
      }
    }

    let blob = null;
    const wanted = ext;
    if (ext === 'mp4' || ext === 'gif') {
      holdPreviews++;
      try {
        // If a type can't be made on this device, take the next best one.
        for (const type of ext === 'mp4' ? ['mp4', 'gif'] : ['gif']) {
          progress.show(type === 'mp4' ? 'Creating video…' : 'Creating GIF…');
          try {
            blob = await (type === 'mp4' ? exportMp4() : exportGif());
            ext = type;
            break;
          } catch (err) {
            if (err instanceof CancelledError) { toast('Export cancelled'); return; }
            console.warn(type, 'export failed', err);
          }
        }
      } finally {
        holdPreviews--;
        progress.hide();
      }
      if (!blob) ext = 'jpg';
    }
    if (!blob) blob = await exportStill(FILE_TYPES[ext].mime);
    if (ext !== wanted) {
      toast(`${FILE_TYPES[wanted].name} export is unavailable on this device. Saved as ${FILE_TYPES[ext].name} instead.`, true);
      name = name.replace(/\.\w+$/, '.' + ext);
      handle = null; // the picked file expects another type
      await sleep(1500);
    }
    if (dir) {
      try {
        await folders.writeToFolder(dir.handle, name, blob);
        toast(`Saved to “${dir.name}”`);
        return;
      } catch (err) {
        console.warn('could not write to the save folder', err);
        toast(`Could not save to “${dir.name}”. Saving to Downloads instead.`, true);
        await sleep(1200);
      }
    }
    await deliver(blob, name, handle);
  } catch (err) {
    console.error(err);
    progress.hide();
    toast(MSG.saveFailed, true);
  } finally {
    exporting = false;
  }
}

function downloadBlob(blob, name) {
  const url = URL.createObjectURL(blob);
  const a = document.createElement('a');
  a.href = url;
  a.download = name;
  a.rel = 'noopener';
  document.body.appendChild(a);
  a.click();
  a.remove();
  setTimeout(() => URL.revokeObjectURL(url), 60000);
}

async function saveViaBridge(blob, name) {
  const bridge = window.AndroidBridge;
  const id = bridge.beginSave(name, blob.type);
  if (!id) throw new Error('beginSave failed');
  let ok = true;
  try {
    const bytes = new Uint8Array(await blob.arrayBuffer());
    const CHUNK = 3 * 128 * 1024; // multiple of 3 so base64 chunks join cleanly
    for (let i = 0; i < bytes.length && ok; i += CHUNK) {
      const part = bytes.subarray(i, i + CHUNK);
      let bin = '';
      for (let j = 0; j < part.length; j += 0x8000) {
        bin += String.fromCharCode.apply(null, part.subarray(j, j + 0x8000));
      }
      ok = bridge.writeChunk(id, btoa(bin));
    }
  } catch (err) {
    ok = false;
    throw err;
  } finally {
    const done = bridge.finishSave(id, ok);
    if (ok && !done) ok = false;
  }
  if (!ok) throw new Error('save failed');
}

async function deliver(blob, name, handle) {
  if (NATIVE) {
    await saveViaBridge(blob, name);
    toast(blob.type.startsWith('video/') ? 'Saved to Movies/Collage' : 'Saved to Pictures/Collage');
    return;
  }
  if (handle) {
    const w = await handle.createWritable();
    await w.write(blob);
    await w.close();
    toast('Saved');
    return;
  }
  const file = new File([blob], name, { type: blob.type });
  const canShareFile = !!(navigator.canShare && navigator.share && navigator.canShare({ files: [file] }));

  if (IS_IOS && canShareFile) {
    try {
      await navigator.share({ files: [file] });
      return; // the system share sheet handles completion
    } catch (err) {
      if (err && err.name === 'AbortError') return;
      if (err && err.name === 'NotAllowedError') {
        // too much time passed since the tap (e.g. long GIF export): ask for one more tap
        await readyToShareDialog(file, blob, name);
        return;
      }
      console.warn('share failed, falling back to download', err);
    }
  }
  downloadBlob(blob, name);
  toast('Saved');
}

function readyToShareDialog(file, blob, name) {
  return showDialog({
    title: 'Your collage is ready',
    body: '<p>Tap Save to open the share menu, then choose “Save Image” or “Save to Files”.</p>',
    buttons: [
      { label: 'Cancel', value: 'cancel' },
      {
        label: 'Save', value: 'share', primary: true,
        onClick: () => {
          navigator.share({ files: [file] }).catch((err) => {
            if (err && err.name === 'AbortError') return;
            downloadBlob(blob, name);
            toast('Saved');
          });
        },
      },
    ],
  });
}

/* ============================================================
   Dialogs and toasts
   ============================================================ */
let toastTimer = 0;
function toast(msg, isError = false) {
  const el = $('toast');
  el.textContent = msg;
  el.classList.toggle('error', !!isError);
  el.classList.add('show');
  clearTimeout(toastTimer);
  toastTimer = setTimeout(() => el.classList.remove('show'), isError ? 3600 : 2000);
}

let dialogResolve = null;
function showDialog({ title, body = '', bodyEl = null, buttons, onOpen }) {
  if (dialogResolve) dialogResolve(null);
  const modal = $('modal');
  $('modalTitle').textContent = title;
  const bodyBox = $('modalBody');
  bodyBox.innerHTML = body;
  if (bodyEl) bodyBox.appendChild(bodyEl);
  const actions = $('modalActions');
  actions.innerHTML = '';
  return new Promise((resolve) => {
    dialogResolve = resolve;
    const close = (value) => {
      modal.hidden = true;
      dialogResolve = null;
      resolve(value);
    };
    buttons.forEach((b) => {
      const btn = document.createElement('button');
      btn.className = 'btn' + (b.primary ? ' primary' : '') + (b.danger ? ' danger' : '');
      btn.textContent = b.label;
      btn.addEventListener('click', () => {
        if (b.onClick) b.onClick();
        close(b.value);
      });
      actions.appendChild(btn);
    });
    if (bodyEl && bodyEl.tagName === 'INPUT') {
      bodyEl.addEventListener('keydown', (e) => {
        if (e.key === 'Enter') { e.preventDefault(); const p = buttons.find((b) => b.primary); if (p) close(p.value); }
      });
    }
    modal.hidden = false;
    modal.onclick = (e) => { if (e.target === modal) close('cancel'); };
    if (onOpen) setTimeout(onOpen, 50);
  });
}

window.addEventListener('error', (e) => {
  console.error(e.error || e.message);
  toast('Something went wrong. Please try again.', true);
});
window.addEventListener('unhandledrejection', (e) => {
  console.error(e.reason);
  toast('Something went wrong. Please try again.', true);
});

/* ============================================================
   Bottom sheet and tabs
   ============================================================ */
const sheet = $('sheet');

function setSheet(expanded) {
  sheet.classList.toggle('collapsed', !expanded);
  $('btnToggleSheet').setAttribute('aria-label', expanded ? 'Hide controls' : 'Show more controls');
}

function setTab(name) {
  ui.tab = name;
  document.querySelectorAll('.tab').forEach((t) => t.classList.toggle('active', t.dataset.tab === name));
  document.querySelectorAll('.panel').forEach((p) => p.classList.toggle('active', p.dataset.panel === name));
  const active = document.querySelector(`.tab[data-tab="${name}"]`);
  if (active && active.scrollIntoView) active.scrollIntoView({ block: 'nearest', inline: 'nearest' });
}

document.querySelectorAll('.tab').forEach((t) => t.addEventListener('click', () => setTab(t.dataset.tab)));
$('btnToggleSheet').addEventListener('click', () => setSheet(sheet.classList.contains('collapsed')));

(function sheetDrag() {
  const handle = $('sheetHandle');
  let startY = null;
  handle.addEventListener('pointerdown', (e) => {
    startY = e.clientY;
    try { handle.setPointerCapture(e.pointerId); } catch { /* ignore */ }
  });
  handle.addEventListener('pointerup', (e) => {
    if (startY === null) return;
    const dy = e.clientY - startY;
    startY = null;
    if (dy < -24) setSheet(true);
    else if (dy > 24) setSheet(false);
    else setSheet(sheet.classList.contains('collapsed'));
  });
  handle.addEventListener('pointercancel', () => { startY = null; });
  handle.addEventListener('keydown', (e) => {
    if (e.key === 'Enter' || e.key === ' ') { e.preventDefault(); setSheet(sheet.classList.contains('collapsed')); }
  });
})();

/* ============================================================
   UI binding
   ============================================================ */
// Images tab
$('btnChangeImage').addEventListener('click', () => openChangePicker(selectedSlotIndex()));
$('btnFlip').addEventListener('click', () => flipSlot(selectedSlotIndex()));
$('btnResetSlot').addEventListener('click', () => resetSlot(selectedSlotIndex()));
$('btnFlipBar').addEventListener('click', () => $('btnFlip').click());
$('btnBack').addEventListener('click', backShuffle);
$('btnUndo').addEventListener('click', undo);
$('btnRedo').addEventListener('click', redo);
$('btnPlay').addEventListener('click', togglePlayback);
$('btnResetAll').addEventListener('click', askResetEverything);
$('rotSlider').addEventListener('input', (e) => {
  const s = state.slots[selectedSlotIndex()];
  if (!s || !s.img) return;
  s.img.tf.rot = wrapDeg(Number(e.target.value));
  $('rotValue').textContent = Math.round(Number(e.target.value)) + '°';
  requestRender();
});

$('btnTopReset').addEventListener('click', async () => {
  const i = selectedSlotIndex();
  const s = state.slots[i];
  if (!s || !s.img) { toast('Select a slot with an image first.'); return; }
  const label = slotLabels()[i];
  const res = await showDialog({
    title: 'Reset image?',
    body: `<p>Reset position, zoom, rotation and flip for the ${label.toLowerCase()} image?</p>`,
    buttons: [{ label: 'Cancel', value: 'cancel' }, { label: 'Reset', value: 'ok', primary: true }],
  });
  if (res === 'ok') resetSlot(i);
});
$('btnMore').addEventListener('click', () => {
  setSheet(true);
  setTab('help');
});

// Text tab
$('btnAddText').addEventListener('click', addText);
$('btnRemoveText').addEventListener('click', removeSelectedText);
$('btnEditText').addEventListener('click', () => { const t = selectedText(); if (t) editText(t.id); });

(function initFontSelect() {
  const sel = $('fontSize');
  FONT_SIZES.forEach((s) => sel.add(new Option(String(s), String(s))));
  sel.add(new Option('Custom…', 'custom'));
})();

$('fontSize').addEventListener('change', (e) => {
  const t = selectedText();
  if (!t) return;
  if (e.target.value === 'custom') {
    $('customSizeField').hidden = false;
    $('customSize').value = t.size;
    $('customSize').focus();
    return;
  }
  t.size = Number(e.target.value);
  syncTextControls();
  requestRender();
});
$('customSize').addEventListener('input', (e) => {
  const t = selectedText();
  const v = Math.round(Number(e.target.value));
  if (!t || !Number.isFinite(v) || v < 8) return;
  t.size = Math.min(400, v);
  requestRender();
});
$('customSize').addEventListener('change', () => syncTextControls(true));
$('textColor').addEventListener('input', (e) => { const t = selectedText(); if (t) { t.color = e.target.value; requestRender(); } });
$('bgToggle').addEventListener('change', (e) => { const t = selectedText(); if (t) { t.bg = e.target.checked; syncTextControls(); requestRender(); } });
$('bgColor').addEventListener('input', (e) => { const t = selectedText(); if (t) { t.bgColor = e.target.value; requestRender(); } });
$('bgOpacity').addEventListener('input', (e) => {
  const t = selectedText();
  if (!t) return;
  t.bgOpacity = Number(e.target.value);
  $('bgOpacityValue').textContent = t.bgOpacity;
  requestRender();
});
$('fullWidthToggle').addEventListener('change', (e) => {
  const t = selectedText();
  if (!t) return;
  t.fullWidth = e.target.checked;
  if (t.fullWidth) t.x = 0.5;
  requestRender();
});

// Layout tab
document.querySelectorAll('#orientSeg .seg-btn').forEach((b) => b.addEventListener('click', () => setOrientation(b.dataset.orient)));
document.querySelectorAll('#countSeg .seg-btn').forEach((b) => b.addEventListener('click', () => setSlotCount(Number(b.dataset.count))));

(function initRatioChips() {
  const box = $('ratioChips');
  [...RATIOS.map((r) => r[0]), 'free'].forEach((key) => {
    const b = document.createElement('button');
    b.className = 'chip';
    b.dataset.ratio = key;
    b.textContent = key === 'free' ? 'Free' : key;
    b.addEventListener('click', () => setRatio(key));
    box.appendChild(b);
  });
})();

function onFreeInput(e) {
  const el = e.target;
  const v = Number(el.value);
  const valid = Number.isInteger(v) && v > 0;
  el.setCustomValidity(valid ? '' : 'Must be a positive whole number');
  el.style.borderColor = valid ? '' : 'var(--danger)';
  if (!valid) return;
  if (el.id === 'freeW') state.freeW = v; else state.freeH = v;
  layoutStage();
}
$('freeW').addEventListener('input', onFreeInput);
$('freeH').addEventListener('input', onFreeInput);
['freeW', 'freeH'].forEach((id) => $(id).addEventListener('blur', (e) => {
  const v = Number(e.target.value);
  if (!(Number.isInteger(v) && v > 0)) {
    toast('Width and height must be positive whole numbers.', true);
    e.target.value = id === 'freeW' ? state.freeW : state.freeH;
    e.target.style.borderColor = '';
  }
}));

// Collections tab
$('btnRandomizeAll').addEventListener('click', (e) => runTopRandom(e.currentTarget, randomizeAll));

// Export
$('btnQuickSave').addEventListener('click', () => doExport('quick'));
$('btnQuickSave2').addEventListener('click', () => doExport('quick'));
$('btnSaveAs').addEventListener('click', () => doExport('saveas'));

document.querySelectorAll('#formatSeg .seg-btn').forEach((b) => {
  if (b.dataset.format === 'mp4') b.hidden = !videoSupported;
  b.addEventListener('click', () => {
    state.exportFormat = b.dataset.format;
    saveSetting('exportFormat', state.exportFormat);
    syncUI();
  });
});
document.querySelectorAll('#qualitySeg .seg-btn').forEach((b) => b.addEventListener('click', () => {
  exportSize = Number(b.dataset.size);
  saveSetting('jpegLong', exportSize);
  syncUI();
}));
$('btnCopy').addEventListener('click', copyCollage);
$('btnCopy').hidden = NATIVE || !window.ClipboardItem;
$('saveFolderBox').hidden = !folders.folderSupported;
$('btnSaveFolder').addEventListener('click', chooseSaveFolder);
$('btnSaveFolderClear').addEventListener('click', () => {
  saveDir = null;
  store.setMeta('saveFolder', null);
  syncUI();
});

// Settings
$('rotateGestureToggle').addEventListener('change', (e) => {
  state.rotateGesture = e.target.checked;
  saveSetting('rotateGesture', state.rotateGesture);
});

/* ============================================================
   Sync UI from state
   ============================================================ */
function syncRotation() {
  const s = state.slots[selectedSlotIndex()];
  const rot = s && s.img ? Math.round(s.img.tf.rot) % 360 : 0;
  $('rotSlider').value = rot;
  $('rotValue').textContent = rot + '°';
}

function syncTextControls(forceSelect) {
  const t = selectedText();
  $('textControls').classList.toggle('disabled', !t);
  $('btnRemoveText').disabled = !t;
  $('btnEditText').disabled = !t;
  if (!t) return;
  const preset = FONT_SIZES.includes(t.size);
  const sel = $('fontSize');
  const customOpt = sel.querySelector('option[value="custom"]');
  customOpt.textContent = preset ? 'Custom…' : `Custom (${t.size})`;
  sel.value = preset ? String(t.size) : 'custom';
  if (preset && !forceSelect) $('customSizeField').hidden = true;
  if (!preset) {
    $('customSizeField').hidden = false;
    if (document.activeElement !== $('customSize')) $('customSize').value = t.size;
  }
  $('textColor').value = t.color;
  $('bgToggle').checked = t.bg;
  $('bgColor').value = t.bgColor;
  $('bgOpacity').value = t.bgOpacity;
  $('bgOpacityValue').textContent = t.bgOpacity;
  $('bgFields').style.opacity = t.bg ? '' : '0.4';
  $('bgFields').style.pointerEvents = t.bg ? '' : 'none';
  $('fullWidthToggle').checked = t.fullWidth;
}

function syncTextList() {
  const list = $('textList');
  list.innerHTML = '';
  if (!state.texts.length) {
    const li = document.createElement('li');
    li.className = 'empty';
    li.textContent = 'No text yet';
    list.appendChild(li);
    return;
  }
  const st = selectedText();
  state.texts.forEach((t) => {
    const li = document.createElement('li');
    li.className = (st && st.id === t.id ? 'active' : '') + (t.visible ? '' : ' hidden-item');
    const span = document.createElement('span');
    span.className = 't';
    const preview = t.text.replace(/\s+/g, ' ').trim();
    span.textContent = preview.length > 28 ? preview.slice(0, 28) + '…' : (preview || '(empty)');
    const eye = document.createElement('button');
    eye.className = 'icon-btn';
    eye.setAttribute('aria-label', t.visible ? 'Hide text' : 'Show text');
    eye.innerHTML = t.visible
      ? '<svg viewBox="0 0 24 24"><path d="M12 5C6 5 2 12 2 12s4 7 10 7 10-7 10-7-4-7-10-7zm0 11a4 4 0 1 1 0-8 4 4 0 0 1 0 8z"/></svg>'
      : '<svg viewBox="0 0 24 24"><path d="M3 4.3 4.3 3 21 19.7 19.7 21l-3.2-3.2A10.6 10.6 0 0 1 12 19C6 19 2 12 2 12a18 18 0 0 1 4.3-5L3 4.3zM12 5c6 0 10 7 10 7a18 18 0 0 1-2.8 3.6L8.4 4.8C9.5 4.3 10.7 5 12 5z"/></svg>';
    eye.addEventListener('click', (e) => {
      e.stopPropagation();
      t.visible = !t.visible;
      syncUI();
      requestRender();
    });
    li.appendChild(span);
    li.appendChild(eye);
    li.addEventListener('click', () => selectText(t.id));
    list.appendChild(li);
  });
}

function syncCollections() {
  const box = $('collectionList');
  box.innerHTML = '';
  const labels = slotLabels();
  state.slots.forEach((slot, i) => {
    const n = slot.collection.length;
    const mb = slot.collection.reduce((a, e) => a + (e.size || 0), 0) / 1e6;
    const div = document.createElement('div');
    div.className = 'coll';
    div.innerHTML = `
      <div class="coll-head"><b>${labels[i]}</b><span class="coll-status"></span></div>
      <div class="row">
        <button class="btn" data-act="pick">${n ? 'Replace images' : `Select images for ${labels[i]}`}</button>
        ${n && !slot.folder ? '<button class="btn" data-act="more">Add more</button>' : ''}
      </div>
      ${n ? `<div class="row">
        <button class="btn" data-act="rand">Randomize ${labels[i]}</button>
        <button class="btn${slot.locked ? ' on' : ''}" data-act="lock" aria-pressed="${slot.locked}">${slot.locked ? 'Unlock' : 'Lock'}</button>
      </div>` : ''}
      ${folders.folderSupported ? `<div class="row"><button class="btn" data-act="folder">${slot.folder ? 'Change folder' : 'Link a folder'}</button>${slot.folder ? '<button class="btn" data-act="rescan">Rescan folder</button>' : ''}</div>` : ''}
      ${n || slot.folder ? '<button class="btn danger wide" data-act="clear">Clear collection</button>' : ''}
      ${folders.folderSupported && !n && !slot.folder ? '<p class="hint desk-only">You can also drop images or a whole folder here from Explorer.</p>' : ''}`;
    div.dataset.slot = String(i);
    div.querySelector('.coll-status').textContent = slot.folder
      ? `${n} image${n === 1 ? '' : 's'} · folder: ${slot.folder.name}`
      : (n ? `${labels[i]}: ${n} item${n === 1 ? '' : 's'}${mb ? ` (${mb.toFixed(0)} MB)` : ''}` : 'No collection');
    const folderBtn = div.querySelector('[data-act="folder"]');
    if (folderBtn) folderBtn.addEventListener('click', () => linkFolder(i));
    const rescanBtn = div.querySelector('[data-act="rescan"]');
    if (rescanBtn) rescanBtn.addEventListener('click', async () => {
      const ok = await refreshFolder(i, { ask: true, force: true });
      toast(ok ? `${labels[i]}: ${state.slots[i].collection.length} images in the folder` : 'Could not read the folder.', !ok);
    });
    const clearBtn = div.querySelector('[data-act="clear"]');
    if (clearBtn) clearBtn.addEventListener('click', async () => {
      const res = await showDialog({
        title: 'Clear collection?',
        body: `<p>Remove all ${n} images from the ${labels[i].toLowerCase()} collection? ${slot.folder ? 'The folder and the files in it are not affected.' : 'Your original photos are not affected.'}</p>`,
        buttons: [{ label: 'Cancel', value: 'cancel' }, { label: 'Clear', value: 'ok', danger: true }],
      });
      if (res === 'ok') clearCollection(i);
    });
    div.querySelector('[data-act="pick"]').addEventListener('click', () => openCollectionPicker(i, false));
    const on = (act, fn) => { const b = div.querySelector(`[data-act="${act}"]`); if (b) b.addEventListener('click', () => fn(b)); };
    on('more', () => openCollectionPicker(i, true));
    on('lock', () => toggleLock(i));
    on('rand', (b) => runTopRandom(b, () => randomizeOne(i)));
    box.appendChild(div);
  });
  $('btnRandomizeAll').disabled = !state.slots.some((s) => s.collection.length);
  syncTopRandom();
}

const SHUFFLE_SVG = '<svg viewBox="0 0 24 24" aria-hidden="true"><path d="M10.6 9.2 5.4 4 4 5.4l5.2 5.2 1.4-1.4zM14.5 4l2 2L4 18.6 5.4 20 18 7.5l2 2V4h-5.5zm.3 9.4-1.4 1.4 3.1 3.1-2 2.1H20v-5.5l-2 2-3.2-3.1z"/></svg>';
const LOCK_SVG = '<svg viewBox="0 0 24 24" aria-hidden="true"><path d="M18 8h-1V6A5 5 0 0 0 7 6v2H6a2 2 0 0 0-2 2v10c0 1.1.9 2 2 2h12a2 2 0 0 0 2-2V10a2 2 0 0 0-2-2zM9 6a3 3 0 0 1 6 0v2H9V6zm3 11a2 2 0 1 1 0-4 2 2 0 0 1 0 4z"/></svg>';
let randomBusy = false;
let holdTimer = 0;
let holding = false;
let lastHold = -1e6;

function holdToLock(i) {
  if (performance.now() - lastHold < 700) return; // the same hold, reported twice
  lastHold = performance.now();
  holding = true;
  if (navigator.vibrate) navigator.vibrate(20);
  toggleLock(i);
}
// Listens on the whole page, because locking redraws the button under the finger.
['pointerup', 'pointercancel'].forEach((type) => document.addEventListener(type, () => {
  clearTimeout(holdTimer);
  if (holding) lastHold = performance.now(); // so that letting go doesn't count as a tap
  holding = false;
}, true));

async function runTopRandom(btn, fn) {
  if (randomBusy) return;
  randomBusy = true;
  btn.classList.add('busy');
  try { await fn(); } finally {
    randomBusy = false;
    btn.classList.remove('busy');
  }
}

function syncTopRandom() {
  const box = $('randBtns');
  box.innerHTML = '';
  const labels = slotLabels();
  const withColl = state.slots.map((s, i) => (s.collection.length ? i : -1)).filter((i) => i >= 0);
  box.hidden = withColl.length === 0;
  $('btnBack').hidden = withColl.length === 0 && !state.back.length;
  $('btnBack').disabled = !state.back.length;
  withColl.forEach((i) => {
    const b = document.createElement('button');
    const locked = state.slots[i].locked;
    b.className = 'btn rand-btn' + (locked ? ' locked' : '');
    b.setAttribute('aria-label', 'Randomize ' + labels[i] + (locked ? ' (locked)' : ''));
    b.innerHTML = (locked ? LOCK_SVG : SHUFFLE_SVG) + '<span>' + labels[i] + '</span>';
    b.addEventListener('click', () => {
      if (performance.now() - lastHold > 700) runTopRandom(b, () => randomizeOne(i));
    });
    // Hold (phone) or right-click (PC) to lock. Browsers don't always report a hold as a
    // right-click, so it is timed here as well.
    b.addEventListener('pointerdown', (e) => {
      clearTimeout(holdTimer);
      if (e.pointerType !== 'mouse') holdTimer = setTimeout(() => holdToLock(i), 500);
    });
    b.addEventListener('contextmenu', (e) => { e.preventDefault(); clearTimeout(holdTimer); holdToLock(i); });
    box.appendChild(b);
  });
  if (withColl.length > 1) {
    const b = document.createElement('button');
    b.className = 'btn rand-btn all';
    b.setAttribute('aria-label', 'Randomize all');
    b.innerHTML = SHUFFLE_SVG + '<span>All</span>';
    b.addEventListener('click', () => runTopRandom(b, randomizeAll));
    box.appendChild(b);
  }
}

function syncUI() {
  scheduleCommit();
  const labels = slotLabels();
  const si = selectedSlotIndex();
  const slot = state.slots[si];

  // Images tab
  const row = $('slotRow');
  row.innerHTML = '';
  labels.forEach((label, i) => {
    const b = document.createElement('button');
    b.className = 'seg-btn' + (state.sel.type === 'slot' && i === si ? ' active' : '');
    b.innerHTML = label + (state.slots[i].img ? '<span class="dot"></span>' : '');
    b.addEventListener('click', () => selectSlot(i));
    row.appendChild(b);
  });
  const hasImg = !!(slot && slot.img);
  $('btnChangeImage').textContent = hasImg ? 'Change Image' : 'Add Image';
  $('btnFlip').disabled = !hasImg;
  $('btnFlip').classList.toggle('on', hasImg && slot.img.tf.flip);
  $('btnFlipBar').disabled = !hasImg;
  $('btnFlipBar').classList.toggle('on', hasImg && slot.img.tf.flip);
  $('btnResetSlot').disabled = !hasImg;
  $('rotSlider').disabled = !hasImg;
  syncRotation();

  // Text tab
  syncTextList();
  syncTextControls();

  // Layout tab
  document.querySelectorAll('#orientSeg .seg-btn').forEach((b) => b.classList.toggle('active', b.dataset.orient === state.orientation));
  document.querySelectorAll('#countSeg .seg-btn').forEach((b) => b.classList.toggle('active', Number(b.dataset.count) === state.slots.length));
  document.querySelectorAll('#ratioChips .chip').forEach((b) => b.classList.toggle('active', b.dataset.ratio === state.ratio));
  $('freeFields').hidden = state.ratio !== 'free';

  $('btnPlay').hidden = !hasGif();
  $('btnPlay').classList.toggle('playing', playback.on);
  $('btnPlay').setAttribute('aria-label', playback.on ? 'Pause GIFs' : 'Play GIFs');
  $('btnPlay').title = playback.on ? 'Pause GIFs' : 'Play GIFs';
  startPlayback();

  // Collections
  syncCollections();

  // Export
  const type = exportType();
  const moving = hasGif();
  const px = exportSize > JPEG_LONG
    ? `up to ${exportSize} px on the long side. The size follows the detail in your images, so small images give a smaller file.`
    : `${JPEG_LONG} px on the long side.`;
  $('exportHint').textContent = 'Export as ' + FILE_TYPES[type].name;
  $('exportDetail').textContent = {
    jpg: `JPEG, ${px}`,
    png: `PNG, ${px} No quality loss, but a much larger file than JPEG.`,
    gif: `Animated GIF, ${GIF_LONG} px on the long side. All GIFs in the collage move, and shorter ones repeat.`,
    mp4: `MP4 video without sound, ${VIDEO_LONG} px on the long side. Better colors and usually a much smaller file than GIF. Short GIFs are repeated to at least ${VIDEO_MIN_MS / 1000} seconds.`,
  }[type] + (moving && (type === 'jpg' || type === 'png') ? ' The GIFs are saved as still pictures, with the frame you see now. Pause to choose one.' : '')
    + (!moving && (state.exportFormat === 'gif' || state.exportFormat === 'mp4') ? ' GIF and MP4 are used when the collage contains a moving GIF.' : '');
  document.querySelectorAll('#formatSeg .seg-btn').forEach((b) => b.classList.toggle('active', b.dataset.format === state.exportFormat));
  $('qualityBox').hidden = type === 'gif' || type === 'mp4';
  document.querySelectorAll('#qualitySeg .seg-btn').forEach((b) => b.classList.toggle('active', Number(b.dataset.size) === exportSize));
  $('saveFolderName').textContent = saveDir ? `Quick Save saves to “${saveDir.name}”.` : 'Quick Save saves to your Downloads folder.';
  $('btnSaveFolder').textContent = saveDir ? 'Change folder' : 'Choose save folder';
  $('btnSaveFolderClear').hidden = !saveDir;
}

/* ============================================================
   Install (PWA) and service worker
   ============================================================ */
let deferredInstall = null;
window.addEventListener('beforeinstallprompt', (e) => {
  e.preventDefault();
  deferredInstall = e;
  $('installBox').hidden = false;
});
$('btnInstall').addEventListener('click', async () => {
  if (!deferredInstall) return;
  deferredInstall.prompt();
  try { await deferredInstall.userChoice; } catch { /* ignore */ }
  deferredInstall = null;
  $('installBox').hidden = true;
});
window.addEventListener('appinstalled', () => { $('installBox').hidden = true; toast('Installed'); });
const standalone = window.matchMedia('(display-mode: standalone)').matches || navigator.standalone;
if (IS_IOS && !standalone) $('iosInstallHint').hidden = false;

if (NATIVE) $('installBox').hidden = true;

if (!NATIVE && 'serviceWorker' in navigator && location.protocol !== 'file:') {
  const hadVersion = !!navigator.serviceWorker.controller; // false on the very first visit
  navigator.serviceWorker.addEventListener('controllerchange', () => { if (hadVersion) $('updateBar').hidden = false; });
  window.addEventListener('load', async () => {
    try {
      const reg = await navigator.serviceWorker.register('./sw.js', { updateViaCache: 'none' });
      // An installed app can stay open for days: look for a new version when it is shown again.
      let checked = Date.now();
      document.addEventListener('visibilitychange', () => {
        if (document.visibilityState !== 'visible' || Date.now() - checked < 30 * 60 * 1000) return;
        checked = Date.now();
        reg.update().catch(() => {});
      });
    } catch (err) {
      console.warn('SW registration failed', err);
    }
  });
}
$('updateBar').addEventListener('click', async () => {
  commitNow();
  await saveSession();
  location.reload();
});

// Android back button (APK): close dialogs, then the control panel.
window.__collageBack = () => {
  if (!$('progress').hidden) { progress.cancelled = true; return true; }
  if (!$('modal').hidden) { if (dialogResolve) { $('modal').hidden = true; const r = dialogResolve; dialogResolve = null; r('cancel'); } return true; }
  if (!sheet.classList.contains('collapsed')) { setSheet(false); return true; }
  return false;
};

/* ============================================================
   Color swatches (quick picks next to the color pickers)
   ============================================================ */
const SWATCHES = ['#ffffff', '#000000', '#ffd60a', '#ff453a', '#3fa2ff', '#30d158'];
function addSwatches(inputId) {
  const input = $(inputId);
  const row = document.createElement('div');
  row.className = 'swatches';
  input.parentNode.insertBefore(row, input);
  row.appendChild(input);
  SWATCHES.forEach((c) => {
    const b = document.createElement('button');
    b.type = 'button';
    b.className = 'swatch';
    b.style.background = c;
    b.setAttribute('aria-label', 'Color ' + c);
    b.addEventListener('click', () => {
      input.value = c;
      input.dispatchEvent(new Event('input', { bubbles: true }));
    });
    row.appendChild(b);
  });
}
addSwatches('textColor');
addSwatches('bgColor');

/* ============================================================
   PC version: keyboard, right-click menu, drag and drop, folders
   ============================================================ */
function syncDesktopMode() {
  document.documentElement.classList.toggle('desktop', desktopMedia.matches);
  if (desktopMedia.matches) setSheet(true);
  setTimeout(layoutStage, 50);
}
desktopMedia.addEventListener('change', syncDesktopMode);
syncDesktopMode();
// After a mouse click, don't leave the keyboard focus on the button: Space should
// randomize, not press the same button again. (Keyboard users keep their focus.)
document.addEventListener('click', (e) => {
  if (!isDesktop() || !e.detail) return;
  const b = e.target.closest('button, input[type="checkbox"], input[type="range"]');
  if (b && b === document.activeElement) b.blur();
});
document.addEventListener('change', (e) => { if (isDesktop() && e.target.tagName === 'SELECT') e.target.blur(); });

$('includeSubfolders').checked = !!loadSetting('includeSubfolders', false);
$('includeSubfolders').addEventListener('change', (e) => saveSetting('includeSubfolders', e.target.checked));
$('folderSettings').hidden = !folders.folderSupported;

initDesktop({
  state,
  stage,
  selectedSlotIndex,
  lastSlot: () => clamp(state.lastSlot, 0, state.slots.length - 1),
  selectSlot,
  selectText,
  flipSlot,
  resetSlot,
  rotateSlotBy,
  nudgeSelected,
  resizeSelected,
  addText,
  removeSelectedText,
  removeSlotImage,
  duplicateText,
  editText,
  editSelectedText: () => { const t = selectedText(); if (t) editText(t.id); },
  openChangePicker,
  openAddPicker: () => $('btnAddImages').click(),
  save: (mode) => doExport(mode),
  randomizeAll: () => runTopRandom($('btnRandomizeAll'), randomizeAll),
  randomizeSelected: async (i) => {
    if (!state.slots[i] || !state.slots[i].collection.length) { toast(MSG.collectionEmpty, true); return; }
    await runTopRandom($('btnRandomizeAll'), () => randomizeOne(i));
  },
  undo,
  redo,
  togglePlayback,
  backShuffle,
  toggleLock,
  copyCollage,
  pasteImages,
  slotAt: (clientX, clientY) => hitSlot(toLogical({ clientX, clientY })),
  hitAt: (clientX, clientY) => {
    const p = toLogical({ clientX, clientY });
    const t = hitText(p);
    if (t) return { type: 'text', id: t.id };
    const si = hitSlot(p);
    return si >= 0 ? { type: 'slot', index: si } : { type: 'none' };
  },
  setDropSlot: (i) => { if (ui.dropSlot !== i) { ui.dropSlot = i; requestRender(); } },
  dropImages,
  importCollection,
  linkFolder,
  includeSubfolders: () => !!loadSetting('includeSubfolders', false),
  isModalOpen: () => !$('modal').hidden || !$('progress').hidden,
  closeDialog: () => { if (dialogResolve) { $('modal').hidden = true; const r = dialogResolve; dialogResolve = null; r('cancel'); } },
});

/* ============================================================
   Start
   ============================================================ */
$('appVersion').textContent = APP_VERSION;
$('rotateGestureToggle').checked = state.rotateGesture;
syncUI();
layoutStage();
syncHistoryButtons();
restoreAll().catch((err) => {
  console.warn('restore failed', err);
  session.ready = true;
  history.cur = takeSnapshot();
  history.sig = signature(history.cur);
});
// Warm up the GIF libraries so they are cached for offline use.
loadGifLibs().catch(() => {});

// exposed for automated testing
window.__collage = { state, playback, history, session, loadedImgs, saveSession, commitNow, renderCollage, drawComposition, compSize, exportStill, exportGif, exportMp4, loadImageFile, syncUI, layoutStage };
