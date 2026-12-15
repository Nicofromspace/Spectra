import { processors } from './inference.js';
import { HUD } from './hud.js';

const $ = id => document.getElementById(id);
const feed = $('feed');
const hud = new HUD(feed, $('overlay'));
const action = $('action');
const panel = $('panel');
const filters = Array.from(document.querySelectorAll('[data-key]'));
const modes = Array.from(document.querySelectorAll('[data-mode]'));
const prefs = {threshold: 45, mode: 'ultra', pets: true, people: true, vehicles: true, animals: true};
const storageKey = 'spectra:' + new URL('.', import.meta.url).pathname;
const standalone = () => navigator.standalone || matchMedia('(display-mode: standalone)').matches;
const wait = ms => new Promise(resolve => setTimeout(resolve, ms));
let current = null;
let toastTimer;

function notice(text) {
  clearTimeout(toastTimer);
  $('toast').textContent = text;
  $('toast').hidden = false;
  toastTimer = setTimeout(() => { $('toast').hidden = true; }, 2700);
}

function setState(state, headline = 'Camera standby', detail = '') {
  document.body.dataset.state = state;
  $('headline').textContent = headline;
  $('detail').textContent = detail;
  $('detail').hidden = !detail;
  const [icon, text] = {
    idle: ['camera', 'Start camera'], loading: ['close', 'Cancel'],
    error: ['camera', 'Try again'], live: ['stop', 'Stop camera']
  }[state];
  action.querySelector('use').setAttribute('href', '#' + icon);
  action.querySelector('span').textContent = text;
}

function updateControls() {
  for (const button of filters) button.setAttribute('aria-pressed', prefs[button.dataset.key]);
  for (const button of modes) button.setAttribute('aria-pressed', button.dataset.mode === prefs.mode);
  $('mode-hint').textContent = {
    fast: 'One 320 px scan per frame for faster updates.',
    balanced: 'One 448 px scan per frame for more detail.',
    ultra: 'Two 448 px scans per frame. Tap the camera view to move the detail scan for 5 seconds.'
  }[prefs.mode];
  $('pet-toggle').checked = prefs.pets;
  $('threshold').value = prefs.threshold;
  $('percent').textContent = prefs.threshold + '%';
  try { localStorage.setItem(storageKey, JSON.stringify(prefs)); } catch { /* private browsing */ }
}

try {
  const saved = JSON.parse(localStorage.getItem(storageKey));
  if (saved) {
    prefs.pets = saved.pets !== false;
    if (modes.some(b => b.dataset.mode === saved.mode)) prefs.mode = saved.mode;
    if (Number.isInteger(saved.threshold) && saved.threshold >= 25 && saved.threshold <= 90) {
      prefs.threshold = saved.threshold;
    }
    if (saved.mode && filters.some(b => saved[b.dataset.key] === true)) {
      for (const b of filters) prefs[b.dataset.key] = saved[b.dataset.key] !== false;
    }
  }
} catch { /* use defaults */ }
updateControls();

for (const button of filters) {
  button.addEventListener('click', () => {
    const key = button.dataset.key;
    if (prefs[key] && filters.filter(b => prefs[b.dataset.key]).length === 1) {
      return notice('Keep at least one detection type on.');
    }
    prefs[key] = !prefs[key];
    hud.clear();
    updateControls();
  });
}
for (const button of modes) {
  button.addEventListener('click', () => {
    const previous = prefs.mode;
    prefs.mode = button.dataset.mode;
    if (previous === prefs.mode) return;
    clearFocus();
    if (current?.processor && (previous === 'fast' || prefs.mode === 'fast')) {
      selectProcessor(current);
    }
    updateControls();
  });
}
$('pet-toggle').addEventListener('change', e => {
  prefs.pets = e.target.checked;
  hud.clear();
  updateControls();
});
$('threshold').addEventListener('input', e => {
  prefs.threshold = Number(e.target.value);
  hud.clear();
  updateControls();
});

// The flashlight is a one-session choice. Never store it with preferences
// or request camera access to populate the standby screen.
const torch = $('torch');
const lightToggle = $('light-toggle');
let lightOnStart = false;

function syncLight() {
  const light = current?.light;
  const on = light ? light.on : lightOnStart;
  torch.hidden = !light?.supported;
  torch.disabled = !!light?.busy;
  torch.setAttribute('aria-pressed', String(on));
  torch.title = on ? 'Turn off flashlight' : 'Turn on flashlight';
  lightToggle.checked = on;
  lightToggle.disabled = !!light && (!light.supported || light.busy);
  $('light-hint').textContent = !light ? 'Turn on with the rear camera for this session only.'
    : !light.supported ? 'Flashlight unavailable for this camera or browser.'
    : light.error || 'Use the flashlight button in the live view. It turns off when you stop.';
}

async function setLight(on) {
  const light = current?.light;
  if (!light) {
    lightOnStart = on;
    syncLight();
    return;
  }
  if (!light.supported || light.busy) return;
  if (light.error && $('toast').textContent === light.error) {
    clearTimeout(toastTimer);
    $('toast').hidden = true;
  }
  light.busy = true;
  light.error = '';
  syncLight();
  try {
    const track = light.track;
    // Preserve resolution and facing constraints. Some WebKit versions
    // return the preceding torch state from getSettings() after a change.
    const constraints = track.getConstraints?.() || {};
    await track.applyConstraints({...constraints, torch: on, advanced: [{torch: on}]});
    if (current?.light !== light) return;
    light.on = on;
  } catch {
    if (current?.light !== light) return;
    light.error = on ? 'Couldn’t turn on the flashlight.' : 'Couldn’t turn off the flashlight. Stop the camera to turn it off.';
    if (!panel.open) notice(light.error);
  } finally {
    light.busy = false;
    if (current?.light === light) syncLight();
  }
}

function connectLight(session, track) {
  let supported = false;
  try {
    const capability = track.getCapabilities?.().torch;
    const available = Array.isArray(capability) ? capability.includes(true)
      : capability ?? (typeof track.getSettings?.().torch === 'boolean');
    supported = !!available && typeof track.applyConstraints === 'function';
  } catch { /* The camera can still work without torch controls. */ }
  session.light = {track, supported, on: false, busy: false};
  syncLight();
  if (lightOnStart) {
    if (supported) setLight(true);
    else if (!panel.open) notice($('light-hint').textContent);
  }
  lightOnStart = false;
}

lightToggle.onchange = () => setLight(lightToggle.checked);
torch.onclick = () => setLight(!current?.light?.on);
syncLight();

function showPanel(help) {
  $('panel-title').textContent = help ? 'Full screen on iPhone' : 'Settings';
  $('guidance').hidden = !help;
  $('preferences').hidden = help;
  $('intro').textContent = 'Launch SPECTRA from your Home Screen to use the whole display without Safari controls.';
  $('install').hidden = !!standalone();
  if (!panel.open) panel.showModal();
  panel.scrollTop = 0;
}
$('dismiss').onclick = () => panel.close();
$('settings').onclick = () => showPanel(false);
$('install').onclick = () => showPanel(true);
$('back').onclick = () => showPanel(false);
panel.addEventListener('click', e => {
  const r = panel.getBoundingClientRect();
  if (e.target === panel && (e.clientX < r.left || e.clientX > r.right || e.clientY < r.top || e.clientY > r.bottom)) panel.close();
});

const fullscreen = $('fullscreen');
function syncFullscreen() {
  const active = !!document.fullscreenElement;
  fullscreen.hidden = !!standalone() && !active;
  fullscreen.setAttribute('aria-label', fullscreen.title = active ? 'Exit full screen' : 'Full screen');
  fullscreen.querySelector('use').setAttribute('href', active ? '#shrink' : '#expand');
}
syncFullscreen();
document.addEventListener('fullscreenchange', syncFullscreen);
fullscreen.onclick = async () => {
  try {
    if (document.fullscreenElement) await document.exitFullscreen();
    else if (document.fullscreenEnabled) await document.documentElement.requestFullscreen();
    else showPanel(true);
  } catch {
    if (/iPhone|iPad|iPod/.test(navigator.userAgent)) showPanel(true);
    else notice('Full screen is unavailable in this browser.');
  }
};

async function prepareOffline() {
  const status = $('offline');
  if (!navigator.serviceWorker) {
    status.textContent = 'Unsupported';
    return;
  }
  try {
    status.textContent = 'Downloading…';
    const registration = await navigator.serviceWorker.register('./sw.js', {scope: './'});
    const installing = registration.installing;
    if (installing && !registration.active) {
      await new Promise((resolve, reject) => {
        function check() {
          if (installing.state === 'activated') resolve();
          if (installing.state === 'redundant') reject(new Error('Offline installation failed'));
        }
        installing.addEventListener('statechange', check);
        check();
      });
    }
    const {active} = await navigator.serviceWorker.ready;
    const channel = new MessageChannel();
    const confirmed = new Promise(resolve => {
      channel.port1.onmessage = e => resolve(e.data);
    });
    active.postMessage('check-cache', [channel.port2]);
    const ok = await Promise.race([confirmed, wait(8000)]);
    channel.port1.close();
    status.textContent = ok ? 'Ready' : 'Incomplete';
  } catch {
    status.textContent = 'Unavailable';
  }
}
let offline = prepareOffline();
window.addEventListener('online', () => {
  if ($('offline').textContent !== 'Ready') offline = prepareOffline();
});

function stop(session, problem) {
  if (current !== session || !session) return;
  current = null;
  lightOnStart = false;
  syncLight();
  clearTimeout(toastTimer);
  $('toast').hidden = true;
  session.abort.abort();
  session.processor?.abort();
  clearFocus();
  clearInterval(session.meter);
  clearTimeout(session.resume);
  clearTimeout(session.interruption);
  cancelAnimationFrame(session.animation);
  if (session.videoFrame != null) feed.cancelVideoFrameCallback?.(session.videoFrame);
  session.stream?.getTracks().forEach(track => {
    track.onended = track.onmute = track.onunmute = null;
    track.stop();
  });
  feed.pause();
  feed.srcObject = null;
  hud.clear();
  $('rate').textContent = '--';
  $('processor').textContent = 'Auto';
  $('pet-failure').hidden = true;
  if (problem) setState('error', ...problem);
  else setState('idle');
}

function cameraProblem(error) {
  if (error.name === 'NotAllowedError' || error.name === 'SecurityError') {
    return ['Camera access blocked', 'Allow Camera in Safari’s Website Settings, then try again.'];
  }
  if (error.name === 'NotFoundError' || error.name === 'OverconstrainedError') {
    return ['No camera found', 'Open SPECTRA on a device with an available camera.'];
  }
  return ['Camera unavailable', 'Close other apps using the camera, then try again.'];
}

async function start() {
  if (!isSecureContext || !navigator.mediaDevices?.getUserMedia) {
    return setState('error', 'Camera unavailable', 'Open the published HTTPS site in Safari to use your camera.');
  }
  const session = {abort: new AbortController(), passes: [], mediaTime: -1};
  current = session;
  const {signal} = session.abort;
  setState('loading', 'Starting camera');
  try {
    const stream = await navigator.mediaDevices.getUserMedia({
      video: {
        facingMode: /iPhone/.test(navigator.userAgent) ? {exact: 'environment'} : {ideal: 'environment'},
        width: {ideal: 1920}, height: {ideal: 1080}, frameRate: {ideal: 30, max: 30}
      },
      audio: false
    });
    if (signal.aborted) {
      stream.getTracks().forEach(track => track.stop());
      return;
    }
    session.stream = stream;
    const track = stream.getVideoTracks()[0];
    track.onended = () => stop(session, ['Camera interrupted', 'Your camera was disconnected. Start again when it’s available.']);
    track.onmute = () => {
      clearTimeout(session.interruption);
      session.interruption = setTimeout(() => {
        if (track.muted) stop(session, ['Camera paused', 'Another app or a call may be using the camera.']);
      }, 3000);
    };
    track.onunmute = () => clearTimeout(session.interruption);
    feed.muted = true;
    feed.srcObject = stream;
    await feed.play();
    if (signal.aborted) return;
    connectLight(session, track);
  } catch (error) {
    return stop(session, cameraProblem(error));
  }
  setState('loading', 'Loading detector');
  // Share the first offline download instead of immediately fetching a
  // second copy of the same model. Online use also works without a cache.
  if (!navigator.serviceWorker?.controller) await Promise.race([offline, wait(25000)]);
  if (signal.aborted) return;
  await selectProcessor(session);
}

// Swap neural networks without requesting camera permission again.
async function selectProcessor(session) {
  session.processor?.abort();
  clearTimeout(session.resume);
  cancelAnimationFrame(session.animation);
  if (session.videoFrame != null) feed.cancelVideoFrameCallback?.(session.videoFrame);
  session.processor = new AbortController();
  session.runner = null;
  session.options = processors(session.processor.signal, prefs.mode === 'fast');
  await useNextProcessor(session);
}

async function useNextProcessor(session) {
  const {signal} = session.processor;
  if (signal.aborted) return;
  hud.clear();
  clearInterval(session.meter);
  session.passes = [];
  session.runner = null;
  session.warmed = false;
  $('rate').textContent = '--';
  $('processor').textContent = 'Loading…';
  setState('loading', 'Starting detector');
  const {value: runner} = await session.options.next();
  if (signal.aborted) return;
  if (!runner) {
    return stop(session, ['Detector unavailable', 'Check your connection and reload in Safari. WebGL and WebAssembly are required.']);
  }
  session.runner = runner;
  $('processor').textContent = runner.delegate + (runner.fast ? ' · Lite0' : ' · Lite2');
  if (runner.fast && prefs.mode !== 'fast') notice('Using the smaller detector on this device.');
  setState('live');
  hud.resize();
  session.meter = setInterval(() => {
    const start = performance.now() - 1000;
    session.passes = session.passes.filter(t => t > start);
    $('rate').textContent = String(session.passes.length);
  }, 500);
  schedule(session);
}

function schedule(session) {
  if (current !== session) return;
  if (feed.requestVideoFrameCallback) {
    session.videoFrame = feed.requestVideoFrameCallback((now, info) =>
      processFrame(session, now, info.presentedFrames ?? info.mediaTime));
  } else {
    session.animation = requestAnimationFrame(now => processFrame(session, now, feed.currentTime));
  }
}

async function processFrame(session, now, mediaTime) {
  if (current !== session) return;
  const width = feed.videoWidth, height = feed.videoHeight;
  if (!session.runner) return;
  if (!width || !height || feed.readyState < 2 || session.mediaTime === mediaTime ||
      (panel.open && !session.runner.background)) {
    schedule(session);
    return;
  }
  // Always use the newest presented frame, with one inference in flight.
  session.mediaTime = mediaTime;
  const runner = session.runner;
  const mode = prefs.mode;
  try {
    const check = prefs.animals && prefs.pets;
    const focus = mode === 'ultra' ? (session.focus ?? {x: .5, y: .5}) : null;
    const started = performance.now();
    const frame = hud.motion.capture(feed);
    const {results, petModel} = await runner.detect(feed, now, check, focus);
    if (current !== session || runner !== session.runner) return;
    const duration = performance.now() - started;
    // Some browsers mask a software GL driver. Ignore shader compilation
    // on the first frame, then try SIMD if GPU inference takes over 500 ms.
    if (runner.delegate === 'GPU' && session.warmed && duration > 500) {
      await useNextProcessor(session);
      return;
    }
    session.warmed = true;
    $('pet-failure').hidden = !check || petModel;
    if (width === feed.videoWidth && height === feed.videoHeight && check === (prefs.animals && prefs.pets)) {
      hud.update(results, prefs, frame);
      session.passes.push(performance.now());
    }
    // Give input, scrolling and paint a turn after a slow main-thread pass.
    if (!runner.background && duration > 70) {
      session.resume = setTimeout(() => schedule(session), Math.min(90, duration / 3));
    } else schedule(session);
  } catch (error) {
    if (current !== session || runner !== session.runner) return;
    console.warn('Frame processing failed. Trying another backend.', error);
    await useNextProcessor(session);
  }
}

let focusTimer;
const reticle = $('reticle');
function clearFocus() {
  clearTimeout(focusTimer);
  if (current) current.focus = null;
  reticle.hidden = true;
}

function focusDetail(event) {
  if (!current?.runner || document.body.dataset.state !== 'live' ||
      prefs.mode !== 'ultra' || event.target.closest('button, header, footer')) return;
  // Invert object-fit: cover so the tapped location maps to camera pixels.
  const {width, height} = feed.getBoundingClientRect();
  const vw = feed.videoWidth, vh = feed.videoHeight;
  if (!vw || !vh) return;
  const scale = Math.max(width/vw, height/vh);
  const x = event.clientX, y = event.clientY;
  current.focus = {x: .5 + (x-width/2)/(vw*scale), y: .5 + (y-height/2)/(vh*scale)};
  reticle.style.left = x + 'px';
  reticle.style.top = y + 'px';
  reticle.hidden = false;
  clearTimeout(focusTimer);
  focusTimer = setTimeout(clearFocus, 5000);
}
document.querySelector('main').addEventListener('click', focusDetail);
feed.addEventListener('resize', clearFocus);
window.addEventListener('resize', clearFocus);

action.addEventListener('click', () => current ? stop(current) : start());
document.addEventListener('visibilitychange', () => {
  if (document.hidden) stop(current);
});
window.addEventListener('pagehide', () => stop(current));
