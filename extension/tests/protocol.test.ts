import { describe, expect, it } from "vitest";
import {
  computeHmacHex,
  formatPairingCode,
  normalizePairingCode,
} from "../src/shared/protocol";

describe("protocol helpers", () => {
  it("normalizes and formats pairing codes including pasted lines with spaces", () => {
    expect(normalizePairingCode(" ab23-cd45 ")).toBe("AB23CD45");
    expect(normalizePairingCode("Pond pairing code (valid 600s): K7M9-P4X2")).toBe("K7M9P4X2");
    expect(formatPairingCode("ab23cd45")).toBe("AB23-CD45");
    expect(formatPairingCode("ab2")).toBe("AB2");
  });

  it("computes deterministic HMAC-SHA256 hex matching RFC 4231 test case 1", async () => {
    const key = "0b".repeat(20);
    const msg = "Hi There";
    const sig = await computeHmacHex(key, msg);
    expect(sig).toBe("b0344c61d8db38535ca8afceaf0bf12b881dc200c9833da726e9376c2e32cff7");
  });
});
