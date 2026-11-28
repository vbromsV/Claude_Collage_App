// HEIC/HEIF support. Chrome cannot show HEIC photos itself, so they are decoded
// with libheif (WebAssembly, bundled in lib/ and available offline).

const HEIF_BRANDS = ['heic', 'heix', 'hevc', 'hevx', 'heim', 'heis', 'hevm', 'hevs', 'mif1', 'msf1'];

let libPromise = null;
let decoder = null;

function loadLib() {
  if (!libPromise) {
    libPromise = import('../lib/libheif-bundle.mjs')
      .then((m) => Promise.resolve(m.default()))
      .catch((err) => { libPromise = null; throw err; });
  }
  return libPromise;
}

/** True if the file is (or claims to be) a HEIC/HEIF picture. */
export async function looksLikeHeic(file) {
  const name = (file.name || '').toLowerCase();
  const type = (file.type || '').toLowerCase();
  if (/\.(heic|heif)$/.test(name) || /^image\/(heic|heif)/.test(type)) return true;
  if (type && type !== 'application/octet-stream' && !/^image\//.test(type)) return false;
  try {
    const head = new Uint8Array(await file.slice(0, 16).arrayBuffer());
    const ftyp = String.fromCharCode(...head.slice(4, 8));
    const brand = String.fromCharCode(...head.slice(8, 12));
    return ftyp === 'ftyp' && HEIF_BRANDS.includes(brand);
  } catch {
    return false;
  }
}

/** Decodes the main picture of a HEIC file into a canvas. */
export async function decodeHeicToCanvas(file) {
  const lib = await loadLib();
  if (!decoder) decoder = new lib.HeifDecoder();
  const data = new Uint8Array(await file.arrayBuffer());
  const images = decoder.decode(data);
  if (!images || !images.length) throw new Error('No image in HEIC file');
  const image = images[0];
  try {
    const w = image.get_width();
    const h = image.get_height();
    const canvas = document.createElement('canvas');
    canvas.width = w;
    canvas.height = h;
    const ctx = canvas.getContext('2d');
    if (!ctx) throw new Error('no canvas');
    const imageData = ctx.createImageData(w, h);
    await new Promise((resolve, reject) => {
      image.display(imageData, (result) => {
        if (!result) reject(new Error('HEIC decode failed'));
        else resolve();
      });
    });
    ctx.putImageData(imageData, 0, 0);
    return canvas;
  } finally {
    images.forEach((im) => { try { im.free(); } catch { /* ignore */ } });
  }
}
