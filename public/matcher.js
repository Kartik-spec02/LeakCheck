export const MATCH_THRESHOLD = 72;

function bitsToHex(bits) {
  let hex = "";
  for (let i = 0; i < bits.length; i += 4) {
    hex += ((bits[i] << 3) | (bits[i + 1] << 2) | (bits[i + 2] << 1) | bits[i + 3]).toString(16);
  }
  return hex;
}

export function hammingHex(a, b) {
  if (!a || !b || a.length !== b.length) return 64;
  let dist = 0;
  for (let i = 0; i < a.length; i++) {
    for (let x = parseInt(a[i], 16) ^ parseInt(b[i], 16); x; x >>= 1) dist += x & 1;
  }
  return dist;
}

export async function sha256Hex(buffer) {
  const digest = await crypto.subtle.digest("SHA-256", buffer);
  return [...new Uint8Array(digest)].map((b) => b.toString(16).padStart(2, "0")).join("");
}

export const sha256Text = (text) => sha256Hex(new TextEncoder().encode(text));

function makeCanvas(w, h) {
  const c = document.createElement("canvas");
  c.width = w;
  c.height = h;
  return c;
}

function drawRegion(src, sx, sy, sw, sh, dw, dh, mirror = false) {
  const ctx = makeCanvas(dw, dh).getContext("2d", { willReadFrequently: true });
  ctx.imageSmoothingEnabled = true;
  ctx.imageSmoothingQuality = "high";
  if (mirror) { ctx.translate(dw, 0); ctx.scale(-1, 1); }
  ctx.drawImage(src, sx, sy, sw, sh, 0, 0, dw, dh);
  return ctx.getImageData(0, 0, dw, dh).data;
}

function rgbaToGray(data, n) {
  const g = new Float32Array(n);
  for (let i = 0; i < n; i++) {
    const o = i * 4;
    g[i] = 0.299 * data[o] + 0.587 * data[o + 1] + 0.114 * data[o + 2];
  }
  return g;
}

function rgbaToColorHist(data, total) {
  const hist = new Float32Array(24);
  for (let i = 0; i < total; i++) {
    const o = i * 4;
    hist[data[o] >> 5] += 1;
    hist[8 + (data[o + 1] >> 5)] += 1;
    hist[16 + (data[o + 2] >> 5)] += 1;
  }
  for (let i = 0; i < 24; i++) hist[i] /= total;
  return hist;
}

function zncc(a, b) {
  const n = a.length;
  let sumA = 0, sumB = 0;
  for (let i = 0; i < n; i++) { sumA += a[i]; sumB += b[i]; }
  const meanA = sumA / n, meanB = sumB / n;
  let num = 0, denA = 0, denB = 0;
  for (let i = 0; i < n; i++) {
    const da = a[i] - meanA, db = b[i] - meanB;
    num += da * db; denA += da * da; denB += db * db;
  }
  const den = Math.sqrt(denA * denB);
  return den < 1e-6 ? 0 : num / den;
}

function sobelEdges(gray, w, h) {
  const out = new Float32Array(w * h);
  for (let y = 1; y < h - 1; y++) {
    for (let x = 1; x < w - 1; x++) {
      const i = y * w + x;
      const gx = -gray[i - w - 1] + gray[i - w + 1] - 2 * gray[i - 1] + 2 * gray[i + 1] - gray[i + w - 1] + gray[i + w + 1];
      const gy = -gray[i - w - 1] - 2 * gray[i - w] - gray[i - w + 1] + gray[i + w - 1] + 2 * gray[i + w] + gray[i + w + 1];
      out[i] = Math.hypot(gx, gy);
    }
  }
  return out;
}

const DCT_N = 32;
const DCT_COS = Float32Array.from({ length: 8 * DCT_N }, (_, i) => {
  const u = Math.floor(i / DCT_N), x = i % DCT_N;
  return Math.cos(((2 * x + 1) * u * Math.PI) / (2 * DCT_N));
});

function computePHash(gray32) {
  const tmp = new Float32Array(8 * DCT_N);
  for (let y = 0; y < DCT_N; y++) {
    for (let u = 0; u < 8; u++) {
      let sum = 0;
      for (let x = 0; x < DCT_N; x++) sum += gray32[y * DCT_N + x] * DCT_COS[u * DCT_N + x];
      tmp[u * DCT_N + y] = sum;
    }
  }
  const coeffs = [];
  for (let u = 0; u < 8; u++) {
    for (let v = 0; v < 8; v++) {
      let sum = 0;
      for (let y = 0; y < DCT_N; y++) sum += tmp[u * DCT_N + y] * DCT_COS[v * DCT_N + y];
      coeffs.push(sum);
    }
  }
  const median = coeffs.slice(1).sort((a, b) => a - b)[Math.floor((coeffs.length - 1) / 2)];
  return bitsToHex(coeffs.map((c) => (c > median ? 1 : 0)));
}

function computeDHash(gray9x8) {
  const bits = [];
  for (let y = 0; y < 8; y++) {
    for (let x = 0; x < 8; x++) bits.push(gray9x8[y * 9 + x] > gray9x8[y * 9 + x + 1] ? 1 : 0);
  }
  return bitsToHex(bits);
}

function computeAHash(gray8x8) {
  const mean = gray8x8.reduce((s, v) => s + v, 0) / 64;
  return bitsToHex(Array.from(gray8x8, (v) => (v > mean ? 1 : 0)));
}

function extractDescriptor(src, sx, sy, sw, sh, mirror = false) {
  const rgba32 = drawRegion(src, sx, sy, sw, sh, 32, 32, mirror);
  const gray32 = rgbaToGray(rgba32, 32 * 32);
  return {
    phash: computePHash(gray32),
    dhash: computeDHash(rgbaToGray(drawRegion(src, sx, sy, sw, sh, 9, 8, mirror), 72)),
    ahash: computeAHash(rgbaToGray(drawRegion(src, sx, sy, sw, sh, 8, 8, mirror), 64)),
    gray32,
    edge32: sobelEdges(gray32, 32, 32),
    hist: rgbaToColorHist(rgba32, 32 * 32),
    cropBox: { sx, sy, sw, sh },
    mirror,
  };
}

export function buildReferenceVariants(img) {
  const w = img.naturalWidth || img.width, h = img.naturalHeight || img.height;
  const cw = Math.round(w * 0.68), ch = Math.round(h * 0.68);
  const crops = [
    ["crop_top_left", 0, 0],
    ["crop_center", Math.round((w - cw) / 2), Math.round((h - ch) / 2)],
    ["crop_top_right", w - cw, 0],
    ["crop_bottom_left", 0, h - ch],
    ["crop_bottom_right", w - cw, h - ch],
    ["crop_upper_mid", Math.round((w - cw) * 0.35), Math.round((h - ch) * 0.28)],
  ];
  return [
    { name: "original", ...extractDescriptor(img, 0, 0, w, h, false) },
    { name: "mirrored", ...extractDescriptor(img, 0, 0, w, h, true) },
    ...crops.map(([name, sx, sy]) => ({ name, ...extractDescriptor(img, sx, sy, cw, ch, false) })),
  ];
}

export function extractPrimaryFingerprint(img) {
  const w = img.naturalWidth || img.width, h = img.naturalHeight || img.height;
  const { phash, dhash, ahash } = extractDescriptor(img, 0, 0, w, h, false);
  return { phash, dhash, ahash, ghash: phash };
}

export function compareImages(refVariants, candidateImg) {
  const cand = extractDescriptor(
    candidateImg, 0, 0,
    candidateImg.naturalWidth || candidateImg.width,
    candidateImg.naturalHeight || candidateImg.height
  );

  let best = null;
  for (const v of refVariants) {
    const pDist = hammingHex(v.phash, cand.phash);
    const dDist = hammingHex(v.dhash, cand.dhash);
    const aDist = hammingHex(v.ahash, cand.ahash);
    const avgDist = (pDist + dDist + aDist) / 3;
    const hashSim = Math.max(0, 1 - avgDist / 64);
    const grayCorr = Math.max(0, zncc(v.gray32, cand.gray32));
    const edgeCorr = Math.max(0, zncc(v.edge32, cand.edge32));
    const colorSim = Math.max(0, zncc(v.hist, cand.hist));
    const combined = 0.38 * hashSim + 0.32 * grayCorr + 0.22 * edgeCorr + 0.08 * colorSim;
    const similarity = Math.round(Math.min(99.5, Math.max(0, combined * 100)) * 10) / 10;

    if (!best || similarity > best.similarity) {
      best = {
        similarity,
        matchedVariant: v.name,
        cropBox: v.cropBox,
        mirror: v.mirror,
        metrics: {
          phash_distance: pDist,
          dhash_distance: dDist,
          ahash_distance: aDist,
          avg_hash_distance: Math.round(avgDist * 10) / 10,
          structure_zncc: Math.round(grayCorr * 100) / 100,
          edge_match: Math.round(edgeCorr * 100) / 100,
          color_similarity: Math.round(colorSim * 100) / 100,
        },
        candHashes: { phash: cand.phash, dhash: cand.dhash, ahash: cand.ahash },
      };
    }
  }

  let matchType = "no_match";
  if (best.similarity >= 90 && best.matchedVariant === "original") matchType = "exact";
  else if (best.similarity >= 82) {
    matchType = best.matchedVariant.startsWith("crop") ? "crop_match"
      : best.matchedVariant === "mirrored" ? "mirrored_match" : "near_duplicate";
  } else if (best.similarity >= MATCH_THRESHOLD) matchType = "probable";

  return { ...best, isMatch: best.similarity >= MATCH_THRESHOLD, matchType };
}

export function renderMatchProof(refImg, candImg, match) {
  const W = 720, H = 260, pW = 290, pH = 194, lX = 24, rX = W - 24 - pW, topY = 44;
  const canvas = makeCanvas(W, H);
  const ctx = canvas.getContext("2d");

  ctx.fillStyle = "#F4EFE6";
  ctx.fillRect(0, 0, W, H);
  ctx.fillStyle = "#1F2430";
  ctx.font = "600 12px Inter, system-ui, sans-serif";
  const leftLabel = match.mirror ? "Your photo (flipped to compare)"
    : match.matchedVariant.startsWith("crop") ? "Your photo (matched region)" : "Your uploaded photo";
  ctx.fillText(leftLabel, lX, 26);
  ctx.fillText("Found copy on site", rX, 26);

  const drawPanel = (x, drawFn) => {
    ctx.save();
    ctx.beginPath();
    ctx.roundRect(x, topY, pW, pH, 10);
    ctx.clip();
    drawFn();
    ctx.restore();
  };
  const { sx, sy, sw, sh } = match.cropBox;
  drawPanel(lX, () => {
    if (match.mirror) { ctx.translate(lX + pW, topY); ctx.scale(-1, 1); ctx.drawImage(refImg, sx, sy, sw, sh, 0, 0, pW, pH); }
    else ctx.drawImage(refImg, sx, sy, sw, sh, lX, topY, pW, pH);
  });
  drawPanel(rX, () => ctx.drawImage(candImg, rX, topY, pW, pH));

  const cols = 6, rows = 4, cw = pW / cols, ch = pH / rows;
  const lData = ctx.getImageData(lX, topY, pW, pH).data;
  const rData = ctx.getImageData(rX, topY, pW, pH).data;
  const scores = [];
  for (let r = 0; r < rows; r++) {
    for (let c = 0; c < cols; c++) {
      const a = [], b = [];
      for (let y = Math.floor(r * ch); y < Math.floor((r + 1) * ch); y += 3) {
        for (let x = Math.floor(c * cw); x < Math.floor((c + 1) * cw); x += 3) {
          const i = (y * pW + x) * 4;
          a.push(0.299 * lData[i] + 0.587 * lData[i + 1] + 0.114 * lData[i + 2]);
          b.push(0.299 * rData[i] + 0.587 * rData[i + 1] + 0.114 * rData[i + 2]);
        }
      }
      scores.push({ r, c, score: zncc(a, b) });
    }
  }

  const top = scores.sort((a, b) => b.score - a.score).filter((x) => x.score >= 0.45).slice(0, 7);
  for (const cell of top) {
    const lx = lX + cell.c * cw, ly = topY + cell.r * ch;
    const rx = rX + cell.c * cw, ry = topY + cell.r * ch;
    ctx.strokeStyle = "rgba(76, 124, 109, 0.9)";
    ctx.lineWidth = 2;
    ctx.strokeRect(lx + 2, ly + 2, cw - 4, ch - 4);
    ctx.strokeRect(rx + 2, ry + 2, cw - 4, ch - 4);

    ctx.beginPath();
    ctx.moveTo(lx + cw / 2, ly + ch / 2);
    ctx.bezierCurveTo(W / 2 - 20, ly + ch / 2, W / 2 + 20, ry + ch / 2, rx + cw / 2, ry + ch / 2);
    ctx.strokeStyle = "rgba(76, 124, 109, 0.72)";
    ctx.lineWidth = 1.8;
    ctx.stroke();

    ctx.fillStyle = "#4C7C6D";
    for (const px of [lx + cw / 2, rx + cw / 2]) {
      ctx.beginPath();
      ctx.arc(px, ly + ch / 2, 4, 0, Math.PI * 2);
      ctx.fill();
    }
  }

  ctx.fillStyle = "#5B606B";
  ctx.font = "500 11px Inter, system-ui, sans-serif";
  ctx.fillText(`${top.length} matching image regions linked · ${match.similarity}% combined similarity · Generated locally in your browser`, lX, H - 10);
  return canvas.toDataURL("image/jpeg", 0.85);
}

function loadImg(src, { crossOrigin = false, errMsg } = {}) {
  return new Promise((resolve, reject) => {
    const img = new Image();
    if (crossOrigin) img.crossOrigin = "anonymous";
    img.onload = () => resolve(img);
    img.onerror = () => reject(new Error(errMsg || `Could not load image: ${src}`));
    img.src = src;
  });
}

export const loadImageFromSrc = (src) => loadImg(src, { crossOrigin: true });

export async function loadImageFromFile(file) {
  const objectUrl = URL.createObjectURL(file);
  try {
    const img = await loadImg(objectUrl, { errMsg: "Could not decode image file. Use JPG, PNG, or WebP." });
    return { img, objectUrl };
  } catch (err) {
    URL.revokeObjectURL(objectUrl);
    throw err;
  }
}