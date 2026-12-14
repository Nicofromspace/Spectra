// MediaPipe Tasks Vision 0.10.35, with the SIMD runtime and FP16 COCO model.
import { ObjectDetector } from './vision.js';

const assets = name => new URL(name, import.meta.url).href;
const groups = {
  people: ['person'],
  vehicles: ['bicycle', 'car', 'motorcycle', 'airplane', 'bus', 'train', 'truck', 'boat'],
  animals: ['bird', 'cat', 'dog', 'horse', 'sheep', 'cow', 'elephant', 'bear', 'zebra', 'giraffe']
};
const classes = new Map(Object.entries(groups).flatMap(([key, labels]) =>
  labels.map(label => [label, key])
));

export function loadModel(delegate, canvas) {
  const files = {
    wasmLoaderPath: assets('vision_wasm_internal.js'),
    wasmBinaryPath: assets('vision_wasm_internal.wasm')
  };
  return ObjectDetector.createFromOptions(files, {
    canvas,
    baseOptions: { modelAssetPath: assets('efficientdet-lite0.tflite'), delegate },
    runningMode: 'VIDEO',
    categoryAllowlist: Array.from(classes.keys()),
    scoreThreshold: 0.25,
    maxResults: 20
  });
}

// Return source-normalized coordinates, independent of viewport and optical crop.
export function detect(model, frame, time) {
  const w = frame.videoWidth || frame.width;
  const h = frame.videoHeight || frame.height;
  const results = [];
  for (const d of model.detectForVideo(frame, time).detections) {
    const box = d.boundingBox;
    const category = d.categories[0];
    const group = classes.get(category.categoryName);
    if (!box || !group) continue;
    results.push({
      group, label: category.categoryName, score: category.score,
      x: box.originX / w, y: box.originY / h, w: box.width / w, h: box.height / h
    });
  }
  return results;
}
