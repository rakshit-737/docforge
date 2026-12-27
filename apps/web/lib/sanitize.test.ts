import { describe, expect, it } from "vitest";
import { sanitizeRenderedHtml } from "./sanitize";

interface FakeNode {
  tagName: string;
  attributes: Array<{ name: string; value: string }>;
  removed: boolean;
  hasAttribute: (name: string) => boolean;
  getAttribute: (name: string) => string | null;
  removeAttribute: (name: string) => void;
  remove: () => void;
}

function makeNode(tagName: string, attrs: Record<string, string> = {}): FakeNode {
  const attributes = Object.entries(attrs).map(([name, value]) => ({ name, value }));
  return {
    tagName,
    attributes,
    removed: false,
    hasAttribute(name: string) {
      return attributes.some((a) => a.name.toLowerCase() === name.toLowerCase());
    },
    getAttribute(name: string) {
      return attributes.find((a) => a.name.toLowerCase() === name.toLowerCase())?.value ?? null;
    },
    removeAttribute(name: string) {
      const idx = attributes.findIndex((a) => a.name === name);
      if (idx >= 0) attributes.splice(idx, 1);
    },
    remove() {
      this.removed = true;
    },
  };
}

describe("sanitizeRenderedHtml", () => {
  it("strips dangerous elements, inline handlers, and javascript/html URIs", () => {
    const script = makeNode("SCRIPT");
    const iframe = makeNode("IFRAME", { src: "https://evil.example", srcdoc: "<p>x</p>" });
    const badStyle = makeNode("STYLE");
    const spoofedStyle = makeNode("STYLE", { "data-df-internal": "1" });
    const template = makeNode("TEMPLATE");
    const link = makeNode("LINK", { rel: "alternate stylesheet", href: "https://evil.example/x" });
    const animate = makeNode("ANIMATE", { attributeName: "href", values: "javascript:alert(1)" });
    const badImg = makeNode("IMG", {
      src: "data:text/html,<script>alert(1)</script>",
      srcset: "javascript:alert(1) 1x",
      onerror: "alert(1)",
      alt: "broken",
    });
    const badLink = makeNode("A", {
      href: " \u0000javascript:alert(1)",
      ping: "javascript:alert(1)",
      ONCLICK: "steal()",
    });
    const safeImg = makeNode("IMG", {
      src: "data:image/png;base64,iVBORw0KGgo=",
      alt: "diagram",
    });
    const safeLink = makeNode("A", { href: "#fig-setup" });

    const root = {
      querySelectorAll: () => [
        script,
        iframe,
        badStyle,
        spoofedStyle,
        template,
        link,
        animate,
        badImg,
        badLink,
        safeImg,
        safeLink,
      ],
    } as unknown as Element;

    sanitizeRenderedHtml(root);

    expect(script.removed).toBe(true);
    expect(iframe.removed).toBe(true);
    expect(badStyle.removed).toBe(true);
    expect(spoofedStyle.removed).toBe(true);
    expect(template.removed).toBe(true);
    expect(link.removed).toBe(true);
    expect(animate.removed).toBe(true);

    expect(badImg.removed).toBe(false);
    expect(badImg.hasAttribute("onerror")).toBe(false);
    expect(badImg.hasAttribute("src")).toBe(false);
    expect(badImg.hasAttribute("srcset")).toBe(false);
    expect(badImg.getAttribute("alt")).toBe("broken");

    expect(badLink.hasAttribute("href")).toBe(false);
    expect(badLink.hasAttribute("ping")).toBe(false);
    expect(badLink.hasAttribute("onclick")).toBe(false);

    expect(safeImg.getAttribute("src")).toBe("data:image/png;base64,iVBORw0KGgo=");
    expect(safeLink.getAttribute("href")).toBe("#fig-setup");
  });
});
