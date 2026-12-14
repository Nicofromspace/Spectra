const colors = {people: '#50ff9e', vehicles: '#4deaff', animals: '#ffda4c'};
const coords = ['x', 'y', 'w', 'h'];
const clamp = (value, low, high) => Math.max(low, Math.min(high, value));

// Use recent motion only for associating measurements. Displayed boxes
// always come from the detector, never from an extrapolated position.
function similarity(track, b, now) {
  const a = track.target;
  if (a.group !== b.group) return 0;
  const dt = Math.min(150, Math.max(0, now - track.last));
  const area = a.w*a.h + b.w*b.h;
  function iou(x, y) {
    const w = Math.min(x+a.w, b.x+b.w) - Math.max(x,b.x);
    const h = Math.min(y+a.h, b.y+b.h) - Math.max(y,b.y);
    return w > 0 && h > 0 ? w*h/(area-w*h) : 0;
  }
  const overlap = Math.max(iou(a.x, a.y), .95*iou(a.x+track.vx*dt, a.y+track.vy*dt));
  return a.label === b.label || overlap > .48 ? overlap : 0;
}

export class HUD {
  constructor(video, canvas) {
    this.video = video;
    this.canvas = canvas;
    this.ctx = canvas.getContext('2d');
    this.tracks = [];
    this.resize = this.resize.bind(this);
    this.render = this.render.bind(this);
    new ResizeObserver(this.resize).observe(canvas);
    video.addEventListener('resize', this.resize);
    this.resize();
  }

  resize() {
    const {width, height} = this.canvas.getBoundingClientRect();
    this.width = width;
    this.height = height;
    const dpr = Math.min(window.devicePixelRatio || 1, 2);
    this.canvas.width = Math.round(width * dpr);
    this.canvas.height = Math.round(height * dpr);
    this.ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
    const header = document.querySelector('header').getBoundingClientRect();
    // The cutout on either edge can cover labels in landscape.
    this.left = header.left > 58 ? header.left : 6;
    this.right = width - header.right > 58 ? header.right : width - 6;
    this.top = header.bottom;
    this.bottom = document.querySelector('#filters').getBoundingClientRect().top - 6;
    this.clear();
  }

  clear() {
    this.tracks = [];
    this.lastFrame = 0;
    this.expiry = 460;
    cancelAnimationFrame(this.raf);
    clearTimeout(this.timeout);
    this.raf = this.timeout = null;
    this.ctx.clearRect(0, 0, this.width, this.height);
  }

  update(detections, settings) {
    const now = performance.now();
    const interval = this.lastFrame ? now - this.lastFrame : 100;
    this.lastFrame = now;
    this.expiry = clamp(interval * 1.8, 460, 1100);
    const grace = clamp(interval * 1.6, 150, 280);
    const unmatched = new Set(this.tracks);
    const next = [];
    const enabled = d => settings[d.group] && d.score >= settings.threshold / 100;
    // Greedy one-to-one matching in confidence order. Match within a group
    // across label changes only when their boxes overlap substantially.
    for (const d of detections.filter(enabled)) {
      let best = null, overlap = 0.17;
      for (const track of unmatched) {
        const score = similarity(track, d, now);
        if (score > overlap) {
          best = track;
          overlap = score;
        }
      }
      if (best) {
        unmatched.delete(best);
        const dt = now - best.last;
        if (dt > 0 && dt < 300) {
          const dx = d.x + d.w/2 - best.target.x - best.target.w/2;
          const dy = d.y + d.h/2 - best.target.y - best.target.h/2;
          best.vx = .4 * best.vx + .6 * dx / dt;
          best.vy = .4 * best.vy + .6 * dy / dt;
        } else best.vx = best.vy = 0;
        // Require two consecutive votes to change a tracked object's class.
        // Keep the last confirmed score during a one-frame disagreement.
        const changed = best.target.label !== d.label;
        if (changed && best.pending !== d.label && now - best.last < 300) {
          best.pending = d.label;
          best.target = {...d, label: best.target.label, score: best.score};
        } else {
          best.pending = null;
          best.score = changed ? d.score : best.score + (d.score - best.score) * .45;
          best.target = d;
        }
        best.last = now;
        // Follow larger movements promptly and damp small oscillations.
        best.smooth = overlap > 0.75 ? 48 : 19;
        next.push(best);
      } else {
        next.push({target: d, box: {...d}, score: d.score, last: now, smooth: 19, vx: 0, vy: 0});
      }
    }
    // A single missed inference shouldn't make a stationary label flicker.
    for (const track of unmatched) {
      track.pending = null;
      if (enabled(track.target) && now - track.last < grace) next.push(track);
    }
    if (!next.length && !this.tracks.length) return;
    this.tracks = next;
    clearTimeout(this.timeout);
    if (!this.raf) this.raf = requestAnimationFrame(this.render);
  }

  render(now) {
    this.raf = null;
    const ctx = this.ctx;
    ctx.clearRect(0, 0, this.width, this.height);
    const vw = this.video.videoWidth, vh = this.video.videoHeight;
    if (!vw || !vh) return;
    // Exactly mirror the video's centered CSS object-fit: cover transform.
    const scale = Math.max(this.width / vw, this.height / vh);
    const w = vw * scale, h = vh * scale;
    const left = (this.width - w) / 2, top = (this.height - h) / 2;
    const dt = clamp(now - (this.previous || now), 1, 65);
    this.previous = now;
    const tags = [];
    let moving = false;
    this.tracks = this.tracks.filter(t => now - t.last < this.expiry);
    for (const track of this.tracks) {
      const {target, box, score} = track;
      const alpha = 1 - Math.exp(-dt / track.smooth);
      for (const key of coords) {
        const delta = target[key] - box[key];
        if (Math.abs(delta) * Math.max(w, h) > .6) {
          box[key] += delta * alpha;
          moving = true;
        } else box[key] = target[key];
      }
      const x = Math.max(3, left + box.x * w);
      const y = Math.max(3, top + box.y * h);
      const right = Math.min(this.width - 3, left + (box.x + box.w) * w);
      const bottom = Math.min(this.height - 3, top + (box.y + box.h) * h);
      if (right - x < 7 || bottom - y < 7) continue;
      const color = colors[target.group];
      this.drawBox(x, y, right, bottom, color);
      tags.push({x, y, bottom, color, text: target.label.toUpperCase() + ' ' + Math.round(score * 100) + '%'});
    }
    this.drawTags(tags);
    // Sleep between measurements if all rectangles have settled.
    if (moving) this.raf = requestAnimationFrame(this.render);
    else if (this.tracks.length) {
      const expires = Math.min(...this.tracks.map(t => t.last)) + this.expiry + 5;
      this.timeout = setTimeout(() => { this.raf = requestAnimationFrame(this.render); }, Math.max(0, expires - now));
    }
  }

  drawBox(x, y, right, bottom, color) {
    const c = this.ctx;
    const width = right - x, height = bottom - y;
    const arm = Math.min(24, width * .32, height * .32);
    const radius = Math.min(7, arm * .55);
    c.beginPath();
    c.roundRect(x, y, width, height, radius);
    c.fillStyle = color + '0b';
    c.fill();
    c.strokeStyle = color + 'b0';
    c.lineWidth = 1;
    c.stroke();
    c.beginPath();
    for (const [px, sx] of [[x, 1], [right, -1]]) {
      for (const [py, sy] of [[y, 1], [bottom, -1]]) {
        c.moveTo(px + arm * sx, py);
        c.arcTo(px, py, px, py + arm * sy, radius);
        c.lineTo(px, py + arm * sy);
      }
    }
    c.lineCap = 'round';
    c.lineWidth = 4.5;
    c.strokeStyle = '#00162185';
    c.stroke();
    c.lineWidth = 2.7;
    c.strokeStyle = color;
    c.stroke();
  }

  drawTags(tags) {
    const c = this.ctx;
    c.font = '700 13px Space, sans-serif';
    c.textBaseline = 'middle';
    const placed = [];
    for (const tag of tags) {
      const w = Math.ceil(c.measureText(tag.text).width) + 16;
      const x = clamp(tag.x, this.left, this.right - w);
      const fit = y => clamp(y, this.top, this.bottom - 24);
      const options = [tag.y - 29, tag.y + 5, tag.y - 57, tag.y + 33, tag.bottom - 29, tag.bottom + 5].map(fit);
      // In crowds, try several nearby positions. Keep the box even when
      // there is no room left for another readable tag.
      const y = options.find(y => !placed.some(p =>
        x < p.x + p.w + 3 && x + w + 3 > p.x && Math.abs(y - p.y) < 27
      ));
      if (y == null) continue;
      placed.push({x, y, w});
      c.beginPath();
      c.roundRect(x, y, w, 24, 5);
      c.fillStyle = tag.color;
      c.fill();
      c.fillStyle = '#03111a';
      c.fillText(tag.text, x + 8, y + 12.5);
    }
  }
}
