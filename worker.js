// Classic worker so the MediaPipe loader can use importScripts on WebKit.
let engine, model;
self.onmessage = async ({ data: { delegate, frame, time, checkAnimals, focus, fast } }) => {
  try {
    if (delegate) {
      const canvas = new OffscreenCanvas(1, 1);
      if (!canvas.getContext('webgl2')) {
        self.postMessage({ ready: false });
        return;
      }
      engine = await import('./engine.js');
      model = await engine.loadModel(delegate, canvas, fast);
      self.postMessage({ ready: true });
    } else {
      self.postMessage({ results: engine.detect(model, frame, time, checkAnimals, focus), petModel: !!model.classifier });
    }
  } catch (error) {
    self.postMessage({ error: String(error) });
  } finally {
    frame?.close();
  }
};
