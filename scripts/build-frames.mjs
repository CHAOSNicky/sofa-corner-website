// Converts the rendered walkthrough PNG frames into web-ready frames.
//
// Usage:
//   npm run frames -- <source-folder> [--from 1] [--to 2430] [--force]
//   (or set FRAMES_SRC instead of passing <source-folder>)
//
// Input : <source-folder>/final_0001.png ... final_2430.png (1920x1080)
// Output (NNNN = 0001 ... 2430):
//   public/frames/1920/NNNN.avif      full frame, large or high-density screens
//   public/frames/1280/NNNN.avif      full frame, smaller screens
//   public/frames/portrait/NNNN.avif  centre 1080x1080 of the full frame: upright phones and tablets only
//                                     ever show this part, so it is the same pixels for less download
//   public/frames/1280/NNNN.webp      backup for browsers without AVIF
// AVIF q60 measured as close to the original render as WebP q85, at about 57 % of the size.
// Existing outputs are skipped unless --force is given, so the script can be resumed.

import fs from 'node:fs/promises';
import path from 'node:path';
import os from 'node:os';
import { fileURLToPath } from 'node:url';
import sharp from 'sharp';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const OUT_DIR = path.join(ROOT, 'public', 'frames');

const FRAME_COUNT = 2430;
const AVIF = { quality: 60, effort: 4, chromaSubsampling: '4:2:0' };
const WEBP = { quality: 85, effort: 4 };
// Keep the portrait crop in step with FramePlayer (centred: focusX 0.5).
const PORTRAIT = { left: (1920 - 1080) / 2, top: 0, width: 1080, height: 1080 };
const SETS = [
  { dir: '1920', ext: 'avif', make: (img) => img.avif(AVIF) },
  { dir: '1280', ext: 'avif', make: (img) => img.resize({ width: 1280, kernel: 'lanczos3' }).avif(AVIF) },
  { dir: 'portrait', ext: 'avif', make: (img) => img.extract(PORTRAIT).avif(AVIF) },
  { dir: '1280', ext: 'webp', make: (img) => img.resize({ width: 1280, kernel: 'lanczos3' }).webp(WEBP) },
];
const SRC_PATTERN = (i) => `final_${String(i).padStart(4, '0')}.png`;
const OUT_NAME = (i, ext) => `${String(i).padStart(4, '0')}.${ext}`;

const args = process.argv.slice(2);
const flag = (name, fallback) => {
  const at = args.indexOf(name);
  return at >= 0 ? args[at + 1] : fallback;
};
const force = args.includes('--force');
const from = Number(flag('--from', 1));
const to = Number(flag('--to', FRAME_COUNT));
const src = args.find((a, i) => !a.startsWith('--') && !['--from', '--to'].includes(args[i - 1])) || process.env.FRAMES_SRC;

if (!src) {
  console.error('Give the source folder: npm run frames -- <folder>   (or set FRAMES_SRC)');
  process.exit(1);
}

const exists = (p) => fs.access(p).then(() => true, () => false);

async function convert(i) {
  const todo = [];
  for (const set of SETS) {
    const file = path.join(OUT_DIR, set.dir, OUT_NAME(i, set.ext));
    if (force || !(await exists(file))) todo.push({ ...set, file });
  }
  if (!todo.length) return { skipped: true, bytes: 0 };

  const base = sharp(await fs.readFile(path.join(src, SRC_PATTERN(i)))).removeAlpha();
  let bytes = 0;
  for (const { make, file } of todo) bytes += (await make(base.clone()).toFile(file)).size;
  return { skipped: false, bytes };
}

async function main() {
  for (const dir of new Set(SETS.map((s) => s.dir))) await fs.mkdir(path.join(OUT_DIR, dir), { recursive: true });

  const frames = [];
  for (let i = from; i <= to; i++) frames.push(i);

  const workers = Math.max(2, Math.min(8, Math.floor(os.cpus().length / 2)));
  sharp.concurrency(2);
  let next = 0, done = 0, written = 0, totalBytes = 0;
  const t0 = Date.now();

  async function worker() {
    while (next < frames.length) {
      const i = frames[next++];
      const r = await convert(i);
      done++;
      if (!r.skipped) { written++; totalBytes += r.bytes; }
      if (done % 50 === 0 || done === frames.length) {
        const s = (Date.now() - t0) / 1000;
        const eta = written ? Math.round((s / done) * (frames.length - done)) : 0;
        console.log(`${done}/${frames.length} frames  (${written} converted, ${(totalBytes / 1048576).toFixed(1)} MB, ${s.toFixed(0)} s, ~${eta} s left)`);
      }
    }
  }

  await Promise.all(Array.from({ length: workers }, worker));
  console.log(`Done: ${written} frames converted in ${((Date.now() - t0) / 1000).toFixed(0)} s.`);
}

main().catch((err) => {
  console.error(err);
  process.exit(1);
});
