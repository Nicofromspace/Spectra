// One in-flight frame at most. Terminating the worker releases its GL context,
// weights and any transferred frame together, including during startup.
function backgroundRunner(signal) {
  const worker = new Worker('./worker.js');
  let pending;
  const fail = reason => {
    if (pending) pending.reject(reason);
  };
  worker.onerror = event => {
    event.preventDefault();
    fail(new Error(event.message || 'Worker could not run'));
  };
  worker.onmessageerror = () => fail(new Error('Frame transfer unavailable'));
  worker.onmessage = ({ data }) => {
    if (!pending) return;
    if (data.error) fail(new Error(data.error));
    else pending.resolve(data);
  };
  function send(data, transfer, timeout) {
    return new Promise((resolve, reject) => {
      pending = {resolve, reject};
      pending.timer = setTimeout(() => fail(new Error('Detector timed out')), timeout);
      worker.postMessage(data, transfer);
    }).finally(() => {
      clearTimeout(pending.timer);
      pending = null;
    });
  }
  function close() {
    signal.removeEventListener('abort', close);
    worker.terminate();
    fail(signal.reason || new Error('Stopped'));
  }
  signal.addEventListener('abort', close);
  return {
    close,
    async init(delegate, fast) {
      const {ready} = await send({delegate, fast}, [], 30000);
      return ready;
    },
    async detect(video, time, checkAnimals, focus) {
      const frame = await createImageBitmap(video);
      if (signal.aborted) {
        frame.close();
        throw signal.reason;
      }
      try {
        return await send({frame, time, checkAnimals, focus}, [frame], 30000);
      } finally {
        frame.close();
      }
    }
  };
}

async function foregroundRunner(delegate, signal, fast) {
  const engine = await import('./engine.js');
  if (signal.aborted) throw signal.reason;
  const model = await engine.loadModel(delegate, document.createElement('canvas'), fast);
  const close = () => {
    signal.removeEventListener('abort', close);
    try { model.close(); } catch { /* the GL context may already be lost */ }
  };
  if (signal.aborted) {
    close();
    throw signal.reason;
  }
  signal.addEventListener('abort', close);
  return {
    close,
    detect: (video, time, checkAnimals, focus) => ({
      results: engine.detect(model, video, time, checkAnimals, focus),
      petModel: !!model.classifier
    })
  };
}

// Software GL can compile the GPU graph yet take seconds per frame.
// Select the SIMD CPU backend directly if the browser reports emulation.
function softwareGL() {
  const gl = document.createElement('canvas').getContext('webgl2');
  if (!gl) return false;
  const info = gl.getExtension('WEBGL_debug_renderer_info');
  const name = info ? gl.getParameter(info.UNMASKED_RENDERER_WEBGL) : '';
  gl.getExtension('WEBGL_lose_context')?.loseContext();
  return /swiftshader|llvmpipe|softpipe|software rasterizer/i.test(name);
}

// Try a worker first. Some versions of WebKit expose OffscreenCanvas but
// provide WebGL only in the window. CPU here still uses GL for frame input.
export async function* processors(signal, preferFast) {
  const delegates = softwareGL() ? ['CPU'] : ['GPU', 'CPU'];
  const threads = window.Worker && window.OffscreenCanvas && window.createImageBitmap
    ? [true, false] : [false];
  // A device that cannot start the larger graph can still run Lite0.
  for (const fast of (preferFast ? [true] : [false, true])) {
    for (const background of threads) {
      for (const delegate of delegates) {
        if (signal.aborted) return;
        let runner;
        try {
          if (background) {
            runner = backgroundRunner(signal);
            if (!await runner.init(delegate, fast)) break;
          } else {
            runner = await foregroundRunner(delegate, signal, fast);
          }
          if (signal.aborted) return;
          yield {delegate, background, fast, detect: runner.detect};
        } catch (error) {
          if (!signal.aborted) console.warn('Detector initialization failed', delegate, error);
        } finally {
          runner?.close();
        }
      }
    }
  }
}
