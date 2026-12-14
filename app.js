import { processors } from './inference.js';
import { HUD } from './hud.js';

const $ = id => document.getElementById(id);
const feed = $('feed');
const hud = new HUD(feed, $('overlay'));
const action = $('action');
const panel = $('panel');
const filters = Array.from(document.querySelectorAll('[data-key]'));
const speeds = Array.from(document.querySelectorAll('[data-speed]'));
const prefs = {threshold: 45, speed: 15, pets: true, people: true, vehicles: true, animals: true};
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
  for (const button of speeds) button.setAttribute('aria-pressed', Number(button.dataset.speed) === prefs.speed);
  $('speed-hint').textContent = {
    8: 'Up to 8 FPS to reduce heat and battery use.',
    15: 'Up to 15 FPS for everyday use.',
    24: 'Up to 24 FPS. Uses more power and may warm your phone.'
  }[prefs.speed];
  $('pet-toggle').checked = prefs.pets;
  $('threshold').value = prefs.threshold;
  $('percent').textContent = prefs.threshold + '%';
  try { localStorage.setItem(storageKey, JSON.stringify(prefs)); } catch { /* private browsing */ }
}

try {
  const saved = JSON.parse(localStorage.getItem(storageKey));
  if (saved) {
    prefs.pets = saved.pets !== false;
    if ([8, 15, 24].includes(saved.speed)) prefs.speed = saved.speed;
    if (Number.isInteger(saved.threshold) && saved.threshold >= 25 && saved.threshold <= 90) {
      prefs.threshold = saved.threshold;
    }
    if (filters.some(b => saved[b.dataset.key] === true)) {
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
for (const button of speeds) {
  button.addEventListener('click', () => {
    prefs.speed = Number(button.dataset.speed);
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
  session.abort.abort();
  clearInterval(session.meter);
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
  const session = {abort: new AbortController(), passes: [], nextTime: 0, mediaTime: -1};
  current = session;
  const {signal} = session.abort;
  setState('loading', 'Starting camera');
  try {
    const stream = await navigator.mediaDevices.getUserMedia({
      video: {
        facingMode: /iPhone/.test(navigator.userAgent) ? {exact: 'environment'} : {ideal: 'environment'},
        width: {ideal: 1280}, height: {ideal: 720}, frameRate: {ideal: 30, max: 30}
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
  } catch (error) {
    return stop(session, cameraProblem(error));
  }
  setState('loading', 'Loading detector');
  // Share the first offline download instead of immediately fetching a
  // second copy of the same model. Online use also works without a cache.
  if (!navigator.serviceWorker?.controller) await Promise.race([offline, wait(25000)]);
  if (signal.aborted) return;
  session.options = processors(signal);
  await useNextProcessor(session);
}

async function useNextProcessor(session) {
  const {signal} = session.abort;
  if (signal.aborted) return;
  hud.clear();
  clearInterval(session.meter);
  session.passes = [];
  $('rate').textContent = '--';
  setState('loading', 'Starting detector');
  const {value: runner} = await session.options.next();
  if (signal.aborted) return;
  if (!runner) {
    return stop(session, ['Detector unavailable', 'Check your connection and reload in Safari. WebGL and WebAssembly are required.']);
  }
  session.runner = runner;
  $('processor').textContent = runner.delegate + (runner.background ? ' · Worker' : '');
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
  if (!width || !height || feed.readyState < 2 || session.mediaTime === mediaTime ||
      now < session.nextTime - 3) {
    schedule(session);
    return;
  }
  // Keep fractional cadence (e.g. 24 passes on a 30 Hz feed) without
  // queuing old frames or trying to catch up after a long pause.
  const interval = 1000 / prefs.speed;
  session.nextTime = session.nextTime && now - session.nextTime < interval
    ? session.nextTime + interval : now + interval;
  session.mediaTime = mediaTime;
  try {
    const check = prefs.animals && prefs.pets;
    const {results, petModel} = await session.runner.detect(feed, now, check);
    if (current !== session) return;
    $('pet-failure').hidden = !check || petModel;
    if (width === feed.videoWidth && height === feed.videoHeight && check === (prefs.animals && prefs.pets)) {
      hud.update(results, prefs);
      session.passes.push(performance.now());
    }
    schedule(session);
  } catch (error) {
    if (current !== session) return;
    console.warn('Frame processing failed. Trying another backend.', error);
    await useNextProcessor(session);
  }
}

action.addEventListener('click', () => current ? stop(current) : start());
document.addEventListener('visibilitychange', () => {
  if (document.hidden) stop(current);
});
window.addEventListener('pagehide', () => stop(current));
