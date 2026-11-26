import { PondTestClient, assert } from "./pond_client.mjs";

const client = new PondTestClient();
const results = [];

async function runSite(idx, name, fn) {
  const session = `rw-${idx}`;
  const t0 = Date.now();
  try {
    const detail = await fn(session);
    const ms = Date.now() - t0;
    results.push({ idx, name, ok: true, ms, detail: detail || "" });
    console.log(`[PASS] ${String(idx).padStart(2, "0")} ${name} (${ms} ms)${detail ? ` — ${detail}` : ""}`);
  } catch (err) {
    const ms = Date.now() - t0;
    const msg = err instanceof Error ? err.message : String(err);
    results.push({ idx, name, ok: false, ms, error: msg });
    console.error(`[FAIL] ${String(idx).padStart(2, "0")} ${name} (${ms} ms) — ${msg}`);
  } finally {
    await client.cmd("tabs_group_close", { session }).catch(() => {});
  }
}

async function main() {
  const st = await client.status();
  assert(st.relay_running && st.browsers.length > 0, "Pond relay must be running with a paired browser");
  console.log(`Running 12-site real-world regression against Pond v${st.version} (${st.browsers[0].browser_id})`);

  // 01: VitePress SPA + Algolia search modal + read + back/forward
  await runSite(1, "vite.dev (SPA + Algolia Search + Read + History)", async (session) => {
    await client.cmd("navigate", { session, url: "https://vite.dev/", wait_until: "load" }, 45_000);
    const snap = await client.cmd("snapshot", { session, viewport_only: true });
    const badA = snap.elements.filter((e) => e.tag === "a" && e.label === "a").length;
    assert(badA === 0, `Found ${badA} degenerate 'a' labels`);
    const searchBtn = snap.elements.find((e) => e.label.toLowerCase().includes("search"));
    assert(searchBtn, "Search trigger not found on vite.dev");
    await client.cmd("click", { session, target: searchBtn.ref });
    await client.cmd("wait", { session, target: "input#docsearch-input, input[type='search']", timeout_ms: 8000 });
    await client.cmd("fill", { session, target: "input#docsearch-input, input[type='search']", value: "environment api" });
    await new Promise((r) => setTimeout(r, 900));
    await client.cmd("press", { session, key: "Enter" });
    await new Promise((r) => setTimeout(r, 1200));
    const read = await client.cmd("read", { session });
    assert(read.length > 200, `Expected readable guide text, got ${read.length}`);
    await client.cmd("back", { session });
    await client.cmd("forward", { session });
    return `badA=0, read=${read.length} chars`;
  });

  // 02: GitHub strict CSP + scoped snapshot + README click & read
  await runSite(2, "github.com (Strict CSP + Scope Table + Read)", async (session) => {
    await client.cmd("navigate", { session, url: "https://github.com/whiteboxlab/offerline", wait_until: "load" }, 45_000);
    await client.cmd("wait", { session, target: "table a[title='README.md'], table a[href*='README.md']", timeout_ms: 10_000 });
    await new Promise((r) => setTimeout(r, 600));
    const snap = await client.cmd("snapshot", { session, scope: "table", max_elements: 120 });
    const readmeLink = snap.elements.find((e) => e.label.includes("README.md"));
    assert(readmeLink, `README.md link not found in repo table (${snap.elements.length} items)`);
    await client.cmd("click", { session, target: readmeLink.ref });
    await new Promise((r) => setTimeout(r, 1500));
    const read = await client.cmd("read", { session });
    assert(read.text.toLowerCase().includes("offerline"), "README text did not mention OfferLine");
    return `clicked ${readmeLink.ref}, read=${read.length} chars`;
  });

  // 03: MDN Chinese Web API reference + Shadow DOM / nav + article read
  await runSite(3, "developer.mozilla.org/zh-CN/ (ZH Tech Docs + Navigation)", async (session) => {
    await client.cmd("navigate", { session, url: "https://developer.mozilla.org/zh-CN/docs/Web/API/EventSource", wait_until: "load" }, 45_000);
    const read = await client.cmd("read", { session, max_chars: 5000 });
    assert(read.text.includes("EventSource"), "MDN EventSource page missing heading");
    assert(read.length > 800, `Unexpectedly short MDN doc: ${read.length}`);
    const snap = await client.cmd("snapshot", { session, viewport_only: true, max_elements: 60 });
    assert(snap.elements.length >= 8, `Too few interactive elements on MDN: ${snap.elements.length}`);
    return `read=${read.length} chars, ${snap.elements.length} controls`;
  });

  // 04: httpbin.org Chinese form submission & server POST echo
  await runSite(4, "httpbin.org/forms/post (ZH Form + Radio + Checkbox POST)", async (session) => {
    await client.cmd("navigate", { session, url: "https://httpbin.org/forms/post", wait_until: "load" }, 45_000);
    await client.cmd("fill", { session, target: "input[name='custname']", value: "WhiteBox" });
    await client.cmd("fill", { session, target: "input[name='custemail']", value: "pond@example.com" });
    await client.cmd("fill", { session, target: "textarea[name='comments']", value: "Pond 纯 CDP 真实表单提交回归" });
    await client.cmd("click", { session, target: "input[name='size'][value='medium']" });
    await client.cmd("click", { session, target: "input[name='topping'][value='cheese']" });
    await client.cmd("click", { session, target: "button" });
    await client.cmd("wait", { session, target: "pre", timeout_ms: 15_000 });
    const res = await client.cmd("eval", { session, value: "document.body.innerText" });
    assert(res.value.includes("WhiteBox"), "POST echo missing custname");
    assert(res.value.includes("medium") && res.value.includes("cheese"), "POST echo missing radio/checkbox");
    return "POST echoed all fields";
  });

  // 05: React TodoMVC real interactive React app (Enter submit + toggle checkbox)
  await runSite(5, "todomvc.com React (Controlled Input + Enter + Toggle)", async (session) => {
    await client.cmd("navigate", { session, url: "https://todomvc.com/examples/react/dist/", wait_until: "load" }, 45_000);
    await client.cmd("wait", { session, target: "input.new-todo", timeout_ms: 10_000 });
    await client.cmd("fill", { session, target: "input.new-todo", value: "Ship Pond v0.1" });
    await client.cmd("press", { session, key: "Enter" });
    await client.cmd("fill", { session, target: "input.new-todo", value: "写完整 E2E 回归" });
    await client.cmd("press", { session, key: "Enter" });
    await client.cmd("wait", { session, target: "ul.todo-list li input.toggle", timeout_ms: 6000 });
    await client.cmd("click", { session, target: "ul.todo-list li:first-child input.toggle" });
    const count = await client.cmd("eval", {
      session,
      value: "({ total: document.querySelectorAll('ul.todo-list li').length, done: document.querySelectorAll('ul.todo-list li.completed').length })",
    });
    assert(count.value.total === 2 && count.value.done === 1, `Todo state mismatch: ${JSON.stringify(count.value)}`);
    return `total=${count.value.total}, done=${count.value.done}`;
  });

  // 06: Hacker News dense link list + viewport_only performance
  await runSite(6, "news.ycombinator.com (Dense List + Viewport Snapshot)", async (session) => {
    await client.cmd("navigate", { session, url: "https://news.ycombinator.com/", wait_until: "load" }, 45_000);
    const tSnap = Date.now();
    const snap = await client.cmd("snapshot", { session, viewport_only: true, max_elements: 60 });
    const snapMs = Date.now() - tSnap;
    assert(snap.elements.length >= 10, `Too few HN links: ${snap.elements.length}`);
    assert(snapMs < 2000, `Snapshot too slow: ${snapMs}ms`);
    return `${snap.elements.length} visible links in ${snapMs} ms`;
  });

  // 07: Wikipedia large article + read extraction
  await runSite(7, "en.wikipedia.org (Large Article Read & Truncation)", async (session) => {
    await client.cmd("navigate", { session, url: "https://en.wikipedia.org/wiki/Google_Chrome", wait_until: "load" }, 45_000);
    const read = await client.cmd("read", { session, max_chars: 4000 });
    assert(read.text.includes("Google Chrome"), "Wikipedia article missing title text");
    assert(read.length > 5000 && read.truncated === true, `Unexpected article stats: len=${read.length}, trunc=${read.truncated}`);
    return `total=${read.length} chars (truncated to 4000)`;
  });

  // 08: the-internet.herokuapp.com native select + JS prompt dialog
  await runSite(8, "the-internet.herokuapp.com (Dropdown + JS Prompt)", async (session) => {
    await client.cmd("navigate", { session, url: "https://the-internet.herokuapp.com/dropdown", wait_until: "load" }, 45_000);
    const sel = await client.cmd("select", { session, target: "#dropdown", value: "Option 2" });
    assert(sel.value === "2", `Dropdown mismatch: ${JSON.stringify(sel)}`);

    await client.cmd("navigate", { session, url: "https://the-internet.herokuapp.com/javascript_alerts", wait_until: "load" }, 45_000);
    await client.cmd("dialog", { session, accept: true, prompt_text: "PondOK" });
    await client.cmd("click", { session, target: "button:has-text('Click for JS Prompt')" });
    const out = await client.cmd("eval", { session, value: "document.getElementById('result')?.textContent || ''" });
    assert(out.value.includes("PondOK"), `JS Prompt result mismatch: ${out.value}`);
    return `select=2, prompt="${out.value}"`;
  });

  // 09: quotes.toscrape.com/js/ client-side JS rendering + pagination
  await runSite(9, "quotes.toscrape.com/js/ (Client-side JS + Pagination)", async (session) => {
    await client.cmd("navigate", { session, url: "https://quotes.toscrape.com/js/", wait_until: "load" }, 45_000);
    await client.cmd("wait", { session, target: ".quote", timeout_ms: 10_000 });
    await client.cmd("click", { session, target: "li.next a" });
    await client.cmd("wait", { session, target: "li.previous a", timeout_ms: 10_000 });
    const url = await client.cmd("eval", { session, value: "location.href" });
    assert(url.value.includes("/page/2"), `Pagination URL wrong: ${url.value}`);
    return `navigated to ${url.value}`;
  });

  // 10: docs.rs Rust crate search via native form Enter submit
  await runSite(10, "docs.rs (Rust Crate Search + Enter Form Submit)", async (session) => {
    await client.cmd("navigate", { session, url: "https://docs.rs/", wait_until: "load" }, 45_000);
    await client.cmd("fill", { session, target: "input[name='query']", value: "axum" });
    await client.cmd("press", { session, key: "Enter" });
    await new Promise((r) => setTimeout(r, 2200));
    const read = await client.cmd("read", { session });
    assert(read.text.toLowerCase().includes("axum"), `docs.rs search missing axum (url=${read.url})`);
    return `url=${read.url}, read=${read.length} chars`;
  });

  // 11: pypi.org Python package index search form & results
  await runSite(11, "pypi.org (Package Search Form + Results)", async (session) => {
    await client.cmd("navigate", { session, url: "https://pypi.org/", wait_until: "load" }, 45_000);
    await client.cmd("fill", { session, target: "input#search", value: "pillow" });
    await client.cmd("press", { session, key: "Enter" });
    await client.cmd("wait", { session, target: ".package-snippet", timeout_ms: 15_000 });
    const read = await client.cmd("read", { session, max_chars: 3000 });
    assert(read.text.toLowerCase().includes("pillow"), "PyPI search results missing pillow");
    return `url=${read.url}`;
  });

  // 12: example.com + full-page PNG screenshot integrity
  await runSite(12, "example.com (Clean Load + Full-Page PNG Screenshot)", async (session) => {
    await client.cmd("navigate", { session, url: "https://example.com/", wait_until: "load" }, 30_000);
    const read = await client.cmd("read", { session });
    assert(
      read.text.includes("documentation examples") || read.title.includes("Example Domain"),
      `Unexpected text: ${read.text}`,
    );
    const shot = await client.cmd("screenshot", { session, full_page: true, allow_focus: true });
    const buf = Buffer.from(shot.base64, "base64");
    assert(buf.length > 5000 && buf[0] === 0x89 && buf[1] === 0x50, "Invalid PNG screenshot");
    return `PNG ${buf.length} bytes`;
  });

  const left = await client.cmd("tabs_list", {});
  const passed = results.filter((r) => r.ok).length;
  const failed = results.length - passed;
  console.log(`\nReal-World 12-Site Matrix Summary: ${passed}/${results.length} passed, ${failed} failed. Remaining managed tabs: ${left.tabs.length}`);
  if (failed > 0) process.exit(1);
}

main().catch((err) => {
  console.error(err);
  process.exit(1);
});
