import { CAMERAS, Film, makeStamp, printPhoto } from './film.js';

const $ = id => document.getElementById(id);
const wait = ms => new Promise(r => setTimeout(r, ms));
const video = $('video');

/* ---------- settings ---------- */
const prefs = { cam: 'sunday', date: true, timer: 0, tune: {} };
try { Object.assign(prefs, JSON.parse(localStorage.getItem('fogbox') || '{}')); } catch {}
if (!CAMERAS[prefs.cam]) prefs.cam = 'sunday';
const keep = () => { try { localStorage.setItem('fogbox', JSON.stringify(prefs)); } catch {} };
const tuneOf = id => ({ ...CAMERAS[id].tune, ...prefs.tune[id] });

let toastTimer;
function toast(text) {
  // An open dialog sits above everything else on the page, so the message goes inside it.
  ([...document.querySelectorAll('dialog[open]')].pop() || document.body).append($('toast'));
  $('toast').textContent = text; $('toast').classList.add('on');
  clearTimeout(toastTimer); toastTimer = setTimeout(() => $('toast').classList.remove('on'), 3200);
}

/* ---------- the roll, kept in IndexedDB ---------- */
let dbp;
const db = () => dbp ??= new Promise((ok, no) => {
  const r = indexedDB.open('fogbox', 1);
  r.onupgradeneeded = () => r.result.createObjectStore('photos', { keyPath: 'id' });
  r.onsuccess = () => ok(r.result);
  r.onerror = () => { dbp = null; no(r.error); };
});
const store = async (mode, act) => {
  const d = await db();
  return new Promise((ok, no) => {
    const t = d.transaction('photos', mode), r = act(t.objectStore('photos'));
    t.oncomplete = () => ok(r.result); t.onerror = t.onabort = () => no(t.error);
  });
};
const putPhoto = p => store('readwrite', s => s.put(p));
const getPhoto = id => store('readonly', s => s.get(id));
const allIds = () => store('readonly', s => s.getAllKeys());

/* ---------- developing ---------- */
const lab = new Film(document.createElement('canvas'));
const toBlob = (c, q = 0.93) => new Promise((ok, no) => c.toBlob(b => b ? ok(b) : no(new Error('Could not make the photo')), 'image/jpeg', q));

function frameSize(cam, sw, sh, tall, long) {
  const ratio = tall ? 1 / cam.ratio : cam.ratio;
  const crop = sw / sh > ratio ? [sh * ratio, sh] : [sw, sw / ratio];
  const k = Math.min(long, lab.maxSize, Math.max(...crop)) / Math.max(...crop);
  return crop.map(n => Math.max(2, Math.round(n * k)));
}

// The untouched original is kept, so a photo can be developed again with any camera.
async function develop(photo, source) {
  const cam = CAMERAS[photo.cam];
  let url;
  if (!source) {
    source = new Image(); url = URL.createObjectURL(photo.original);
    source.src = url; await source.decode();
  }
  const sw = source.naturalWidth || source.width, sh = source.naturalHeight || source.height;
  // Small sources are enlarged a little so grain and date stay crisp.
  const [cw, ch] = frameSize(cam, sw, sh, photo.tall, cam.long);
  const up = Math.max(1, Math.min(2, 1600 / Math.max(cw, ch))), w = Math.round(cw * up), h = Math.round(ch * up);
  lab.render(source, sw, sh, w, h, cam, photo.tune, {
    ev: photo.ev, seed: photo.seed, leak: photo.leak,
    stamp: photo.date ? makeStamp(cam.stamp, w, h, new Date(photo.when)) : null,
  });
  if (url) URL.revokeObjectURL(url);
  if (lab.lost) throw new Error('Graphics were interrupted');
  const out = printPhoto(lab.canvas, cam);
  photo.image = await toBlob(out);
  const t = document.createElement('canvas'), k = 360 / Math.min(out.width, out.height);
  t.width = out.width * k; t.height = out.height * k;
  t.getContext('2d').drawImage(out, 0, 0, t.width, t.height);
  photo.thumb = await toBlob(t, 0.8);
  return photo;
}

const rollLeak = camId => Math.random() < tuneOf(camId).leaks ? 0.55 + Math.random() * 0.45 : 0;

async function addPhoto(canvas, tall, ev) {
  const photo = {
    id: Date.now(), when: Date.now(), cam: prefs.cam, tune: tuneOf(prefs.cam), ev, tall,
    date: prefs.date, seed: Math.random(), leak: rollLeak(prefs.cam), original: await toBlob(canvas, 0.94),
  };
  await develop(photo, canvas);
  await putPhoto(photo);
  navigator.storage?.persist?.().catch(() => {});
  setLast(photo);
  return photo;
}

let lastUrl;
function setLast(photo) {
  if (lastUrl) URL.revokeObjectURL(lastUrl);
  lastUrl = photo && URL.createObjectURL(photo.thumb);
  $('last').style.backgroundImage = lastUrl ? `url(${lastUrl})` : '';
}
async function refreshLast() {
  const ids = await allIds();
  setLast(ids.length ? await getPhoto(ids[ids.length - 1]) : null);
}

/* ---------- camera ---------- */
const film = new Film($('view'));
let stream = null, facing = 'environment', starting = false, flash = false, busy = false, counting = 0;
const canTorch = () => !!stream?.getVideoTracks()[0]?.getCapabilities?.().torch;
const torch = on => stream.getVideoTracks()[0].applyConstraints({ advanced: [{ torch: on }] }).catch(() => {});

async function startCamera() {
  if (starting) return;
  starting = true;
  try {
    stopCamera();
    if (!navigator.mediaDevices?.getUserMedia) throw Object.assign(new Error(), { name: 'Insecure' });
    stream = await navigator.mediaDevices.getUserMedia({
      audio: false, video: { facingMode: facing, width: { ideal: 1920 }, height: { ideal: 1440 } },
    });
    video.srcObject = stream;
    await video.play();
    $('start').hidden = true;
    $('flash').hidden = !(facing === 'user' || canTorch());
  } catch (e) {
    stopCamera();
    $('start').hidden = false;
    $('why').textContent = {
      NotAllowedError: 'The camera is blocked. Allow it for this site in Safari’s website settings, then try again.',
      NotFoundError: 'No camera found here. You can still use a photo.',
      NotReadableError: 'Another app is using the camera. Close it and try again.',
      Insecure: 'The camera only works on a secure (https) address.',
    }[e.name] || 'The camera did not start. Try again.';
  } finally { starting = false; }
}
function stopCamera() { stream?.getTracks().forEach(t => t.stop()); stream = null; video.srcObject = null; }

document.addEventListener('visibilitychange', () => {
  if (document.hidden) { if (counting % 2) counting++; $('count').textContent = ''; if (stream) { stopCamera(); film.resume = true; } }
  else if (film.resume) { film.resume = false; startCamera(); }
});

/* ---------- viewfinder ---------- */
const isTall = () => innerHeight >= innerWidth;
function layout() {
  const cam = CAMERAS[prefs.cam], box = $('stage').getBoundingClientRect(), p = $('print'), v = $('view');
  const r = isTall() ? 1 / cam.ratio : cam.ratio;
  // The paper border is measured against the picture width, as in printPhoto.
  const m = cam.frame ? 0.065 : 0, foot = cam.frame ? 0.235 : 0;
  const w = Math.max(40, Math.min(box.width / (1 + 2 * m), box.height / (1 / r + m + foot))), h = w / r;
  p.classList.toggle('paper', cam.frame);
  p.style.width = w * (1 + 2 * m) + 'px'; p.style.height = h + w * (m + foot) + 'px';
  Object.assign(v.style, cam.frame ? { left: w * m + 'px', top: w * m + 'px', width: w + 'px', height: h + 'px' } : { left: '', top: '', width: '', height: '' });
  const d = Math.min(devicePixelRatio || 1, 2, 1000 / Math.max(w, h));
  view.w = Math.round(w * d); view.h = Math.round(h * d); view.stamp = undefined;
}
const view = { w: 300, h: 400, stamp: undefined, minute: -1, at: 0 };

function draw(now) {
  requestAnimationFrame(draw);
  if (now - view.at < 31 || !stream || video.readyState < 2 || busy) return;
  if ($('rollBox').open || $('photoBox').open) return;
  view.at = now;
  const cam = CAMERAS[prefs.cam], minute = Math.floor(Date.now() / 60000);
  if (view.stamp === undefined || minute !== view.minute) {
    view.minute = minute;
    view.stamp = prefs.date ? makeStamp(cam.stamp, view.w, view.h, new Date()) : null;
  }
  film.render(video, video.videoWidth, video.videoHeight, view.w, view.h, cam, tuneOf(prefs.cam), {
    ev: +$('ev').value, seed: Math.floor(now / 80) % 97 / 97, mirror: facing === 'user', stamp: view.stamp,
  });
}

/* ---------- shutter ---------- */
let audio;
function click() {
  try {
    audio ??= new (window.AudioContext || window.webkitAudioContext)();
    audio.resume();
    const t = audio.currentTime;
    for (const [at, freq, vol] of [[0, 2600, 0.5], [0.07, 1300, 0.35]]) {
      const n = audio.createBuffer(1, 1400, audio.sampleRate), d = n.getChannelData(0);
      for (let i = 0; i < d.length; i++) d[i] = (Math.random() * 2 - 1) * Math.exp(-i / 170);
      const s = audio.createBufferSource(), f = audio.createBiquadFilter(), g = audio.createGain();
      s.buffer = n; f.type = 'bandpass'; f.frequency.value = freq; g.gain.value = vol;
      s.connect(f).connect(g).connect(audio.destination); s.start(t + at);
    }
  } catch {}
}

async function shoot() {
  if (counting % 2) { counting++; $('count').textContent = ''; return; } // a second tap cancels the timer
  if (busy) return;
  if (!stream) return startCamera();
  if (prefs.timer) {
    const mine = ++counting;
    for (let s = prefs.timer; s > 0; s--) {
      $('count').textContent = s; await wait(1000);
      if (counting !== mine) return;
    }
    counting++; $('count').textContent = '';
  }
  if (!stream || video.readyState < 2) return;
  busy = true;
  const lit = flash && !$('flash').hidden;
  try {
    // Give the phone a moment to adjust its exposure to the light.
    if (lit) { if (facing === 'user') $('white').classList.add('on'); else await torch(true); await wait(500); }
    const c = document.createElement('canvas');
    c.width = video.videoWidth; c.height = video.videoHeight;
    c.getContext('2d').drawImage(video, 0, 0);
    click();
    if (!lit) { $('white').style.background = '#000'; $('white').classList.add('on'); setTimeout(unwhite, 90); }
    if (lit) { if (facing !== 'user') torch(false); unwhite(); }
    await addPhoto(c, isTall(), +$('ev').value);
  } catch (e) { fail(e); } finally { unwhite(); busy = false; }
}
function unwhite() { $('white').classList.remove('on'); $('white').style.background = ''; }
function fail(e) {
  console.error(e);
  toast(e?.name === 'QuotaExceededError' ? 'Your phone is out of space for new photos.' : 'That photo did not come out. Try again.');
}

/* ---------- import ---------- */
$('import').onclick = $('importStart').onclick = () => $('file').click();
$('file').onchange = async () => {
  const f = $('file').files[0]; $('file').value = '';
  if (!f || busy) return;
  busy = true; toast('Developing…');
  const url = URL.createObjectURL(f);
  try {
    const i = new Image(); i.src = url; await i.decode();
    const k = Math.min(1, 3000 / Math.max(i.naturalWidth, i.naturalHeight)), c = document.createElement('canvas');
    c.width = Math.round(i.naturalWidth * k); c.height = Math.round(i.naturalHeight * k);
    c.getContext('2d').drawImage(i, 0, 0, c.width, c.height);
    const p = await addPhoto(c, c.height >= c.width, 0);
    if ($('rollBox').open) await fillGrid();
    $('toast').classList.remove('on');
    openPhoto(p);
  } catch (e) { fail(e); } finally { URL.revokeObjectURL(url); busy = false; }
};

/* ---------- roll and photo ---------- */
let gridUrls = [], current = null, bigUrl, working = false;
async function fillGrid() {
  const ids = (await allIds()).reverse();
  gridUrls.forEach(URL.revokeObjectURL); gridUrls = [];
  $('grid').replaceChildren(); $('empty').hidden = ids.length > 0;
  for (const id of ids) {
    const p = await getPhoto(id);
    if (!p) continue;
    const b = document.createElement('button'), i = new Image(), u = URL.createObjectURL(p.thumb);
    gridUrls.push(u); i.src = u; i.alt = `${CAMERAS[p.cam].name}, ${new Date(p.when).toLocaleString('en-GB')}`;
    b.append(i); b.onclick = async () => openPhoto(await getPhoto(id)); $('grid').append(b);
  }
}
$('roll').onclick = async () => { try { await fillGrid(); $('rollBox').showModal(); } catch (e) { console.error(e); toast('Could not open your roll. Private browsing can block it.'); } };

function showBig() {
  if (bigUrl) URL.revokeObjectURL(bigUrl);
  bigUrl = URL.createObjectURL(current.image); $('big').src = bigUrl;
  mark($('redo'), current.cam);
}
function openPhoto(p) {
  if (!p) return;
  current = p; showBig(); $('bin').textContent = 'Delete';
  if (!$('photoBox').open) $('photoBox').showModal();
}
async function redevelop(change) {
  if (working) return;
  working = true; $('save').disabled = true; document.querySelector('.big').classList.add('busy');
  try {
    const next = await develop({ ...current, ...change });
    await putPhoto(next); current = next; showBig(); refreshLast();
    if ($('rollBox').open) fillGrid();
  } catch (e) { fail(e); }
  working = false; $('save').disabled = false; document.querySelector('.big').classList.remove('busy');
}
$('leak').onclick = () => redevelop({ seed: Math.random(), leak: 0.6 + Math.random() * 0.4 });
$('bin').onclick = async () => {
  if ($('bin').textContent === 'Delete') { $('bin').textContent = 'Tap again to delete'; return; }
  try {
    await store('readwrite', s => s.delete(current.id));
    $('photoBox').close(); refreshLast(); if ($('rollBox').open) fillGrid();
  } catch (e) { console.error(e); toast('Could not delete that photo.'); }
};
$('save').onclick = async () => {
  const file = new File([current.image], `fogbox-${current.id}.jpg`, { type: 'image/jpeg' });
  if (navigator.canShare?.({ files: [file] })) {
    try { await navigator.share({ files: [file] }); return; } catch (e) { if (e.name === 'AbortError') return; }
  }
  const a = document.createElement('a'), u = URL.createObjectURL(file);
  a.href = u; a.download = file.name; a.click(); setTimeout(() => URL.revokeObjectURL(u), 30000);
};
document.querySelectorAll('[data-close]').forEach(b => b.onclick = () => b.closest('dialog').close());

/* ---------- controls ---------- */
const ICON = {
  sunday: '<rect x="3" y="8" width="50" height="26" rx="5" fill="#d8412b"/><path d="M3 22h50v7a5 5 0 0 1-5 5H8a5 5 0 0 1-5-5z" fill="#ffc531"/><rect x="8" y="12" width="11" height="7" rx="1.500" fill="#fff3dc"/><circle cx="31" cy="22" r="9" fill="#2a1512"/><circle cx="31" cy="22" r="4" fill="#8d6a5c"/><rect x="42" y="4" width="7" height="5" rx="1" fill="#ffc531"/>',
  pocket: '<rect x="4" y="7" width="48" height="27" rx="4" fill="#e9eaf1"/><rect x="4" y="7" width="13" height="27" rx="4" fill="#9a9db3"/><circle cx="34" cy="21" r="10" fill="#6a6d86"/><circle cx="34" cy="21" r="6" fill="#1b1c33"/><circle cx="36" cy="19" r="1.800" fill="#aab0ff"/><rect x="20" y="10" width="7" height="4" rx="1" fill="#fff"/><rect x="8" y="4" width="10" height="4" rx="1.500" fill="#6a6d86"/>',
  square: '<path d="M10 14 16 4h24l6 10z" fill="#e8e2d0"/><rect x="6" y="13" width="44" height="17" rx="3" fill="#fbf7ea"/><circle cx="28" cy="18" r="8" fill="#173a4a"/><circle cx="28" cy="18" r="4" fill="#5d9db5"/><rect x="11" y="16" width="5" height="5" rx="1" fill="#e4483a"/><path d="M14 30h28v6H14z" fill="#fff"/>',
};
const mark = (box, id) => box.querySelectorAll('button').forEach(b => b.setAttribute('aria-pressed', b.value === id));
function cameraButtons(box, pick) {
  for (const [id, c] of Object.entries(CAMERAS)) {
    const b = document.createElement('button');
    b.value = id; b.innerHTML = `<svg viewBox="0 0 56 38" aria-hidden="true">${ICON[id]}</svg>${c.name}<small>${c.kind}</small>`;
    b.onclick = () => pick(id); box.append(b);
  }
}
function setCam(id) {
  prefs.cam = id; keep();
  document.body.dataset.cam = id; mark($('cams'), id);
  $('date').hidden = !CAMERAS[id].stamp;
  document.querySelector('[name=theme-color]').content = getComputedStyle(document.body).getPropertyValue('--shell').trim();
  layout();
}
cameraButtons($('cams'), setCam);
cameraButtons($('redo'), id => redevelop({ cam: id, tune: tuneOf(id), leak: rollLeak(id) }));

$('on').onclick = startCamera;
$('shoot').onclick = shoot;
$('flip').onclick = () => { if (busy || starting) return; facing = facing === 'user' ? 'environment' : 'user'; startCamera(); };
$('flash').onclick = () => { flash = !flash; $('flash').setAttribute('aria-pressed', flash); };
const showTimer = () => { $('timer').textContent = prefs.timer ? `Timer ${prefs.timer}s` : 'Timer off'; $('timer').setAttribute('aria-pressed', !!prefs.timer); };
$('timer').onclick = () => { prefs.timer = { 0: 3, 3: 10 }[prefs.timer] || 0; keep(); showTimer(); };
$('date').onclick = () => { prefs.date = !prefs.date; keep(); $('date').setAttribute('aria-pressed', prefs.date); view.stamp = undefined; };
$('ev').ondblclick = () => { $('ev').value = 0; };

const KNOBS = [['warmth', 'Warmth', -0.5, 0.5], ['contrast', 'Contrast', -0.2, 1], ['fade', 'Fade', 0, 0.2], ['colour', 'Colour', 0, 1.8], ['grain', 'Grain', 0, 0.4], ['glow', 'Glow', 0, 1.5], ['soft', 'Softness', -1.2, 1], ['vignette', 'Vignette', 0, 1], ['leaks', 'Light leaks', 0, 1]];
function fillKnobs() {
  $('tuneTitle').textContent = `Tune ${CAMERAS[prefs.cam].name}`;
  $('sliders').replaceChildren(...KNOBS.map(([k, name, min, max]) => {
    const l = document.createElement('label'), r = document.createElement('input'), o = document.createElement('output');
    Object.assign(r, { type: 'range', min, max, step: 0.01, value: tuneOf(prefs.cam)[k] });
    o.textContent = (+r.value).toFixed(2);
    r.oninput = () => { (prefs.tune[prefs.cam] ??= {})[k] = +r.value; o.textContent = (+r.value).toFixed(2); keep(); };
    l.append(name, r, o); return l;
  }));
}
$('tune').onclick = () => { fillKnobs(); $('tuneBox').showModal(); };
$('reset').onclick = () => { delete prefs.tune[prefs.cam]; keep(); fillKnobs(); };
$('copy').onclick = async () => {
  try { await navigator.clipboard.writeText(`${CAMERAS[prefs.cam].name}: ${JSON.stringify(tuneOf(prefs.cam))}`); toast('Copied. Paste it to Claude to make it the default.'); }
  catch { toast('Copying is blocked here.'); }
};

/* ---------- go ---------- */
showTimer(); $('date').setAttribute('aria-pressed', prefs.date); setCam(prefs.cam);
new ResizeObserver(layout).observe($('stage'));
refreshLast().catch(() => {});
requestAnimationFrame(draw);
navigator.permissions?.query({ name: 'camera' }).then(p => { if (p.state === 'granted') startCamera(); }).catch(() => {});
if ('serviceWorker' in navigator && location.protocol === 'https:') navigator.serviceWorker.register('sw.js').catch(() => {});
