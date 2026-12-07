// Moteur « Retouche Photoshop » — tourne dans le navigateur (aucun crédit, la bague ne bouge pas d'un pixel).
// retoucher(rgba, W, H) -> nouvelle image RGBA. Étapes : poussières, lumière adaptée au fond,
// relief + netteté, couleur légère, éclat des pierres.
// soigner(rgba, W, H, masque) -> efface les zones peintes au pinceau en les remplissant depuis les bords.
(function (root) {
  function lum(src, W, H) {
    const L = new Uint8Array(W * H);
    for (let i = 0, p = 0; i < W * H; i++, p += 4) L[i] = (src[p] * 77 + src[p + 1] * 150 + src[p + 2] * 29) >> 8;
    return L;
  }
  // médiane 5x5 sur une seule couche (histogramme glissant par ligne)
  function median5(ch, W, H) {
    const out = new Uint8Array(W * H), hist = new Uint16Array(256);
    for (let y = 0; y < H; y++) {
      hist.fill(0); let n = 0;
      const y0 = Math.max(0, y - 2), y1 = Math.min(H - 1, y + 2);
      const add = (x, d) => { if (x < 0 || x >= W) return; for (let yy = y0; yy <= y1; yy++) { hist[ch[yy * W + x]] += d; n += d; } };
      for (let x = -2; x <= 2; x++) add(x, 1);
      for (let x = 0; x < W; x++) {
        let half = n >> 1, s = 0, v = 0; while (v < 255 && s + hist[v] <= half) { s += hist[v]; v++; }
        out[y * W + x] = v;
        add(x - 2, -1); add(x + 3, 1);
      }
    }
    return out;
  }
  // érosion / dilatation carrée séparable sur masque 0/1
  function morph(m, W, H, r, dil) {
    const t = new Uint8Array(W * H), o = new Uint8Array(W * H);
    for (let y = 0; y < H; y++) {
      let cnt = 0; const row = y * W;
      for (let x = -r; x <= r; x++) if (x >= 0 && x < W && m[row + x]) cnt++;
      for (let x = 0; x < W; x++) {
        const win = Math.min(W - 1, x + r) - Math.max(0, x - r) + 1;
        t[row + x] = dil ? (cnt > 0 ? 1 : 0) : (cnt === win ? 1 : 0);
        if (x - r >= 0 && m[row + x - r]) cnt--; if (x + r + 1 < W && m[row + x + r + 1]) cnt++;
      }
    }
    for (let x = 0; x < W; x++) {
      let cnt = 0;
      for (let y = -r; y <= r; y++) if (y >= 0 && y < H && t[y * W + x]) cnt++;
      for (let y = 0; y < H; y++) {
        const win = Math.min(H - 1, y + r) - Math.max(0, y - r) + 1;
        o[y * W + x] = dil ? (cnt > 0 ? 1 : 0) : (cnt === win ? 1 : 0);
        if (y - r >= 0 && t[(y - r) * W + x]) cnt--; if (y + r + 1 < H && t[(y + r + 1) * W + x]) cnt++;
      }
    }
    return o;
  }
  // flou boîte séparable (Float32, 1 couche) — 3 passes ≈ flou gaussien
  function boxBlur(a, W, H, r) {
    const t = new Float32Array(W * H), o = new Float32Array(W * H);
    for (let y = 0; y < H; y++) { let s = 0, row = y * W; for (let x = -r; x <= r; x++) s += a[row + Math.min(W - 1, Math.max(0, x))];
      for (let x = 0; x < W; x++) { t[row + x] = s / (2 * r + 1); s += a[row + Math.min(W - 1, x + r + 1)] - a[row + Math.max(0, x - r)]; } }
    for (let x = 0; x < W; x++) { let s = 0; for (let y = -r; y <= r; y++) s += t[Math.min(H - 1, Math.max(0, y)) * W + x];
      for (let y = 0; y < H; y++) { o[y * W + x] = s / (2 * r + 1); s += t[Math.min(H - 1, y + r + 1) * W + x] - t[Math.max(0, y - r) * W + x]; } }
    return o;
  }
  function gauss(a, W, H, sigma) { const r = Math.max(1, Math.round(sigma * 0.87)); return boxBlur(boxBlur(boxBlur(a, W, H, r), W, H, r), W, H, r); }
  // grand flou rapide : on réduit, on floute, on agrandit
  function bigBlur(a, W, H, sigma) {
    const k = 8, w = Math.ceil(W / k), h = Math.ceil(H / k), s = new Float32Array(w * h), c = new Float32Array(w * h);
    for (let y = 0; y < H; y++) for (let x = 0; x < W; x++) { const j = ((y / k) | 0) * w + ((x / k) | 0); s[j] += a[y * W + x]; c[j]++; }
    for (let j = 0; j < s.length; j++) s[j] /= c[j];
    const b = gauss(s, w, h, sigma / k), o = new Float32Array(W * H);
    for (let y = 0; y < H; y++) { const fy = Math.min(h - 1.001, Math.max(0, y / k - 0.5)), y0 = fy | 0, dy = fy - y0;
      for (let x = 0; x < W; x++) { const fx = Math.min(w - 1.001, Math.max(0, x / k - 0.5)), x0 = fx | 0, dx = fx - x0, i = y0 * w + x0;
        o[y * W + x] = (b[i] * (1 - dx) + b[i + 1] * dx) * (1 - dy) + (b[i + w] * (1 - dx) + b[i + w + 1] * dx) * dy; } }
    return o;
  }

  function retoucher(src, W, H, opt) {
    opt = Object.assign({ poussieres: true, lumiere: true, nettete: true, couleur: true, pierres: true }, opt || {});
    const N = W * H, out = new Uint8ClampedArray(src);
    // 1. POUSSIÈRES : petits points qui tranchent avec leur voisinage, jamais les grands détails (gravure)
    let nettoyes = 0;
    if (opt.poussieres) {
      const L = lum(src, W, H), M = median5(L, W, H), d = new Uint8Array(N);
      for (let i = 0; i < N; i++) d[i] = Math.abs(L[i] - M[i]) > 40 ? 1 : 0;
      const big = morph(morph(d, W, H, 2, false), W, H, 4, true);
      let spot = new Uint8Array(N); for (let i = 0; i < N; i++) spot[i] = d[i] && !big[i] ? 1 : 0;
      spot = morph(spot, W, H, 1, true);
      for (let c = 0; c < 3; c++) {
        // médiane couleur seulement là où il faut (rapide)
        for (let y = 0; y < H; y++) for (let x = 0; x < W; x++) { const i = y * W + x; if (!spot[i]) continue;
          const v = []; for (let yy = Math.max(0, y - 3); yy <= Math.min(H - 1, y + 3); yy++) for (let xx = Math.max(0, x - 3); xx <= Math.min(W - 1, x + 3); xx++) { const j = yy * W + xx; if (!spot[j]) v.push(src[j * 4 + c]); }
          if (v.length) { v.sort((a, b) => a - b); out[i * 4 + c] = v[v.length >> 1]; } }
      }
      for (let i = 0; i < N; i++) nettoyes += spot[i];
    }
    // 2. LUMIÈRE adaptée au fond (bords de la photo)
    let fond = 0;
    {
      const vals = []; const step = Math.max(1, Math.floor(Math.sqrt(N / 40000)));
      for (let y = 0; y < H; y += step) for (let x = 0; x < W; x += step) if (y < H / 8 || y > H * 7 / 8 || x < W / 10 || x > W * 9 / 10) { const p = (y * W + x) * 4; vals.push((out[p] + out[p + 1] + out[p + 2]) / 765); }
      vals.sort((a, b) => a - b); fond = vals[vals.length >> 1];
    }
    if (opt.lumiere) {
      const lut = new Float32Array(256);
      for (let v = 0; v < 256; v++) { let x = v / 255;
        if (fond > 0.5) { if (fond < 0.93) x = Math.min(1, x / (fond / 0.93)); x = Math.pow(x, 0.95); const lo = Math.max(0, (0.5 - x) / 0.5); x = x - 0.10 * lo * lo * x; }
        else { x = 0.06 + 0.94 * x; x = Math.pow(x, 1.18); const hi = Math.max(0, (x - 0.55) / 0.45); x = x + 0.24 * hi * hi * (1 - x); }
        lut[v] = Math.max(0, Math.min(1, x)) * 255; }
      for (let i = 0; i < N * 4; i++) if ((i & 3) !== 3) out[i] = lut[out[i]];
    }
    // 3. RELIEF (contraste local) + NETTETÉ fine — même réglage sur les 3 couleurs via la luminosité
    if (opt.nettete) {
      const L = new Float32Array(N); for (let i = 0, p = 0; i < N; i++, p += 4) L[i] = 0.299 * out[p] + 0.587 * out[p + 1] + 0.114 * out[p + 2];
      const big = bigBlur(L, W, H, 40), fin = gauss(L, W, H, 1.5);
      for (let i = 0, p = 0; i < N; i++, p += 4) {
        let dl = 0.30 * (L[i] - big[i]); const df = L[i] - fin[i]; if (Math.abs(df) > 3) dl += 0.8 * df;
        out[p] += dl; out[p + 1] += dl; out[p + 2] += dl;
      }
    }
    // 4. COULEUR un peu plus riche
    if (opt.couleur) for (let p = 0; p < N * 4; p += 4) { const g = 0.299 * out[p] + 0.587 * out[p + 1] + 0.114 * out[p + 2];
      out[p] = g + (out[p] - g) * 1.08; out[p + 1] = g + (out[p + 1] - g) * 1.08; out[p + 2] = g + (out[p + 2] - g) * 1.08; }
    // 5. PIERRES : petits points très clairs et blancs -> léger éclat (jamais les grandes zones claires)
    if (opt.pierres) {
      const s = new Uint8Array(N), L = new Float32Array(N);
      for (let i = 0, p = 0; i < N; i++, p += 4) L[i] = (out[p] + out[p + 1] + out[p + 2]) / 3;
      const autour = gauss(L, W, H, 6); // un éclat de pierre tranche avec son entourage ; un fond clair et lisse, non
      for (let i = 0, p = 0; i < N; i++, p += 4) { const mx = Math.max(out[p], out[p + 1], out[p + 2]), mn = Math.min(out[p], out[p + 1], out[p + 2]);
        s[i] = L[i] > 238 && (mx - mn) < 25 && L[i] - autour[i] > 22 ? 1 : 0; }
      const grand = morph(morph(s, W, H, 7, false), W, H, 9, true); // zones claires larges = fond / reflet, on n'y touche pas
      const g = new Float32Array(N); for (let i = 0; i < N; i++) g[i] = s[i] && !grand[i] ? 1 : 0;
      const glow = gauss(g, W, H, 2.5);
      for (let i = 0, p = 0; i < N; i++, p += 4) if (glow[i] > 0.01) { const a = glow[i] * 45; out[p] += a; out[p + 1] += a; out[p + 2] += a; }
    }
    return { data: out, nettoyes, fond };
  }

  // PINCEAU : remplit les pixels peints depuis leurs bords (pelure d'oignon), puis rend le grain du voisinage
  function soigner(img, W, H, mask) {
    let x0 = W, y0 = H, x1 = -1, y1 = -1;
    for (let y = 0; y < H; y++) for (let x = 0; x < W; x++) if (mask[y * W + x]) { if (x < x0) x0 = x; if (x > x1) x1 = x; if (y < y0) y0 = y; if (y > y1) y1 = y; }
    if (x1 < 0) return;
    x0 = Math.max(0, x0 - 2); y0 = Math.max(0, y0 - 2); x1 = Math.min(W - 1, x1 + 2); y1 = Math.min(H - 1, y1 + 2);
    const m = new Uint8Array(mask); let reste = true, tour = 0;
    while (reste && tour < 4000) {
      reste = false; tour++; const maj = [];
      for (let y = y0; y <= y1; y++) for (let x = x0; x <= x1; x++) { const i = y * W + x; if (!m[i]) continue; reste = true;
        let r = 0, g = 0, b = 0, n = 0;
        for (let dy = -1; dy <= 1; dy++) for (let dx = -1; dx <= 1; dx++) { const xx = x + dx, yy = y + dy; if (xx < 0 || yy < 0 || xx >= W || yy >= H) continue; const j = yy * W + xx; if (m[j]) continue; const p = j * 4; r += img[p]; g += img[p + 1]; b += img[p + 2]; n++; }
        if (n >= 2) maj.push(i, r / n, g / n, b / n); }
      for (let k = 0; k < maj.length; k += 4) { const p = maj[k] * 4; img[p] = maj[k + 1]; img[p + 1] = maj[k + 2]; img[p + 2] = maj[k + 3]; m[maj[k]] = 0; }
      if (!maj.length) break;
    }
    // grain : on recopie la petite texture d'un voisin non peint pour éviter l'aspect « lissé »
    for (let y = y0; y <= y1; y++) for (let x = x0; x <= x1; x++) { const i = y * W + x; if (!mask[i]) continue;
      const n1 = ((x * 73856093) ^ (y * 19349663)) & 7; const amp = (n1 - 3.5) * 0.8; const p = i * 4; img[p] += amp; img[p + 1] += amp; img[p + 2] += amp; }
  }

  const api = { retoucher, soigner };
  if (typeof module !== 'undefined') module.exports = api; else root.RetouchePS = api;
})(typeof self !== 'undefined' ? self : this);
