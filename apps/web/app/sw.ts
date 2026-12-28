/// <reference lib="webworker" />
/* The studio's service worker — full offline after first load (§5.3: the
   studio works with the network cable cut). Serwist is used as a runtime
   library and this file is compiled to public/sw.js by scripts/sync-assets
   (via esbuild, since the app builds on Turbopack),
   so there is no injected precache manifest: the caches fill as you visit,
   and every studio asset is same-origin, so one full load = offline forever.
   sw-register.tsx registers it in production. */
import { CacheFirst, NetworkFirst, Serwist, StaleWhileRevalidate } from "serwist";

declare const self: ServiceWorkerGlobalScope;
declare const __SW_REV__: string | undefined;

const REV = typeof __SW_REV__ === "string" ? __SW_REV__ : "dev";
const PAGES_CACHE = `docforge-pages-${REV}`;
const SURFACE_CACHE = `docforge-surface-${REV}`;
const BUILD_CACHE = "docforge-build";
const FONT_CACHE = "docforge-fonts";
const OCR_CACHE = "docforge-ocr";
const KOKORO_CACHE = "docforge-kokoro";

const serwist = new Serwist({
  skipWaiting: true,
  clientsClaim: true,
  navigationPreload: true,
  runtimeCaching: [
    {
      // pages: fresh when the wire is up, cached quickly when flaky or cut
      matcher: ({ request }) => request.mode === "navigate",
      handler: new NetworkFirst({
        cacheName: PAGES_CACHE,
        networkTimeoutSeconds: 1.5,
        matchOptions: { ignoreSearch: true },
      }),
    },
    {
      // hashed build assets are immutable
      matcher: ({ url }) => url.pathname.startsWith("/_next/static/"),
      handler: new CacheFirst({ cacheName: BUILD_CACHE }),
    },
    {
      // the embedded faces — immutable cuts
      matcher: ({ url }) => url.pathname.startsWith("/fonts/"),
      handler: new CacheFirst({ cacheName: FONT_CACHE }),
    },
    {
      // Tesseract worker, WASM cores, and traineddata — cached lazily on first OCR run
      matcher: ({ url }) => url.pathname.startsWith("/ocr/"),
      handler: new CacheFirst({ cacheName: OCR_CACHE }),
    },
    {
      // Kokoro-82M worker & ONNX Runtime WASM — cached lazily only if user enables AI Voice
      matcher: ({ url }) => url.pathname.startsWith("/kokoro/"),
      handler: new CacheFirst({ cacheName: KOKORO_CACHE }),
    },
    {
      // everything else same-origin (doc.css, fonts.css, icons, manifest, pdf worker)
      matcher: ({ url }) => url.origin === self.location.origin,
      handler: new StaleWhileRevalidate({ cacheName: SURFACE_CACHE }),
    },
  ],
});

self.addEventListener("install", (event) => {
  const warm = async (cacheName: string, urls: string[]) => {
    const cache = await caches.open(cacheName);
    await Promise.allSettled(urls.map((u) => cache.add(u)));
  };
  event.waitUntil(
    Promise.all([
      warm(PAGES_CACHE, ["/", "/studio", "/pdf", "/read"]),
      warm(SURFACE_CACHE, [
        "/doc.css",
        "/fonts.css",
        "/katex-inline.css",
        "/pdf.worker.min.mjs",
        "/manifest.webmanifest",
        "/icon.svg",
      ]),
      warm(FONT_CACHE, ["/fonts/DocForgeInter-Regular.ttf", "/fonts/DocForgeMono-Regular.ttf"]),
    ]).catch(() => undefined),
  );
});

self.addEventListener("activate", (event) => {
  const keep = new Set([
    PAGES_CACHE,
    SURFACE_CACHE,
    BUILD_CACHE,
    FONT_CACHE,
    OCR_CACHE,
    KOKORO_CACHE,
  ]);
  event.waitUntil(
    caches
      .keys()
      .then((names) => Promise.all(names.filter((n) => !keep.has(n)).map((n) => caches.delete(n))))
      .catch(() => undefined),
  );
});

serwist.addEventListeners();
