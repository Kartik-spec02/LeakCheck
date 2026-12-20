import {
  buildReferenceVariants, compareImages, extractPrimaryFingerprint, hammingHex,
  loadImageFromFile, loadImageFromSrc, renderMatchProof, sha256Hex, sha256Text,
} from "./matcher.js";

const QUICK_EXIT_URL = "https://www.google.com/";
const SAMPLE_ORIGINAL_URL = "/mock-assets/sample_original.jpg";
const $ = (id) => document.getElementById(id);
const appEl = $("app"), modalRoot = $("modal-root"), toastRoot = $("toast-root");
const mainNav = $("main-nav"), mobileNavToggle = $("mobile-nav-toggle");

const memoryState = {
  refDataUrl: null,
  proofByMatchKey: new Map(),
  vaultMatchByCase: new Map(),
  lastCase: null,
  aiExplanation: null,
  aiExplanationSource: null,
  health: null,
};

const esc = (s) => String(s ?? "").replaceAll("&", "&amp;").replaceAll("<", "&lt;").replaceAll(">", "&gt;").replaceAll('"', "&quot;").replaceAll("'", "&#39;");
const metricBox = (label, value, extra = "", style = "") => `<div class="metric-box"${style ? ` style="${style}"` : ""}><div class="label">${label}</div><div class="value${extra ? ` ${extra}` : ""}">${value}</div></div>`;

async function api(url, opts = {}) {
  const headers = opts.body ? { "content-type": "application/json", ...opts.headers } : opts.headers;
  const res = await fetch(url, { ...opts, headers, body: opts.body && typeof opts.body !== "string" ? JSON.stringify(opts.body) : opts.body });
  const data = await res.json().catch(() => ({}));
  return { ok: res.ok, status: res.status, data };
}

async function readLocalImage(file) {
  const buf = await file.arrayBuffer();
  const { img, objectUrl } = await loadImageFromFile(file);
  return { img, buf, objectUrl };
}

async function fetchImageData(src) {
  const res = await fetch(src);
  if (!res.ok) throw new Error("Could not load safe demo image.");
  const buf = await res.arrayBuffer();
  const img = await loadImageFromSrc(src);
  return { img, buf };
}

let toastTimer = null;
function showToast(msg) {
  toastRoot.innerHTML = `<div class="toast">${esc(msg)}</div>`;
  clearTimeout(toastTimer);
  toastTimer = setTimeout(() => { toastRoot.innerHTML = ""; }, 3000);
}

function formatTime(iso) {
  if (!iso) return "—";
  try { return new Date(iso).toLocaleString("en-IN", { dateStyle: "medium", timeStyle: "short" }); }
  catch { return iso; }
}

const STATUS_BADGES = {
  removed: `<span class="badge badge-sage">Removed ✓</span>`,
  email_sent: `<span class="badge badge-blue">Email Sent</span>`,
  still_up: `<span class="badge badge-amber">Still Up</span>`,
};
const statusBadge = (s) => STATUS_BADGES[s] || `<span class="badge badge-accent">Found</span>`;

const MATCH_LABELS = {
  exact: "Exact Copy", near_duplicate: "Resized / Edited",
  mirrored_match: "Mirrored + Watermark", crop_match: "Cropped + Darkened", probable: "Probable Match",
};
const matchTypeLabel = (t) => MATCH_LABELS[t] || "Match";

function triggerQuickExit() {
  try { sessionStorage.clear(); } catch {}
  document.documentElement.style.visibility = "hidden";
  document.title = "New tab";
  window.location.replace(QUICK_EXIT_URL);
}

function closeMobileNav() {
  mobileNavToggle.setAttribute("aria-expanded", "false");
  mobileNavToggle.setAttribute("aria-label", "Open navigation menu");
  mainNav.classList.remove("is-open");
}

$("quick-exit-btn").addEventListener("click", triggerQuickExit);
mobileNavToggle.addEventListener("click", () => {
  const next = mobileNavToggle.getAttribute("aria-expanded") !== "true";
  mobileNavToggle.setAttribute("aria-expanded", String(next));
  mobileNavToggle.setAttribute("aria-label", next ? "Close navigation menu" : "Open navigation menu");
  mainNav.classList.toggle("is-open", next);
});

let lastEscAt = 0;
window.addEventListener("keydown", (e) => {
  if (e.key !== "Escape") return;
  if (modalRoot.innerHTML) return closeModal();
  if (mobileNavToggle.getAttribute("aria-expanded") === "true") return closeMobileNav();
  const now = Date.now();
  if (now - lastEscAt < 650) triggerQuickExit();
  lastEscAt = now;
});

function buildBlurBox({ src, alt, caption = "Hidden for privacy", id }) {
  const uid = id || `blur-${Math.random().toString(36).slice(2, 9)}`;
  return `<div class="blur-wrap is-blurred" id="${uid}">
    <img src="${esc(src)}" alt="${esc(alt)}" />
    <div class="blur-overlay">
      <button type="button" class="blur-btn no-print" data-blur-toggle="${uid}">Reveal photo</button>
      <span class="xs blur-hint" style="text-shadow:0 1px 4px rgba(0,0,0,.6)">${esc(caption)}</span>
    </div>
  </div>`;
}

function wireBlurButtons(root = document) {
  root.querySelectorAll("[data-blur-toggle]").forEach((btn) => {
    btn.addEventListener("click", (e) => {
      e.stopPropagation();
      const wrap = $(btn.dataset.blurToggle);
      if (!wrap) return;
      const blurred = wrap.classList.toggle("is-blurred");
      btn.textContent = blurred ? "Reveal photo" : "Hide photo";
      const hint = wrap.querySelector(".blur-hint");
      if (hint) hint.style.display = blurred ? "" : "none";
    });
  });
}

function closeModal() { modalRoot.innerHTML = ""; }
function openModal(content) {
  modalRoot.innerHTML = `<div class="modal-backdrop" id="modal-bg"><div class="modal-card" role="dialog" aria-modal="true">${content}</div></div>`;
  $("modal-bg").addEventListener("click", (e) => { if (e.target.id === "modal-bg") closeModal(); });
  modalRoot.querySelectorAll("[data-close-modal]").forEach((el) => el.addEventListener("click", closeModal));
  wireBlurButtons(modalRoot);
}

function buildDefaultNotice({ caseRef, recipientName, contactEmail, domains, urls, tone = "formal", hashPrefix }) {
  const subject = tone === "urgent"
    ? `URGENT — Non-Consensual Intimate Imagery Removal Request (${caseRef})`
    : tone === "short" ? `Urgent NCII Takedown Request (${caseRef})`
    : `Formal Takedown Request — Non-Consensual Intimate Imagery (${caseRef})`;
  const body = tone === "short"
    ? "I am requesting immediate removal of unauthorized private imagery hosted on your network. These links were found using privacy-preserving perceptual matching without uploading my image to any server."
    : "I am writing to formally request the immediate removal and de-indexing of unauthorized, non-consensual private imagery hosted on your infrastructure. Under India's Information Technology Act, 2000 (Sections 66E, 67, and 67A), the IT (Intermediary Guidelines and Digital Media Ethics Code) Rules, 2021 (24-hour removal requirement for intimate imagery), and applicable copyright/DMCA protections, intermediaries must disable access expeditiously upon notice.";
  return `To: ${contactEmail}
Subject: ${subject}

Dear ${recipientName || "Trust & Safety / Abuse Team"},

${body}

Case Reference: ${caseRef}
Reference Fingerprint (SHA-256 prefix): ${hashPrefix || "generated locally"}
Affected Domain(s): ${domains.join(", ")}

URL(s) for Removal:
${urls.map((u, i) => `${i + 1}. ${u}`).join("\n")}

Requested Action:
1. Permanently remove the listed content and any cached copies or thumbnails.
2. Confirm removal in writing so I can verify the link status.
3. Preserve upload logs if required for a cybercrime complaint (cybercrime.gov.in / 1930).

I affirm in good faith that the identified media was shared without consent.

Sincerely,
[Your Name or Representative]`;
}

function parseEmailParts(text) {
  const to = text.match(/^To:\s*(.+)$/m)?.[1]?.trim() || "";
  const subject = text.match(/^Subject:\s*(.+)$/m)?.[1]?.trim() || "Takedown Request";
  const body = text.replace(/^To:.*\n?/m, "").replace(/^Subject:.*\n?/m, "").trim();
  return { to, subject, body };
}

function fallbackCopy(text, msg) {
  const ta = document.createElement("textarea");
  ta.value = text;
  document.body.appendChild(ta);
  ta.select();
  document.execCommand("copy");
  ta.remove();
  showToast(msg);
}

function copyText(text, msg = "Copied to clipboard") {
  if (navigator.clipboard?.writeText) navigator.clipboard.writeText(text).then(() => showToast(msg)).catch(() => fallbackCopy(text, msg));
  else fallbackCopy(text, msg);
}

function downloadTxt(filename, content) {
  const a = document.createElement("a");
  a.href = URL.createObjectURL(new Blob([content], { type: "text/plain;charset=utf-8" }));
  a.download = filename;
  a.click();
  setTimeout(() => URL.revokeObjectURL(a.href), 1500);
}

function navigate(path) {
  window.history.pushState({}, "", path);
  renderRoute();
  window.scrollTo({ top: 0, behavior: "instant" });
}

document.addEventListener("click", (e) => {
  const link = e.target.closest("a[data-nav]");
  if (!link || e.metaKey || e.ctrlKey || e.shiftKey) return;
  e.preventDefault();
  closeMobileNav();
  navigate(link.getAttribute("href"));
});
window.addEventListener("popstate", () => { closeMobileNav(); renderRoute(); });

async function renderRoute() {
  const { pathname, searchParams } = new URL(window.location.href);
  document.querySelectorAll(".nav-link").forEach((el) => {
    const t = el.getAttribute("data-nav");
    el.classList.toggle("active", t === "/" ? pathname === "/" : pathname === t || (t === "/leak" && pathname.startsWith("/report/")));
  });
  if (pathname === "/leak") return renderLeak(searchParams);
  if (pathname.startsWith("/report/")) return renderReport(pathname.split("/")[2]);
  if (pathname === "/takedown") return renderTakedown(searchParams);
  if (pathname === "/protect" || pathname === "/support") return renderProtect();
  renderHome();
}

function renderHome() {
  const steps = [
    ["badge-neutral", "Step 1", "Keep it on your device", "Select a photo (blurred on screen by default). Our browser matcher creates math fingerprints locally—your photo is never sent to a server."],
    ["badge-sage", "Step 2", "Find & prove every edit", "Scans mirror sites over real HTTP and draws green connecting lines linking matching regions—even after flipping, watermarking, or cropping."],
    ["badge-accent", "Step 3", "Remove & verify", "Groups sites under the same host so one email can target multiple mirrors, drafts IT Act & DMCA notices, and lets you Re-check until it says Removed."],
  ];
  appEl.innerHTML = `
    <section class="hero">
      <div>
        <span class="eyebrow">● Zero-upload privacy · Photos never leave your device</span>
        <h1>Find leaked copies and take them down <strong>calmly</strong>.</h1>
        <p class="lead">When a private photo leaks, it spreads across mirror sites in minutes. LeakCheck finds edited copies right inside your browser, proves each match visually, groups sites sharing the same host, and writes ready-to-send removal requests—no login required.</p>
        <div class="btn-row">
          <a href="/leak?demo=1" data-nav class="btn btn-primary">Try Safe Demo →</a>
          <a href="/leak" data-nav class="btn btn-outline">Check My Photo</a>
          <a href="/protect" data-nav class="btn btn-outline">Protect Before It Leaks</a>
        </div>
        <p class="xs muted" style="margin-top:14px">Built on <strong>Cloudflare Workers, KV &amp; Workers AI</strong>. Press <strong>Esc twice</strong> anytime for an instant Quick Exit.</p>
      </div>
      <div class="hero-panel stack">
        <div class="row-between"><span class="badge badge-sage">Quick interactive test</span><span class="xs mono muted">No signup</span></div>
        <div class="grid-2" style="gap:12px">
          <div class="metric-box"><div class="label">Photo uploaded?</div><div class="value" style="color:var(--sage)">Never</div></div>
          ${metricBox("Test mirror sites", "5 Live")}
        </div>
        <div class="card-flat card-linen small" style="padding:14px 16px">
          <strong>What the demo proves live:</strong>
          <ul style="margin:8px 0 0;padding-left:18px;color:var(--muted)">
            <li>Catches <strong>resized</strong>, <strong>mirrored + watermarked</strong>, and <strong>cropped + darkened</strong> copies</li>
            <li>Rejects innocent decoy galleries (0 false alarms)</li>
            <li>Honestly flags a <strong>403 Blocked</strong> site</li>
            <li>Spots <strong>2 mirrors sharing 1 host</strong> &amp; verifies removal live</li>
          </ul>
        </div>
      </div>
    </section>

    <section style="margin-top:26px" class="grid-3">
      ${steps.map(([cls, tag, title, desc]) => `
        <div class="card-flat">
          <span class="badge ${cls}">${tag}</span>
          <h3 style="margin-top:10px;font-size:1.15rem">${title}</h3>
          <p class="small muted" style="margin:8px 0 0">${desc}</p>
        </div>`).join("")}
    </section>

    <section style="margin-top:28px" class="card card-mint">
      <div class="row-between">
        <div>
          <h2 style="font-size:1.25rem">Need help right now, before scanning anything?</h2>
          <p class="small muted" style="margin:4px 0 0">Free, confidential Indian support: Tele-MANAS <strong>14416</strong> · Cybercrime <strong>1930</strong> · Childline (under 18) <strong>1098</strong></p>
        </div>
        <a href="/protect#support" data-nav class="btn btn-outline btn-sm">Open Support &amp; Safety</a>
      </div>
    </section>`;
}

async function renderLeak(searchParams) {
  const autoDemo = searchParams.get("demo") === "1";
  const [sRes, cRes] = await Promise.all([api("/api/sites").catch(() => ({})), api("/api/cases").catch(() => ({}))]);
  const sites = sRes.ok ? sRes.data.sites || [] : [];
  const recentCases = cRes.ok ? cRes.data.cases || [] : [];

  const siteBadge = (s) => s.mode === "blocked" ? `<span class="badge badge-amber">Blocks Bots (403)</span>`
    : s.removed ? `<span class="badge badge-sage">Marked Removed</span>` : `<span class="badge badge-blue">Online</span>`;

  appEl.innerHTML = `
    <div class="stack" style="max-width:860px;margin:0 auto">
      <div class="row-between">
        <div>
          <span class="eyebrow">● Step 1 of 3 · Zero-upload scan</span>
          <h1 class="section-title" style="font-size:2rem">Check where a photo has appeared</h1>
          <p class="muted small" style="margin:4px 0 0">Matching happens 100% inside your browser using HTML5 Canvas. Only anonymous numbers &amp; match URLs are saved to Cloudflare KV.</p>
        </div>
        <button type="button" id="reset-demo-btn" class="btn btn-outline btn-sm">Reset mock sites</button>
      </div>

      <div class="card card-mint row-between">
        <div>
          <strong>Fastest way to try it</strong>
          <p class="small muted" style="margin:4px 0 0">Uses a safe everyday sample photo (shown blurred by default) and genuinely scans all 5 live mirror sites over HTTP.</p>
        </div>
        <button type="button" id="run-demo-btn" class="btn ${autoDemo ? "btn-accent" : "btn-sage"}">${autoDemo ? "Start Safe Demo Scan Now →" : "Run Safe Demo Scan →"}</button>
      </div>

      <div class="card">
        <div id="dropzone" class="dropzone" role="button" tabindex="0">
          <input type="file" id="file-input" accept="image/jpeg,image/png,image/webp" />
          <div style="font-size:1.5rem;margin-bottom:6px">↑</div>
          <strong>Drop a safe image here, or click to choose</strong>
          <p class="xs muted" style="margin:6px 0 0">JPG, PNG, or WebP · Max 10 MB · Never uploaded to any server</p>
        </div>
        <div id="preview-area" style="display:none;margin-top:18px" class="grid-2">
          <div id="preview-blur-slot"></div>
          <div class="stack-sm" style="justify-content:center">
            <span class="badge badge-sage" style="align-self:flex-start">Ready locally in browser</span>
            <p class="small muted" style="margin:0">Displayed blurred for privacy. The matcher reads the clear pixels in memory only and discards them right after scanning.</p>
            <div class="xs mono muted" id="preview-meta"></div>
            <div class="btn-row" style="margin-top:6px">
              <button type="button" id="start-scan-btn" class="btn btn-primary">Scan 5 Mirror Sites →</button>
              <button type="button" id="clear-file-btn" class="btn btn-outline btn-sm">Clear</button>
            </div>
          </div>
        </div>
        <div id="scan-progress" style="display:none"></div>
      </div>

      <div class="card-flat">
        <h3 style="font-size:1rem;margin-bottom:10px">What this scan will inspect (live HTTP)</h3>
        ${sites.map((s) => `
          <div class="site-row">
            <div><strong class="small">${esc(s.displayName)}</strong><span class="xs mono muted"> · ${esc(s.domain)}</span><div class="xs muted">${esc(s.description)}</div></div>
            <div class="badge-group"><span class="badge badge-neutral">${esc(s.intel.network)}</span>${siteBadge(s)}</div>
          </div>`).join("")}
      </div>

      ${recentCases.length ? `
        <div class="card-flat">
          <h3 style="font-size:0.96rem;margin-bottom:10px">Recent saved reports (Cloudflare KV)</h3>
          <div class="stack-sm">
            ${recentCases.slice(0, 4).map((c) => `
              <a href="/report/${esc(c.case_id)}" data-nav class="row-between" style="padding:8px 10px;border-radius:10px;background:var(--band)">
                <span><strong class="mono small">${esc(c.case_ref)}</strong> <span class="xs muted">· ${formatTime(c.created_at)}</span></span>
                <span class="badge ${c.matches ? "badge-accent" : "badge-neutral"}">${c.matches} match${c.matches === 1 ? "" : "es"} · ${c.blocked} blocked</span>
              </a>`).join("")}
          </div>
        </div>` : ""}
    </div>`;

  let selected = null;
  const dropzone = $("dropzone"), fileInput = $("file-input"), previewArea = $("preview-area");
  const previewSlot = $("preview-blur-slot"), previewMeta = $("preview-meta"), progressBox = $("scan-progress");

  $("reset-demo-btn").addEventListener("click", async () => {
    if ((await api("/api/mock/reset", { method: "POST" })).ok) { showToast("All mock sites reset to active."); renderLeak(searchParams); }
  });

  async function handleFile(file) {
    if (!file) return;
    if (!["image/jpeg", "image/png", "image/webp"].includes(file.type)) return showToast("Please choose a JPG, PNG, or WebP image.");
    if (file.size > 10 * 1024 * 1024) return showToast("File is larger than 10 MB.");
    try {
      const next = await readLocalImage(file);
      if (selected?.objectUrl) URL.revokeObjectURL(selected.objectUrl);
      selected = { ...next, file };
      previewSlot.innerHTML = buildBlurBox({ src: next.objectUrl, alt: "Your selected photo preview", caption: "Blurred for privacy" });
      wireBlurButtons(previewSlot);
      previewMeta.textContent = `${file.name} · ${next.img.naturalWidth}×${next.img.naturalHeight}px · ${(file.size / 1024).toFixed(0)} KB`;
      previewArea.style.display = "grid";
      dropzone.style.display = "none";
    } catch (err) { showToast(err.message); }
  }

  dropzone.addEventListener("click", () => fileInput.click());
  dropzone.addEventListener("keydown", (e) => { if (e.key === "Enter" || e.key === " ") fileInput.click(); });
  fileInput.addEventListener("change", () => handleFile(fileInput.files?.[0]));
  dropzone.addEventListener("dragover", (e) => { e.preventDefault(); dropzone.classList.add("drag"); });
  dropzone.addEventListener("dragleave", () => dropzone.classList.remove("drag"));
  dropzone.addEventListener("drop", (e) => { e.preventDefault(); dropzone.classList.remove("drag"); handleFile(e.dataTransfer.files?.[0]); });

  $("clear-file-btn").addEventListener("click", () => {
    selected = null; fileInput.value = "";
    previewArea.style.display = "none"; dropzone.style.display = "block";
  });

  $("start-scan-btn").addEventListener("click", () => selected && runLiveScan({
    refImg: selected.img, refBytes: selected.buf, sourceLabel: selected.file.name || "Uploaded photo",
    demoMode: false, progressBox, disableBtns: [$("start-scan-btn"), $("run-demo-btn")],
  }));

  $("run-demo-btn").addEventListener("click", async () => {
    try {
      const { img, buf } = await fetchImageData(SAMPLE_ORIGINAL_URL);
      await runLiveScan({ refImg: img, refBytes: buf, sourceLabel: "Safe demo courtyard photo", demoMode: true, progressBox, disableBtns: [$("run-demo-btn")] });
    } catch (err) { showToast(err.message); }
  });
}

async function runLiveScan({ refImg, refBytes, sourceLabel, demoMode, progressBox, disableBtns }) {
  disableBtns.forEach((b) => b && (b.disabled = true));
  const startedAt = performance.now();
  progressBox.style.display = "block";
  progressBox.innerHTML = `<div class="progress-list" id="prog-items"></div>`;
  const progItems = $("prog-items");
  const addProg = (text, badgeHtml) => {
    const row = document.createElement("div");
    row.className = "progress-item";
    row.innerHTML = `<span>${text}</span><span>${badgeHtml}</span>`;
    progItems.appendChild(row);
    return row;
  };

  try {
    const fpStep = addProg("Creating private math fingerprints in your browser…", `<span class="spinner"></span>`);
    const inputSha = await sha256Hex(refBytes);
    const refVariants = buildReferenceVariants(refImg);
    const inputHashes = extractPrimaryFingerprint(refImg);
    fpStep.lastElementChild.innerHTML = `<span class="badge badge-sage">Done locally</span>`;

    let vaultMatch = null;
    const vRes = await api("/api/protect").catch(() => ({}));
    if (vRes.ok && Array.isArray(vRes.data.entries)) {
      for (const e of vRes.data.entries) {
        const exactSha = e.sha256 === inputSha;
        const bestAvg = Math.min(
          ...refVariants.map((v) => (hammingHex(v.phash, e.phash) + hammingHex(v.dhash, e.dhash) + hammingHex(v.ahash, e.ahash)) / 3)
        );
        if ((exactSha || bestAvg <= 10) && (!vaultMatch || exactSha || bestAvg < vaultMatch.avg)) {
          vaultMatch = { label: e.label, exactSha, avg: Math.round(bestAvg * 10) / 10 };
        }
      }
    }
    if (vaultMatch) {
      addProg(`Found in Protect Vault: <strong>${esc(vaultMatch.label)}</strong>`, `<span class="badge badge-sage">Protected ✓</span>`);
    }

    const cnv = document.createElement("canvas");
    cnv.width = 480;
    cnv.height = Math.round((refImg.naturalHeight / refImg.naturalWidth) * 480);
    cnv.getContext("2d").drawImage(refImg, 0, 0, cnv.width, cnv.height);
    memoryState.refDataUrl = cnv.toDataURL("image/jpeg", 0.8);

    const siteRes = await api("/api/sites");
    if (!siteRes.ok) throw new Error("Failed to load site directory.");
    const sites = siteRes.data.sites;

    const coverage = { total_targets: sites.length, checked: 0, no_images: 0, blocked: 0, unreachable: 0, removed: 0, candidates_evaluated: 0 };
    const domainStatus = [], matches = [], pendingProofs = [];
    const recordSite = (site, status, http_status, images_found = 0, matches_found = 0) =>
      domainStatus.push({ site_id: site.id, domain: site.domain, network: site.intel.network, status, http_status, images_found, matches_found });

    for (const site of sites) {
      const row = addProg(`Visiting <strong>${esc(site.domain)}</strong> (${esc(site.intel.network)})…`, `<span class="spinner"></span>`);
      let resp;
      try { resp = await fetch(site.pageUrl, { cache: "no-store" }); }
      catch {
        coverage.unreachable += 1; recordSite(site, "unreachable", 0);
        row.lastElementChild.innerHTML = `<span class="badge badge-amber">Unreachable</span>`; continue;
      }
      if (resp.status === 403) {
        coverage.blocked += 1; recordSite(site, "blocked", 403);
        row.lastElementChild.innerHTML = `<span class="badge badge-amber">Blocked (403)</span>`; continue;
      }
      if (resp.status === 404 || resp.status === 410) {
        coverage.checked += 1; coverage.removed += 1; recordSite(site, "removed", resp.status);
        row.lastElementChild.innerHTML = `<span class="badge badge-sage">Previously Removed</span>`; continue;
      }

      const doc = new DOMParser().parseFromString(await resp.text(), "text/html");
      const imgEls = [...doc.querySelectorAll("img[src]")];
      coverage.checked += 1;
      if (!imgEls.length) {
        coverage.no_images += 1; recordSite(site, "no_images", resp.status);
        row.lastElementChild.innerHTML = `<span class="badge badge-neutral">No images</span>`; continue;
      }

      let foundHere = 0;
      for (const el of imgEls) {
        const imgSrc = el.getAttribute("src");
        coverage.candidates_evaluated += 1;
        try {
          const candImg = await loadImageFromSrc(imgSrc);
          const cmp = compareImages(refVariants, candImg);
          if (cmp.isMatch) {
            foundHere += 1;
            const matchId = `m-${site.id}-${foundHere}`;
            pendingProofs.push({ matchId, proofDataUrl: renderMatchProof(refImg, candImg, cmp) });
            matches.push({
              id: matchId, site_id: site.id, domain: site.domain, page_url: `${window.location.origin}${site.pageUrl}`,
              image_url: imgSrc, similarity: cmp.similarity, matchType: cmp.matchType, matchedVariant: cmp.matchedVariant,
              metrics: cmp.metrics, intel: site.intel, takedown: site.takedown, takedown_status: "found",
            });
          }
        } catch {}
      }
      recordSite(site, "checked", resp.status, imgEls.length, foundHere);
      row.lastElementChild.innerHTML = foundHere
        ? `<span class="badge badge-accent">${foundHere} match found</span>`
        : `<span class="badge badge-sage">Checked · 0 matches</span>`;
    }

    const groupMap = new Map();
    for (const m of matches) {
      const k = m.intel.network;
      if (!groupMap.has(k)) {
        groupMap.set(k, { network: k, cdnProvider: m.intel.cdn_provider, contactEmail: m.takedown.contact_email, removalPage: m.takedown.removal_page, responseSla: m.takedown.response_sla, domains: [], urls: [], count: 0 });
      }
      const g = groupMap.get(k);
      if (!g.domains.includes(m.domain)) g.domains.push(m.domain);
      g.urls.push(m.page_url); g.count += 1;
    }
    const hostGroups = [...groupMap.values()].sort((a, b) => b.count - a.count);
    const elapsedMs = Math.round(performance.now() - startedAt);
    const auditDigest = await sha256Text(JSON.stringify({ inputSha, coverage, matches: matches.map((m) => ({ d: m.domain, s: m.similarity })) }));

    const saveStep = addProg("Saving anonymous report summary to Cloudflare KV…", `<span class="spinner"></span>`);
    const saveRes = await api("/api/cases", {
      method: "POST",
      body: { source_label: sourceLabel, demo_mode: demoMode, input_sha256: inputSha, audit_sha256: auditDigest, input_hashes: inputHashes, elapsed_ms: elapsedMs, coverage, domain_status: domainStatus, host_groups: hostGroups, matches },
    });
    if (!saveRes.ok) throw new Error("Failed to save report.");
    const saved = saveRes.data;

    for (const p of pendingProofs) memoryState.proofByMatchKey.set(`${saved.case_id}:${p.matchId}`, p.proofDataUrl);
    if (vaultMatch) memoryState.vaultMatchByCase.set(saved.case_id, vaultMatch);
    memoryState.lastCase = saved;
    memoryState.aiExplanation = null;
    saveStep.lastElementChild.innerHTML = `<span class="badge badge-sage">Saved ✓</span>`;
    setTimeout(() => navigate(`/report/${saved.case_id}`), 450);
  } catch (err) {
    showToast(err.message || "Scan failed.");
    disableBtns.forEach((b) => b && (b.disabled = false));
  }
}

async function renderReport(caseId) {
  appEl.innerHTML = `<div class="card"><span class="spinner"></span> Loading report…</div>`;
  const res = await api(`/api/cases/${encodeURIComponent(caseId)}`, { cache: "no-store" }).catch(() => ({}));
  if (!res.ok) {
    appEl.innerHTML = `<div class="card"><h2>Report not found</h2><p class="muted small">Could not load this report.</p><a href="/leak?demo=1" data-nav class="btn btn-primary">Run a New Scan</a></div>`;
    return;
  }
  const report = res.data;
  memoryState.lastCase = report;
  const c = report.coverage || {};
  const sharedHosts = (report.host_groups || []).filter((g) => g.count >= 2);
  const removedCount = report.matches.filter((m) => m.takedown_status === "removed").length;
  const vaultMatch = memoryState.vaultMatchByCase.get(report.case_id);
  const siteStatusBadge = (d) => d.status === "blocked" ? `<span class="badge badge-amber">Blocked</span>`
    : d.status === "unreachable" ? `<span class="badge badge-amber">Unreachable</span>`
    : d.matches_found > 0 ? `<span class="badge badge-accent">${d.matches_found} Match</span>`
    : `<span class="badge badge-sage">Checked · Clean</span>`;

  appEl.innerHTML = `
    <div class="stack">
      <div class="row-between">
        <div>
          <span class="eyebrow">● Case Evidence Report · <span class="mono">${esc(report.case_ref)}</span></span>
          <h1 class="section-title" style="font-size:1.95rem">${report.matches.length ? `${report.matches.length} matching cop${report.matches.length === 1 ? "y" : "ies"} found` : `No matches found across ${c.checked || 0} inspected sites`}</h1>
          <p class="small muted" style="margin:4px 0 0">Scanned ${formatTime(report.created_at)} in ${report.elapsed_ms} ms · ${esc(report.source_label)} ${report.demo_mode ? `<span class="badge badge-blue" style="margin-left:6px">Safe Demo</span>` : ""}</p>
        </div>
        <div class="btn-row no-print">
          ${report.matches.length ? `<a href="/takedown?caseId=${encodeURIComponent(report.case_id)}" data-nav class="btn btn-accent">Prepare Takedown Packet →</a>` : ""}
          <button type="button" id="print-pdf-btn" class="btn btn-outline">Save / Print PDF</button>
        </div>
      </div>

      <div class="card-flat">
        <div class="grid-4">
          ${metricBox("Sites checked", `${c.checked || 0} / ${c.total_targets || 0}`)}
          <div class="metric-box"><div class="label">Matches caught</div><div class="value" style="color:${report.matches.length ? "var(--accent)" : "var(--sage)"}">${report.matches.length}</div></div>
          <div class="metric-box"><div class="label">Blocked (honest)</div><div class="value" style="color:var(--warn)">${c.blocked || 0}</div></div>
          <div class="metric-box"><div class="label">Confirmed removed</div><div class="value" style="color:var(--sage)">${removedCount}</div></div>
        </div>
        <p class="xs muted" style="margin:12px 0 0">
          ${c.blocked ? `<strong>Honest reporting note:</strong> ${c.blocked} site(s) returned HTTP 403 and blocked scanning. We never claim a blocked site is "clean."` : "Every target host returned a readable response."}
          · Audit seal (SHA-256): <code class="mono">${esc((report.audit_sha256 || "").slice(0, 16))}…</code>
        </p>
      </div>

      ${vaultMatch ? `
        <div class="card card-mint">
          <span class="badge badge-sage">Protect Vault Match</span>
          <h2 style="font-size:1.18rem;margin-top:8px">This photo is already registered as “${esc(vaultMatch.label)}”</h2>
          <p class="small muted" style="margin:4px 0 0">Matched via ${vaultMatch.exactSha ? "exact SHA-256 fingerprint" : `perceptual distance ${vaultMatch.avg}/64`} — checked locally against your saved Vault hashes. No image was ever uploaded.</p>
        </div>` : ""}

      ${sharedHosts.map((g) => `
        <div class="card card-mint row-between">
          <div>
            <span class="badge badge-sage">Smart Host Grouping · 1 email removes ${g.count} sites</span>
            <h2 style="font-size:1.22rem;margin-top:8px">${esc(g.domains.join(" & "))} share <strong>${esc(g.network)}</strong></h2>
            <p class="small muted" style="margin:4px 0 0">Both mirrors run behind <code class="mono">${esc(g.cdnProvider)}</code>. Send one combined notice to <strong>${esc(g.contactEmail)}</strong> (typical SLA: ${esc(g.responseSla)}).</p>
          </div>
          <a href="/takedown?caseId=${encodeURIComponent(report.case_id)}&network=${encodeURIComponent(g.network)}" data-nav class="btn btn-sage btn-sm no-print">Draft 1 Combined Email →</a>
        </div>`).join("")}

      <div class="card">
        <div class="row-between">
          <div><h3 style="font-size:1.05rem">Plain-English Report Helper</h3><p class="xs muted" style="margin:2px 0 0">Powered by Cloudflare Workers AI — receives only counts &amp; scores, never your photo.</p></div>
          <button type="button" id="ai-explain-btn" class="btn btn-outline btn-sm no-print">✨ Explain simply</button>
        </div>
        <div id="ai-explain-out" class="small" style="margin-top:12px;color:var(--ink)">
          ${memoryState.aiExplanation ? `<p style="margin:0">${esc(memoryState.aiExplanation)}</p><p class="xs muted" style="margin:6px 0 0">Source: ${esc(memoryState.aiExplanationSource)}</p>` : `<span class="muted">Click “Explain simply” for a calm 3-sentence summary and recommended first move.</span>`}
        </div>
      </div>

      <div class="stack">
        <div class="row-between">
          <h2 class="section-title" style="font-size:1.35rem">Matched Copies &amp; Takedown Tracker</h2>
          <span class="xs muted no-print">Tip: Toggle “Simulate host removing copy” then hit <strong>Re-check Now</strong> to watch live verification.</span>
        </div>
        ${report.matches.length ? report.matches.map((m) => `
          <div class="card" data-match-card="${esc(m.id)}">
            <div class="match-layout">
              <div>${buildBlurBox({ src: m.image_url, alt: `Matched copy on ${m.domain}`, caption: "Click Reveal to inspect" })}</div>
              <div class="stack-sm">
                <div class="row-between">
                  <div><strong style="font-size:1.08rem">${esc(m.domain)}</strong> <span class="badge badge-blue" style="margin-left:6px">${esc(m.intel.network)}</span></div>
                  <div class="badge-group"><span class="badge badge-accent">${matchTypeLabel(m.matchType)} · ${m.similarity}%</span>${statusBadge(m.takedown_status)}</div>
                </div>
                <div class="xs mono muted">${esc(m.page_url)}</div>
                <div class="grid-4" style="gap:8px">
                  <div class="metric-box" style="padding:10px"><div class="label">Variant</div><div class="small" style="font-weight:600">${esc(m.matchedVariant)}</div></div>
                  <div class="metric-box" style="padding:10px"><div class="label">Hash dist.</div><div class="small mono" style="font-weight:600">${m.metrics.avg_hash_distance} / 64</div></div>
                  <div class="metric-box" style="padding:10px"><div class="label">Structure</div><div class="small mono" style="font-weight:600">${Math.round(m.metrics.structure_zncc * 100)}%</div></div>
                  <div class="metric-box" style="padding:10px"><div class="label">Edges</div><div class="small mono" style="font-weight:600">${Math.round(m.metrics.edge_match * 100)}%</div></div>
                </div>
                <div class="small muted">Abuse contact: <strong>${esc(m.takedown.contact_email)}</strong> · SLA: ${esc(m.takedown.response_sla)} · Last HTTP check: <span class="mono">${m.last_http_status || 200}</span></div>
                <div class="btn-row no-print" style="margin-top:4px">
                  ${memoryState.proofByMatchKey.has(`${report.case_id}:${m.id}`) ? `<button type="button" class="btn btn-primary btn-sm" data-open-proof="${esc(m.id)}">View Match Proof (Lines)</button>` : `<span class="xs muted">Proof image lives only in current browser session</span>`}
                  <a href="/takedown?caseId=${encodeURIComponent(report.case_id)}&domain=${encodeURIComponent(m.domain)}" data-nav class="btn btn-outline btn-sm">Draft Email</a>
                  <button type="button" class="btn btn-outline btn-sm" data-mark-sent="${esc(m.id)}">Mark Email Sent</button>
                  <button type="button" class="btn btn-sage btn-sm" data-recheck="${esc(m.id)}">Re-check Now</button>
                </div>
                <label class="toggle-row no-print" style="margin-top:2px">
                  <input type="checkbox" data-mock-toggle="${esc(m.site_id)}" ${m.takedown_status === "removed" ? "checked" : ""} />
                  <span>Demo helper: simulate <strong>${esc(m.domain)}</strong> removing this copy</span>
                </label>
              </div>
            </div>
          </div>`).join("") : `
          <div class="card card-linen">
            <strong>No matching copies found on inspected sites.</strong>
            <p class="small muted" style="margin:6px 0 0">Unrelated galleries were checked and properly rejected (0 false alarms). Note that ${c.blocked || 0} site(s) blocked automated checking.</p>
          </div>`}
      </div>

      <div class="card-flat">
        <h3 style="font-size:1.05rem;margin-bottom:8px">Complete Site Inspection Log</h3>
        ${(report.domain_status || []).map((d) => `
          <div class="site-row">
            <div><strong class="small">${esc(d.domain)}</strong><span class="xs muted"> · ${esc(d.network)} · ${d.images_found} image(s) checked</span></div>
            <div class="badge-group"><span class="xs mono muted">HTTP ${d.http_status || "ERR"}</span>${siteStatusBadge(d)}</div>
          </div>`).join("")}
      </div>

      <div class="card-flat card-linen small">
        <strong>India Legal Reference &amp; Filing Steps:</strong>
        <ul style="margin:6px 0 0;padding-left:18px;color:var(--muted)">
          <li>Report immediately at <strong>cybercrime.gov.in</strong> or call <strong>1930</strong> with this PDF &amp; SHA-256 code.</li>
          <li>Cite <strong>IT Act, 2000 §66E, §67, §67A</strong> and <strong>IT Intermediary Rules, 2021</strong> (24-hour removal for intimate imagery).</li>
          <li>If under 18 (or image was taken before 18): call <strong>Childline 1098</strong> &amp; use <strong>takeitdown.ncmec.org</strong>. Adults (18+): <strong>stopncii.org</strong>.</li>
        </ul>
      </div>
    </div>`;

  wireBlurButtons(appEl);
  $("print-pdf-btn").addEventListener("click", () => window.print());

  $("ai-explain-btn").addEventListener("click", async (e) => {
    const btn = e.currentTarget, out = $("ai-explain-out");
    btn.disabled = true;
    out.innerHTML = `<span class="spinner"></span> Generating plain-English explanation…`;
    try {
      const { data } = await api("/api/ai/explain", { method: "POST", body: report });
      memoryState.aiExplanation = data.text;
      memoryState.aiExplanationSource = data.source === "workers_ai" ? `Cloudflare Workers AI (${data.model})` : "Local deterministic summary (Workers AI binding unavailable offline)";
      out.innerHTML = `<p style="margin:0">${esc(data.text)}</p><p class="xs muted" style="margin:6px 0 0">Source: ${esc(memoryState.aiExplanationSource)}</p>`;
    } catch { out.innerHTML = `<span class="muted">Could not generate summary right now.</span>`; }
    finally { btn.disabled = false; }
  });

  appEl.querySelectorAll("[data-open-proof]").forEach((btn) => btn.addEventListener("click", () => {
    const m = report.matches.find((x) => x.id === btn.dataset.openProof);
    const proofUrl = memoryState.proofByMatchKey.get(`${report.case_id}:${m.id}`);
    if (!proofUrl) return;
    openModal(`
      <div class="row-between" style="margin-bottom:14px">
        <div><span class="badge badge-sage">Visual Match Proof · Real Browser Math</span><h2 style="font-size:1.3rem;margin-top:6px">${esc(m.domain)} — ${m.similarity}% match</h2></div>
        <button type="button" class="btn btn-outline btn-sm" data-close-modal>Close</button>
      </div>
      ${buildBlurBox({ src: proofUrl, alt: "Visual match proof with connecting lines", caption: "Blurred for privacy — click Reveal to see green connecting lines" })}
      <p class="small muted" style="margin:14px 0 0">Matched using the <strong>${esc(m.matchedVariant)}</strong> comparison (average hash distance <strong>${m.metrics.avg_hash_distance}/64</strong>, brightness-invariant structure <strong>${Math.round(m.metrics.structure_zncc * 100)}%</strong>, edge pattern <strong>${Math.round(m.metrics.edge_match * 100)}%</strong>). Rendered in your browser's memory—never uploaded.</p>`);
  }));

  appEl.querySelectorAll("[data-mark-sent]").forEach((btn) => btn.addEventListener("click", async () => {
    const r = await api(`/api/cases/${report.case_id}/matches/${btn.dataset.markSent}`, { method: "PATCH", body: { status: "email_sent" } });
    if (r.ok) { showToast("Marked as Email Sent."); renderReport(report.case_id); }
  }));

  appEl.querySelectorAll("[data-mock-toggle]").forEach((input) => input.addEventListener("change", async () => {
    const siteId = input.dataset.mockToggle;
    const r = await api(`/api/mock/${siteId}/toggle`, { method: "POST", body: { removed: input.checked } });
    if (r.ok) showToast(input.checked ? `Simulated removal on ${siteId}. Click "Re-check Now" to verify!` : `Restored demo photo on ${siteId}.`);
  }));

  appEl.querySelectorAll("[data-recheck]").forEach((btn) => btn.addEventListener("click", async () => {
    btn.disabled = true; btn.textContent = "Checking…";
    try {
      const { data } = await api(`/api/cases/${report.case_id}/matches/${btn.dataset.recheck}/recheck`, { method: "POST" });
      showToast(data.removed ? `Verified REMOVED (HTTP ${data.http_status}) ✓` : `Still online (HTTP ${data.http_status}).`);
      renderReport(report.case_id);
    } catch { showToast("Re-check failed."); btn.disabled = false; btn.textContent = "Re-check Now"; }
  }));
}

async function renderTakedown(searchParams) {
  const caseId = searchParams.get("caseId"), filterDomain = searchParams.get("domain"), filterNetwork = searchParams.get("network");
  let report = memoryState.lastCase;
  if (caseId && report?.case_id !== caseId) {
    const r = await api(`/api/cases/${encodeURIComponent(caseId)}`).catch(() => ({}));
    report = r.ok ? r.data : null;
  }

  let selectedMatches = report?.matches || [];
  if (filterDomain) selectedMatches = selectedMatches.filter((m) => m.domain === filterDomain);
  else if (filterNetwork) selectedMatches = selectedMatches.filter((m) => m.intel.network === filterNetwork);

  const defaultPayload = selectedMatches.length ? {
    caseRef: report.case_ref,
    recipientName: filterNetwork || `${selectedMatches[0].intel.network} Trust & Safety`,
    contactEmail: selectedMatches[0].takedown.contact_email,
    domains: [...new Set(selectedMatches.map((m) => m.domain))],
    urls: selectedMatches.map((m) => m.page_url),
    hashPrefix: (report.input_sha256 || "").slice(0, 16),
  } : {
    caseRef: "LCK-MANUAL", recipientName: "Platform Trust & Safety Team", contactEmail: "abuse@example.com",
    domains: ["example.com"], urls: ["https://example.com/reported-url"], hashPrefix: "generated locally",
  };

  appEl.innerHTML = `
    <div class="stack" style="max-width:860px;margin:0 auto">
      <div class="row-between">
        <div>
          <span class="eyebrow">● Step 3 of 3 · You stay in control</span>
          <h1 class="section-title" style="font-size:2rem">Ready-to-send takedown request</h1>
          <p class="small muted" style="margin:4px 0 0">LeakCheck writes the request and gathers contacts—<strong>you review and hit Send yourself</strong>.</p>
        </div>
        ${report ? `<a href="/report/${esc(report.case_id)}" data-nav class="btn btn-outline btn-sm">← Back to Report</a>` : `<a href="/leak?demo=1" data-nav class="btn btn-outline btn-sm">Run Demo Scan</a>`}
      </div>

      ${report?.matches.length ? `
        <div class="card-flat row-between">
          <span class="small"><strong>Scope:</strong> ${esc(filterDomain || filterNetwork || "All matched sites")} (${selectedMatches.length} link${selectedMatches.length === 1 ? "" : "s"})</span>
          <div class="btn-row">
            <a href="/takedown?caseId=${encodeURIComponent(report.case_id)}" data-nav class="btn btn-outline btn-sm">All (${report.matches.length})</a>
            ${(report.host_groups || []).map((g) => `<a href="/takedown?caseId=${encodeURIComponent(report.case_id)}&network=${encodeURIComponent(g.network)}" data-nav class="btn btn-outline btn-sm">${esc(g.network)} (${g.count})</a>`).join("")}
          </div>
        </div>` : ""}

      <div class="card stack">
        <div class="row-between">
          <div style="display:flex;gap:10px;align-items:center;flex-wrap:wrap">
            <label for="tone-select" class="small" style="font-weight:600">Tone:</label>
            <select id="tone-select" class="select" style="width:auto">
              <option value="formal">Formal Legal (IT Act + DMCA)</option>
              <option value="urgent">Urgent 24-Hour Notice</option>
              <option value="short">Short &amp; Direct</option>
            </select>
          </div>
          <button type="button" id="ai-draft-btn" class="btn btn-sage btn-sm">✨ Polish with Workers AI</button>
        </div>
        <div class="field">
          <label for="notice-text">Editable removal email <span id="draft-source" class="xs muted" style="font-weight:400">(Standard IT Act + DMCA template)</span></label>
          <textarea id="notice-text" class="textarea">${esc(buildDefaultNotice({ ...defaultPayload, tone: "formal" }))}</textarea>
        </div>
        <div class="btn-row">
          <button type="button" id="copy-notice-btn" class="btn btn-primary">Copy Email</button>
          <button type="button" id="download-txt-btn" class="btn btn-outline">Download .txt</button>
          <button type="button" id="open-gmail-btn" class="btn btn-outline">Open in Gmail</button>
          <button type="button" id="open-mailto-btn" class="btn btn-outline">Open Email App</button>
        </div>
        <div class="card-flat card-linen xs muted"><strong>Important:</strong> LeakCheck prepares requests and guides you—removal decisions rest with each host and are never guaranteed. For serious cases in India, also file at <strong>cybercrime.gov.in</strong> or call <strong>1930</strong>.</div>
      </div>
    </div>`;

  const noticeEl = $("notice-text"), toneEl = $("tone-select"), sourceEl = $("draft-source");
  toneEl.addEventListener("change", () => {
    noticeEl.value = buildDefaultNotice({ ...defaultPayload, tone: toneEl.value });
    sourceEl.textContent = "(Standard IT Act + DMCA template)";
  });

  $("ai-draft-btn").addEventListener("click", async (e) => {
    const btn = e.currentTarget;
    btn.disabled = true; btn.textContent = "Drafting…";
    try {
      const { data } = await api("/api/ai/draft-notice", { method: "POST", body: { ...defaultPayload, tone: toneEl.value } });
      if (data.draft) {
        noticeEl.value = data.draft;
        sourceEl.textContent = data.source === "workers_ai" ? `(Generated by Cloudflare Workers AI · ${data.model})` : "(Offline template fallback — Workers AI unavailable locally)";
        showToast("Notice updated.");
      }
    } catch { showToast("Could not contact AI drafter."); }
    finally { btn.disabled = false; btn.textContent = "✨ Polish with Workers AI"; }
  });

  $("copy-notice-btn").addEventListener("click", () => copyText(noticeEl.value, "Removal notice copied!"));
  $("download-txt-btn").addEventListener("click", () => { downloadTxt(`${defaultPayload.caseRef}-takedown-packet.txt`, noticeEl.value); showToast("Downloaded .txt packet."); });
  $("open-gmail-btn").addEventListener("click", () => {
    const { to, subject, body } = parseEmailParts(noticeEl.value);
    copyText(noticeEl.value, "Copied full notice — opening Gmail");
    window.open(`https://mail.google.com/mail/?view=cm&fs=1&to=${encodeURIComponent(to)}&su=${encodeURIComponent(subject)}&body=${encodeURIComponent(body.slice(0, 1400))}`, "_blank", "noopener");
  });
  $("open-mailto-btn").addEventListener("click", () => {
    const { to, subject, body } = parseEmailParts(noticeEl.value);
    if (body.length > 1100) {
      copyText(noticeEl.value, "Notice is long — copied to clipboard! Paste in your email app.");
      window.location.href = `mailto:${encodeURIComponent(to)}?subject=${encodeURIComponent(subject)}`;
    } else {
      window.location.href = `mailto:${encodeURIComponent(to)}?subject=${encodeURIComponent(subject)}&body=${encodeURIComponent(body)}`;
    }
  });
}

async function renderProtect() {
  const res = await api("/api/protect").catch(() => ({}));
  const entries = res.ok ? res.data.entries || [] : [];
  const helplines = [
    ["Tele-MANAS (24×7)", "14416", "var(--sage)", "Free government mental health support across India in multiple languages."],
    ["National Cybercrime Helpline", "1930", "var(--accent)", "Official reporting portal: <strong>cybercrime.gov.in</strong> (anonymous option available)."],
    ["Childline (Under 18)", "1098", "var(--ink)", "If the photo was taken before age 18, also use <strong>takeitdown.ncmec.org</strong>."],
  ];

  appEl.innerHTML = `
    <div class="stack" style="max-width:900px;margin:0 auto">
      <div>
        <span class="eyebrow">● Prevention · Cloudflare KV Fingerprint Vault</span>
        <h1 class="section-title" style="font-size:2rem">Protect a photo before it leaks</h1>
        <p class="small muted" style="margin:4px 0 0">Inspired by StopNCII.org. Register a photo to save <strong>only its short math fingerprints</strong> in Cloudflare KV—the actual image never leaves your browser.</p>
      </div>

      <div class="grid-2">
        <div class="card stack-sm">
          <h2 style="font-size:1.15rem">1. Register a fingerprint</h2>
          <div class="field"><label for="vault-label">Private label (only for you)</label><input id="vault-label" class="input" placeholder="e.g. Safe courtyard demo photo" /></div>
          <div class="field"><label for="vault-file">Choose photo (never uploaded)</label><input id="vault-file" type="file" accept="image/jpeg,image/png,image/webp" class="input" /></div>
          <div class="btn-row">
            <button type="button" id="vault-register-btn" class="btn btn-primary btn-sm">Save Fingerprint Only</button>
            <button type="button" id="vault-demo-reg-btn" class="btn btn-outline btn-sm">Use Safe Demo Photo</button>
          </div>
        </div>
        <div class="card stack-sm">
          <h2 style="font-size:1.15rem">2. Check if a photo is protected</h2>
          <p class="xs muted" style="margin:0">Test with an edited copy (like our flipped or resized demo photo) to verify perceptual matching works even without the original file.</p>
          <div class="field"><label for="check-file">Choose photo to check</label><input id="check-file" type="file" accept="image/jpeg,image/png,image/webp" class="input" /></div>
          <div class="btn-row">
            <button type="button" id="vault-check-btn" class="btn btn-sage btn-sm">Check Against Vault</button>
            <button type="button" id="vault-demo-chk-btn" class="btn btn-outline btn-sm">Test Resized Copy</button>
          </div>
          <div id="vault-check-out" class="small"></div>
        </div>
      </div>

      <div class="card-flat">
        <div class="row-between" style="margin-bottom:8px"><h3 style="font-size:1.05rem">Saved Fingerprints (${entries.length})</h3><span class="badge badge-sage">Zero images stored</span></div>
        ${entries.length ? entries.map((e) => `
          <div class="site-row">
            <div><strong class="small">${esc(e.label)}</strong><div class="xs mono muted">SHA-256: ${esc(e.sha256.slice(0, 14))}… · pHash: ${esc(e.phash)} · dHash: ${esc(e.dhash)}</div></div>
            <button type="button" class="btn btn-outline btn-sm" data-del-vault="${esc(e.id)}">Remove</button>
          </div>`).join("") : `<p class="small muted" style="margin:6px 0 0">No fingerprints saved yet. Try “Use Safe Demo Photo” above!</p>`}
      </div>

      <section id="support" class="card card-mint stack">
        <div>
          <span class="badge badge-sage">Human Support &amp; Safety</span>
          <h2 class="section-title" style="font-size:1.45rem;margin-top:8px">You don’t have to handle this alone</h2>
          <p class="small muted" style="margin:4px 0 0">Free, confidential help in India and global hash-based removal tools.</p>
        </div>
        <div class="grid-3">
          ${helplines.map(([name, num, color, desc]) => `
            <div class="card-flat"><strong class="small">${name}</strong><div class="stat-big" style="font-size:1.5rem;margin:6px 0;color:${color}">${num}</div><p class="xs muted" style="margin:0">${desc}</p></div>`).join("")}
        </div>
        <p class="xs muted" style="margin:0"><strong>Adult (18+) hash protection:</strong> <a href="https://stopncii.org" target="_blank" rel="noopener" style="text-decoration:underline">StopNCII.org</a> · <strong>60-second grounding tip:</strong> Breathe in for 4 seconds, hold 4, breathe out slowly for 6. Press <strong>Esc twice</strong> anytime to leave this page.</p>
      </section>
    </div>`;

  async function registerFrom(img, buf, label) {
    const r = await api("/api/protect", { method: "POST", body: { label, sha256: await sha256Hex(buf), ...extractPrimaryFingerprint(img) } });
    if (!r.ok) return showToast(r.data.error || "Could not save fingerprint.");
    showToast(r.data.duplicate ? "That photo is already protected." : "Fingerprint saved — zero photo uploaded!");
    renderProtect();
  }

  async function checkAgainstVault(img, buf) {
    const out = $("vault-check-out");
    const sha256 = await sha256Hex(buf);
    const variants = buildReferenceVariants(img);
    const primary = extractPrimaryFingerprint(img);
    let best = null;
    for (const e of entries) {
      const exactSha = e.sha256 === sha256;
      const bestAvg = Math.min(...variants.map((v) => (hammingHex(v.phash, e.phash) + hammingHex(v.dhash, e.dhash) + hammingHex(v.ahash, e.ahash)) / 3));
      if ((exactSha || bestAvg <= 10) && (!best || exactSha || bestAvg < best.avg)) {
        best = { entry: e, exactSha, avg: Math.round(bestAvg * 10) / 10 };
      }
    }
    out.innerHTML = best
      ? `<div class="card-flat card-pink" style="padding:12px"><strong>Match found in Vault!</strong><br/>Protected entry: <strong>${esc(best.entry.label)}</strong> (${best.exactSha ? "Exact SHA-256" : `Perceptual distance ${best.avg}/64`}).<div class="xs muted" style="margin-top:4px">Checked locally against KV hashes (${primary.dhash}).</div></div>`
      : `<div class="card-flat card-linen" style="padding:12px">No matching protected fingerprint found across ${entries.length} saved entr${entries.length === 1 ? "y" : "ies"}.</div>`;
  }

  $("vault-register-btn").addEventListener("click", async () => {
    const file = $("vault-file").files?.[0];
    if (!file) return showToast("Choose an image first.");
    const { img, buf, objectUrl } = await readLocalImage(file);
    await registerFrom(img, buf, $("vault-label").value.trim() || file.name);
    URL.revokeObjectURL(objectUrl);
  });
  $("vault-demo-reg-btn").addEventListener("click", async () => {
    const { img, buf } = await fetchImageData(SAMPLE_ORIGINAL_URL);
    await registerFrom(img, buf, "Safe demo courtyard photo");
  });
  $("vault-check-btn").addEventListener("click", async () => {
    const file = $("check-file").files?.[0];
    if (!file) return showToast("Choose an image to check.");
    const { img, buf, objectUrl } = await readLocalImage(file);
    await checkAgainstVault(img, buf);
    URL.revokeObjectURL(objectUrl);
  });
  $("vault-demo-chk-btn").addEventListener("click", async () => {
    const { img, buf } = await fetchImageData("/mock-assets/mirror_alpha_resized.jpg");
    await checkAgainstVault(img, buf);
  });
  appEl.querySelectorAll("[data-del-vault]").forEach((btn) => btn.addEventListener("click", async () => {
    if ((await api(`/api/protect/${btn.dataset.delVault}`, { method: "DELETE" })).ok) { showToast("Fingerprint removed."); renderProtect(); }
  }));
}

api("/api/health").then((r) => { if (r.ok) memoryState.health = r.data; }).catch(() => {});
renderRoute();