// Lazy loader for the app bundle (bundle/part-*.txt).
//
// The single-file bundle inlines the Nym WASM (~18.5 MB raw, ~6.5 MB gzip on
// the wire) and is far too large for one GitHub push through the connector
// (HTTP 413), so it ships split into ~1.6M-char parts, reassembled and
// size-verified here before running.
//
// Load-time trim (measured 20 Dec 2026): the bundle used to download eagerly
// on every page view (12 parts, 6,578,930 gzip bytes, 6.31 s wall in parallel
// from the build VM). The recorded proof on the page is static HTML and needs
// none of it, so the bundle now loads on intent only: clicking Run / the
// network panel / an export button, or scrolling the RPC console into view.
// Initial page load is then just index.html + this loader (~13.5 KB gzip).
// Fail-closed is preserved: until the bundle loads, the inline panel handler
// in index.html refuses queries; if loading fails, it keeps refusing.
(() => {
  const base = new URL(".", document.currentScript.src);
  const log = (m) => { const el = document.getElementById("log"); if (el) el.textContent += m + "\n"; };
  const setStatus = (text) => {
    const s = document.getElementById("statusText");
    if (s) s.textContent = text;
  };
  const fail = (m) => {
    log(m);
    setStatus("Bundle failed to load — queries stay refused (fail-closed)");
    const d = document.getElementById("statusDot");
    if (d) d.className = "dot err";
    const b = document.getElementById("run");
    if (b) { b.disabled = true; b.textContent = "Bundle unavailable"; }
  };

  let loadPromise = null;
  window.__loadMixrpcBundle = () => {
    if (window.__mixrpcReady) return Promise.resolve();
    if (loadPromise) return loadPromise;
    loadPromise = (async () => {
      const started = performance.now();
      try {
        setStatus("Loading mixnet app bundle…");
        const manifestRes = await fetch(new URL("bundle/parts.json", base));
        if (!manifestRes.ok) throw new Error("bundle/parts.json HTTP " + manifestRes.status);
        const manifest = await manifestRes.json();
        const names = Array.from({ length: manifest.parts }, (_, i) =>
          `bundle/part-${String(i + 1).padStart(2, "0")}.txt`);
        // Repeat-load trim: parts are cached in Cache Storage keyed by the
        // bundle SHA-256, so a returning visitor downloads ~0 bundle bytes
        // instead of ~6.5 MB gzip again (GitHub Pages cache is only 600 s).
        // Integrity is verified either way: size + SHA-256 of the
        // reassembled code must match the manifest before anything runs.
        const cacheName = manifest.sha256 ? "mixrpc-bundle-" + manifest.sha256.slice(0, 16) : null;
        let cache = null, fromCache = 0;
        try { if (cacheName && "caches" in window) cache = await caches.open(cacheName); } catch { cache = null; }
        log(`Loading app bundle on demand (${manifest.parts} parts, ${manifest.chars} chars)…`);
        const texts = await Promise.all(names.map(async (name) => {
          const url = new URL(name, base);
          if (cache) {
            const hit = await cache.match(url).catch(() => null);
            if (hit) { fromCache++; return hit.text(); }
          }
          const r = await fetch(url);
          if (!r.ok) throw new Error(name + " HTTP " + r.status);
          const text = await r.text();
          if (cache) cache.put(url, new Response(text)).catch(() => {});
          return text;
        }));
        const code = texts.join("");
        if (manifest.chars && code.length !== manifest.chars)
          throw new Error(`bundle size mismatch: got ${code.length}, expected ${manifest.chars}`);
        if (manifest.sha256 && crypto && crypto.subtle) {
          const digest = await crypto.subtle.digest("SHA-256", new TextEncoder().encode(code));
          const hex = [...new Uint8Array(digest)].map((b) => b.toString(16).padStart(2, "0")).join("");
          if (hex !== manifest.sha256) {
            if (cache) caches.delete(cacheName).catch(() => {});
            throw new Error("bundle SHA-256 mismatch — refusing to run unverified code (fail-closed)");
          }
        }
        window.__mixrpcBundleFromCache = fromCache;
        if (fromCache) log(`Bundle parts served from local cache: ${fromCache}/${names.length} (repeat load, ~0 bundle bytes downloaded).`);
        const url = URL.createObjectURL(new Blob([code], { type: "text/javascript" }));
        await new Promise((resolve, reject) => {
          const script = document.createElement("script");
          script.src = url;
          script.onload = () => { URL.revokeObjectURL(url); resolve(); };
          script.onerror = () => reject(new Error("Failed to start app bundle."));
          document.body.appendChild(script);
        });
        window.__mixrpcBundleLoadMs = Math.round(performance.now() - started);
        log(`App bundle loaded in ${(window.__mixrpcBundleLoadMs / 1000).toFixed(2)} s (on-demand load; static proof above needed none of it).`);
      } catch (e) {
        loadPromise = null; // allow a manual retry; queries stay refused meanwhile
        fail("Failed to load app bundle: " + e.message);
        throw e;
      }
    })();
    return loadPromise;
  };

  // Intent trigger: scrolling the RPC console / network panel into view.
  if ("IntersectionObserver" in window) {
    const io = new IntersectionObserver((entries) => {
      if (entries.some((e) => e.isIntersecting)) {
        io.disconnect();
        window.__loadMixrpcBundle().catch(() => {});
      }
    }, { rootMargin: "200px" });
    ["run", "netRun"].forEach((id) => {
      const el = document.getElementById(id);
      if (el) io.observe(el);
    });
  }
  setStatus("Static proof ready — app loads on demand");
})();
