// Scroll-driven frame player.
//
// Loading: frames are fetched as compressed WebP blobs, first around the current position (further
// ahead the faster you scroll), then the whole film coarse-to-fine (every 96th frame, every 48th, ...
// down to every frame). On phones and low-memory devices the blobs kept in memory are capped; the
// farthest are dropped and re-fetched from the browser's HTTP cache when needed.
//
// Smooth playback: decoding a 1920px WebP takes ~15-40 ms, longer than one screen refresh, so frames
// are decoded ahead of time by a pool of background workers, along the direction and speed of the
// scroll, into a buffer of ready bitmaps. Only the part of the frame that is visible on screen is kept
// (at full resolution), which saves memory on phones. The displayed position eases toward the scroll
// position so uneven input (touch, trackpad, scrollbar, keys) still plays back evenly.

const IDLE = 0, LOADING = 1, READY = 2, EVICTED = 3, FAILED = 4;
const PASSES = [96, 48, 24, 12, 6, 3, 2, 1];
const FRAME_MS = 1000 / 60;
const SMOOTH_MS = 70; // how quickly the shown frame catches up with the scroll position
const LOOKAHEAD = 30; // screen refreshes worth of frames to decode ahead while moving
const JUMP = 240; // frames: farther than this, go straight there instead of easing

// ---------------------------------------------------------------- decoder pool

class DecoderPool {
  constructor(size) {
    this.size = size;
    this.idle = [];
    this.jobs = new Map();
    this.nextId = 1;
    this.mainBusy = 0;
    this.useWorkers = typeof Worker !== 'undefined';
    if (!this.useWorkers) return;
    try {
      for (let i = 0; i < size; i++) {
        const w = new Worker(new URL('./decode-worker.js', import.meta.url), { type: 'module' });
        w.onmessage = (e) => this.finish(w, e.data);
        w.onerror = () => this.fallBack();
        this.idle.push(w);
      }
    } catch {
      this.fallBack();
    }
  }

  // Workers unavailable or failing: decode on the main thread instead (still asynchronous).
  fallBack() {
    if (!this.useWorkers) return;
    this.useWorkers = false;
    for (const w of this.idle) w.terminate();
    this.idle = [];
    for (const job of this.jobs.values()) job.reject(new Error('worker failed'));
    this.jobs.clear();
  }

  get free() {
    return this.useWorkers ? this.idle.length : this.size - this.mainBusy;
  }

  decode(blob, crop) {
    if (this.useWorkers && this.idle.length) {
      return new Promise((resolve, reject) => {
        const w = this.idle.pop();
        const id = this.nextId++;
        this.jobs.set(id, { resolve, reject, w });
        w.postMessage({ id, blob, crop });
      });
    }
    this.mainBusy++;
    const p = crop ? createImageBitmap(blob, crop.x, crop.y, crop.w, crop.h) : createImageBitmap(blob);
    return p.finally(() => this.mainBusy--);
  }

  finish(w, { id, bmp, error }) {
    const job = this.jobs.get(id);
    this.jobs.delete(id);
    if (this.useWorkers) this.idle.push(w);
    if (!job) return bmp && bmp.close();
    if (error) job.reject(new Error(error));
    else job.resolve(bmp);
  }
}

// ---------------------------------------------------------------- player

export class FramePlayer {
  constructor(canvas, { count, widths, urlFor, onProgress = () => {} }) {
    this.canvas = canvas;
    this.ctx = canvas.getContext('2d', { alpha: false });
    this.count = count;
    this.urlFor = urlFor;
    this.onProgress = onProgress;

    const coarse = window.matchMedia('(pointer: coarse)').matches;
    const memoryGB = navigator.deviceMemory || 8;
    this.small = coarse || memoryGB <= 4;
    this.memCap = (this.small ? 220 : 1200) * 1048576; // compressed blobs
    this.decodeBudget = (this.small ? 160 : Math.min(480, memoryGB * 60)) * 1048576; // decoded bitmaps
    this.concurrency = 8; // parallel downloads
    this.width = this.pickWidth(widths);
    this.srcW = this.width;
    this.srcH = Math.round((this.width * 9) / 16);

    const cores = navigator.hardwareConcurrency || 4;
    this.pool = new DecoderPool(Math.max(2, Math.min(6, cores - 2)));

    // downloads
    this.blobs = new Array(count + 1).fill(null);
    this.state = new Uint8Array(count + 1);
    this.tries = new Uint8Array(count + 1);
    this.seen = new Uint8Array(count + 1);
    this.loadedUnique = 0;
    this.bytes = 0;
    this.active = 0;
    this.passIdx = 0;
    this.passPos = 1;

    // playback
    this.target = 1; // scroll position, in frames (fractional)
    this.pos = 1; // shown position, eases toward target
    this.prevPos = 1;
    this.vel = 0; // frames per ms
    this.dir = 1;
    this.stride = 1;
    this.want = 1;
    this.lookahead = 60;
    this.lastNow = 0;
    this.drawn = 0;
    this.bitmaps = new Map(); // frame -> decoded bitmap of the visible crop
    this.inflight = new Set();
    this.decodeFails = new Uint8Array(count + 1);
    this.cropKey = '';
    this.crop = null;
    this.cropVersion = 0;
    this.bitmapCap = 16;
    this.stale = null; // last picture from before a resize, shown until new frames are ready
    this.focusX = 0.5;
    this.stats = { n: 0, ms: 0 };

    this.resize();
    this.pump();
  }

  // 1920 frames for large or high-density screens (and phones, where the frame is cropped to fill
  // the height), 1280 otherwise.
  pickWidth(widths) {
    const [small, large] = [Math.min(...widths), Math.max(...widths)];
    if (navigator.connection && navigator.connection.saveData) return small;
    const dpr = Math.min(window.devicePixelRatio || 1, 2);
    const drawn = Math.max(window.innerWidth, (window.innerHeight * 16) / 9) * dpr;
    return drawn > small * 1.15 ? large : small;
  }

  get progress() {
    return {
      loaded: this.loadedUnique,
      total: this.count,
      // phones stop prefetching the whole film once the memory cap is reached
      capped: this.passIdx < PASSES.length && this.bytes > this.memCap * 0.9,
    };
  }

  setTarget(frame) {
    const f = Math.min(this.count, Math.max(1, frame));
    if (f === this.target) return;
    this.target = f;
    this.pump();
  }

  resize() {
    const dpr = Math.min(window.devicePixelRatio || 1, 2);
    const w = Math.round(this.canvas.clientWidth * dpr);
    const h = Math.round(this.canvas.clientHeight * dpr);
    if (!w || !h) return;
    const sizeChanged = w !== this.canvas.width || h !== this.canvas.height;
    if (sizeChanged) {
      this.canvas.width = w;
      this.canvas.height = h;
      this.ctx.imageSmoothingEnabled = true;
      this.ctx.imageSmoothingQuality = 'high';
    }

    // The part of the source frame that covers the canvas.
    const aspect = w / h;
    let cw = this.srcW, ch = this.srcH;
    if (aspect < this.srcW / this.srcH) cw = Math.min(this.srcW, Math.round(this.srcH * aspect));
    else ch = Math.min(this.srcH, Math.round(this.srcW / aspect));
    const crop = { x: Math.round((this.srcW - cw) * this.focusX), y: Math.round((this.srcH - ch) / 2), w: cw, h: ch };
    const key = `${crop.x},${crop.y},${crop.w},${crop.h}`;

    if (key !== this.cropKey) {
      // new shape: decoded frames no longer fit; keep the current picture until new ones arrive
      const current = this.bitmaps.get(this.drawn) || this.stale;
      for (const bmp of this.bitmaps.values()) if (bmp !== current) bmp.close();
      if (this.stale && this.stale !== current) this.stale.close();
      this.bitmaps.clear();
      this.stale = current || null;
      this.cropKey = key;
      this.crop = crop;
      this.cropVersion++;
      this.bitmapCap = Math.max(8, Math.min(64, Math.floor(this.decodeBudget / (cw * ch * 4))));
      this.drawn = 0;
      if (this.stale) this.paint(this.stale);
    } else if (sizeChanged) {
      const bmp = this.bitmaps.get(this.drawn) || this.stale;
      if (bmp) this.paint(bmp);
    }
  }

  // ---------------------------------------------------------------- downloading

  pump() {
    while (this.active < this.concurrency) {
      const i = this.nextToLoad();
      if (!i) break;
      this.load(i);
    }
  }

  nextToLoad() {
    const { count, state, dir } = this;
    const c = Math.round(this.target);
    const want = (i) => i >= 1 && i <= count && (state[i] === IDLE || state[i] === EVICTED);
    // 1. around the current position, nearest first, further ahead the faster we move
    const ahead = Math.max(this.small ? 40 : 60, this.lookahead), behind = 12;
    for (let d = 0; d <= ahead; d++) {
      if (want(c + dir * d)) return c + dir * d;
      if (d <= behind && want(c - dir * d)) return c - dir * d;
    }
    // 2. the whole film, coarse to fine, while memory allows
    if (this.bytes > this.memCap * 0.9) return 0;
    while (this.passIdx < PASSES.length) {
      const stride = PASSES[this.passIdx];
      while (this.passPos <= count) {
        const i = this.passPos;
        this.passPos += stride;
        if (state[i] === IDLE) return i;
      }
      this.passIdx++;
      this.passPos = 1;
    }
    return 0;
  }

  async load(i) {
    this.state[i] = LOADING;
    this.active++;
    let failed = false;
    try {
      const res = await fetch(this.urlFor(this.width, i));
      if (!res.ok) throw new Error(`HTTP ${res.status}`);
      const blob = await res.blob();
      this.blobs[i] = blob;
      this.state[i] = READY;
      this.bytes += blob.size;
      if (!this.seen[i]) {
        this.seen[i] = 1;
        this.loadedUnique++;
        this.onProgress(this.progress);
      }
      if (this.bytes > this.memCap) this.evictBlobs();
    } catch {
      failed = true;
      this.state[i] = ++this.tries[i] >= 3 ? FAILED : IDLE;
    }
    // after a failure, wait a little before using the slot again
    const release = () => {
      this.active--;
      this.pump();
    };
    if (failed) setTimeout(release, 1000);
    else release();
  }

  evictBlobs() {
    const keepBytes = this.memCap * 0.8;
    const keepNear = Math.max(80, this.lookahead);
    const c = Math.round(this.target);
    const ready = [];
    for (let i = 1; i <= this.count; i++) if (this.state[i] === READY) ready.push(i);
    ready.sort((a, b) => Math.abs(b - c) - Math.abs(a - c));
    for (const i of ready) {
      if (this.bytes <= keepBytes || Math.abs(i - c) <= keepNear) break;
      this.bytes -= this.blobs[i].size;
      this.blobs[i] = null;
      this.state[i] = EVICTED;
    }
  }

  // ---------------------------------------------------------------- playback (every animation frame)

  tick(now = performance.now()) {
    const dt = this.lastNow ? Math.min(100, Math.max(1, now - this.lastNow)) : FRAME_MS;
    this.lastNow = now;

    // ease the shown position toward the scroll position
    const gap = this.target - this.pos;
    if (Math.abs(gap) > JUMP) this.pos = this.target;
    else this.pos += gap * (1 - Math.exp(-dt / SMOOTH_MS));
    if (Math.abs(this.target - this.pos) < 0.02) this.pos = this.target;

    const v = (this.pos - this.prevPos) / dt;
    this.prevPos = this.pos;
    this.vel += (v - this.vel) * 0.3;
    if (Math.abs(this.vel) > 0.0005) this.dir = this.vel > 0 ? 1 : -1;

    const want = Math.min(this.count, Math.max(1, Math.round(this.pos)));
    this.want = want;
    this.schedule(want);
    this.present(want);
  }

  // Decode the frames we are about to show: the current one, then ahead along the scroll at the
  // current speed (every n-th frame when moving fast), plus a few behind in case of a reversal.
  schedule(want) {
    const speed = Math.abs(this.vel) * FRAME_MS; // frames per screen refresh
    const moving = speed > 0.02;
    // step between prepared frames; changes only on a clear speed change, so work already done stays useful
    if (speed < 1.5) this.stride = 1;
    else if (Math.abs(speed - this.stride) > 0.8) this.stride = Math.round(speed);
    const { stride, dir } = this;
    const ahead = moving ? Math.min(LOOKAHEAD, Math.floor(this.bitmapCap * 0.7)) : 6;
    this.lookahead = ahead * stride + 10;

    if (stride === 1) {
      const behind = moving ? 2 : 6;
      if (!this.request(want)) return;
      for (let k = 1; k <= ahead; k++) {
        if (!this.request(want + dir * k)) return;
        if (k <= behind && !this.request(want - dir * k)) return;
      }
      return;
    }
    // fast: prepare every stride-th frame on a fixed grid, so each refresh reuses the previous plan
    const base = dir > 0 ? Math.ceil(want / stride) * stride : Math.floor(want / stride) * stride;
    for (let k = 0; k <= ahead; k++) {
      if (!this.request(base + dir * k * stride)) return;
    }
  }

  // Returns false once no decoder is free.
  request(i) {
    if (i < 1 || i > this.count || this.bitmaps.has(i) || this.inflight.has(i)) return true;
    if (this.state[i] !== READY) return true; // not downloaded yet (the loader is on it)
    if (this.pool.free <= 0) return false;
    this.decode(i);
    return true;
  }

  decode(i) {
    const blob = this.blobs[i];
    const version = this.cropVersion;
    const t0 = performance.now();
    this.inflight.add(i);
    this.pool.decode(blob, this.crop).then(
      (bmp) => {
        this.inflight.delete(i);
        if (version !== this.cropVersion) return bmp.close();
        this.stats.n++;
        this.stats.ms += performance.now() - t0;
        this.bitmaps.set(i, bmp);
        this.trim();
      },
      () => {
        this.inflight.delete(i);
        if (++this.decodeFails[i] >= 3 && this.blobs[i]) {
          // unreadable file: fetch it again
          this.bytes -= this.blobs[i].size;
          this.blobs[i] = null;
          this.decodeFails[i] = 0;
          this.state[i] = ++this.tries[i] >= 3 ? FAILED : IDLE;
        }
      },
    );
  }

  // Keep the decoded buffer within its memory budget: drop frames behind us first, then the
  // farthest ahead.
  trim() {
    if (this.bitmaps.size <= this.bitmapCap) return;
    const { want, dir, stride } = this;
    const score = (i) => {
      const d = (i - want) * dir;
      return d >= 0 ? d / stride : -d * 3;
    };
    const order = [...this.bitmaps.keys()].filter((k) => k !== this.drawn).sort((a, b) => score(b) - score(a));
    for (const k of order) {
      if (this.bitmaps.size <= this.bitmapCap) break;
      this.bitmaps.get(k).close();
      this.bitmaps.delete(k);
    }
  }

  present(want) {
    let best = this.bitmaps.has(want) ? want : 0;
    const tol = Math.max(3, this.stride * 2);
    for (let d = 1; d <= tol && !best; d++) {
      if (this.bitmaps.has(want + this.dir * d)) best = want + this.dir * d;
      else if (this.bitmaps.has(want - this.dir * d)) best = want - this.dir * d;
    }
    if (!best && !this.drawn) {
      // nothing near yet (start, or after a resize): show whatever is closest
      let bestD = Infinity;
      for (const k of this.bitmaps.keys()) {
        const d = Math.abs(k - want);
        if (d < bestD) { bestD = d; best = k; }
      }
    }
    if (!best || best === this.drawn) return;
    // never step back against the direction of travel (that reads as a flicker)
    if (this.drawn && (best - this.drawn) * this.dir < 0 && Math.abs(this.drawn - want) <= tol) return;
    this.paint(this.bitmaps.get(best));
    this.drawn = best;
    if (this.stale) {
      this.stale.close();
      this.stale = null;
    }
  }

  paint(bmp) {
    const { width: cw, height: ch } = this.canvas;
    const s = Math.max(cw / bmp.width, ch / bmp.height);
    const dw = bmp.width * s, dh = bmp.height * s;
    this.ctx.drawImage(bmp, (cw - dw) / 2, (ch - dh) / 2, dw, dh);
  }
}
