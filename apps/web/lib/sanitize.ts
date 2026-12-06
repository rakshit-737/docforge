/* ============================================================
   sanitize.ts — web-layer XSS sanitization for preview & standalone HTML.

   The core engine (@docforge/engine) is byte-pinned to the classic v1-classic
   output and permits raw HTML inside Markdown. When rendering that DOM into the
   live Next.js web workspace or a standalone .html export, strip active script
   gadgets (scripts, iframes/objects/embeds, on* inline event handlers, and
   javascript:/vbscript:/text/html URLs) while preserving legitimate DocForge
   typography, KaTeX math markup, hljs tokens, SVGs, and data:image attachments.
   ============================================================ */

const BLOCKED_TAGS = new Set([
  "SCRIPT",
  "IFRAME",
  "OBJECT",
  "EMBED",
  "APPLET",
  "BASE",
  "META",
  "FOREIGNOBJECT",
]);

const URL_ATTRS = new Set(["href", "src", "xlink:href", "action", "formaction", "poster"]);
const MEDIA_TAGS = new Set(["IMG", "SOURCE", "VIDEO", "AUDIO"]);

const UNSAFE_SCHEME = /^\s*(javascript|vbscript):/i;
const SAFE_DATA_IMAGE = /^\s*data:image\/(?:png|jpeg|jpg|gif|webp|avif|svg\+xml)(?:;|,)/i;

function isSafeAttrUrl(raw: string, tagName: string): boolean {
  let val = "";
  for (let i = 0; i < raw.length; i++) {
    if (raw.charCodeAt(i) > 32) val += raw[i];
  }
  if (!val) return true;
  if (UNSAFE_SCHEME.test(val)) return false;
  if (/^data:/i.test(val)) {
    return MEDIA_TAGS.has(tagName) && SAFE_DATA_IMAGE.test(val);
  }
  return true;
}

/** Sanitize a rendered document root in-place before mounting or exporting. */
export function sanitizeRenderedHtml(root: Element): void {
  const doomed: Element[] = [];
  const all = root.querySelectorAll("*");
  for (const el of all) {
    const tag = el.tagName.toUpperCase();
    if (BLOCKED_TAGS.has(tag)) {
      doomed.push(el);
      continue;
    }
    if (tag === "STYLE" && !el.hasAttribute("data-df-internal")) {
      doomed.push(el);
      continue;
    }
    if (tag === "LINK") {
      const rel = (el.getAttribute("rel") || "").toLowerCase();
      if (rel === "import" || rel === "preload" || rel === "stylesheet") {
        doomed.push(el);
        continue;
      }
    }
    for (const attr of [...el.attributes]) {
      const lower = attr.name.toLowerCase();
      if (lower.startsWith("on")) {
        el.removeAttribute(attr.name);
        continue;
      }
      if (URL_ATTRS.has(lower) && !isSafeAttrUrl(attr.value, tag)) {
        el.removeAttribute(attr.name);
        continue;
      }
      if (lower === "srcdoc") {
        el.removeAttribute(attr.name);
      }
    }
  }
  for (const el of doomed) {
    el.remove();
  }
}
