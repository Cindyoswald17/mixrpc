// Loads the app bundle from text parts (bundle/part-*.txt).
// The single-file bundle inlines the Nym WASM and is far too large for one
// GitHub push through the connector (HTTP 413), so it ships split into
// ~1.6M-char parts and is reassembled + size-verified here before running.
(async () => {
  const base = new URL(".", document.currentScript.src);
  const log = (m) => { const el = document.getElementById("log"); if (el) el.textContent += m + "\n"; };
  const fail = (m) => {
    log(m);
    const s = document.getElementById("statusText");
    const d = document.getElementById("statusDot");
    const b = document.getElementById("run");
    if (s) s.textContent = "Bundle failed to load — see log";
    if (d) d.className = "dot err";
    if (b) { b.disabled = true; b.textContent = "Bundle unavailable"; }
  };
  try {
    const manifestRes = await fetch(new URL("bundle/parts.json", base));
    if (!manifestRes.ok) throw new Error("bundle/parts.json HTTP " + manifestRes.status);
    const manifest = await manifestRes.json();
    const names = Array.from({ length: manifest.parts }, (_, i) =>
      `bundle/part-${String(i + 1).padStart(2, "0")}.txt`);
    log(`Loading app bundle (${manifest.parts} parts, ${manifest.chars} chars)…`);
    const texts = await Promise.all(names.map(async (name) => {
      const r = await fetch(new URL(name, base));
      if (!r.ok) throw new Error(name + " HTTP " + r.status);
      return r.text();
    }));
    const code = texts.join("");
    if (manifest.chars && code.length !== manifest.chars)
      throw new Error(`bundle size mismatch: got ${code.length}, expected ${manifest.chars}`);
    const url = URL.createObjectURL(new Blob([code], { type: "text/javascript" }));
    const script = document.createElement("script");
    script.src = url;
    script.onload = () => URL.revokeObjectURL(url);
    script.onerror = () => fail("Failed to start app bundle.");
    document.body.appendChild(script);
  } catch (e) {
    fail("Failed to load app bundle: " + e.message);
  }
})();
