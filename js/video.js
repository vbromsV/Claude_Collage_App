// MP4 export with the video encoder that is built into the browser (WebCodecs).
// The file format itself is written by mp4-muxer, bundled in lib/.

export const videoSupported = typeof VideoEncoder === 'function' && typeof VideoFrame === 'function';

// H.264 plays everywhere. VP9 is only used if the device has no H.264 encoder.
const CODECS = [
  { codec: 'avc1.640028', muxer: 'avc' },
  { codec: 'avc1.4d0028', muxer: 'avc' },
  { codec: 'avc1.42e028', muxer: 'avc' },
  { codec: 'vp09.00.40.08', muxer: 'vp9' },
];

/**
 * Encodes canvas frames. draw(i) must paint frame i on the canvas; onFrame(i) is called
 * after each one and may throw to stop.
 */
export async function encodeMp4({ canvas, frames, fps, draw, onFrame }) {
  if (!videoSupported) throw new Error('no video encoder');
  const { Muxer, ArrayBufferTarget } = await import('../lib/mp4-muxer.mjs');
  const { width, height } = canvas;
  let lastError = new Error('no usable video codec');

  for (const c of CODECS) {
    const config = {
      codec: c.codec, width, height, framerate: fps,
      bitrate: Math.round(Math.max(2e6, width * height * fps * 0.22)),
      ...(c.muxer === 'avc' ? { avc: { format: 'avc' } } : {}),
    };
    try {
      const { supported } = await VideoEncoder.isConfigSupported(config);
      if (!supported) continue;
    } catch { continue; }

    const target = new ArrayBufferTarget();
    const muxer = new Muxer({ target, video: { codec: c.muxer, width, height, frameRate: fps }, fastStart: 'in-memory' });
    let failed = null;
    const encoder = new VideoEncoder({
      output: (chunk, meta) => { try { muxer.addVideoChunk(chunk, meta); } catch (err) { failed = failed || err; } },
      error: (err) => { failed = failed || err; },
    });
    try {
      encoder.configure(config);
      for (let i = 0; i < frames; i++) {
        draw(i);
        const t = Math.round(i * 1e6 / fps);
        const frame = new VideoFrame(canvas, { timestamp: t, duration: Math.round((i + 1) * 1e6 / fps) - t });
        encoder.encode(frame, { keyFrame: i % (fps * 2) === 0 });
        frame.close();
        onFrame(i); // a cancel ends up in the catch below
        // don't let frames pile up in memory
        do { await new Promise((r) => setTimeout(r, 0)); } while (!failed && encoder.encodeQueueSize > 4);
        if (failed) throw failed;
      }
      await encoder.flush();
      if (failed) throw failed;
      muxer.finalize();
      return new Blob([target.buffer], { type: 'video/mp4' });
    } catch (err) {
      if (err && err.cancelled) throw err;
      console.warn('video codec failed, trying the next one', c.codec, err);
      lastError = failed || err;
    } finally {
      if (encoder.state !== 'closed') encoder.close();
    }
  }
  throw lastError;
}
