const SITES = [
  {
    id: "mirror-alpha",
    domain: "mirror-alpha.example",
    displayName: "Mirror Alpha",
    description: "Public image mirror carrying resized reposts",
    mode: "active",
    canToggle: true,
    images: [
      {
        path: "/mock-assets/mirror_alpha_resized.jpg",
        caption: "Gallery upload #4081 (resized)",
        pageId: "watch/4081",
      },
    ],
    intel: {
      network: "EdgeTubeCDN",
      cdn_provider: "cdn.edgetube.example",
      provider_type: "external_cdn",
    },
    takedown: {
      removal_type: "form_and_email",
      removal_page: "https://mirror-alpha.example/dmca-removal",
      contact_email: "abuse@edgetube.example",
      response_sla: "24–48 hours",
      verified: true,
    },
  },
  {
    id: "mirror-beta",
    domain: "mirror-beta.example",
    displayName: "Mirror Beta",
    description: "Secondary mirror that flips and watermarks uploads",
    mode: "active",
    canToggle: true,
    images: [
      {
        path: "/mock-assets/mirror_beta_mirrored_wm.jpg",
        caption: "Repost #992 (mirrored + watermarked)",
        pageId: "post/992",
      },
    ],
    intel: {
      network: "EdgeTubeCDN",
      cdn_provider: "cdn.edgetube.example",
      provider_type: "external_cdn",
    },
    takedown: {
      removal_type: "form_and_email",
      removal_page: "https://mirror-beta.example/report-content",
      contact_email: "abuse@edgetube.example",
      response_sla: "24–48 hours",
      verified: true,
    },
  },
  {
    id: "mirror-gamma",
    domain: "mirror-gamma.example",
    displayName: "Mirror Gamma",
    description: "Archive host with cropped and darkened thumbnails",
    mode: "active",
    canToggle: true,
    images: [
      {
        path: "/mock-assets/mirror_gamma_crop_dark.jpg",
        caption: "Archived item #217 (cropped + darkened)",
        pageId: "item/217",
      },
    ],
    intel: {
      network: "VaultHost",
      cdn_provider: "edge.vaulthost.example",
      provider_type: "self_hosted_cdn",
    },
    takedown: {
      removal_type: "email",
      removal_page: "https://vaulthost.example/legal/ncii",
      contact_email: "legal@vaulthost.example",
      response_sla: "12–24 hours",
      verified: true,
    },
  },
  {
    id: "decoy-gallery",
    domain: "decoy-gallery.example",
    displayName: "Decoy Gallery",
    description: "Innocent gallery containing unrelated safe photos",
    mode: "active",
    canToggle: false,
    images: [
      {
        path: "/mock-assets/decoy_night_mountains.jpg",
        caption: "Night mountain scene (unrelated)",
        pageId: "photo/101",
      },
      {
        path: "/mock-assets/decoy_geometric_tiles.jpg",
        caption: "Abstract tile pattern (unrelated)",
        pageId: "photo/102",
      },
    ],
    intel: {
      network: "CleanMedia",
      cdn_provider: "static.cleanmedia.example",
      provider_type: "standard_host",
    },
    takedown: {
      removal_type: "form",
      removal_page: "https://decoy-gallery.example/contact",
      contact_email: "support@cleanmedia.example",
      response_sla: "48 hours",
      verified: true,
    },
  },
  {
    id: "walled-host",
    domain: "walled-host.example",
    displayName: "Walled Host",
    description: "Access-restricted site that returns HTTP 403",
    mode: "blocked",
    canToggle: false,
    images: [],
    intel: {
      network: "PrivateShield",
      cdn_provider: "shield.privateshield.example",
      provider_type: "protected_proxy",
    },
    takedown: {
      removal_type: "form",
      removal_page: "https://walled-host.example/abuse",
      contact_email: "trust@privateshield.example",
      response_sla: "72 hours",
      verified: false,
    },
  },
];

const SITE_BY_ID = new Map(SITES.map((s) => [s.id, s]));
const ALLOWED_STATUSES = new Set([
  "found",
  "email_sent",
  "removed",
  "still_up",
]);
const AI_MODEL = "@cf/meta/llama-3.1-8b-instruct";

const json = (data, status = 200, extra = {}) =>
  new Response(JSON.stringify(data), {
    status,
    headers: {
      "content-type": "application/json; charset=utf-8",
      "cache-control": "no-store",
      "x-content-type-options": "nosniff",
      ...extra,
    },
  });

const html = (body, status = 200) =>
  new Response(body, {
    status,
    headers: {
      "content-type": "text/html; charset=utf-8",
      "cache-control": "no-store",
      "x-content-type-options": "nosniff",
    },
  });

const esc = (s) =>
  String(s ?? "")
    .replaceAll("&", "&amp;")
    .replaceAll("<", "&lt;")
    .replaceAll(">", "&gt;")
    .replaceAll('"', "&quot;");

function makeCaseRef(id) {
  const c = id.replace(/[^a-zA-Z0-9]/g, "").toUpperCase();
  return `LCK-${c.slice(0, 4)}-${c.slice(4, 8)}`;
}

async function readJsonBody(request, maxBytes = 256 * 1024) {
  const text = await request.text();
  if (text.length > maxBytes)
    throw Object.assign(new Error("Request body too large."), { status: 413 });
  if (!text.trim()) return {};
  try {
    return JSON.parse(text);
  } catch {
    throw Object.assign(new Error("Invalid JSON body."), { status: 400 });
  }
}

async function readKvJson(kv, key, fallback) {
  if (!kv) return fallback;
  const raw = await kv.get(key);
  if (!raw) return fallback;
  try {
    const parsed = JSON.parse(raw);
    return Array.isArray(fallback)
      ? Array.isArray(parsed)
        ? parsed
        : fallback
      : parsed;
  } catch {
    return fallback;
  }
}

const sanitizeSite = (site, removedMap) => ({
  id: site.id,
  domain: site.domain,
  displayName: site.displayName,
  description: site.description,
  mode: site.mode,
  canToggle: site.canToggle,
  removed: Boolean(removedMap[site.id]),
  pageUrl: `/mock/${site.id}`,
  intel: site.intel,
  takedown: site.takedown,
});

function renderMockHtml(site) {
  const cards = site.images
    .map(
      (img) =>
        `<article class="item" data-page="${img.pageId}"><img src="${img.path}" alt="${esc(img.caption)}" loading="eager" /><p>${esc(img.caption)}</p></article>`,
    )
    .join("\n");
  const og = site.images[0]
    ? `<meta property="og:image" content="${site.images[0].path}" />`
    : "";
  return `<!doctype html><html lang="en"><head><meta charset="utf-8" />
<title>${esc(site.displayName)} — Simulated Mirror Host</title>
<meta name="x-leakcheck-network" content="${esc(site.intel.network)}" />
<meta name="x-leakcheck-domain" content="${esc(site.domain)}" />${og}
<style>body{font-family:system-ui,sans-serif;background:#faf8f4;color:#1f2430;max-width:780px;margin:40px auto;padding:0 20px}.tag{display:inline-block;padding:4px 10px;border-radius:999px;background:#efe8dc;font-size:12px}.grid{display:grid;grid-template-columns:repeat(auto-fit,minmax(240px,1fr));gap:18px;margin-top:20px}.item{background:#fff;border:1px solid #e6dccd;border-radius:16px;padding:12px}img{width:100%;border-radius:10px;display:block}p{font-size:13px;color:#5b606b;margin:10px 0 0}</style>
</head><body><span class="tag">LeakCheck Demo Mirror · ${esc(site.intel.network)}</span>
<h1>${esc(site.displayName)}</h1>
<p>Simulated host (<code>${esc(site.domain)}</code>) served over real HTTP for safe, offline-proof testing.</p>
<div class="grid">${cards}</div></body></html>`;
}

function buildFallbackExplanation(report) {
  const c = report.coverage || {};
  const matches = Array.isArray(report.matches) ? report.matches : [];
  const groups = report.hostGroups || report.host_groups || [];
  const shared = Array.isArray(groups)
    ? groups.filter((g) => g.count >= 2)
    : [];
  const lines = [];

  if (!matches.length) {
    lines.push(
      `No matching copies were found across the ${c.checked || 0} site(s) we could inspect. Because ${c.blocked || 0} site(s) blocked our check, this does not guarantee the entire web is clear.`,
    );
  } else {
    const top = [...matches].sort((a, b) => b.similarity - a.similarity)[0];
    lines.push(
      `We found ${matches.length} matching cop${matches.length === 1 ? "y" : "ies"} across ${c.checked || 0} inspected site(s), while rejecting unrelated images on innocent galleries.`,
    );
    lines.push(
      `Strongest match: ${top.domain} (${top.similarity}% similarity via the "${top.matchedVariant}" comparison). Even edits like flipping, watermarking, or cropping kept enough structure to prove it matches.`,
    );
  }
  if (shared.length) {
    const g = shared[0];
    lines.push(
      `Best first move: contact ${g.network} (${g.contactEmail}) first—it hosts ${g.count} of the found mirrors (${g.domains.join(", ")}), so one request can target both.`,
    );
  }
  if (c.blocked > 0) {
    lines.push(
      `${c.blocked} site(s) returned HTTP 403 and blocked automated inspection. We marked them honestly as "Blocked" instead of falsely reporting them clean.`,
    );
  }
  lines.push(
    "Your original photo stayed inside your browser during matching and was never uploaded to a server.",
  );
  return lines.join(" ");
}

function buildFallbackNotice({
  caseRef,
  recipientName,
  contactEmail,
  domains,
  urls,
  tone,
  hashPrefix,
}) {
  const subject =
    tone === "urgent"
      ? "URGENT — Non-Consensual Intimate Imagery (NCII) Removal Request"
      : tone === "short"
        ? `Urgent NCII Takedown Request (${caseRef})`
        : `Formal Takedown Request — Non-Consensual Intimate Imagery (${caseRef})`;
  const intro =
    tone === "short"
      ? "I am requesting immediate removal of unauthorized private imagery hosted on your network. These links were identified using perceptual hash matching without uploading my image to third-party servers."
      : "I am writing to formally request the immediate removal and de-indexing of unauthorized, non-consensual private imagery hosted on infrastructure managed by your organization. Under India's Information Technology Act, 2000 (Sections 66E, 67, and 67A), the Information Technology (Intermediary Guidelines and Digital Media Ethics Code) Rules, 2021 (24-hour removal requirement for intimate imagery), and applicable copyright/DMCA protections, intermediaries must disable access expeditiously upon notice.";
  return `To: ${contactEmail}
Subject: ${subject}

Dear ${recipientName || "Trust & Safety / Abuse Team"},

${intro}

Case Reference: ${caseRef}
Reference Fingerprint (SHA-256 prefix): ${hashPrefix || "generated locally"}
Affected Domain(s): ${domains.join(", ")}

URL(s) Identified for Removal:
${urls.map((u, i) => `${i + 1}. ${u}`).join("\n")}

Requested Action:
1. Permanently remove or disable access to the listed content and cached copies/thumbnails.
2. Confirm removal in writing so I can verify the link status.
3. Preserve relevant upload logs if required for a cybercrime complaint (cybercrime.gov.in / 1930).

I affirm in good faith that the identified media was shared without consent and that the information in this notice is accurate.

Sincerely,
[Your Name or Authorized Representative]
[Reply Email — optional]`;
}

async function runWorkersAI(env, systemPrompt, userPrompt) {
  if (!env?.AI || typeof env.AI.run !== "function") return null;
  try {
    const res = await env.AI.run(AI_MODEL, {
      messages: [
        { role: "system", content: systemPrompt },
        { role: "user", content: userPrompt },
      ],
      max_tokens: 380,
      temperature: 0.25,
    });
    const text = res?.response || res?.result?.response || "";
    return typeof text === "string" && text.trim() ? text.trim() : null;
  } catch {
    return null;
  }
}

export default {
  async fetch(request, env) {
    const { pathname } = new URL(request.url);
    const method = request.method.toUpperCase();
    const kv = env.LEAKCHECK_KV;

    try {
      if (pathname === "/api/health" && method === "GET") {
        return json({
          status: "ok",
          service: "leakcheck-worker",
          indexed_sites: SITES.length,
          kv_connected: Boolean(kv),
          workers_ai_connected: Boolean(env.AI),
          timestamp: new Date().toISOString(),
        });
      }
      if (pathname === "/api/sites" && method === "GET") {
        const removedMap = await readKvJson(kv, "mock:removed_map", {});
        return json({ sites: SITES.map((s) => sanitizeSite(s, removedMap)) });
      }
      if (pathname === "/api/mock/reset" && method === "POST") {
        if (kv) await kv.put("mock:removed_map", "{}");
        return json({ ok: true, sites: SITES.map((s) => sanitizeSite(s, {})) });
      }

      const toggleMatch = pathname.match(/^\/api\/mock\/([a-z0-9-]+)\/toggle$/);
      if (toggleMatch && method === "POST") {
        const site = SITE_BY_ID.get(toggleMatch[1]);
        if (!site || !site.canToggle)
          return json({ error: "Mock site cannot be toggled." }, 404);
        const body = await readJsonBody(request);
        const map = await readKvJson(kv, "mock:removed_map", {});
        map[site.id] =
          typeof body.removed === "boolean" ? body.removed : !map[site.id];
        await kv.put("mock:removed_map", JSON.stringify(map));
        return json({ ok: true, site: sanitizeSite(site, map) });
      }

      const mockMatch = pathname.match(/^\/mock\/([a-z0-9-]+)$/);
      if (mockMatch && (method === "GET" || method === "HEAD")) {
        const site = SITE_BY_ID.get(mockMatch[1]);
        if (!site) return html("<h1>404 Not Found</h1>", 404);
        if (site.mode === "blocked") {
          return html(
            `<!doctype html><html><body style="font-family:system-ui;padding:40px"><h1>403 Forbidden</h1><p>${esc(site.domain)} blocked automated access.</p></body></html>`,
            403,
          );
        }
        const removedMap = await readKvJson(kv, "mock:removed_map", {});
        if (removedMap[site.id]) {
          return html(
            `<!doctype html><html><body style="font-family:system-ui;padding:40px"><h1>404 Content Removed</h1><p>This item was taken down from ${esc(site.domain)}.</p></body></html>`,
            404,
          );
        }
        return html(renderMockHtml(site), 200);
      }

      if (pathname === "/api/cases" && method === "GET") {
        return json({ cases: await readKvJson(kv, "cases:index", []) });
      }
      if (pathname === "/api/cases" && method === "POST") {
        const body = await readJsonBody(request, 512 * 1024);
        const id = crypto.randomUUID(),
          createdAt = new Date().toISOString();
        const record = {
          case_id: id,
          case_ref: makeCaseRef(id),
          created_at: createdAt,
          source_label: String(body.source_label || "Browser scan").slice(
            0,
            80,
          ),
          demo_mode: Boolean(body.demo_mode),
          input_sha256: String(body.input_sha256 || "").slice(0, 64),
          audit_sha256: String(body.audit_sha256 || "").slice(0, 64),
          input_hashes: body.input_hashes || null,
          elapsed_ms: Number(body.elapsed_ms || 0),
          coverage: body.coverage || {},
          domain_status: Array.isArray(body.domain_status)
            ? body.domain_status.slice(0, 20)
            : [],
          host_groups: Array.isArray(body.host_groups)
            ? body.host_groups.slice(0, 20)
            : [],
          matches: Array.isArray(body.matches)
            ? body.matches.slice(0, 20).map((m) => ({
                ...m,
                takedown_status: ALLOWED_STATUSES.has(m.takedown_status)
                  ? m.takedown_status
                  : "found",
                last_checked_at: createdAt,
                last_http_status: 200,
              }))
            : [],
        };
        await kv.put(`case:${id}`, JSON.stringify(record));
        const recent = await readKvJson(kv, "cases:index", []);
        const summary = {
          case_id: id,
          case_ref: record.case_ref,
          created_at: createdAt,
          matches: record.matches.length,
          blocked: record.coverage?.blocked || 0,
          demo_mode: record.demo_mode,
        };
        await kv.put(
          "cases:index",
          JSON.stringify(
            [summary, ...recent.filter((r) => r.case_id !== id)].slice(0, 20),
          ),
        );
        return json(record, 201);
      }

      const caseGetMatch = pathname.match(/^\/api\/cases\/([a-zA-Z0-9-]+)$/);
      if (caseGetMatch && method === "GET") {
        const record = await readKvJson(kv, `case:${caseGetMatch[1]}`, null);
        return record ? json(record) : json({ error: "Case not found." }, 404);
      }

      const statusMatch = pathname.match(
        /^\/api\/cases\/([a-zA-Z0-9-]+)\/matches\/([a-zA-Z0-9-]+)$/,
      );
      if (statusMatch && method === "PATCH") {
        const [, caseId, matchId] = statusMatch;
        const record = await readKvJson(kv, `case:${caseId}`, null);
        if (!record) return json({ error: "Case not found." }, 404);
        const body = await readJsonBody(request);
        if (!ALLOWED_STATUSES.has(body.status))
          return json({ error: "Invalid takedown status." }, 400);
        const target = record.matches.find((m) => m.id === matchId);
        if (!target) return json({ error: "Match not found." }, 404);
        target.takedown_status = body.status;
        target.updated_at = new Date().toISOString();
        await kv.put(`case:${caseId}`, JSON.stringify(record));
        return json({ ok: true, match: target, case: record });
      }

      const recheckMatch = pathname.match(
        /^\/api\/cases\/([a-zA-Z0-9-]+)\/matches\/([a-zA-Z0-9-]+)\/recheck$/,
      );
      if (recheckMatch && method === "POST") {
        const [, caseId, matchId] = recheckMatch;
        const record = await readKvJson(kv, `case:${caseId}`, null);
        if (!record) return json({ error: "Case not found." }, 404);
        const target = record.matches.find((m) => m.id === matchId);
        if (!target) return json({ error: "Match not found." }, 404);

        const site = SITE_BY_ID.get(target.site_id);
        let httpStatus = 0,
          isRemoved = false;
        if (site?.mode === "blocked") {
          httpStatus = 403;
        } else if (site) {
          const removedMap = await readKvJson(kv, "mock:removed_map", {});
          if (removedMap[site.id]) {
            httpStatus = 404;
            isRemoved = true;
          } else {
            try {
              const probe = await fetch(
                new URL(`/mock/${site.id}`, request.url).toString(),
                { headers: { "user-agent": "LeakCheck-Recheck/1.0" } },
              );
              httpStatus = probe.status;
              isRemoved = probe.status === 404 || probe.status === 410;
            } catch {
              httpStatus = 200;
            }
          }
        }

        target.last_checked_at = new Date().toISOString();
        target.last_http_status = httpStatus;
        if (isRemoved) target.takedown_status = "removed";
        else if (
          httpStatus === 200 &&
          (target.takedown_status === "email_sent" ||
            target.takedown_status === "removed")
        ) {
          target.takedown_status = "still_up";
        }
        await kv.put(`case:${caseId}`, JSON.stringify(record));
        return json({
          ok: true,
          http_status: httpStatus,
          removed: isRemoved,
          match: target,
          case: record,
        });
      }

      if (pathname === "/api/protect" && method === "GET") {
        return json({ entries: await readKvJson(kv, "protect:entries", []) });
      }
      if (pathname === "/api/protect" && method === "POST") {
        const body = await readJsonBody(request);
        if (!body.sha256 || !body.dhash || !body.ahash)
          return json(
            { error: "sha256, dhash, and ahash fingerprints are required." },
            400,
          );
        const entries = await readKvJson(kv, "protect:entries", []);
        const existing = entries.find((e) => e.sha256 === body.sha256);
        if (existing)
          return json({ ok: true, duplicate: true, entry: existing });
        const entry = {
          id: crypto.randomUUID().slice(0, 8),
          label: String(body.label || "Protected photo").slice(0, 60),
          sha256: String(body.sha256).slice(0, 64),
          phash: String(body.phash || body.ghash || "").slice(0, 16),
          dhash: String(body.dhash).slice(0, 16),
          ahash: String(body.ahash).slice(0, 16),
          created_at: new Date().toISOString(),
        };
        await kv.put(
          "protect:entries",
          JSON.stringify([entry, ...entries].slice(0, 50)),
        );
        return json({ ok: true, duplicate: false, entry }, 201);
      }

      const protectDelMatch = pathname.match(
        /^\/api\/protect\/([a-zA-Z0-9-]+)$/,
      );
      if (protectDelMatch && method === "DELETE") {
        const next = (await readKvJson(kv, "protect:entries", [])).filter(
          (e) => e.id !== protectDelMatch[1],
        );
        await kv.put("protect:entries", JSON.stringify(next));
        return json({ ok: true, entries: next });
      }

      if (pathname === "/api/ai/explain" && method === "POST") {
        const body = await readJsonBody(request);
        const summary = {
          case_ref: body.case_ref || "LCK-CASE",
          coverage: body.coverage || {},
          host_groups: (body.hostGroups || body.host_groups || []).map((g) => ({
            network: g.network,
            count: g.count,
            domains: g.domains,
            contactEmail: g.contactEmail,
          })),
          matches: (body.matches || []).map((m) => ({
            domain: m.domain,
            similarity: m.similarity,
            matchType: m.matchType,
            matchedVariant: m.matchedVariant,
            network: m.intel?.network,
            status: m.takedown_status,
          })),
        };
        const aiText = await runWorkersAI(
          env,
          "You are a calm, factual privacy-safety assistant for LeakCheck. Explain scan findings in 3 to 4 short, clear, empathetic sentences using ONLY the exact numbers provided. Mention shared hosting opportunities and honestly note blocked sites. Never claim 100% safety, never give formal legal advice, and remind the user their photo never left their device.",
          `Explain this scan report simply:\n${JSON.stringify(summary)}`,
        );
        return aiText
          ? json({ text: aiText, source: "workers_ai", model: AI_MODEL })
          : json({
              text: buildFallbackExplanation(body),
              source: "local_summary",
              model: null,
            });
      }

      if (pathname === "/api/ai/draft-notice" && method === "POST") {
        const body = await readJsonBody(request);
        const payload = {
          caseRef: String(body.caseRef || "LCK-CASE"),
          recipientName: String(body.recipientName || "Trust & Safety Team"),
          contactEmail: String(body.contactEmail || "abuse@example.com"),
          domains: Array.isArray(body.domains) ? body.domains : [],
          urls: Array.isArray(body.urls) ? body.urls : [],
          tone: ["formal", "urgent", "short"].includes(body.tone)
            ? body.tone
            : "formal",
          hashPrefix: String(body.hashPrefix || "").slice(0, 16),
        };
        const aiDraft = await runWorkersAI(
          env,
          "You draft concise, respectful, legally accurate takedown request emails for victims of non-consensual intimate imagery (NCII) in India. Cite India's IT Act 2000 (Sections 66E, 67, 67A), the IT Intermediary Guidelines 2021 (24-hour removal for intimate imagery), and DMCA where relevant. Include 'To:', 'Subject:', all provided URLs, the case reference, and a clear placeholder signature [Your Name]. Do not promise guaranteed removal. Output only the email text.",
          `Draft a ${payload.tone} removal email with these exact facts:\n${JSON.stringify(payload)}`,
        );
        return aiDraft
          ? json({ draft: aiDraft, source: "workers_ai", model: AI_MODEL })
          : json({
              draft: buildFallbackNotice(payload),
              source: "template_fallback",
              model: null,
            });
      }

      if (pathname.startsWith("/api/"))
        return json({ error: "API route not found." }, 404);
      if (env.ASSETS) return env.ASSETS.fetch(request);
      return json({ error: "Not found." }, 404);
    } catch (err) {
      return json(
        { error: err?.message || "Internal server error." },
        err?.status || 500,
      );
    }
  },
};
