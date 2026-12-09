// Walkthrough settings.
//
// FRAME_BASE_URL: where the frames are served from. Default is this site (/frames).
// To move the frames to another server later, set VITE_FRAME_BASE_URL (in .env or the
// Netlify environment) to that server's frames folder, e.g. https://media.example.com/frames
export const FRAME_BASE_URL = (import.meta.env.VITE_FRAME_BASE_URL || '/frames').replace(/\/$/, '');
export const VIDEO_URL = import.meta.env.VITE_VIDEO_URL || '/video/sofa-corner-walkthrough.mp4';

export const FRAME_COUNT = 2430; // 81 s at 30 fps
// Frame sets made by scripts/build-frames.mjs. The player picks one by browser support and screen shape.
export const FRAME_SETS = {
  avif1920: { dir: '1920', ext: 'avif', w: 1920, h: 1080 },
  avif1280: { dir: '1280', ext: 'avif', w: 1280, h: 720 },
  // centre 1080x1080 of the full frame: all that an upright screen shows (the frame fills its height)
  portrait: { dir: 'portrait', ext: 'avif', w: 1080, h: 1080 },
  // backup for browsers without AVIF
  webp1280: { dir: '1280', ext: 'webp', w: 1280, h: 720 },
};
export const frameUrl = (set, i) => `${FRAME_BASE_URL}/${set.dir}/${String(i).padStart(4, '0')}.${set.ext}`;

// Scroll length of the whole walkthrough, in screen heights.
export const WALK_SCREENS = 30;

// Opening loading screen (src/gate.js): it waits until the rest of the walk can download in the time a
// visitor scrolling at a normal pace (the whole walk in NORMAL_WALK_SECONDS) takes, or GATE_MAX_MS at most.
export const NORMAL_WALK_SECONDS = 40;
export const GATE_MAX_MS = 15000;

// Opening text fades out by this frame; closing text shows from this frame on.
export const INTRO_OUT = 150;
export const OUTRO_IN = 2322;

// Zone frames from the final render (camera_markers.json).
// hold  = where the camera settles; text shows from just before hold to just before end.
// thumb = the reference view used for the service card and for "jump to zone".
export const ZONES = [
  { id: 'sofas', n: '01', start: 271, hold: 387, end: 502, thumb: 444 },
  { id: 'teapoy', n: '02', start: 503, hold: 619, end: 734, thumb: 676 },
  { id: 'chairs', n: '03', start: 735, hold: 851, end: 966, thumb: 908 },
  { id: 'dining', n: '04', start: 967, hold: 1083, end: 1198, thumb: 1140 },
  { id: 'beds', n: '05', start: 1199, hold: 1315, end: 1430, thumb: 1372 },
  { id: 'curtains', n: '06', start: 1431, hold: 1517, end: 1752, thumb: 1740 },
  { id: 'nets', n: '07', start: 1753, hold: 1839, end: 2074, thumb: 2062 },
  { id: 'repair', n: '08', start: 2075, hold: 2193, end: 2310, thumb: 2193 },
].map((z) => ({ ...z, textIn: z.hold - 12, textOut: z.end - 12 }));
