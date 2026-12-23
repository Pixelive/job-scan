import * as db from './db.js';
import { CATEGORIES, buildMessage, cleanCode } from './message.js';
import { openCamera, startScanning } from './scanner.js';

const $ = (s, el = document) => el.querySelector(s);
const app = $('#app');
const esc = s => String(s).replace(/[&<>"']/g, c => `&#${c.charCodeAt(0)};`);
const plural = (n, one, many = one + 's') => `${n} ${n === 1 ? one : many}`;
const KINDS = { slip: 'Packing slip', items: 'Items' };
const isIOS = /iPad|iPhone|iPod/.test(navigator.userAgent) || (navigator.platform === 'MacIntel' && navigator.maxTouchPoints > 1);

const ICON = {
  back: '<path d="M15 5l-7 7 7 7"/>',
  chevron: '<path d="M9 5l7 7-7 7"/>',
  scan: '<path d="M4 8V5h4M16 5h4v3M20 16v3h-4M8 19H4v-3M8 9v6M12 9v6M16 9v6"/>',
  camera: '<path d="M4 8h3l2-3h6l2 3h3v11H4z"/><circle cx="12" cy="13" r="3.5"/>',
  edit: '<path d="M4 20l1-4L16 5l3 3L8 19z"/>',
  trash: '<path d="M5 7h14M10 7V4h4v3M7 7l1 13h8l1-13"/>',
  torch: '<path d="M13 3L6 13h5l-1 8 8-11h-6z"/>',
  close: '<path d="M6 6l12 12M18 6L6 18"/>',
};
const icon = n => `<svg viewBox="0 0 24 24" aria-hidden="true">${ICON[n]}</svg>`;

/* Feedback */
let toastTimer;
function toast(text, undo) {
  const t = $('#toast');
  clearTimeout(toastTimer);
  t.innerHTML = `<span>${esc(text)}</span>${undo ? '<button type="button">Undo</button>' : ''}`;
  if (undo) $('button', t).onclick = () => { t.className = ''; undo(); };
  t.className = 'show';
  toastTimer = setTimeout(() => { t.className = ''; }, undo ? 6000 : 3000);
}

let audio;
function wakeSound() {
  try { audio ??= new AudioContext(); audio.resume(); } catch { /* no sound on this phone */ }
}
function beep(freq = 1250, ms = 90) {
  navigator.vibrate?.(ms);
  if (audio?.state !== 'running') return;
  const o = audio.createOscillator(), g = audio.createGain(), t = audio.currentTime;
  o.frequency.value = freq;
  g.gain.setValueAtTime(0.25, t);
  g.gain.exponentialRampToValueAtTime(0.001, t + ms / 1000);
  o.connect(g).connect(audio.destination);
  o.start(t); o.stop(t + ms / 1000);
}

/* Dialogs: resolves with the pressed button's value, or '' when dismissed */
document.querySelectorAll('dialog').forEach(d => {
  d.addEventListener('click', e => {
    if (e.target === d || e.target.closest('[data-close]')) d.close('');
  });
});
function ask(id) {
  const d = $(id);
  d.returnValue = '';
  d.showModal();
  return new Promise(r => d.addEventListener('close', () => r(d.returnValue), { once: true }));
}
async function askJobName(title, ok, value = '') {
  $('#job-dialog-title').textContent = title;
  $('#job-dialog-ok').textContent = ok;
  $('#job-name').value = value;
  return (await ask('#job-dialog')) === 'ok' ? $('#job-name').value.trim() : null;
}
function confirmDelete(title, text) {
  $('#confirm-title').textContent = title;
  $('#confirm-text').textContent = text;
  return ask('#confirm-dialog').then(v => v === 'ok');
}

/* Data */
let job = null, photos = [];
const saveFailed = () => toast('Could not save. The phone may be out of storage: free some space and try again.');
async function save(j = job) {
  j.updatedAt = Date.now();
  try { await db.putJob(j); } catch (e) { console.error(e); saveFailed(); }
}
const list = cat => (job.items[cat] ??= []);
function where(code) {
  for (const c of CATEGORIES) {
    const i = list(c.id).indexOf(code);
    if (i >= 0) return `${c.name} ${i + 1}`;
  }
}
const jobTitle = j => j.name || 'Job without number';
const dateText = ms => new Date(ms).toLocaleDateString('en-AU', { weekday: 'short', day: 'numeric', month: 'short' });
const itemCount = j => CATEGORIES.reduce((n, c) => n + (j.items[c.id]?.length ?? 0), 0);

/* Navigation: the phone's Back button works on every screen */
let leave = () => {}, version = 0;
const urls = new Set();
function objectUrl(blob) { const u = URL.createObjectURL(blob); urls.add(u); return u; }
function go(hash) {
  history.pushState({ d: (history.state?.d ?? 0) + 1 }, '', hash);
  render();
}
function back(parent) {
  if (history.state?.d > 0) return history.back();
  history.replaceState({ d: 0 }, '', parent);
  render();
}
addEventListener('popstate', () => {
  document.querySelectorAll('dialog[open]').forEach(d => d.close(''));
  render();
});

async function render() {
  const mine = ++version;
  leave(); leave = () => {};
  const [, , id, screen, arg] = location.hash.split('/');
  try {
    if (id && job?.id !== id) { // keep the open job in memory so quick screen changes never lose a scan
      const [j, p] = await Promise.all([db.getJob(id), db.jobPhotos(id)]);
      if (mine !== version) return;
      job = j; photos = p;
    } else if (!id) job = null;
    const jobs = id && job ? null : await db.allJobs();
    if (mine !== version) return;
    urls.forEach(URL.revokeObjectURL); urls.clear();
    scrollTo(0, 0);
    if (!job) homeScreen(jobs);
    else if (screen === 'scan' && CATEGORIES.some(c => c.id === arg)) scanScreen(CATEGORIES.find(c => c.id === arg));
    else if (screen === 'photos' && KINDS[arg]) photoScreen(arg);
    else if (screen === 'send') sendScreen();
    else jobScreen();
  } catch (e) {
    console.error(e);
    app.innerHTML = `<main class="page"><h1>Saved jobs could not be opened</h1>
      <p>Close other Job Scan tabs and reload. Private browsing can also block saving.</p>
      <button class="btn primary" onclick="location.reload()">Reload</button></main>`;
  }
}
const on = (sel, fn) => app.querySelectorAll(sel).forEach(el => el.addEventListener('click', () => fn(el.dataset, el)));

/* Home */
function homeScreen(jobs) {
  app.innerHTML = `
    <header class="bar"><h1>Jobs</h1></header>
    <main class="page has-footer">
      ${jobs.length ? `<ul class="sheet">${jobs.map(j => `
        <li><button class="row" data-id="${j.id}">
          <span class="row-main"><b>${esc(jobTitle(j))}</b><small>${dateText(j.createdAt)}</small></span>
          <span class="row-side">${plural(itemCount(j), 'serial')}</span>${icon('chevron')}
        </button></li>`).join('')}</ul>`
      : `<div class="empty"><h2>No jobs yet</h2><p>Start a job to scan its serial numbers and take its photos. Everything is saved on this phone.</p></div>`}
    </main>
    <footer class="foot"><button class="btn primary" id="new">New job</button></footer>`;
  on('.row', d => go(`#/job/${d.id}`));
  on('#new', async () => {
    const name = await askJobName('New job', 'Create job');
    if (name === null) return;
    const now = Date.now();
    const j = { id: now.toString(36) + Math.random().toString(36).slice(2, 7), name, createdAt: now, updatedAt: now, items: {} };
    try { await db.putJob(j); } catch (e) { console.error(e); return saveFailed(); }
    navigator.storage?.persist?.();
    go(`#/job/${j.id}`);
  });
}

/* Job */
function jobScreen() {
  const qty = n => `<span class="qty${n ? ' done' : ''}">${n || ''}</span>`;
  const row = (attr, name, ic, n, unit) => `
    <li><button class="row" ${attr} aria-label="${name}, ${plural(n, unit)}">
      ${icon(ic)}<span class="row-main"><b>${name}</b></span>${qty(n)}
    </button></li>`;
  app.innerHTML = `
    <header class="bar">
      <button class="icon-btn" id="back" aria-label="Back to jobs">${icon('back')}</button>
      <h1>${esc(jobTitle(job))}</h1>
      <button class="icon-btn" id="rename" aria-label="Change job number">${icon('edit')}</button>
      <button class="icon-btn" id="delete" aria-label="Delete job">${icon('trash')}</button>
    </header>
    <main class="page has-footer">
      <h2>Serial numbers</h2>
      <ul class="sheet">${CATEGORIES.map(c => row(`data-cat="${c.id}"`, c.name, 'scan', list(c.id).length, 'serial')).join('')}</ul>
      <h2>Photos</h2>
      <ul class="sheet">${Object.entries(KINDS).map(([k, n]) => row(`data-kind="${k}"`, n, 'camera', photos.filter(p => p.kind === k).length, 'photo')).join('')}</ul>
    </main>
    <footer class="foot"><button class="btn primary" id="send">Finish and post</button></footer>`;
  on('#back', () => back('#/'));
  on('[data-cat]', d => { wakeSound(); go(`#/job/${job.id}/scan/${d.cat}`); });
  on('[data-kind]', d => go(`#/job/${job.id}/photos/${d.kind}`));
  on('#send', () => go(`#/job/${job.id}/send`));
  on('#rename', async () => {
    const name = await askJobName('Change job number', 'Save', job.name);
    if (name === null) return;
    job.name = name;
    await save(); render();
  });
  on('#delete', async () => {
    const ok = await confirmDelete(`Delete ${jobTitle(job)}?`,
      `${plural(itemCount(job), 'serial')} and ${plural(photos.length, 'photo')} will be removed from this phone. This cannot be undone.`);
    if (!ok) return;
    await db.deleteJob(job.id);
    back('#/');
    toast('Job deleted');
  });
}

/* Camera shared by the scan and photo screens */
function cameraError(e) {
  if (e?.name === 'NotAllowedError') return ['Camera access is off', 'Allow the camera for this site in the browser settings, then try again.'];
  if (e?.name === 'NotFoundError') return ['No camera found', 'Open Job Scan on a phone to use the camera.'];
  if (e?.name === 'NotReadableError') return ['The camera is busy', 'Close other apps using the camera, then try again.'];
  if (e?.name === 'NotSupportedError') return ['The camera needs a secure page', 'Open Job Scan from its https:// address.'];
  return ['The camera did not start', 'Try again, or restart the browser.'];
}
function runCamera(size, onReady) {
  const video = $('video', app), box = $('#cam-error', app), tools = $('#cam-tools', app);
  let cam = null, token = 0, stopReady;
  function stop() { token++; stopReady?.(); stopReady = null; cam?.stop(); cam = null; tools.innerHTML = ''; }
  async function start() {
    stop();
    const mine = token;
    box.hidden = true;
    try {
      const c = await openCamera(video, size);
      if (mine !== token) return c.stop();
      cam = c;
      showTools();
      stopReady = onReady?.(video);
    } catch (e) {
      if (mine !== token) return;
      const [title, text] = cameraError(e);
      box.innerHTML = `<h2>${title}</h2><p>${text}</p><button class="btn primary">Try again</button>`;
      $('button', box).onclick = start;
      box.hidden = false;
    }
  }
  function showTools() {
    const { zoom, torch } = cam.caps;
    const steps = zoom ? [1, 2, 3].filter(z => z >= zoom.min && z <= zoom.max) : [];
    tools.innerHTML =
      (steps.length > 1 ? steps.map(z => `<button class="tool" data-zoom="${z}" aria-pressed="${z === 1}">${z}×</button>`).join('') : '') +
      (torch ? `<button class="tool" data-torch aria-pressed="false" aria-label="Light">${icon('torch')}</button>` : '');
    tools.onclick = async e => {
      const b = e.target.closest('button');
      if (!b || !cam) return;
      const isTorch = 'torch' in b.dataset, onNow = b.getAttribute('aria-pressed') === 'true';
      try {
        await cam.set(isTorch ? { torch: !onNow } : { zoom: +b.dataset.zoom });
        if (isTorch) b.setAttribute('aria-pressed', String(!onNow));
        else tools.querySelectorAll('[data-zoom]').forEach(x => x.setAttribute('aria-pressed', String(x === b)));
      } catch { toast(isTorch ? 'The light is not available' : 'Zoom is not available'); }
    };
  }
  const visible = () => (document.hidden ? stop() : start());
  document.addEventListener('visibilitychange', visible);
  start();
  return () => { document.removeEventListener('visibilitychange', visible); stop(); };
}

/* Scan */
function scanScreen(cat) {
  app.innerHTML = `
    <div class="cam-page">
      <header class="bar">
        <button class="icon-btn" id="back" aria-label="Back to job">${icon('back')}</button>
        <h1>${cat.name}</h1><span class="count" id="count"></span>
      </header>
      <div class="viewer">
        <video playsinline muted></video>
        <div class="frame" id="frame"></div>
        <div id="cam-tools" class="cam-tools"></div>
        <p class="hint" id="hint" aria-live="polite">Fit one barcode or QR code in the frame</p>
        <div class="choices" id="choices" hidden></div>
        <div id="cam-error" class="cam-error" hidden></div>
      </div>
      <div class="codes"><ol id="codes"></ol></div>
      <footer class="foot two">
        <button class="btn quiet" id="type">Type it</button>
        <button class="btn primary" id="done">Done</button>
      </footer>
    </div>`;
  const owner = job, codes = list(cat.id), frame = $('#frame'), hint = $('#hint'), choices = $('#choices');
  let scan, hintTimer, shown = '';
  const idle = hint.textContent;
  function say(text, tone = '') {
    clearTimeout(hintTimer);
    hint.textContent = text; hint.className = `hint ${tone}`;
    hintTimer = setTimeout(() => { hint.textContent = idle; hint.className = 'hint'; }, 1800);
  }
  function draw() {
    $('#count').textContent = codes.length;
    $('#codes').innerHTML = codes.map((c, i) => `
      <li value="${i + 1}"><span class="num">${i + 1}.</span><span class="code">${esc(c)}</span>
      <button class="icon-btn" data-i="${i}" aria-label="Remove ${esc(c)}">${icon('close')}</button></li>`).reverse().join('')
      || '<li class="none">Scanned serials appear here</li>';
  }
  function add(code) {
    if (job !== owner) return;
    const at = where(code);
    if (at) return say(`Already in ${at}`, 'warn');
    codes.push(code);
    save(owner); beep();
    if (!app.contains(frame)) return render();
    draw();
    $('.codes').scrollTop = 0;
    say(`Added number ${codes.length}`, 'ok');
    frame.classList.remove('hit'); void frame.offsetWidth; frame.classList.add('hit');
  }
  function offer(options) {
    const key = options.join('\n');
    if (key === shown) return;
    shown = key;
    choices.hidden = !options.length;
    hint.hidden = !!options.length;
    choices.innerHTML = options.length ? `<p>Which one is the serial?</p>${options.map(c => `<button data-code="${esc(c)}">${esc(c)}</button>`).join('')}` : '';
  }
  choices.onclick = e => {
    const code = e.target.closest('[data-code]')?.dataset.code;
    if (!code) return;
    scan?.picked(code); offer([]); add(code);
  };
  $('#codes').onclick = e => {
    const b = e.target.closest('[data-i]');
    if (!b) return;
    const i = +b.dataset.i, [gone] = codes.splice(i, 1);
    scan?.removed(gone);
    draw(); save();
    toast('Serial removed', () => {
      if (job !== owner || where(gone)) return;
      list(cat.id).splice(i, 0, gone);
      save();
      if (app.contains(frame)) draw(); else render();
    });
  };
  on('#back', () => back(`#/job/${job.id}`));
  on('#done', () => back(`#/job/${job.id}`));
  on('#type', async () => {
    $('#type-code').value = '';
    if ((await ask('#type-dialog')) !== 'ok') return;
    const code = cleanCode($('#type-code').value);
    if (code) add(code);
  });
  draw();
  leave = runCamera([1920, 1080], video => {
    scan = startScanning({
      video, frame, where,
      existing: () => codes,
      onAdd: add,
      onChoices: offer,
      onDuplicate: (at, isNew) => { if (isNew) beep(320, 160); say(`Already in ${at}`, 'warn'); },
      onError: () => toast('The code reader did not load. Check the connection and reopen this screen, or type the serial.'),
    });
    return () => { scan.stop(); offer([]); };
  });
}

/* Photos */
async function toJpeg(source, w, h) {
  const k = Math.min(1, 2560 / Math.max(w, h));
  const c = document.createElement('canvas');
  c.width = Math.round(w * k); c.height = Math.round(h * k);
  c.getContext('2d').drawImage(source, 0, 0, c.width, c.height);
  const blob = await new Promise(r => c.toBlob(r, 'image/jpeg', 0.88));
  if (!blob) throw new Error('Could not create photo');
  return blob;
}
async function addPhoto(owner, kind, blob) {
  const at = Math.max(Date.now(), (photos.at(-1)?.at ?? 0) + 1);
  const p = { id: `${owner}-${at.toString(36)}-${Math.random().toString(36).slice(2, 6)}`, jobId: owner, kind, blob, at };
  await db.putPhoto(p);
  if (job?.id === owner) photos.push(p);
}
function photoScreen(kind) {
  const owner = job.id;
  app.innerHTML = `
    <div class="cam-page">
      <header class="bar">
        <button class="icon-btn" id="back" aria-label="Back to job">${icon('back')}</button>
        <h1>${KINDS[kind]}</h1><span class="count" id="count"></span>
      </header>
      <div class="viewer photo">
        <video playsinline muted></video>
        <div id="cam-tools" class="cam-tools"></div>
        <button class="shutter" id="shutter" aria-label="Take photo" disabled></button>
        <div id="cam-error" class="cam-error" hidden></div>
      </div>
      <div class="strip" id="strip"></div>
      <footer class="foot two">
        <label class="btn quiet">From gallery<input type="file" id="files" accept="image/*" multiple></label>
        <button class="btn primary" id="done">Done</button>
      </footer>
    </div>`;
  const video = $('video', app), shutter = $('#shutter');
  const mine = () => photos.filter(p => p.kind === kind);
  const links = new Map();
  const link = p => { if (!links.has(p.id)) links.set(p.id, objectUrl(p.blob)); return links.get(p.id); };
  function draw() {
    if (!app.contains(shutter)) return;
    $('#count').textContent = mine().length;
    $('#strip').innerHTML = mine().map((p, i) => `<button data-id="${p.id}" aria-label="Open photo ${i + 1}"><img src="${link(p)}" alt=""></button>`).reverse().join('')
      || `<p>${kind === 'slip' ? 'Photograph the checked packing slip' : 'Photograph the pallet and the labels'}</p>`;
  }
  shutter.onclick = async () => {
    if (!video.videoWidth) return;
    shutter.disabled = true;
    video.classList.remove('flash'); void video.offsetWidth; video.classList.add('flash');
    navigator.vibrate?.(30);
    try { await addPhoto(owner, kind, await toJpeg(video, video.videoWidth, video.videoHeight)); draw(); }
    catch (e) { console.error(e); saveFailed(); }
    shutter.disabled = false;
  };
  $('#files').onchange = async e => {
    const files = [...e.target.files];
    e.target.value = '';
    let failed = 0;
    for (const f of files) {
      try {
        const bmp = await createImageBitmap(f);
        await addPhoto(owner, kind, await toJpeg(bmp, bmp.width, bmp.height));
        bmp.close();
        draw();
      } catch (err) { console.error(err); failed++; }
    }
    if (failed) toast(`${plural(failed, 'photo')} could not be added. Use JPG or PNG photos, and check the phone has free space.`);
  };
  $('#strip').onclick = async e => {
    const p = photos.find(x => x.id === e.target.closest('[data-id]')?.dataset.id);
    if (!p) return;
    $('#photo-full').src = link(p);
    if ((await ask('#photo-dialog')) !== 'delete') return;
    await db.deletePhoto(p.id);
    photos = photos.filter(x => x !== p);
    draw();
    toast('Photo deleted');
  };
  on('#back', () => back(`#/job/${owner}`));
  on('#done', () => back(`#/job/${owner}`));
  draw();
  leave = runCamera([3840, 2160], () => { shutter.disabled = false; return () => { shutter.disabled = true; }; });
}

/* Finish and post */
const BATCH = 10; // Android shares at most 10 files at a time
function sendScreen() {
  const text = buildMessage(job);
  const ordered = [...photos.filter(p => p.kind === 'slip'), ...photos.filter(p => p.kind === 'items')];
  const base = (job.name || 'job').replace(/[^\w-]+/g, '_');
  const files = ordered.map((p, i) => new File([p.blob], `${base}_${String(i + 1).padStart(2, '0')}_${p.kind}.jpg`, { type: 'image/jpeg' }));
  const batches = [];
  for (let i = 0; i < files.length; i += BATCH) batches.push(files.slice(i, i + BATCH));
  const canShare = !!files.length && !!navigator.canShare?.({ files: files.slice(0, 1) });
  const part = i => (batches.length > 1 ? ` (${i * BATCH + 1} to ${Math.min(files.length, (i + 1) * BATCH)})` : '');
  const missing = [];
  if (!text) missing.push('No serials scanned yet.');
  if (!photos.some(p => p.kind === 'slip')) missing.push('No packing slip photo yet.');
  if (!photos.some(p => p.kind === 'items')) missing.push('No item photos yet.');

  const shareButtons = label => batches.map((_, i) => `<button class="btn secondary" data-share="${i}" data-mode="${label}">${label === 'save' ? 'Save photos' : 'Share photos and message'}${part(i)}</button>`).join('');
  app.innerHTML = `
    <header class="bar">
      <button class="icon-btn" id="back" aria-label="Back to job">${icon('back')}</button>
      <h1>Post to Slack</h1>
    </header>
    <main class="page">
      ${missing.length ? `<p class="notice">${missing.join(' ')}</p>` : ''}
      <ol class="steps">
        <li><h2>Copy the message</h2>
          ${text ? `<pre id="message" tabindex="0">${esc(text)}</pre><button class="btn primary" id="copy">Copy message</button>` : '<p>Scan at least one serial to create the message.</p>'}
        </li>
        <li><h2>Save the photos to the phone</h2>
          ${files.length ? `<div class="grid">${ordered.map((p, i) => `<img src="${objectUrl(p.blob)}" alt="${KINDS[p.kind]} photo ${i + 1}">`).join('')}</div>
            ${isIOS && canShare ? `<p>Choose “Save Images” in the menu that opens.</p>${shareButtons('save')}` : `<button class="btn secondary" id="save">Save ${plural(files.length, 'photo')}</button>`}`
          : '<p>Take the photos first.</p>'}
        </li>
        <li><h2>Reply in the Slack thread</h2><p>Open the packing slip thread, paste the message, then tap + and pick the photos.</p></li>
      </ol>
      ${canShare ? `<section class="alt"><h2>Or send it all from here</h2>
        <p>Pick Slack in the menu, then choose the channel or person. The message is copied too, in case Slack leaves it out.</p>
        ${shareButtons('share')}</section>` : ''}
    </main>`;
  on('#back', () => back(`#/job/${job.id}`));
  on('#copy', async (_, b) => {
    try {
      await navigator.clipboard.writeText(text);
      b.textContent = 'Message copied';
      setTimeout(() => { b.textContent = 'Copy message'; }, 2500);
    } catch {
      getSelection().selectAllChildren($('#message'));
      toast('The browser blocked copying. The message is selected: copy it from the menu.');
    }
  });
  on('#save', async (_, b) => {
    b.disabled = true;
    for (const f of files) {
      const a = document.createElement('a'), u = URL.createObjectURL(f);
      a.href = u; a.download = f.name; a.click();
      setTimeout(() => URL.revokeObjectURL(u), 60000);
      await new Promise(r => setTimeout(r, 350));
    }
    b.disabled = false;
    toast('Photos sent to Downloads. If only one arrives, allow multiple downloads and save again.');
  });
  on('[data-share]', async d => {
    const withText = d.mode === 'share' && d.share === '0' && text;
    if (withText) navigator.clipboard?.writeText(text).catch(() => {});
    try { await navigator.share({ files: batches[+d.share], ...(withText && { text }) }); }
    catch (e) { if (e.name !== 'AbortError') { console.error(e); toast('Sharing did not work. Use the steps above instead.'); } }
  });
}

render();
if ('serviceWorker' in navigator) navigator.serviceWorker.register('sw.js').catch(console.error);
