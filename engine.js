// MediaPipe Tasks Vision 0.10.35. The detector localizes objects, then a
// smaller quantized ImageNet classifier can check individual animal crops.
import { ObjectDetector, ImageClassifier } from './vision.js';

const assets = name => new URL(name, import.meta.url).href;
const files = {
  wasmLoaderPath: assets('vision_wasm_internal.js'),
  wasmBinaryPath: assets('vision_wasm_internal.wasm')
};
const groups = {
  people: ['person'],
  vehicles: ['bicycle', 'car', 'motorcycle', 'airplane', 'bus', 'train', 'truck', 'boat'],
  animals: ['bird', 'cat', 'dog', 'horse', 'sheep', 'cow', 'elephant', 'bear', 'zebra', 'giraffe']
};
const classes = new Map(Object.entries(groups).flatMap(([key, labels]) =>
  labels.map(label => [label, key])
));

function surface(size) {
  const canvas = typeof document === 'undefined' ?
    new OffscreenCanvas(size, size) : document.createElement('canvas');
  canvas.width = canvas.height = size;
  return canvas;
}

export async function loadModel(delegate, canvas, fast = false) {
  const size = fast ? 320 : 448;
  const detector = await ObjectDetector.createFromOptions(files, {
    canvas,
    baseOptions: {modelAssetPath: assets(fast ? 'efficientdet-lite0.tflite' : 'efficientdet-lite2.tflite'), delegate},
    runningMode: 'VIDEO',
    categoryAllowlist: Array.from(classes.keys()),
    scoreThreshold: 0.20,
    maxResults: 40
  });
  let classifier;
  try {
    classifier = await ImageClassifier.createFromOptions(files, {
      canvas: surface(1),
      baseOptions: {modelAssetPath: assets('efficientnet-lite0.tflite'), delegate: 'CPU'},
      maxResults: 50
    });
  } catch (error) {
    console.warn('Pet classifier unavailable. Continuing with the detector.', error);
  }
  const input = surface(size).getContext('2d', {alpha: false});
  const crop = surface(224).getContext('2d', {alpha: false});
  return {
    size, clock: -1, detector, classifier, input, crop, tracks: [], lastCheck: -Infinity,
    close() {
      this.tracks = [];
      input.clearRect(0, 0, size, size);
      crop.clearRect(0, 0, 224, 224);
      try { classifier?.close(); } finally { detector.close(); }
    }
  };
}

function overlap(a, b) {
  const w = Math.min(a.x+a.w, b.x+b.w) - Math.max(a.x,b.x);
  const h = Math.min(a.y+a.h, b.y+b.h) - Math.max(a.y,b.y);
  if (w <= 0 || h <= 0) return 0;
  return w*h / (a.w*a.h + b.w*b.h - w*h);
}

// Prefer a nearly square patch with context. Clamp to the original pixels,
// never to the padded detector input. No camera images go into track state.
function checkPet(model, frame, box, w, h) {
  const side = 1.12 * Math.max(box.w*w, box.h*h);
  const sw = Math.min(w, side), sh = Math.min(h, side);
  const x = Math.min(w-sw, Math.max(0, (box.x+box.w/2)*w - sw/2));
  const y = Math.min(h-sh, Math.max(0, (box.y+box.h/2)*h - sh/2));
  model.crop.drawImage(frame, x, y, sw, sh, 0, 0, 224, 224);
  const {categories} = model.classifier.classify(model.crop.canvas).classifications[0];
  // ImageNet-1k zero-based indices, verified against the embedded labels:
  // Chihuahua through Mexican hairless, tabby through Egyptian cat.
  let dog = 0, cat = 0;
  for (const {index, score} of categories) {
    if (index >= 151 && index <= 268) dog += score;
    if (index >= 281 && index <= 285) cat += score;
  }
  // The INT8 scores are rounded individually, so sums may slightly exceed 1.
  if (Math.max(dog,cat) < .70 || Math.min(dog,cat) > .10) return null;
  return {label: dog > cat ? 'dog' : 'cat', score: Math.min(1, Math.max(dog,cat))};
}

const pets = new Set(['dog', 'cat']);
const candidates = new Set(['dog', 'cat', 'horse', 'cow', 'sheep', 'bear']);
function refine(model, results, frame, w, h, time) {
  const previous = new Set(model.tracks.filter(t => time - t.seen < 350));
  const tracks = [];
  for (const box of results) {
    if (!candidates.has(box.label) || Math.min(box.w*w,box.h*h) < 22) continue;
    let match, best = .4;
    for (const t of previous) {
      const similarity = overlap(t.box, box);
      if (similarity > best) { best = similarity; match = t; }
    }
    previous.delete(match);
    tracks.push({box, seen: time, checked: match?.checked ?? -Infinity,
      verdict: match?.verdict, anchor: match?.anchor});
  }
  model.tracks = tracks;

  // Bound extra work to one crop per pass. Give each animal a turn and
  // recheck a stationary pet about three times a second.
  if (time - model.lastCheck >= 100) {
    const due = tracks.filter(t => time - t.checked >= 310)
      .sort((a,b) => a.checked - b.checked || b.box.score - a.box.score)[0];
    if (due) {
      due.verdict = checkPet(model, frame, due.box, w, h);
      due.checked = model.lastCheck = time;
      due.anchor = {...due.box};
    }
  }
  for (const t of tracks) {
    const {box, verdict} = t;
    if (!verdict || time - t.checked > 550 || overlap(t.anchor, box) < .35) continue;
    if (!pets.has(box.label) && verdict.score < .80) continue;
    // Keep ordinary detector scores on agreement. For a correction or a
    // weak proposal rescued by the second model, report its species score.
    if (box.label !== verdict.label || box.score < .45) {
      box.label = verdict.label;
      box.score = verdict.score;
    }
  }
}

// Keep the live view and full-frame scan untouched. Only the detail pass
// can lift dark shadows. Measure on the small input, never at camera size.
const lift = Uint8ClampedArray.from({length: 256}, (_, i) => 255 * (i/255) ** .65);
function brightenIfDark(input, size) {
  const image = input.getImageData(0, 0, size, size);
  const pixels = image.data;
  let light = 0, count = 0;
  for (let y = 8; y < size; y += 16) {
    for (let x = 8; x < size; x += 16) {
      const i = 4 * (y * size + x);
      light += (pixels[i] + 2*pixels[i+1] + pixels[i+2]) / 4;
      count++;
    }
  }
  if (light >= count * 65) return;
  for (let i = 0; i < pixels.length; i += 4) {
    pixels[i] = lift[pixels[i]];
    pixels[i+1] = lift[pixels[i+1]];
    pixels[i+2] = lift[pixels[i+2]];
  }
  input.putImageData(image, 0, 0);
}

// Map detector coordinates back through both the square padding and the
// source crop. The HUD applies only the final object-fit: cover transform.
function scan(model, frame, time, w, h, focus) {
  const {size, input, detector} = model;
  const side = Math.min(w, h) * .85;
  const sw = focus ? side : w, sh = focus ? side : h;
  const sx = focus ? Math.min(w-sw, Math.max(0, focus.x*w - sw/2)) : 0;
  const sy = focus ? Math.min(h-sh, Math.max(0, focus.y*h - sh/2)) : 0;
  const scale = size / Math.max(sw, sh);
  const width = Math.round(sw*scale), height = Math.round(sh*scale);
  const left = Math.floor((size-width)/2), top = Math.floor((size-height)/2);
  if (!focus) {
    input.fillStyle = '#777';
    input.fillRect(0, 0, size, size);
  }
  input.drawImage(frame, sx, sy, sw, sh, left, top, width, height);
  if (focus) brightenIfDark(input, size);

  const results = [];
  // MediaPipe requires a strictly increasing timestamp even for two
  // different views of the same camera frame.
  model.clock = Math.max(Math.floor(time), model.clock + 1);
  for (const d of detector.detectForVideo(input.canvas, model.clock).detections) {
    const box = d.boundingBox;
    const category = d.categories[0];
    const group = classes.get(category.categoryName);
    if (!box || !group) continue;
    const x = Math.max(0, (box.originX-left)/width);
    const y = Math.max(0, (box.originY-top)/height);
    const right = Math.min(1, (box.originX+box.width-left)/width);
    const bottom = Math.min(1, (box.originY+box.height-top)/height);
    if (right <= x || bottom <= y) continue;
    // A cropped fragment at the edge can look like a separate object.
    if (focus && Math.min(x,y,1-right,1-bottom) < .015) continue;
    results.push({group, label: category.categoryName, score: category.score,
      x: (sx+x*sw)/w, y: (sy+y*sh)/h, w: (right-x)*sw/w, h: (bottom-y)*sh/h});
  }
  return results;
}

function mergeViews(wide, detail) {
  // Suppress duplicate boxes between passes without suppressing a rider
  // on a bicycle, or two people found together by the same pass.
  const combined = [...wide];
  for (const d of detail) {
    const matches = wide.filter(b => b.group === d.group &&
      overlap(d,b) > (d.label === b.label ? .40 : .60));
    if (matches.some(b => b.score >= d.score)) continue;
    for (const b of matches) {
      const i = combined.indexOf(b);
      if (i !== -1) combined.splice(i,1);
    }
    combined.push(d);
  }
  return combined;
}

export function detect(model, frame, time, checkAnimals = true, focus = null) {
  const w = frame.videoWidth || frame.width, h = frame.videoHeight || frame.height;
  let results = scan(model, frame, time, w, h, null);
  if (focus) results = mergeViews(results, scan(model, frame, time, w, h, focus));
  if (checkAnimals && model.classifier) {
    try { refine(model, results, frame, w, h, time); }
    catch (error) {
      console.warn('Disabling additional pet checks for this session.', error);
      model.classifier = null;
      model.tracks = [];
    }
  } else model.tracks = [];
  return results.sort((a,b) => b.score - a.score);
}
