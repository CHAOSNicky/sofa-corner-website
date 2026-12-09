// Scroll-driven frame player.
//
// Frame sets: AVIF (about 57 % of the WebP size at the same measured quality), in 1920 or 1280 wide, or
// for upright screens a 1080x1080 centre square (the only part of the frame they show). Browsers
// without AVIF get the 1280 WebP set. The set changes if the screen turns between upright and wide.
//
// Loading: frames are fetched as compressed blobs, many at a time (on the live site each request
// waits ~0.4 s before data flows, so the number of parallel requests caps the speed: 32 at a time
// is ~76 frames/s, enough for a 24 Mbps phone line; 16 used only half of it). The order follows
// where the visitor is: full detail just ahead, a rough version of the rest early (every 96th, 48th ...
// frame counts as nearer than it is), and the gaps fill in as the visitor moves. On phones and
// low-memory devices the blobs kept in memory are capped; the farthest are dropped and re-fetched from
// the browser's HTTP cache when needed.
//
// Smooth playback: decoding a 1920px frame takes ~10-40 ms, longer than one screen refresh, so frames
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

// ---------------------------------------------------------------- AVIF support

const TINY_AVIF =
  'AAAAHGZ0eXBhdmlmAAAAAG1pZjFhdmlmbWlhZgAAANZtZXRhAAAAAAAAACFoZGxyAAAAAAAAAABwaWN0AAAAAAAAAAAAAAAAAAAAACJpbG9jAAAAAERAAAEAAQAAAAAA+gABAAAAAAAAABoAAAAjaWluZgAAAAAAAQAAABVpbmZlAgAAAAABAABhdjAxAAAAAA5waXRtAAAAAAABAAAAVmlwcnAAAAA4aXBjbwAAAAxhdjFDgSACAAAAABRpc3BlAAAAAAAAAAIAAAACAAAAEHBpeGkAAAAAAwgICAAAABZpcG1hAAAAAAAAAAEAAQOBAgMAAAAibWRhdBIACgc4ADaQENBpMg0ZQmMEwAA0AASQQM1A';

// Decodes a 2x2 AVIF the same way the frames are decoded. Resolves false if that fails or takes too long.
export function canDecodeAvif() {
  const bytes = Uint8Array.from(atob(TINY_AVIF), (ch) => ch.charCodeAt(0));
  const test = createImageBitmap(new Blob([bytes], { type: 'image/avif' })).then(
    (bmp) => {
      const ok = bmp.width === 2;
      bmp.close();
      return ok;
    },
    () => false,
  );
  return Promise.race([test, new Promise((resolve) => setTimeout(() => resolve(false), 1500))]);
}

// ---------------------------------------------------------------- player

export class FramePlayer {
  constructor(canvas, { count, sets, avif, urlFor, onStatus = () => {} }) {
    this.canvas = canvas;
    this.ctx = canvas.getContext('2d', { alpha: false });
    this.count = count;
    this.sets = sets;
    this.avif = avif;
    this.urlFor = urlFor;
    this.onStatus = onStatus; // called with { buffering } when that changes

    const coarse = window.matchMedia('(pointer: coarse)').matches;
    const memoryGB = navigator.deviceMemory || 8;
    this.small = coarse || memoryGB <= 4;
    this.memCap = (this.small ? 220 : 1200) * 1048576; // compressed blobs
    this.decodeBudget = (this.small ? 160 : Math.min(480, memoryGB * 60)) * 1048576; // decoded bitmaps
    this.concurrency = this.small ? 32 : 48; // parallel downloads

    const cores = navigator.hardwareConcurrency || 4;
    this.pool = new DecoderPool(Math.max(2, Math.min(6, cores - 2)));

    // downloads (per frame set: see useSet)
    this.set = null;
    this.gen = 0;
    this.firstDrawAt = 0;
    this.failedOnce = false;
    // how coarse each frame is: 1, 97, 193 ... form the every-96th skeleton; most even frames are finest
    this.level = new Uint8Array(count + 1);
    this.levelW = new Float32Array(count + 1);
    for (let i = 1; i <= count; i++) {
      const s = PASSES.find((n) => (i - 1) % n === 0);
      this.level[i] = s;
      this.levelW[i] = 1 / Math.sqrt(s);
    }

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
    this.cropKey = '';
    this.crop = null;
    this.cropVersion = 0;
    this.bitmapCap = 16;
    this.stale = null; // last picture from before a resize, shown until new frames are ready
    this.focusX = 0.5;
    this.stats = { n: 0, ms: 0 };
    this.buffering = true;
    this.offSince = 0;

    this.useSet(this.pickSet());
    this.resize();
    this.pump();
  }

  // Upright screens: the centre square. Wide screens: 1920 for large or high-density screens, 1280
  // otherwise. No AVIF: the 1280 WebP set.
  pickSet() {
    const { sets } = this;
    if (!this.avif) return sets.webp1280;
    const w = this.canvas.clientWidth || window.innerWidth;
    const h = this.canvas.clientHeight || window.innerHeight;
    if (w < h) return sets.portrait;
    if (navigator.connection && navigator.connection.saveData) return sets.avif1280;
    const dpr = Math.min(window.devicePixelRatio || 1, 2);
    const drawn = Math.max(window.innerWidth, (window.innerHeight * 16) / 9) * dpr;
    return drawn > 1280 * 1.15 ? sets.avif1920 : sets.avif1280;
  }

  // Start over with another frame set (first set, or the screen turned): downloads of the old set
  // are cancelled. What is on screen stays until frames of the new set are ready.
  useSet(set) {
    const n = this.count + 1;
    if (this.abort) this.abort.abort();
    this.abort = new AbortController();
    this.gen++;
    this.set = set;
    this.srcW = set.w;
    this.srcH = set.h;
    this.cropKey = ''; // decoded frames of the old set are not reused
    this.blobs = new Array(n).fill(null);
    this.state = new Uint8Array(n);
    this.tries = new Uint8Array(n);
    this.decodeFails = new Uint8Array(n);
    this.seen = new Uint8Array(n);
    this.loadedAt = new Float32Array(n); // ms since page start, for measuring
    this.loadedUnique = 0;
    this.uniqueBytes = 0; // bytes of all frames downloaded so far (each frame once)
    this.bytes = 0; // bytes of the frames held in memory now
    this.active = 0;
    this.recentLoads = []; // times of recent downloads, to know how fast frames arrive
    this.rateLog = []; // [time, bytes] of recent downloads, to know the connection speed
    this.setStartedAt = performance.now();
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
    const set = this.pickSet();
    const setChanged = set.dir !== this.set.dir || set.ext !== this.set.ext;
    // keep the 1920/1280 choice made at the start; change only between upright and wide
    if (setChanged && (set === this.sets.portrait || this.set === this.sets.portrait)) this.useSet(set);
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
    if (this.active === 0) this.pump();
  }

  // ---------------------------------------------------------------- downloading

  pump() {
    // the very first frame goes alone, so the storefront shows as early as possible
    const limit = this.loadedUnique > 0 || this.failedOnce || this.drawn || this.stale ? this.concurrency : 1;
    const free = limit - this.active;
    if (free <= 0) return;
    for (const { i, score } of this.pickToLoad(free)) this.load(i, score < 24 ? 'high' : 'low');
  }

  // The k most useful frames to download next. Usefulness falls with distance from the current
  // position (behind counts 3x farther than ahead), and coarse frames count as nearer than they are
  // (distance / sqrt(coarseness)), with the every-48th/96th skeleton early. The result: full detail
  // just ahead, thinning out with distance, and a rough version of the whole film within seconds.
  pickToLoad(k) {
    const { count, state, dir, level, levelW } = this;
    const c = Math.round(this.target);
    const memFull = this.bytes > this.memCap * 0.9;
    const near = Math.max(this.small ? 40 : 60, this.lookahead);
    // scrolling faster than frames arrive: for the next few seconds of scrolling, fetch every n-th frame
    // first (n = how many times faster), so the picture keeps moving; the gaps fill in afterwards
    const speedFps = Math.abs(this.vel) * 1000;
    const now = performance.now();
    while (this.recentLoads.length && this.recentLoads[0] < now - 2000) this.recentLoads.shift();
    const arriveFps = Math.max(1, this.recentLoads.length / 2);
    const need = speedFps / arriveFps;
    const minLevel = need > 1.3 ? [2, 3, 6, 12, 24, 48, 96].find((n) => n >= need) || 96 : 1;
    const fastZone = speedFps * 4;
    const best = [];
    for (let i = 1; i <= count; i++) {
      const st = state[i];
      if (st !== IDLE && st !== EVICTED) continue;
      const d = (i - c) * dir;
      const dist = d >= 0 ? d : -d * 3;
      // dropped to save memory, or memory full: only what is needed right here
      if ((st === EVICTED || memFull) && dist > near) continue;
      let score = dist * levelW[i];
      if (level[i] >= 48) score = Math.min(score, 30);
      if (minLevel > 1 && d >= 0 && d <= fastZone && level[i] < minLevel) score = score * 4 + 50;
      if (best.length === k && score >= best[k - 1].score) continue;
      let at = best.length;
      while (at > 0 && best[at - 1].score > score) at--;
      best.splice(at, 0, { i, score });
      if (best.length > k) best.pop();
    }
    return best;
  }

  async load(i, priority = 'auto') {
    const { gen, set } = this;
    this.state[i] = LOADING;
    this.active++;
    let failed = false;
    try {
      const res = await fetch(this.urlFor(set, i), { priority, signal: this.abort.signal });
      if (!res.ok) throw new Error(`HTTP ${res.status}`);
      let blob = await res.blob();
      if (gen !== this.gen) return; // frame set changed meanwhile
      // label the data by what it is, in case a server sends another content type
      const type = `image/${set.ext}`;
      if (blob.type !== type) blob = blob.slice(0, blob.size, type);
      this.blobs[i] = blob;
      this.state[i] = READY;
      this.bytes += blob.size;
      if (!this.seen[i]) {
        this.seen[i] = 1;
        this.loadedAt[i] = performance.now();
        const now = performance.now();
        this.recentLoads.push(now);
        while (this.recentLoads[0] < now - 2000) this.recentLoads.shift();
        this.rateLog.push([now, blob.size]);
        while (this.rateLog[0][0] < now - 3000) this.rateLog.shift();
        this.loadedUnique++;
        this.uniqueBytes += blob.size;
      }
      if (this.bytes > this.memCap) this.evictBlobs();
    } catch {
      if (gen !== this.gen) return; // cancelled: frame set changed
      failed = true;
      this.failedOnce = true;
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

  // For the loading screen: from the current position to the end of the walk, how many frames are
  // ready in a row, how many more are still to download, the average frame size so far, and the
  // download speed over the last few seconds (counted from the start, so the first wait is included).
  loadStats() {
    const { count, seen } = this;
    const from = Math.min(count, Math.max(1, Math.round(this.target)));
    let ahead = 0;
    while (from + ahead <= count && seen[from + ahead]) ahead++;
    let missing = 0;
    for (let i = from + ahead; i <= count; i++) if (!seen[i]) missing++;
    const now = performance.now();
    const WINDOW = 3000;
    while (this.rateLog.length && this.rateLog[0][0] < now - WINDOW) this.rateLog.shift();
    let recent = 0;
    for (const [, b] of this.rateLog) recent += b;
    const span = Math.min(WINDOW, now - this.setStartedAt);
    return {
      total: count - from + 1,
      ahead,
      missing,
      avgBytes: this.loadedUnique ? this.uniqueBytes / this.loadedUnique : 0,
      bytesPerSec: span > 0 ? (recent * 1000) / span : 0,
      drawn: this.firstDrawAt > 0,
    };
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

    // "buffering": the picture has been more than a step away from where it should be for a moment
    // (scrolling faster than frames arrive)
    const off = !this.drawn || Math.abs(this.drawn - want) > Math.max(3, this.stride * 2);
    if (!off) this.offSince = 0;
    else if (!this.offSince) this.offSince = now;
    const buffering = !this.drawn || (off && now - this.offSince > 300);
    if (buffering !== this.buffering) {
      this.buffering = buffering;
      this.onStatus({ buffering });
    }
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

    // not downloaded here yet: decode the nearest downloaded frame on each side, to show something close
    if (this.state[want] !== READY && !this.bitmaps.has(want)) {
      const has = (i) => i >= 1 && i <= this.count && (this.state[i] === READY || this.bitmaps.has(i));
      for (const side of [-dir, dir]) {
        for (let d = 1; d <= 96; d++) {
          if (!has(want + side * d)) continue;
          if (!this.request(want + side * d)) return;
          break;
        }
      }
    }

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
        if (version !== this.cropVersion) return;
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
    if (!best) {
      // nothing close is ready (still downloading, or just after a jump or resize): show the nearest
      // ready frame if it is closer than what is on screen
      let bestD = this.drawn ? Math.abs(this.drawn - want) : Infinity;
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
    if (!this.firstDrawAt) this.firstDrawAt = performance.now();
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
