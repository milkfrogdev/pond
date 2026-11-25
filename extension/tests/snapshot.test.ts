// @vitest-environment jsdom
import { describe, expect, it } from "vitest";
import { collectSnapshotInPage } from "../src/background/snapshot";

describe("collectSnapshotInPage", () => {
  it("collects visible interactive elements, assigns @eN refs, and masks passwords", () => {
    document.body.innerHTML = `
      <button id="btn1">New project</button>
      <input type="text" placeholder="Search" value="hello" />
      <input type="password" aria-label="Secret" value="supersecret" />
      <button style="display: none">Hidden</button>
    `;

    // JSDOM defaults getBoundingClientRect to 0x0, so stub visible bounding boxes
    for (const el of document.querySelectorAll("button, input")) {
      const style = (el as HTMLElement).style;
      el.getBoundingClientRect = () =>
        style.display === "none"
          ? ({ width: 0, height: 0, top: 0, left: 0, right: 0, bottom: 0 } as DOMRect)
          : ({ width: 100, height: 32, top: 10, left: 10, right: 110, bottom: 42 } as DOMRect);
    }

    const snap = collectSnapshotInPage(50);
    expect(snap.elements).toHaveLength(3);
    expect(snap.lines[0]).toContain('@e1 button "New project"');
    expect(snap.lines[1]).toContain('@e2 input "Search" value="hello"');
    expect(snap.lines[2]).toContain('@e3 input "Secret" [masked]');
    expect(snap.lines.join("\n")).not.toContain("supersecret");
    expect(snap.lines.join("\n")).not.toContain("Hidden");
  });
});
