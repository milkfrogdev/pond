import { describe, expect, it } from "vitest";
import {
  formatPondGroupTitle,
  isPondGroupTitle,
  isRestrictedWebStoreUrl,
  isUrlAllowed,
} from "../src/background/debugger";

describe("debugger helpers", () => {
  it("recognizes plain and counted Pond tab group titles", () => {
    expect(isPondGroupTitle("Pond")).toBe(true);
    expect(isPondGroupTitle("Pond 1")).toBe(true);
    expect(isPondGroupTitle("Pond 12")).toBe(true);
    expect(isPondGroupTitle("Pond · 2")).toBe(false);
    expect(isPondGroupTitle("Agents 1")).toBe(false);
    expect(isPondGroupTitle("")).toBe(false);
    expect(isPondGroupTitle(undefined)).toBe(false);
  });

  it("formats compact tab group titles without middle-dot clutter", () => {
    expect(formatPondGroupTitle(0)).toBe("Pond");
    expect(formatPondGroupTitle(1)).toBe("Pond 1");
    expect(formatPondGroupTitle(3)).toBe("Pond 3");
  });

  it("blocks browser-internal and filesystem URL schemes", () => {
    expect(isUrlAllowed("https://example.com")).toBe(true);
    expect(isUrlAllowed("http://127.0.0.1:8080/test")).toBe(true);
    expect(isUrlAllowed("chrome://settings")).toBe(false);
    expect(isUrlAllowed("chrome-untrusted://terminal")).toBe(false);
    expect(isUrlAllowed("chrome-search://local-ntp")).toBe(false);
    expect(isUrlAllowed("filesystem:https://example.com/temporary/a.txt")).toBe(false);
    expect(isUrlAllowed("file:///C:/Windows/win.ini")).toBe(false);
  });

  it("identifies browser extension store URLs restricted by Chrome debugger", () => {
    expect(isRestrictedWebStoreUrl("https://chromewebstore.google.com/category/extensions")).toBe(true);
    expect(isRestrictedWebStoreUrl("https://chrome.google.com/webstore/detail/xyz")).toBe(true);
    expect(isRestrictedWebStoreUrl("https://microsoftedge.microsoft.com/addons/detail/abc")).toBe(true);
    expect(isRestrictedWebStoreUrl("https://chrome-stats.com/chrome/top")).toBe(false);
  });
});
