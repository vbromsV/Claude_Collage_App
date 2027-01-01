// GIF helpers: decoding (omggif) and encoding (gifenc).
// Libraries are loaded on demand and cached by the service worker for offline use.

let libsPromise = null;

export function loadGifLibs() {
  if (!libsPromise) {
    libsPromise = Promise.all([
      import('../lib/gifenc.esm.js'),
      import('../lib/omggif.js'),
    ]).then(([enc, dec]) => ({
      GIFEncoder: enc.GIFEncoder,
      quantize: enc.quantize,
      applyPalette: enc.applyPalette,
      GifReader: dec.GifReader,
    })).catch((err) => {
      libsPromise = null;
      throw err;
    });
  }
  return libsPromise;
}

const frameDelay = (info) => (info.delay < 2 ? 10 : info.delay) * 10; // browsers treat 0/1 as 100 ms

/**
 * Plays through the frames of a GIF in order, compositing each frame
 * (honouring disposal methods) into a full-size canvas.
 */
export class GifFramePlayer {
  constructor(libs, buffer) {
    this.reader = new libs.GifReader(new Uint8Array(buffer));
    this.width = this.reader.width;
    this.height = this.reader.height;
    this.count = this.reader.numFrames();
    if (!this.count || !this.width || !this.height) throw new Error('Empty GIF');
    this.pixels = new Uint8ClampedArray(this.width * this.height * 4);
    this.canvas = document.createElement('canvas');
    this.canvas.width = this.width;
    this.canvas.height = this.height;
    this.ctx = this.canvas.getContext('2d');
    this.imageData = this.ctx.createImageData(this.width, this.height);
    this.index = 0;
    this.pending = null; // disposal to apply before next frame
  }

  /** Returns { canvas, delayMs } for the next frame, or null when done. */
  next() {
    if (this.index >= this.count) return null;
    this.applyPendingDisposal();
    const info = this.reader.frameInfo(this.index);
    let snapshot = null;
    if (info.disposal === 3) snapshot = this.pixels.slice();
    this.reader.decodeAndBlitFrameRGBA(this.index, this.pixels);
    this.imageData.data.set(this.pixels);
    this.ctx.putImageData(this.imageData, 0, 0);
    this.pending = { info, snapshot };
    this.index++;
    return { canvas: this.canvas, delayMs: frameDelay(info) };
  }

  /** Starts over from the first frame. */
  rewind() {
    this.index = 0;
    this.pending = null;
    this.pixels.fill(0);
  }

  applyPendingDisposal() {
    const p = this.pending;
    if (!p) return;
    const { info, snapshot } = p;
    if (info.disposal === 2) {
      const w = this.width;
      for (let y = info.y; y < Math.min(info.y + info.height, this.height); y++) {
        const start = (y * w + info.x) * 4;
        const end = (y * w + Math.min(info.x + info.width, w)) * 4;
        this.pixels.fill(0, start, end);
      }
    } else if (info.disposal === 3 && snapshot) {
      this.pixels.set(snapshot);
    }
    this.pending = null;
  }
}

/** A GIF that can be shown at any time t; it loops by itself. Made for times that go forward. */
export class GifClip {
  constructor(libs, buffer) {
    this.player = new GifFramePlayer(libs, buffer);
    this.starts = []; // start time of every frame, ms
    this.duration = 0;
    for (let i = 0; i < this.player.count; i++) {
      this.starts.push(this.duration);
      this.duration += frameDelay(this.player.reader.frameInfo(i));
    }
  }

  /** The canvas with the frame that is showing at time t. */
  at(t) {
    const local = t % this.duration;
    let want = this.starts.length - 1;
    while (this.starts[want] > local) want--;
    if (want < this.player.index - 1) this.player.rewind();
    while (this.player.index <= want) this.player.next();
    return this.player.canvas;
  }

  /** Milliseconds from time t until the picture changes. */
  untilChange(t) {
    const local = t % this.duration;
    const next = this.starts.find((s) => s > local);
    return (next === undefined ? this.duration : next) - local;
  }

  /** Every moment before `end` when this GIF changes picture. */
  changes(end) {
    const out = [];
    for (let loop = 0; loop < end; loop += this.duration) {
      for (const s of this.starts) if (loop + s < end) out.push(loop + s);
    }
    return out;
  }
}

/** Decodes the first frame of a GIF into a standalone canvas. */
export async function decodeGifFirstFrame(buffer) {
  const libs = await loadGifLibs();
  const player = new GifFramePlayer(libs, buffer);
  const frame = player.next();
  const c = document.createElement('canvas');
  c.width = player.width;
  c.height = player.height;
  c.getContext('2d').drawImage(frame.canvas, 0, 0);
  return { canvas: c, width: player.width, height: player.height, frames: player.count };
}
