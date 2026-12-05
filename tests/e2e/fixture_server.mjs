import http from "node:http";

const PAGES = {
  "/": `<!doctype html>
<html lang="en">
<head>
  <meta charset="utf-8" />
  <title>Pond Fixture Home</title>
  <style>
    body { font-family: Arial, sans-serif; margin: 24px; line-height: 1.5; }
    section { margin-bottom: 24px; padding: 14px; border: 1px solid #d4d7dd; border-radius: 8px; }
    .dropdown { position: relative; display: inline-block; }
    .dropdown-menu { display: none; position: absolute; top: 100%; left: 0; background: #fff; border: 1px solid #999; padding: 6px; z-index: 10; }
    .dropdown:hover .dropdown-menu, .dropdown.open .dropdown-menu { display: block; }
    .rich-box { min-height: 44px; padding: 8px; border: 1px solid #888; border-radius: 6px; }
    .spacer { height: 1400px; }
  </style>
</head>
<body>
  <h1>Pond Local Test Fixture</h1>

  <section id="sec-form">
    <h2>Form & Controls</h2>
    <input id="inp-name" type="text" placeholder="Full Name" value="Initial Name" />
    <input id="inp-email" type="email" placeholder="Email Address" value="old@example.com" />
    <input id="inp-pass" type="password" aria-label="Account Password" value="SuperSecretPassword99!" />
    <textarea id="inp-bio" placeholder="Bio notes">Old bio text</textarea>
    <label><input id="chk-agree" type="checkbox" /> Accept Terms</label>
    <label><input id="rad-a" type="radio" name="plan" value="free" checked /> Free</label>
    <label><input id="rad-b" type="radio" name="plan" value="pro" /> Pro</label>
    <select id="sel-region" aria-label="Region">
      <option value="us">United States</option>
      <option value="cn">China Mainland</option>
      <option value="jp">Japan</option>
    </select>
    <button id="btn-submit" type="button">Submit Form</button>
    <div id="form-output"></div>
  </section>

  <section id="sec-controlled">
    <h2>Controlled & Rich Editor</h2>
    <input id="inp-controlled" type="text" placeholder="Controlled Input" value="stale-value" />
    <div id="controlled-events">0</div>
    <div id="rich-editor" class="rich-box" contenteditable="true" role="textbox" aria-label="Rich Editor">Initial Rich Copy</div>
  </section>

  <section id="sec-shadow">
    <h2>Nested Shadow DOM</h2>
    <div id="shadow-outer"></div>
    <div id="shadow-result">idle</div>
  </section>

  <section id="sec-upload">
    <h2>File Upload</h2>
    <input id="inp-file" type="file" aria-label="Attachment" />
    <div id="upload-result">none</div>
  </section>

  <section id="sec-hover-keys">
    <h2>Hover, Keys, Dialogs, Popups & Blob</h2>
    <div class="dropdown" id="hover-box">
      <button id="btn-hover-trigger" type="button">Hover Menu</button>
      <div class="dropdown-menu">
        <button id="btn-hover-item" type="button">Hidden Menu Action</button>
      </div>
    </div>
    <div id="hover-result">none</div>
    <div id="key-result">none</div>

    <div style="margin-top: 12px;">
      <button id="btn-alert" type="button">Trigger Alert</button>
      <button id="btn-confirm" type="button">Trigger Confirm</button>
      <button id="btn-prompt" type="button">Trigger Prompt</button>
      <div id="dialog-result">none</div>
    </div>

    <div style="margin-top: 12px;">
      <a id="lnk-blank" href="/popup-target" target="_blank">Open Blank Tab</a>
      <button id="btn-blob" type="button">Download Blob File</button>
    </div>
  </section>

  <div class="spacer"></div>
  <section id="sec-bottom">
    <button id="btn-bottom" type="button">Bottom Anchor Button</button>
    <div id="bottom-result">idle</div>
  </section>

  <script>
    let controlledCount = 0;
    const controlled = document.getElementById("inp-controlled");
    controlled.addEventListener("input", () => {
      controlledCount += 1;
      document.getElementById("controlled-events").textContent = String(controlledCount);
    });

    document.getElementById("btn-submit").addEventListener("click", () => {
      const data = {
        name: document.getElementById("inp-name").value,
        email: document.getElementById("inp-email").value,
        bio: document.getElementById("inp-bio").value,
        agree: document.getElementById("chk-agree").checked,
        plan: document.querySelector('input[name="plan"]:checked')?.value || "",
        region: document.getElementById("sel-region").value,
      };
      document.getElementById("form-output").textContent = JSON.stringify(data);
    });

    // Nested 2-level open Shadow DOM
    const outerHost = document.getElementById("shadow-outer");
    const outerRoot = outerHost.attachShadow({ mode: "open" });
    outerRoot.innerHTML = '<div id="inner-host"></div>';
    const innerHost = outerRoot.getElementById("inner-host");
    const innerRoot = innerHost.attachShadow({ mode: "open" });
    innerRoot.innerHTML = '<input id="shadow-inp" placeholder="Shadow Input" value="old" /><button id="shadow-btn" type="button">Deep Shadow Button</button>';
    innerRoot.getElementById("shadow-btn").addEventListener("click", () => {
      const val = innerRoot.getElementById("shadow-inp").value;
      document.getElementById("shadow-result").textContent = "clicked:" + val;
    });

    // Upload listener
    document.getElementById("inp-file").addEventListener("change", async (e) => {
      const f = e.target.files?.[0];
      if (!f) return;
      const txt = await f.text();
      document.getElementById("upload-result").textContent = f.name + "|" + txt.trim();
    });

    // Hover menu
    const hoverBox = document.getElementById("hover-box");
    hoverBox.addEventListener("mouseenter", () => hoverBox.classList.add("open"));
    document.getElementById("btn-hover-item").addEventListener("click", () => {
      document.getElementById("hover-result").textContent = "hover-clicked";
    });

    // Keyboard combo listener
    window.addEventListener("keydown", (e) => {
      if ((e.ctrlKey || e.metaKey) && e.key.toLowerCase() === "k") {
        e.preventDefault();
        document.getElementById("key-result").textContent = "combo:Control+K";
      } else if (e.shiftKey && e.key === "Enter") {
        e.preventDefault();
        document.getElementById("key-result").textContent = "combo:Shift+Enter";
      }
    });

    // Native dialogs
    document.getElementById("btn-alert").addEventListener("click", () => {
      window.alert("Hello from Pond alert");
      document.getElementById("dialog-result").textContent = "alert:done";
    });
    document.getElementById("btn-confirm").addEventListener("click", () => {
      const ok = window.confirm("Proceed with delete?");
      document.getElementById("dialog-result").textContent = "confirm:" + String(ok);
    });
    document.getElementById("btn-prompt").addEventListener("click", () => {
      const ans = window.prompt("Enter nickname:", "guest");
      document.getElementById("dialog-result").textContent = "prompt:" + String(ans);
    });

    // Blob download
    document.getElementById("btn-blob").addEventListener("click", () => {
      const blob = new Blob(["PondBlobPayload-2026-OK"], { type: "text/plain" });
      const url = URL.createObjectURL(blob);
      const a = document.createElement("a");
      a.href = url;
      a.download = "pond-sample.txt";
      document.body.appendChild(a);
      a.click();
      a.remove();
    });

    // Bottom button
    document.getElementById("btn-bottom").addEventListener("click", () => {
      document.getElementById("bottom-result").textContent = "bottom-clicked";
    });
  </script>
</body>
</html>`,

  "/iframe-host": `<!doctype html>
<html lang="en">
<head>
  <meta charset="utf-8" />
  <title>Iframe Host</title>
  <style>
    body { font-family: Arial, sans-serif; margin: 24px; }
    iframe { width: 520px; height: 340px; border: 4px solid #334155; display: block; margin-top: 20px; }
  </style>
</head>
<body>
  <h1>Iframe Host Page</h1>
  <button id="host-btn" type="button" onclick="document.getElementById('host-status').textContent='host-ok'">Host Action</button>
  <div id="host-status">idle</div>
  <iframe id="frame-lvl1" src="/iframe-inner"></iframe>
</body>
</html>`,

  "/iframe-inner": `<!doctype html>
<html lang="en">
<head>
  <meta charset="utf-8" />
  <title>Iframe Level 1</title>
  <style>
    body { font-family: Arial, sans-serif; margin: 16px; background: #f8fafc; }
    iframe { width: 420px; height: 150px; border: 3px solid #64748b; display: block; margin-top: 12px; }
  </style>
</head>
<body>
  <input id="f1-input" placeholder="Level 1 Input" value="init" />
  <button id="f1-btn" type="button">Level 1 Save</button>
  <div id="f1-status">idle</div>
  <iframe id="frame-lvl2" src="/iframe-nested"></iframe>
  <script>
    document.getElementById("f1-btn").addEventListener("click", () => {
      document.getElementById("f1-status").textContent = "f1:" + document.getElementById("f1-input").value;
    });
  </script>
</body>
</html>`,

  "/iframe-nested": `<!doctype html>
<html lang="en">
<head>
  <meta charset="utf-8" />
  <title>Iframe Level 2</title>
  <style>body { font-family: Arial, sans-serif; margin: 12px; background: #eef2ff; }</style>
</head>
<body>
  <button id="f2-btn" type="button">Nested Level 2 Button</button>
  <div id="f2-status">idle</div>
  <script>
    document.getElementById("f2-btn").addEventListener("click", () => {
      document.getElementById("f2-status").textContent = "f2-clicked";
    });
  </script>
</body>
</html>`,

  "/occlusion": `<!doctype html>
<html lang="en">
<head>
  <meta charset="utf-8" />
  <title>Occlusion Guard Fixture</title>
  <style>
    body { font-family: Arial, sans-serif; margin: 0; padding: 24px; }
    #sticky-bar { position: fixed; top: 0; left: 0; right: 0; height: 70px; background: #0f172a; color: #fff; z-index: 50; display: flex; align-items: center; padding: 0 20px; }
    #modal-backdrop { position: fixed; inset: 0; background: rgba(15,23,42,0.72); z-index: 100; display: flex; align-items: center; justify-content: center; }
    #modal-box { background: #fff; padding: 24px; border-radius: 10px; }
    #target-covered { margin-top: 140px; padding: 14px 22px; }
  </style>
</head>
<body>
  <div id="sticky-bar">Sticky Header</div>
  <button id="target-covered" type="button" onclick="document.getElementById('occ-result').textContent='target-clicked'">Protected Action</button>
  <div id="occ-result">idle</div>

  <div id="modal-backdrop">
    <div id="modal-box">
      <p>Cookie consent wall blocking everything behind</p>
      <button id="btn-dismiss-modal" type="button" onclick="document.getElementById('modal-backdrop').remove()">Dismiss Banner</button>
    </div>
  </div>
</body>
</html>`,

  "/dynamic": `<!doctype html>
<html lang="en">
<head>
  <meta charset="utf-8" />
  <title>Dynamic & Moving Target Fixture</title>
  <style>
    body { font-family: Arial, sans-serif; margin: 24px; position: relative; height: 600px; }
    #moving-btn { position: absolute; left: 20px; top: 20px; padding: 10px 18px; }
  </style>
</head>
<body>
  <h1>Dynamic Mount & Position Shift</h1>
  <div id="dyn-result">idle</div>
  <script>
    setTimeout(() => {
      const btn = document.createElement("button");
      btn.id = "moving-btn";
      btn.type = "button";
      btn.textContent = "Settled Dynamic Button";
      btn.addEventListener("click", () => {
        const rect = btn.getBoundingClientRect();
        document.getElementById("dyn-result").textContent = "clicked@" + Math.round(rect.left) + "," + Math.round(rect.top);
      });
      document.body.appendChild(btn);

      let step = 0;
      const timer = setInterval(() => {
        step += 1;
        btn.style.left = (20 + step * 50) + "px";
        btn.style.top = (20 + step * 35) + "px";
        if (step >= 6) clearInterval(timer);
      }, 30);
    }, 350);
  </script>
</body>
</html>`,

  "/page-a": `<!doctype html>
<html lang="en">
<head><meta charset="utf-8" /><title>History Page A</title></head>
<body>
  <main id="empty-main"></main>
  <article id="real-article">
    <h1>Pond Architecture Overview</h1>
    <p>Pond connects local AI agents to your daily Chromium browser using pure Chrome DevTools Protocol over an authenticated loopback WebSocket relay. Every managed tab stays grouped cleanly and supports human handoff at any step.</p>
    <p>This second paragraph ensures the primary article container clearly exceeds the secondary placeholder and tests truncation accurately when max_chars is specified.</p>
  </article>
  <a id="go-page-b" href="/page-b">Go to Page B</a>
</body>
</html>`,

  "/page-b": `<!doctype html>
<html lang="en">
<head><meta charset="utf-8" /><title>History Page B</title></head>
<body>
  <main><h1>Arrived at Page B</h1><p>Navigation history verified cleanly.</p></main>
  <button id="b-btn" type="button">Page B Action</button>
</body>
</html>`,

  "/popup-target": `<!doctype html>
<html lang="en">
<head><meta charset="utf-8" /><title>Popup Landing Page</title></head>
<body>
  <main><h1>Opened via target=_blank</h1><p id="popup-marker">POPUP_TAB_READY_2026</p></main>
</body>
</html>`,

  "/precision": `<!doctype html>
<html lang="en">
<head>
  <meta charset="utf-8" />
  <title>Precision & Batch Fixture</title>
  <style>
    body { font-family: Arial, sans-serif; margin: 20px; }
    .sr-only { position: absolute; width: 1px; height: 1px; overflow: hidden; clip: rect(0, 0, 0, 0); }
    #inner-drawer { height: 180px; overflow-y: auto; border: 1px solid #cbd5e1; margin-top: 12px; }
    .drawer-tall { height: 1400px; padding: 12px; }
  </style>
</head>
<body>
  <nav><a href="/nav-noise">Navigation Noise</a></nav>
  <a href="/skip" class="sr-only">Skip hidden ghost</a>
  <article id="prec-article">
    <h1>Precision Guide</h1>
    <p>Visit <a href="/page-b">Page B Link</a> for details.</p>
  </article>
  <section id="prec-controls">
    <label for="prec-email">Work Email</label>
    <input id="prec-email" type="text" required />
    <div id="prec-aria-chk" role="checkbox" aria-checked="true" tabindex="0">Remember me</div>
    <div id="outer-wrap">
      <div>
        <span>Wrapper noise</span>
        <button id="prec-go-btn" type="button">Submit Order</button>
      </div>
    </div>
    <div id="prec-click-out">idle</div>
    <a id="lnk-prevented-blank" href="/popup-target" target="_blank">Prevented Blank Link</a>
    <div id="prevented-out">idle</div>
    <div id="inner-drawer"><div class="drawer-tall">Scrollable Drawer Top</div></div>
  </section>
  <script>
    document.getElementById("outer-wrap").addEventListener("click", (e) => {
      document.getElementById("prec-click-out").textContent =
        e.target.id === "prec-go-btn" ? "exact:prec-go-btn" : "wrong:" + (e.target.id || e.target.tagName);
    });
    document.getElementById("lnk-prevented-blank").addEventListener("click", (e) => {
      e.preventDefault();
      document.getElementById("prevented-out").textContent = "prevented-ok";
    });
  </script>
</body>
</html>`,
};

export function startFixtureServer() {
  return new Promise((resolve, reject) => {
    const server = http.createServer((req, res) => {
      const urlPath = (req.url || "/").split("?")[0];
      const html = PAGES[urlPath];
      if (!html) {
        res.writeHead(404, { "Content-Type": "text/plain; charset=utf-8" });
        res.end("Not Found");
        return;
      }
      res.writeHead(200, { "Content-Type": "text/html; charset=utf-8" });
      res.end(html);
    });
    server.on("error", reject);
    server.listen(0, "127.0.0.1", () => {
      const addr = server.address();
      resolve({
        server,
        port: addr.port,
        baseUrl: `http://127.0.0.1:${addr.port}`,
        close: () => new Promise((r) => server.close(() => r())),
      });
    });
  });
}

if (import.meta.url === `file://${process.argv[1]?.replace(/\\/g, "/")}`) {
  startFixtureServer().then(({ baseUrl }) => {
    console.log(`Fixture server running at ${baseUrl}`);
  });
}
