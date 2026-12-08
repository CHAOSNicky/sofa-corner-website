// Walkthrough settings.
//
// FRAME_BASE_URL: where the WebP frames are served from. Default is this site (/frames).
// To move the frames to another server later, set VITE_FRAME_BASE_URL (in .env or the
// Netlify environment) to that server's frames folder, e.g. https://media.example.com/frames
export const FRAME_BASE_URL = (import.meta.env.VITE_FRAME_BASE_URL || '/frames').replace(/\/$/, '');
export const VIDEO_URL = import.meta.env.VITE_VIDEO_URL || '/video/sofa-corner-walkthrough.mp4';

export const FRAME_COUNT = 2430; // 81 s at 30 fps
export const FRAME_WIDTHS = [1280, 1920];
export const frameUrl = (width, i) => `${FRAME_BASE_URL}/${width}/${String(i).padStart(4, '0')}.webp`;

// Scroll length of the whole walkthrough, in screen heights.
export const WALK_SCREENS = 30;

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
