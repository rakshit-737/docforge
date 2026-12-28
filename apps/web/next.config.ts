import type { NextConfig } from "next";

/* The hosted app's content-security policy (ledger #12, CSP slice). Every
   source is same-origin — the policy doubles as an enforced statement of the
   local-first commitment: the browser refuses any remote script, style, font,
   image or connection.

   Scheme allowances the studio actually needs:
   - script-src blob:   importGlobalScript() runs vendored bundles as Blob-URL
                        ES modules (the CSP-clean replacement for eval)
   - style-src blob: + connect-src blob:
                        PreviewController hands Paged.js the document CSS as a
                        Blob URL; the polisher fetches it
   - style-src 'unsafe-inline'
                        Paged.js and the engine inject <style> elements; React
                        writes inline style attributes
   - script-src 'unsafe-inline'
                        Next's bootstrap and the theme no-flash snippet are
                        inline scripts on prerendered pages, where a nonce
                        cannot exist (upgrade path: hash-based, ledger #12)
   - font-src/img-src data:
                        __FONT_DATA__ export preflight and pasted images inline
                        as data: URLs */
const csp = [
  "default-src 'self'",
  "script-src 'self' 'unsafe-inline' 'wasm-unsafe-eval' blob:",
  "style-src 'self' 'unsafe-inline' blob:",
  "img-src 'self' data: blob:",
  "font-src 'self' data:",
  "connect-src 'self' blob: data:",
  "worker-src 'self' blob:",
  "manifest-src 'self'",
  "object-src 'none'",
  "base-uri 'self'",
  "form-action 'self'",
  "frame-ancestors 'none'",
].join("; ");

/* Only /read and its opt-in Kokoro-82M worker may download neural TTS weights
   from Hugging Face when the user explicitly clicks "Use AI Voice". All other
   routes (/, /studio, /pdf) stay strictly same-origin. */
const readCsp = csp.replace(
  "connect-src 'self' blob: data:",
  "connect-src 'self' blob: data: https://huggingface.co https://*.hf.co https://cdn-lfs.huggingface.co https://cdn-lfs-us-1.huggingface.co https://cdn-lfs-eu-1.huggingface.co",
);

const nextConfig: NextConfig = {
  // Workspace packages export TypeScript source (exports → ./src/index.ts);
  // Next transpiles them in-place so the studio always runs the live code.
  transpilePackages: [
    "@docforge/engine",
    "@docforge/export-docx",
    "@docforge/importers",
    "@docforge/mathml-omml",
    "@docforge/pdf-editor",
  ],
  images: { unoptimized: true },
  experimental: {
    optimizePackageImports: [
      "@radix-ui/react-alert-dialog",
      "@radix-ui/react-dialog",
      "@radix-ui/react-dropdown-menu",
      "@radix-ui/react-tooltip",
    ],
  },
  async headers() {
    const immutable = [{ key: "Cache-Control", value: "public, max-age=31536000, immutable" }];
    const surfaceCache = [
      { key: "Cache-Control", value: "public, max-age=3600, stale-while-revalidate=86400" },
    ];
    const baseHeaders = [
      { key: "X-Content-Type-Options", value: "nosniff" },
      { key: "Referrer-Policy", value: "strict-origin-when-cross-origin" },
      { key: "X-Frame-Options", value: "DENY" },
      { key: "Permissions-Policy", value: "camera=(), microphone=(), geolocation=()" },
    ];
    return [
      {
        source: "/((?!read$|kokoro/).*)",
        headers: [{ key: "Content-Security-Policy", value: csp }, ...baseHeaders],
      },
      {
        source: "/read",
        headers: [{ key: "Content-Security-Policy", value: readCsp }, ...baseHeaders],
      },
      {
        source: "/kokoro/:path*",
        headers: [
          { key: "Content-Security-Policy", value: readCsp },
          ...baseHeaders,
          ...surfaceCache,
        ],
      },
      { source: "/fonts/:path*", headers: immutable },
      { source: "/lettering/:path*", headers: immutable },
      { source: "/ocr/:path*", headers: immutable },
      { source: "/doc.css", headers: surfaceCache },
      { source: "/fonts.css", headers: surfaceCache },
      { source: "/katex-inline.css", headers: surfaceCache },
      { source: "/pdf.worker.min.mjs", headers: surfaceCache },
    ];
  },
};

export default nextConfig;
