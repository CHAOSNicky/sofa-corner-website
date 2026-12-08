// Development only (never in the production build): makes frame downloads behave like the live site
// on a first visit, so loading changes can be tested locally. Open http://localhost:5173/?slownet
//
// Model, measured on the live site (Dec 2026): every frame request waits ~0.42 s before data starts
// (the CDN edge fetches it from the origin), and all downloads share a ~24 Mbps line.
export function installSlowNetwork({ latencyMs = 420, mbps = 24 } = {}) {
  const realFetch = window.fetch.bind(window);
  const bytesPerMs = (mbps * 1e6) / 8 / 1000;
  const sleep = (ms) => new Promise((r) => setTimeout(r, Math.max(0, ms)));
  let lineFreeAt = 0;

  window.fetch = async (input, init) => {
    const url = typeof input === 'string' ? input : input.url;
    if (!url.includes('/frames/')) return realFetch(input, init);
    const res = await realFetch(input, init);
    const body = await res.arrayBuffer();
    await sleep(latencyMs);
    const now = performance.now();
    lineFreeAt = Math.max(lineFreeAt, now) + body.byteLength / bytesPerMs;
    await sleep(lineFreeAt - now);
    return new Response(body, { status: res.status, headers: res.headers });
  };
  console.info(`[dev] slow network: ${latencyMs} ms wait per frame, ${mbps} Mbps shared`);
}
