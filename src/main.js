import 'lenis/dist/lenis.css';
import '@fontsource-variable/cormorant-garamond';
import '@fontsource-variable/manrope';
import '@fontsource-variable/noto-serif-tamil';
import '@fontsource-variable/noto-sans-tamil';
import './styles.css';

import Lenis from 'lenis';
import { gsap } from 'gsap';
import { ScrollTrigger } from 'gsap/ScrollTrigger';

import {
  FRAME_COUNT,
  FRAME_SETS,
  ZONES,
  INTRO_OUT,
  OUTRO_IN,
  WALK_SCREENS,
  NORMAL_WALK_SECONDS,
  GATE_MAX_MS,
  VIDEO_URL,
  frameUrl,
} from './config.js';
import { SHOP } from './shop.js';
import { STRINGS, t, getLang, setLang, applyLanguage, onLangChange } from './i18n.js';
import { FramePlayer, canDecodeAvif } from './frames.js';
import { runGate } from './gate.js';

gsap.registerPlugin(ScrollTrigger);

// Opening loading screen: everything behind it stays still and unreachable until it is done.
const gateEl = document.getElementById('gate');
const behindGate = [...document.body.children].filter((el) => el !== gateEl && !['SCRIPT', 'NOSCRIPT'].includes(el.tagName));
const SCROLL_KEYS = new Set([' ', 'PageDown', 'PageUp', 'Home', 'End', 'ArrowDown', 'ArrowUp']);
const holdStill = (e) => {
  if (e.type !== 'keydown' || SCROLL_KEYS.has(e.key)) e.preventDefault();
};
const holdOpts = { passive: false, capture: true };
document.documentElement.classList.add('is-gated');
behindGate.forEach((el) => (el.inert = true));
for (const type of ['wheel', 'touchmove', 'keydown']) window.addEventListener(type, holdStill, holdOpts);
applyLanguage(gateEl);

// Development only: ?slownet simulates the live site's first-visit network (see src/dev/slow-network.js);
// ?slownet=10 for a slower line (Mbps).
if (import.meta.env.DEV && new URLSearchParams(location.search).has('slownet')) {
  const { installSlowNetwork } = await import('./dev/slow-network.js');
  installSlowNetwork({ mbps: Number(new URLSearchParams(location.search).get('slownet')) || 24 });
}
// AVIF frames where the browser can show them (most), else the WebP backup. Dev only: ?noavif tests the backup.
const avif = !(import.meta.env.DEV && new URLSearchParams(location.search).has('noavif')) && (await canDecodeAvif());
ScrollTrigger.config({ ignoreMobileResize: true });

const $ = (sel, root = document) => root.querySelector(sel);
const $$ = (sel, root = document) => [...root.querySelectorAll(sel)];
const reduceMotion = window.matchMedia('(prefers-reduced-motion: reduce)').matches;

// ---------------------------------------------------------------- zone markup

function buildZones() {
  const overlays = $('#zone-overlays');
  const rail = $('#rail');
  const cards = $('#cards');
  const select = $('#service-select');

  for (const z of ZONES) {
    overlays.insertAdjacentHTML(
      'beforeend',
      `<div class="overlay zone-text" data-zone="${z.id}">
        <p class="zone-n">${z.n}</p>
        <h2 data-i18n="zone.${z.id}.name"></h2>
        <p class="zone-line" data-i18n="zone.${z.id}.line"></p>
      </div>`,
    );
    rail.insertAdjacentHTML(
      'beforeend',
      `<button class="rail-dot" type="button" data-zone="${z.id}" data-frame="${z.thumb}">
        <span class="rail-n">${z.n}</span><span class="rail-label" data-i18n="zone.${z.id}.name"></span>
      </button>`,
    );
    cards.insertAdjacentHTML(
      'beforeend',
      `<article class="card reveal">
        <button class="card-media" type="button" data-frame="${z.thumb}" data-i18n-aria="services.see">
          <picture>
            <source srcset="${frameUrl(FRAME_SETS.avif1280, z.thumb)}" type="image/avif" />
            <img src="${frameUrl(FRAME_SETS.webp1280, z.thumb)}" alt="" loading="lazy" decoding="async" width="1280" height="720" />
          </picture>
        </button>
        <div class="card-body">
          <p class="card-n">${z.n}</p>
          <h3 data-i18n="zone.${z.id}.name"></h3>
          <p class="card-line" data-i18n="zone.${z.id}.line"></p>
          <button class="link-btn" type="button" data-frame="${z.thumb}">
            <span data-i18n="services.see"></span> <span aria-hidden="true">→</span>
          </button>
        </div>
      </article>`,
    );
    // option values stay in English so enquiries read the same in the Netlify dashboard
    select.insertAdjacentHTML(
      'beforeend',
      `<option value="${STRINGS.en[`zone.${z.id}.name`]}" data-i18n="zone.${z.id}.name"></option>`,
    );
  }
  select.insertAdjacentHTML('beforeend', '<option value="Something else" data-i18n="form.other"></option>');
}

// ---------------------------------------------------------------- shop details

function fillShop() {
  const lang = getLang();
  const put = (key, value) => {
    for (const el of $$(`[data-shop="${key}"]`)) {
      el.textContent = value || t('tbd');
      el.classList.toggle('placeholder', !value);
    }
  };
  const pick = (v) => (v ? v[lang] || v.en : '');
  const digits = (s) => (s || '').replace(/[^\d+]/g, '');

  put('address', pick(SHOP.address));
  put('hours', pick(SHOP.hours));
  put('phone', SHOP.phone);
  const person = pick(SHOP.contactPerson);
  $('#phone-label').textContent = person ? t('contact.callPerson').replace('{name}', person) : t('contact.phone');
  put('whatsapp', SHOP.whatsapp ? `+${SHOP.whatsapp.replace(/^(\d{2})(\d{5})(\d+)$/, '$1 $2 $3')}` : '');

  const phoneCard = $('#phone-card');
  if (SHOP.phone) phoneCard.href = `tel:${digits(SHOP.phone)}`;
  else phoneCard.removeAttribute('href');

  const waUrl = SHOP.whatsapp ? `https://wa.me/${SHOP.whatsapp}?text=${encodeURIComponent(t('contact.waText'))}` : '';
  const waCard = $('#wa-card');
  const fab = $('#wa-fab');
  if (waUrl) {
    waCard.href = waUrl;
    fab.href = waUrl;
    fab.hidden = false;
  } else {
    waCard.removeAttribute('href');
    fab.hidden = true;
  }

  const directions = $('#directions');
  directions.hidden = !SHOP.mapLink;
  if (SHOP.mapLink) directions.href = SHOP.mapLink;

  $('#form-lang').value = lang;
  $('#year').textContent = new Date().getFullYear();
}

// The map loads only when the visit section comes near, so it does not slow down the walkthrough.
function setupMap() {
  if (!SHOP.mapEmbedUrl) return;
  const map = $('#map');
  const io = new IntersectionObserver(
    (entries) => {
      if (!entries.some((e) => e.isIntersecting)) return;
      io.disconnect();
      const frame = document.createElement('iframe');
      frame.src = SHOP.mapEmbedUrl;
      frame.loading = 'lazy';
      frame.referrerPolicy = 'no-referrer-when-downgrade';
      frame.title = t('visit.mapTitle');
      frame.allowFullscreen = true;
      map.append(frame);
      map.classList.add('has-map');
    },
    { rootMargin: '600px 0px' },
  );
  io.observe(map);
}

// ---------------------------------------------------------------- smooth scroll

let lenis = null;
if (!reduceMotion) {
  lenis = new Lenis({ lerp: 0.1, wheelMultiplier: 0.9 });
  lenis.stop(); // until the opening loading screen is done
  lenis.on('scroll', ScrollTrigger.update);
  gsap.ticker.add((time) => lenis.raf(time * 1000));
  gsap.ticker.lagSmoothing(0);
}

function scrollToY(y, opts = {}) {
  if (lenis) lenis.scrollTo(y, { duration: 1.6, easing: (x) => 1 - Math.pow(1 - x, 3), ...opts });
  else window.scrollTo({ top: y, behavior: reduceMotion || opts.immediate ? 'auto' : 'smooth' });
}

// In-page links (#services, #visit ...)
document.addEventListener('click', (e) => {
  const a = e.target.closest('a[href^="#"]');
  if (!a) return;
  const id = a.getAttribute('href').slice(1);
  const el = id === 'top' ? document.body : document.getElementById(id);
  if (!el) return;
  e.preventDefault();
  scrollToY(id === 'top' ? 0 : el.getBoundingClientRect().top + window.scrollY);
  if (id !== 'top') history.replaceState(null, '', `#${id}`);
});

// ---------------------------------------------------------------- walkthrough

buildZones();

const walk = $('#walk');
walk.style.setProperty('--walk-screens', WALK_SCREENS);

const loader = $('#loader');

const player = new FramePlayer($('#walk-canvas'), {
  count: FRAME_COUNT,
  sets: FRAME_SETS,
  avif,
  urlFor: frameUrl,
  // small hint only while the picture can't keep up with the scroll (or before the first frame)
  onStatus: ({ buffering }) => loader.classList.toggle('is-done', !buffering),
});
gsap.ticker.add(() => player.tick());
if (import.meta.env.DEV) window.__player = player; // for local testing only
window.addEventListener('resize', () => player.resize());

const intro = $('.intro');
const outro = $('.outro');
const rail = $('#rail');
const zoneEls = $$('.zone-text');
const railDots = $$('.rail-dot');
let shownZone;
let activeZone;

function updateOverlays(i) {
  intro.classList.toggle('is-visible', i < INTRO_OUT);
  outro.classList.toggle('is-visible', i >= OUTRO_IN);
  rail.classList.toggle('is-visible', i >= INTRO_OUT && i < OUTRO_IN);

  const textZone = ZONES.find((z) => i >= z.textIn && i <= z.textOut)?.id ?? null;
  if (textZone !== shownZone) {
    shownZone = textZone;
    zoneEls.forEach((el) => el.classList.toggle('is-visible', el.dataset.zone === textZone));
  }
  const zone = ZONES.find((z) => i >= z.start && i <= z.end)?.id ?? null;
  if (zone !== activeZone) {
    activeZone = zone;
    railDots.forEach((el) => {
      const on = el.dataset.zone === zone;
      el.classList.toggle('is-active', on);
      if (on) el.setAttribute('aria-current', 'step');
      else el.removeAttribute('aria-current');
    });
  }
}

const setFrameFromProgress = (p) => {
  const f = 1 + p * (FRAME_COUNT - 1);
  player.setTarget(f);
  updateOverlays(Math.round(f));
};

const walkTrigger = ScrollTrigger.create({
  trigger: walk,
  start: 'top top',
  end: 'bottom bottom',
  onUpdate: (self) => setFrameFromProgress(self.progress),
  onRefresh: (self) => setFrameFromProgress(self.progress),
});

// The opening loading screen waits for enough of the walk (from where the visitor is) to load. Opened
// further down the page (a link to #contact, a reload there): no wait.
runGate({
  el: gateEl,
  player,
  count: FRAME_COUNT,
  walkSeconds: NORMAL_WALK_SECONDS,
  maxMs: GATE_MAX_MS,
  isBelowWalk: () => window.scrollY >= walkTrigger.end,
  onDone: (reason) => {
    document.documentElement.classList.remove('is-gated');
    behindGate.forEach((el) => (el.inert = false));
    for (const type of ['wheel', 'touchmove', 'keydown']) window.removeEventListener(type, holdStill, holdOpts);
    lenis?.start();
    if (import.meta.env.DEV) window.__gate = { reason, at: Math.round(performance.now()) }; // for local testing only
  },
});

// Jump to a zone: land a little before it and glide in, so the camera arrives at the view.
function scrollToFrame(frame) {
  const yFor = (f) => walkTrigger.start + ((f - 1) / (FRAME_COUNT - 1)) * (walkTrigger.end - walkTrigger.start);
  const target = yFor(frame);
  const far = Math.abs(window.scrollY - target) > (walkTrigger.end - walkTrigger.start) * 0.12;
  if (far) scrollToY(yFor(Math.max(1, frame - 75)), { immediate: true });
  scrollToY(target, { duration: far ? 1.8 : 1.4 });
}

document.addEventListener('click', (e) => {
  const btn = e.target.closest('[data-frame]');
  if (btn) scrollToFrame(Number(btn.dataset.frame));
});

// Header turns solid once the walkthrough is over.
const header = $('#header');
ScrollTrigger.create({
  trigger: '#services',
  start: 'top 80px',
  end: 'max',
  onToggle: (self) => header.classList.toggle('is-solid', self.isActive),
});

// ---------------------------------------------------------------- video

const dialog = $('#video-dialog');
const video = $('#video');
function openVideo() {
  if (!video.getAttribute('src')) {
    video.poster = frameUrl(avif ? FRAME_SETS.avif1280 : FRAME_SETS.webp1280, 1);
    video.src = VIDEO_URL;
  }
  dialog.showModal();
  lenis?.stop();
  video.play().catch(() => {});
}
document.addEventListener('click', (e) => {
  if (e.target.closest('[data-video]')) openVideo();
});
$('#video-close').addEventListener('click', () => dialog.close());
dialog.addEventListener('click', (e) => {
  if (e.target === dialog) dialog.close();
});
dialog.addEventListener('close', () => {
  video.pause();
  lenis?.start();
});

// ---------------------------------------------------------------- enquiry form (Netlify Forms)

const form = $('#enquiry-form');
const formStatus = $('#form-status');
form.addEventListener('submit', async (e) => {
  e.preventDefault();
  const send = $('#form-send');
  send.disabled = true;
  formStatus.dataset.state = '';
  formStatus.textContent = t('form.sending');
  try {
    const res = await fetch('/', {
      method: 'POST',
      headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
      body: new URLSearchParams(new FormData(form)).toString(),
    });
    if (!res.ok) throw new Error(`HTTP ${res.status}`);
    form.reset();
    formStatus.dataset.state = 'ok';
    formStatus.textContent = t('form.ok');
  } catch {
    formStatus.dataset.state = 'err';
    formStatus.textContent = t('form.err');
  } finally {
    send.disabled = false;
    $('#form-lang').value = getLang();
  }
});

// ---------------------------------------------------------------- language

$('#lang-toggle').addEventListener('click', () => setLang(getLang() === 'en' ? 'ta' : 'en'));
onLangChange(() => {
  fillShop();
  formStatus.textContent = '';
  ScrollTrigger.refresh();
});

// ---------------------------------------------------------------- entrance animations

if (!reduceMotion) {
  for (const el of $$('.reveal')) {
    gsap.from(el, {
      y: 28,
      opacity: 0,
      duration: 0.9,
      ease: 'power2.out',
      scrollTrigger: { trigger: el, start: 'top 90%', once: true },
    });
  }
}

applyLanguage();
setupMap();
updateOverlays(1);
