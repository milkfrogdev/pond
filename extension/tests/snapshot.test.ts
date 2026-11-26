// @vitest-environment jsdom
import { describe, expect, it } from "vitest";
import { collectSnapshotInPage } from "../src/background/snapshot";

function stubRect(el: Element, rect: Partial<DOMRect>): void {
  el.getBoundingClientRect = () =>
    ({
      width: 100,
      height: 32,
      top: 10,
      left: 10,
      right: 110,
      bottom: 42,
      x: 10,
      y: 10,
      toJSON: () => ({}),
      ...rect,
    }) as DOMRect;
}

describe("collectSnapshotInPage", () => {
  it("collects visible interactive elements, assigns @eN refs, and masks passwords", () => {
    document.body.innerHTML = `
      <button id="btn1">New project</button>
      <input type="text" placeholder="Search" value="hello" />
      <input type="password" aria-label="Secret" value="supersecret" />
      <button style="display: none">Hidden</button>
    `;

    for (const el of document.querySelectorAll("button, input")) {
      const style = (el as HTMLElement).style;
      stubRect(
        el,
        style.display === "none" ? { width: 0, height: 0 } : { width: 100, height: 32 },
      );
    }

    const snap = collectSnapshotInPage(50);
    expect(snap.elements).toHaveLength(3);
    expect(snap.lines[0]).toContain('@e1 button "New project"');
    expect(snap.lines[1]).toContain('@e2 input "Search" value="hello"');
    expect(snap.lines[2]).toContain('@e3 input "Secret" [masked]');
    expect(snap.lines.join("\n")).not.toContain("supersecret");
    expect(snap.lines.join("\n")).not.toContain("Hidden");
  });

  it("pierces open Shadow DOM, improves icon link labels, and annotates selects", () => {
    document.body.innerHTML = `
      <a id="icon-link" href="https://example.com/guide"><svg><title>Docs Guide</title></svg></a>
      <select aria-label="Region">
        <option value="cn" selected>China</option>
        <option value="us">United States</option>
      </select>
      <div id="shadow-host"></div>
    `;

    const host = document.getElementById("shadow-host")!;
    const root = host.attachShadow({ mode: "open" });
    root.innerHTML = `<button>Shadow Action</button>`;

    stubRect(document.getElementById("icon-link")!, { top: 20, bottom: 50 });
    stubRect(document.querySelector("select")!, { top: 60, bottom: 92 });
    stubRect(root.querySelector("button")!, { top: 120, bottom: 152 });

    const snap = collectSnapshotInPage({ maxElements: 50, viewportOnly: true });
    expect(snap.elements).toHaveLength(3);
    expect(snap.lines[0]).toContain('a "Docs Guide"');
    expect(snap.lines[1]).toContain('select "Region" value="China" (2 options)');
    expect(snap.lines[2]).toContain('button "Shadow Action"');
  });

  it("pierces same-origin iframes and marks inner elements with [frame]", () => {
    document.body.innerHTML = `
      <button id="outer-btn">Outer Submit</button>
      <iframe id="inner-frame"></iframe>
    `;
    const outerBtn = document.getElementById("outer-btn")!;
    const iframe = document.getElementById("inner-frame") as HTMLIFrameElement;
    stubRect(outerBtn, { top: 10, bottom: 42 });
    stubRect(iframe, { top: 80, left: 20, width: 320, height: 180, bottom: 260, right: 340 });

    const frameDoc = iframe.contentDocument!;
    frameDoc.body.innerHTML = `<button id="frame-btn">Inside Iframe</button>`;
    const frameBtn = frameDoc.getElementById("frame-btn")!;
    stubRect(frameBtn, { top: 15, left: 10, width: 120, height: 32, bottom: 47, right: 130 });

    const snap = collectSnapshotInPage({ maxElements: 50 });
    expect(snap.elements).toHaveLength(2);
    expect(snap.elements[0].inFrame).toBeUndefined();
    expect(snap.elements[1].inFrame).toBe(true);
    expect(snap.lines[1]).toContain('button "Inside Iframe" [frame]');
  });

  it("retains opacity:0 styled custom checkboxes while hiding opacity:0 buttons", () => {
    document.body.innerHTML = `
      <input id="custom-chk" type="checkbox" aria-label="Toggle Todo" style="opacity: 0" />
      <button id="ghost-btn" style="opacity: 0">Ghost Button</button>
    `;
    stubRect(document.getElementById("custom-chk")!, { width: 40, height: 40 });
    stubRect(document.getElementById("ghost-btn")!, { width: 100, height: 32 });

    const snap = collectSnapshotInPage(50);
    expect(snap.elements).toHaveLength(1);
    expect(snap.lines[0]).toContain('input "Toggle Todo"');
  });
});
