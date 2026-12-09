// Dark loading screen shown when the page opens, before the walkthrough.
//
// It stays until the rest of the walk can finish downloading in the time a visitor scrolling at a
// normal pace takes to walk through it (the rule video players use before they start playing), or
// until the time limit. On a fast connection, or on a return visit (frames already in the browser
// cache), it passes in a moment. The number shown never goes back, and it also climbs with time, so
// it always reaches 100 % by the time limit.

const MIN_AHEAD = 90; // frames ready in a row from where the visitor starts (about one screen of scrolling)
const SAFETY = 0.85; // count on 85 % of the measured speed while the visitor scrolls
const MEASURE_MS = 150;

export function runGate({ el, player, count, walkSeconds, maxMs, isBelowWalk, onDone }) {
  const pctEl = el.querySelector('.gate-pct');
  const bar = el.querySelector('.gate-bar i');
  const framesPerSec = count / walkSeconds;
  let shown = 0; // 0..1 on screen
  let progress = 0; // 0..1 from the downloads
  let ready = false;
  let lastMeasure = -Infinity;
  let fullAt = 0;
  let done = false;
  let lastPct = -1;

  function measure() {
    const s = player.loadStats();
    // frames that can still arrive while the visitor walks the rest of the way at a normal pace
    const arriveLater = s.avgBytes ? (s.bytesPerSec * SAFETY * (s.total / framesPerSec)) / s.avgBytes : 0;
    const mustHave = s.total - arriveLater; // frames needed before the walk starts
    const have = s.total - s.missing;
    const byDownload = mustHave <= 0 ? 1 : have / mustHave;
    const byAhead = s.ahead / Math.min(MIN_AHEAD, s.total);
    progress = s.drawn ? Math.min(1, byDownload, byAhead) : 0;
    ready = progress >= 1;
  }

  function render(p) {
    const pct = Math.floor(p * 100);
    if (pct === lastPct) return;
    lastPct = pct;
    pctEl.textContent = `${pct}%`;
    bar.style.transform = `scaleX(${p})`;
    el.setAttribute('aria-valuenow', String(pct));
  }

  function finish(reason, instant = false) {
    if (done) return;
    done = true;
    stop();
    if (instant) el.classList.add('is-instant');
    el.classList.add('is-done');
    el.setAttribute('aria-hidden', 'true');
    onDone(reason);
  }

  function tick() {
    if (done) return;
    const now = performance.now();
    if (isBelowWalk()) return finish('below', true); // opened further down the page: no wait
    if (now - lastMeasure > MEASURE_MS) {
      lastMeasure = now;
      measure();
    }
    const timeUp = now >= maxMs;
    const target = ready || timeUp ? 1 : Math.max(progress, now / maxMs);
    // ease toward the target; quicker at the end so a fast connection is not held back by the animation
    shown = Math.min(1, Math.max(shown, shown + (target - shown) * (target === 1 ? 0.2 : 0.06)));
    if (target === 1 && 1 - shown < 0.005) shown = 1;
    render(shown);
    if (shown === 1) {
      fullAt ||= now;
      if (now - fullAt > 250) finish(ready ? 'ready' : 'time');
    }
  }

  // own animation loop, so it runs even before the rest of the page is set up
  let raf = requestAnimationFrame(function loop() {
    tick();
    if (!done) raf = requestAnimationFrame(loop);
  });
  const stop = () => cancelAnimationFrame(raf);

  return { finish };
}
