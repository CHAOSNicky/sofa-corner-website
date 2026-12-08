// Converts the rendered walkthrough PNG frames into web-ready WebP frames.
//
// Usage:
//   npm run frames -- <source-folder> [--from 1] [--to 2430] [--force]
//   (or set FRAMES_SRC instead of passing <source-folder>)
//
// Input : <source-folder>/final_0001.png ... final_2430.png (1920x1080)
// Output: public/frames/1920/0001.webp ... and public/frames/1280/0001.webp ...
// Existing outputs are skipped unless --force is given, so the script can be resumed.

import fs from 'node:fs/promises';
import path from 'node:path';
import os from 'node:os';
import { fileURLToPath } from 'node:url';
import sharp from 'sharp';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const OUT_DIR = path.join(ROOT, 'public', 'frames');

const FRAME_COUNT = 2430;
const WIDTHS = [1920, 1280];
const QUALITY = 85;
const SRC_PATTERN = (i) => `final_${String(i).padStart(4, '0')}.png`;
const OUT_NAME = (i) => `${String(i).padStart(4, '0')}.webp`;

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
  const input = path.join(src, SRC_PATTERN(i));
  const targets = WIDTHS.map((w) => ({ w, file: path.join(OUT_DIR, String(w), OUT_NAME(i)) }));
  const todo = [];
  for (const t of targets) if (force || !(await exists(t.file))) todo.push(t);
  if (!todo.length) return { skipped: true, bytes: 0 };

  const base = sharp(await fs.readFile(input));
  let bytes = 0;
  for (const { w, file } of todo) {
    let img = base.clone();
    if (w !== 1920) img = img.resize({ width: w, kernel: 'lanczos3' });
    const info = await img.webp({ quality: QUALITY, effort: 4 }).toFile(file);
    bytes += info.size;
  }
  return { skipped: false, bytes };
}

async function main() {
  for (const w of WIDTHS) await fs.mkdir(path.join(OUT_DIR, String(w)), { recursive: true });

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
