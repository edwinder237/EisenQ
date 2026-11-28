import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it, vi } from "vitest";

// /capture?url=…: the page the extension captured from, shown as a link and
// written into the task's notes. Only an http(s) address is used.

const search = vi.hoisted(() => ({ value: "" }));
vi.mock("next/navigation", () => ({ useSearchParams: () => new URLSearchParams(search.value) }));
vi.mock("~/hooks/useEditorialTheme", () => ({ useEditorialTheme: () => undefined }));

async function render(query: Record<string, string>) {
  search.value = new URLSearchParams(query).toString();
  const { default: CaptureForm } = await import("~/app/capture/CaptureForm");
  return renderToStaticMarkup(createElement(CaptureForm));
}

describe("CaptureForm", () => {
  it("links an http(s) source page", async () => {
    const html = await render({ url: "https://example.com/offer?id=1", title: "An offer" });
    expect(html).toContain('href="https://example.com/offer?id=1"');
  });

  it("drops a source address that isn't http(s)", async () => {
    for (const url of ["javascript:alert(document.cookie)", "JaVaScRiPt:alert(1)", " javascript:alert(1)", "data:text/html,<script>alert(1)</script>", "vbscript:msgbox(1)"]) {
      const html = await render({ url, title: "A page" });
      expect(html, url).not.toMatch(/href="\s*(javascript|data|vbscript):/i);
      expect(html, url).not.toContain("alert(");
      expect(html, url).not.toContain("msgbox(");
    }
  });
});
