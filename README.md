# Sofa Corner website

Website for **Sofa Corner · Furniture & Furnishing**, Namakkal. Scrolling walks visitors through a 3D render
of the showroom (2,430 frames, 81 s), past eight zones: customized sofas, teapoy tables, ergonomic chairs and
desks, dining tables, mattresses and beds, motorized curtains, mosquito nets and sofa restoration.

English and Tamil. Built with Vite, vanilla JS, GSAP (ScrollTrigger) and Lenis.

## Run locally

```bash
npm install
npm run dev      # http://localhost:5173
npm run build    # output in dist/
```

Development only: `http://localhost:5173/?slownet` makes frame downloads behave like a first visit to the
live site (0.42 s wait per frame, 24 Mbps shared); `?slownet=10` for a 10 Mbps line. `?noavif` tests the
WebP backup.

## Loading screen

A dark loading screen (`src/gate.js`) shows when the page opens. It stays until the rest of the walk can
finish downloading in the time a visitor scrolling at a normal pace (the whole walk in 40 s) takes to walk
through it, or 15 s at most. Fast connections and return visits pass in a moment; opening the page further
down (for example `#contact`) skips it. Both numbers are in `src/config.js`.

## Frames

`public/frames/` holds the walkthrough, frames `0001` to `2430`, in four sets. The site picks one by
browser support and screen shape:

| Folder | Format | Used for |
|---|---|---|
| `1920/*.avif` | AVIF q60, 1920×1080 | large or high-density wide screens |
| `1280/*.avif` | AVIF q60, 1280×720 | smaller wide screens |
| `portrait/*.avif` | AVIF q60, centre 1080×1080 | upright phones and tablets (they only show the centre) |
| `1280/*.webp` | WebP q85, 1280×720 | browsers without AVIF |

AVIF q60 measured as close to the original render as WebP q85, at about 57 % of the size. To rebuild the
frames from the rendered PNGs (`final_0001.png` ... `final_2430.png`):

```bash
npm run frames -- <folder-with-the-pngs>
```

To serve the frames from another server, set `VITE_FRAME_BASE_URL` (for example
`https://media.example.com/frames`) in `.env` or in the Netlify environment and rebuild.

## Where things are

| File | What |
|---|---|
| `src/config.js` | Frame count, zone frame ranges, scroll length, loading screen timing |
| `src/shop.js` | Address, phone, WhatsApp, hours, map |
| `src/i18n.js` | All English and Tamil text |
| `src/frames.js` | Frame loading and drawing |
| `src/gate.js` | Opening loading screen |
| `src/main.js` | Page behaviour (scroll, zones, video, form, language) |
| `netlify.toml` | Netlify build and cache settings |

The enquiry form uses Netlify Forms; submissions appear in the Netlify dashboard.
