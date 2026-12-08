// Scroll-driven frame player.
//
// Frames are fetched as compressed WebP blobs: first the ones around the current scroll position,
// then the whole film coarse-to-fine (every 96th frame, then every 48th, ... down to every frame), so
// the walkthrough can be scrubbed early and gets smoother as more frames arrive. Only a handful of
// frames are kept decoded (a 1920x1080 bitmap is ~8 MB) and the canvas always shows the nearest
// frame that is ready. On phones and low-memory devices the blobs kept in memory are capped; the
// farthest ones are dropped and re-fetched from the browser's HTTP cache when needed.

const IDLE = 0, LOADING = 1, READY = 2, EVICTED = 3, FAILED = 4;
const PASSES = [96, 48, 24, 12, 6, 3, 2, 1];

export class FramePlayer {
  constructor(canvas, { count, widths, urlFor, onProgress = () => {} }) {
    this.canvas = canvas;
    this.ctx = canvas.getContext('2d', { alpha: false });
    this.count = count;
    this.urlFor = urlFor;
    this.onProgress = onProgress;

    const coarse = window.matchMedia('(pointer: coarse)').matches;
    const lowMemory = (navigator.deviceMemory || 8) <= 4;
    this.small = coarse || lowMemory;
    this.memCap = (this.small ? 220 : 1200) * 1048576;
    this.bitmapCap = this.small ? 6 : 14;
    this.concurrency = 6;
    this.width = this.pickWidth(widths);

    this.blobs = new Array(count + 1).fill(null);
    this.state = new Uint8Array(count + 1);
    this.tries = new Uint8Array(count + 1);
    this.seen = new Uint8Array(count + 1);
    this.loadedUnique = 0;
    this.bytes = 0;
    this.active = 0;
    this.passIdx = 0;
    this.passPos = 1;

    this.target = 1;
    this.dir = 1;
    this.step = 1;
    this.drawn = 0;
    this.bitmaps = new Map(); // frame -> ImageBitmap, oldest first
    this.decoding = new Set();
    this.dirty = true;
    this.focusX = 0.5;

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
    const i = Math.min(this.count, Math.max(1, Math.round(frame)));
    if (i === this.target) return;
    this.dir = i > this.target ? 1 : -1;
    this.step = Math.min(30, Math.abs(i - this.target));
    this.target = i;
    this.dirty = true;
    this.pump();
  }

  resize() {
    const dpr = Math.min(window.devicePixelRatio || 1, 2);
    const w = Math.round(this.canvas.clientWidth * dpr);
    const h = Math.round(this.canvas.clientHeight * dpr);
    if (!w || !h || (w === this.canvas.width && h === this.canvas.height)) return;
    this.canvas.width = w;
    this.canvas.height = h;
    this.ctx.imageSmoothingEnabled = true;
    this.ctx.imageSmoothingQuality = 'high';
    const bmp = this.bitmaps.get(this.drawn);
    if (bmp) this.draw(this.drawn, bmp);
    else { this.drawn = 0; this.dirty = true; }
  }

  // ---------- loading ----------

  pump() {
    while (this.active < this.concurrency) {
      const i = this.nextToLoad();
      if (!i) break;
      this.load(i);
    }
  }

  nextToLoad() {
    const { target: c, dir, count, state } = this;
    const want = (i) => i >= 1 && i <= count && (state[i] === IDLE || state[i] === EVICTED);
    // 1. around the current position, nearest first, leaning in the scroll direction
    const ahead = this.small ? 40 : 60, behind = 12;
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
      if (this.drawn !== this.target) this.dirty = true;
      if (this.bytes > this.memCap) this.evict();
    } catch {
      failed = true;
      this.state[i] = ++this.tries[i] >= 3 ? FAILED : IDLE;
    }
    // after a failure, wait a little before using the slot again
    const release = () => { this.active--; this.pump(); };
    if (failed) setTimeout(release, 1000); else release();
  }

  evict() {
    const keepBytes = this.memCap * 0.8;
    const ready = [];
    for (let i = 1; i <= this.count; i++) if (this.state[i] === READY) ready.push(i);
    ready.sort((a, b) => Math.abs(b - this.target) - Math.abs(a - this.target));
    for (const i of ready) {
      if (this.bytes <= keepBytes || Math.abs(i - this.target) <= 80) break;
      this.bytes -= this.blobs[i].size;
      this.blobs[i] = null;
      this.state[i] = EVICTED;
    }
  }

  // ---------- drawing ----------

  isReady(i) {
    return this.state[i] === READY || this.bitmaps.has(i);
  }

  // Nearest frame that can be shown, preferring the side we are coming from (less jumpy).
  nearestReady(c) {
    for (let d = 0; d < this.count; d++) {
      const back = c - this.dir * d, fwd = c + this.dir * d;
      const backIn = back >= 1 && back <= this.count, fwdIn = fwd >= 1 && fwd <= this.count;
      if (backIn && this.isReady(back)) return back;
      if (fwdIn && this.isReady(fwd)) return fwd;
      if (!backIn && !fwdIn) break;
    }
    return 0;
  }

  // Called every animation frame.
  tick() {
    if (!this.dirty) return;
    const want = this.nearestReady(this.target);
    if (!want) return;
    if (want !== this.drawn) {
      const bmp = this.bitmaps.get(want);
      if (bmp) this.draw(want, bmp);
      else this.decode(want);
    }
    if (this.drawn === this.target) this.dirty = false;
    this.predecode();
  }

  decode(i) {
    if (this.decoding.has(i) || this.decoding.size >= 2) return;
    const blob = this.blobs[i];
    if (!blob) return;
    this.decoding.add(i);
    createImageBitmap(blob).then(
      (bmp) => {
        this.decoding.delete(i);
        this.keepBitmap(i, bmp);
        this.dirty = true;
      },
      () => {
        // unreadable file: drop it so it is fetched again
        this.decoding.delete(i);
        if (this.blobs[i]) this.bytes -= this.blobs[i].size;
        this.blobs[i] = null;
        this.state[i] = ++this.tries[i] >= 3 ? FAILED : IDLE;
      },
    );
  }

  // Decode the frame the scroll is heading to, so it is ready when we get there.
  predecode() {
    const next = this.target + this.dir * this.step;
    if (next >= 1 && next <= this.count && this.state[next] === READY && !this.bitmaps.has(next)) this.decode(next);
  }

  keepBitmap(i, bmp) {
    this.bitmaps.set(i, bmp);
    for (const [k, old] of this.bitmaps) {
      if (this.bitmaps.size <= this.bitmapCap) break;
      if (k === this.drawn || k === i) continue;
      old.close();
      this.bitmaps.delete(k);
    }
  }

  draw(i, bmp) {
    const { width: cw, height: ch } = this.canvas;
    const s = Math.max(cw / bmp.width, ch / bmp.height);
    const dw = bmp.width * s, dh = bmp.height * s;
    this.ctx.drawImage(bmp, (cw - dw) * this.focusX, (ch - dh) / 2, dw, dh);
    this.drawn = i;
    // mark as recently used
    this.bitmaps.delete(i);
    this.bitmaps.set(i, bmp);
  }
}
