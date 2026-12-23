import { cleanCode, isWebLink, sameShape } from './message.js';

const NATIVE = ['code_128', 'code_39', 'code_93', 'qr_code', 'data_matrix', 'ean_13', 'ean_8', 'upc_a', 'upc_e'];
const ZXING = ['Code128', 'Code39', 'Code93', 'QRCode', 'DataMatrix', 'EANUPC'];

let zxing;
function loadZxing() {
  zxing ??= new Promise((res, rej) => {
    const s = document.createElement('script');
    s.src = 'vendor/zxing_reader.js';
    s.onload = async () => {
      try {
        await ZXingWASM.prepareZXingModule({
          overrides: { locateFile: f => new URL('vendor/' + f, document.baseURI).href },
          fireImmediately: true,
        });
        res(ZXingWASM);
      } catch (e) { rej(e); }
    };
    s.onerror = () => rej(new Error('Reader failed to load'));
    document.head.append(s);
  }).catch(e => { zxing = undefined; throw e; });
  return zxing;
}

let native;
async function loadNative() {
  if (native !== undefined) return native;
  native = null;
  try {
    const ok = await BarcodeDetector.getSupportedFormats();
    const formats = NATIVE.filter(f => ok.includes(f));
    if (formats.includes('code_128') && formats.includes('qr_code')) native = new BarcodeDetector({ formats });
  } catch { /* not available on this phone: use the bundled reader */ }
  return native;
}

/* Camera choice.
   Phones with several back lenses may hand the browser the ultra-wide one, which on many models
   cannot focus. Android names them "camera2 0, facing back": the lowest number is the main lens. */
const CAMERA_KEY = 'job-scan-camera';
const store = {
  get() { try { return localStorage.getItem(CAMERA_KEY); } catch { return null; } },
  set(id) { try { id ? localStorage.setItem(CAMERA_KEY, id) : localStorage.removeItem(CAMERA_KEY); } catch { /* not remembered */ } },
};
const pause = ms => new Promise(r => setTimeout(r, ms));
const androidNumber = d => +(/camera2?\s*(\d+),\s*facing back/i.exec(d.label)?.[1] ?? NaN);
const canFocus = track => !!track.getCapabilities?.().focusMode?.includes('continuous');
const stopStream = s => s.getTracks().forEach(t => t.stop());

async function backCameras() {
  const all = (await navigator.mediaDevices.enumerateDevices()).filter(d => d.kind === 'videoinput' && d.deviceId);
  const back = all.filter(d => /back|rear|environment/i.test(d.label));
  return (back.length ? back : all.filter(d => !/front|user/i.test(d.label)))
    .sort((a, b) => (androidNumber(a) || 0) - (androidNumber(b) || 0));
}

async function getStream(size, deviceId) {
  const ask = () => navigator.mediaDevices.getUserMedia({
    audio: false,
    video: {
      ...(deviceId ? { deviceId: { exact: deviceId } } : { facingMode: { ideal: 'environment' } }),
      width: { ideal: size[0] }, height: { ideal: size[1] },
    },
  });
  try { return await ask(); } catch (e) {
    if (e.name !== 'NotReadableError' && e.name !== 'AbortError') throw e;
    await pause(400); // the previous lens may still be closing
    return ask();
  }
}

async function bestStream(size) {
  const saved = store.get();
  if (saved) {
    try { return await getStream(size, saved); } catch (e) {
      if (e.name === 'NotAllowedError') throw e;
      store.set(null);
    }
  }
  let stream = await getStream(size);
  const cams = (await backCameras().catch(() => [])).filter(d => !Number.isNaN(androidNumber(d)));
  if (cams.length < 2) return stream;
  const idOf = s => s.getVideoTracks()[0].getSettings().deviceId;
  if (idOf(stream) === cams[0].deviceId && canFocus(stream.getVideoTracks()[0])) return stream;
  // Main lens first, then any other back lens that can focus.
  for (const cam of [...cams, cams[0]]) {
    try {
      if (idOf(stream) !== cam.deviceId) {
        stopStream(stream);
        stream = await getStream(size, cam.deviceId);
      }
      if (canFocus(stream.getVideoTracks()[0])) { store.set(cam.deviceId); return stream; }
    } catch (e) { console.error(e); }
  }
  return stream.active ? stream : getStream(size);
}

let queue = Promise.resolve(); // one camera request at a time
export function openCamera(video, size, wanted) {
  const result = queue.then(() => (wanted() ? open(video, size) : null));
  queue = result.catch(() => {});
  return result;
}

async function open(video, size) {
  if (!navigator.mediaDevices?.getUserMedia) throw new DOMException('No camera API', 'NotSupportedError');
  const stream = await bestStream(size);
  const track = stream.getVideoTracks()[0];
  video.srcObject = stream;
  await video.play().catch(() => {});
  const caps = track.getCapabilities?.() ?? {};
  const now = track.getSettings();
  const set = c => track.applyConstraints({ advanced: [c] });
  const modes = caps.focusMode ?? [];
  if (caps.zoom?.min < 1 && now.zoom !== 1) await set({ zoom: 1 }).catch(() => {});
  // Asking again for a focus mode that is already on can upset some phones.
  if (modes.includes('continuous') && now.focusMode !== 'continuous') await set({ focusMode: 'continuous' }).catch(() => {});
  const cams = await backCameras().catch(() => []);
  let refocus;
  return {
    caps, set, cams,
    index: cams.findIndex(d => d.deviceId === now.deviceId),
    focuses: modes.includes('continuous') || modes.includes('single-shot'),
    // x and y go from 0 to 1 across the picture
    async focusAt(x, y) {
      if (!modes.includes('single-shot')) return false;
      clearTimeout(refocus);
      await set({ focusMode: 'single-shot', ...(caps.pointsOfInterest && { pointsOfInterest: [{ x, y }] }) });
      if (modes.includes('continuous')) refocus = setTimeout(() => set({ focusMode: 'continuous' }).catch(() => {}), 3000);
      return true;
    },
    stop() { clearTimeout(refocus); stopStream(stream); video.srcObject = null; },
  };
}
export const rememberCamera = id => store.set(id);

// Part of the video frame that sits under `frame` when the video is shown with object-fit: cover.
function cropFor(video, frame) {
  const v = video.getBoundingClientRect(), f = frame.getBoundingClientRect();
  const { videoWidth: w, videoHeight: h } = video;
  const scale = Math.max(v.width / w, v.height / h);
  const x = (f.left - v.left - (v.width - w * scale) / 2) / scale;
  const y = (f.top - v.top - (v.height - h * scale) / 2) / scale;
  const x0 = Math.max(0, x), y0 = Math.max(0, y);
  return [x0, y0, Math.min(w, x + f.width / scale) - x0, Math.min(h, y + f.height / scale) - y0];
}

async function readWithZxing(ctx) {
  const z = await loadZxing();
  const found = await z.readBarcodes(ctx.getImageData(0, 0, ctx.canvas.width, ctx.canvas.height),
    { formats: ZXING, textMode: 'Plain', tryHarder: true, maxNumberOfSymbols: 12 });
  return found.filter(r => r.isValid).map(r => ({ text: r.text, retail: /ean|upc/i.test(r.format) }));
}

// Every code in a photo, best candidates for a serial first.
export async function readPhoto(file) {
  const bmp = await createImageBitmap(file);
  const canvas = document.createElement('canvas');
  const ctx = canvas.getContext('2d', { willReadFrequently: true });
  const found = new Map();
  for (const side of [3000, 1600]) {
    const k = Math.min(1, side / Math.max(bmp.width, bmp.height));
    canvas.width = Math.round(bmp.width * k); canvas.height = Math.round(bmp.height * k);
    ctx.drawImage(bmp, 0, 0, canvas.width, canvas.height);
    const det = await loadNative();
    const reads = await Promise.all([
      det ? det.detect(canvas).then(a => a.map(r => ({ text: r.rawValue, retail: /ean|upc/.test(r.format) }))).catch(() => []) : [],
      readWithZxing(ctx),
    ]);
    for (const r of reads.flat()) {
      const code = cleanCode(r.text);
      if (code.length >= 4) found.set(code, r.retail || isWebLink(code));
    }
    if (found.size) break;
  }
  bmp.close();
  return [...found].sort((a, b) => a[1] - b[1]).map(([c]) => c);
}

/**
 * Reads codes inside `frame` until stopped.
 * Adds a code by itself only when it is clearly the right one; otherwise offers choices.
 *   existing()     codes already in this category
 *   where(code)    label of the place a code is already listed in this job, or undefined
 *   paused()       true while nothing should be added
 *   onAdd(code), onChoices(codes), onDuplicate(label, isNew), onError()
 */
export function startScanning({ video, frame, existing, where, paused, onAdd, onChoices, onDuplicate, onError }) {
  const canvas = document.createElement('canvas');
  const ctx = canvas.getContext('2d', { willReadFrequently: true });
  const seen = new Map();
  const removed = new Set(); // removed while in view: only comes back if tapped, or after leaving the frame
  let stopped = false, lastHit = 0, quietUntil = 0, dupShown = '', justAdded = '', errors = 0, turn = 0;
  const started = performance.now();

  async function read() {
    const [x, y, w, h] = cropFor(video, frame);
    if (w < 20 || h < 20) return [];
    const k = w > 1600 ? 1600 / w : w < 500 ? 2 : 1;
    canvas.width = Math.round(w * k);
    canvas.height = Math.round(h * k);
    ctx.drawImage(video, x, y, w, h, 0, 0, canvas.width, canvas.height);
    const det = await loadNative();
    // If the phone's own reader finds nothing for a while, let the bundled one try every other frame.
    const stuck = performance.now() - Math.max(lastHit, started) > 1200;
    if (det && !(stuck && ++turn % 2)) {
      return (await det.detect(canvas)).map(r => ({ text: r.rawValue, retail: /ean|upc/.test(r.format) }));
    }
    return readWithZxing(ctx);
  }

  function decide(results) {
    if (paused()) { seen.clear(); return; }
    const now = performance.now();
    for (const r of results) {
      const code = cleanCode(r.text);
      if (code.length < 4) continue;
      lastHit = now;
      const s = seen.get(code) ?? { first: now, count: 0 };
      s.count++; s.last = now; s.retail = r.retail;
      seen.set(code, s);
    }
    for (const [c, s] of seen) if (now - s.last > 1500) { seen.delete(c); removed.delete(c); }
    if (now < quietUntil) return;

    // Two readings in agreement, and a moment for any neighbouring codes to show up.
    const steady = [...seen].filter(([, s]) => s.count >= 2 && now - s.first > 250);
    const fresh = steady.filter(([c]) => !where(c));
    const inView = fresh.filter(([, s]) => s.last === now);
    const last = existing().at(-1);
    const likely = inView.filter(([c, s]) => !removed.has(c) && !isWebLink(c) && !s.retail && (!last || sameShape(c, last)));

    if (likely.length === 1 && (last || steady.length === 1)) {
      const code = likely[0][0];
      quietUntil = now + 800;
      justAdded = code;
      onChoices([]);
      onAdd(code);
      return;
    }
    // Once a label's serial is listed, its product code or web link is not worth asking about.
    const listed = steady.filter(([c]) => where(c)).map(([c]) => c);
    const labelDone = listed.some(c => existing().includes(c));
    const options = labelDone ? fresh.filter(f => likely.includes(f)) : fresh;
    onChoices(options.map(([c]) => c));
    if (!options.length && listed.length) {
      const code = listed.at(-1);
      if (code !== justAdded) onDuplicate(where(code), code !== dupShown);
      dupShown = code;
    }
    if (!seen.size) dupShown = justAdded = '';
  }

  (async function loop() {
    while (!stopped) {
      if (video.readyState >= 2 && video.videoWidth) {
        try {
          const results = await read();
          if (stopped) return;
          decide(results);
          errors = 0;
        } catch (e) {
          console.error(e);
          native = null; // fall back to the bundled reader
          if (++errors === 3) onError();
          if (errors >= 3) await new Promise(r => setTimeout(r, 2000));
        }
      }
      await new Promise(r => setTimeout(r, 60));
    }
  })();

  return {
    picked(code) { quietUntil = performance.now() + 800; justAdded = code; },
    removed(code) { if (seen.has(code)) removed.add(code); },
    stop() { stopped = true; },
  };
}
