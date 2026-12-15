// Follow measured image features between detector passes. Samples are
// anchored to the original detection so errors cannot accumulate as drift.
export class Motion {
  constructor() {
    this.ctx = document.createElement('canvas').getContext('2d', {willReadFrequently: true, alpha: false});
  }

  clear() {
    this.frame = null;
    if (this.ctx) this.ctx.canvas.width = 0;
  }

  capture(video) {
    if (!this.ctx || video.readyState < 2) return null;
    const scale = 320 / Math.max(video.videoWidth, video.videoHeight);
    const w = Math.round(video.videoWidth * scale), h = Math.round(video.videoHeight * scale);
    if (!w || !h) return null;
    const time = video.currentTime;
    if (this.frame?.time === time && this.frame.w === w && this.frame.h === h) return this.frame;
    try {
      const c = this.ctx;
      if (c.canvas.width !== w) c.canvas.width = w;
      if (c.canvas.height !== h) c.canvas.height = h;
      c.drawImage(video, 0, 0, w, h);
      const data = c.getImageData(0, 0, w, h).data;
      const gray = new Uint8Array(w*h);
      for (let i = 0, j = 0; i < gray.length; i++, j += 4) {
        gray[i] = (data[j] + 2*data[j+1] + data[j+2]) >> 2;
      }
      return this.frame = {w, h, gray, time};
    } catch {
      // Readback is optional. Continue with detector-only smoothing.
      this.clear();
      this.ctx = null;
      return null;
    }
  }
}

export function sample(frame, box) {
  if (!frame) return null;
  const {w, h, gray, time} = frame;
  const width = box.w*w, height = box.h*h;
  if (Math.min(width, height) < 7) return null;
  const cols = Math.min(12, Math.floor(width)), rows = Math.min(10, Math.floor(height));
  const indices = new Int32Array(cols*rows), values = new Uint8Array(cols*rows);
  let sum = 0, squares = 0, n = 0;
  for (let j = 0; j < rows; j++) {
    const y = Math.floor(box.y*h + height*(.08 + .84*j/(rows-1)));
    for (let i = 0; i < cols; i++) {
      const x = Math.floor(box.x*w + width*(.08 + .84*i/(cols-1)));
      const index = y*w + x;
      const value = gray[index];
      indices[n] = index;
      values[n++] = value;
      sum += value;
      squares += value * value;
    }
  }
  const contrast = Math.sqrt(squares/n - (sum/n)**2);
  if (contrast < 10) return null;
  const first = indices[0], last = indices[n-1];
  return {w, h, indices, values, time, dx: 0, dy: 0, initial: true,
    limit: Math.min(35, contrast*.64 + 4),
    left: -(first % w), right: w-1-last%w,
    top: -Math.floor(first/w), bottom: h-1-Math.floor(last/w)};
}

export function follow(patch, frame) {
  if (!frame || patch.w !== frame.w || patch.h !== frame.h || patch.time === frame.time) return;
  const {indices, values, dx, dy} = patch;
  const {gray, w} = frame;
  const count = values.length;
  const radius = patch.initial ? 16 : 10;
  let bestX = dx, bestY = dy, best = Infinity;
  function test(x, y) {
    if (x < patch.left || x > patch.right || y < patch.top || y > patch.bottom) return;
    const offset = y*w+x;
    // Prefer the current location for ambiguous matches and compression noise.
    let error = (Math.abs(x-dx) + Math.abs(y-dy)) * .34 * count;
    for (let i = 0; i < count; i++) {
      error += Math.abs(gray[indices[i]+offset] - values[i]);
      if (error >= best) return;
    }
    best = error;
    bestX = x;
    bestY = y;
  }
  test(dx, dy);
  patch.time = frame.time;
  patch.initial = false;
  if (best < 4*count) return;
  const baseline = best;
  for (let y = dy-radius; y <= dy+radius; y += 2) {
    for (let x = dx-radius; x <= dx+radius; x += 2) test(x, y);
  }
  const cx = bestX, cy = bestY;
  for (let y = cy-1; y <= cy+1; y++) {
    for (let x = cx-1; x <= cx+1; x++) test(x, y);
  }
  if (best < patch.limit*count && best < baseline*.86) {
    patch.dx = bestX;
    patch.dy = bestY;
  }
}

// When a subject is entering the frame, one side is still clipped.
// Move the visible edge and leave the clipped side at the boundary
// until another detector pass can measure the whole object.
export function position(box, patch) {
  if (!patch || !(patch.dx || patch.dy)) return box;
  const dx = patch.dx / patch.w, dy = patch.dy / patch.h;
  const x = box.x < .01 && dx > 0 ? box.x : box.x + dx;
  const y = box.y < .01 && dy > 0 ? box.y : box.y + dy;
  const right = box.x + box.w, bottom = box.y + box.h;
  const r = right > .99 && dx < 0 ? right : right + dx;
  const b = bottom > .99 && dy < 0 ? bottom : bottom + dy;
  return {x, y, w: r-x, h: b-y};
}
