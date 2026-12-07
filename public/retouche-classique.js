// Retouche fidèle SANS moteur IA : on travaille sur la vraie photo, la bague ne peut pas changer.
// 1) blancs justes (le fond clair devient neutre) 2) lumière (fond clair vers ~242, sans brûler)
// 3) contraste doux 4) poussières isolées sur les zones lisses effacées 5) netteté légère.
// Utilisable dans le navigateur (window.RetoucheClassique) et en Node (module.exports).
(function (global) {
  function percentile(arr, p) {
    const h = new Uint32Array(256);
    for (let i = 0; i < arr.length; i++) h[arr[i] | 0]++;
    const target = arr.length * p / 100;
    let acc = 0;
    for (let v = 0; v < 256; v++) { acc += h[v]; if (acc >= target) return v; }
    return 255;
  }

  // flou boîte (3 passages ≈ gaussien) sur un plan Float32
  function boxBlur(src, w, h, r, passes) {
    let a = Float32Array.from(src), b = new Float32Array(a.length);
    const n = 2 * r + 1;
    for (let p = 0; p < passes; p++) {
      for (let y = 0; y < h; y++) {
        const o = y * w; let s = 0;
        for (let x = -r; x <= r; x++) s += a[o + Math.min(w - 1, Math.max(0, x))];
        for (let x = 0; x < w; x++) {
          b[o + x] = s / n;
          s += a[o + Math.min(w - 1, x + r + 1)] - a[o + Math.max(0, x - r)];
        }
      }
      for (let x = 0; x < w; x++) {
        let s = 0;
        for (let y = -r; y <= r; y++) s += b[Math.min(h - 1, Math.max(0, y)) * w + x];
        for (let y = 0; y < h; y++) {
          a[y * w + x] = s / n;
          s += b[Math.min(h - 1, y + r + 1) * w + x] - b[Math.max(0, y - r) * w + x];
        }
      }
    }
    return a;
  }

  // médiane 5×5 sur la luminosité (histogramme glissant)
  function median5(g, w, h) {
    const out = new Float32Array(w * h), r = 2, hist = new Uint16Array(256), half = 13;
    for (let y = 0; y < h; y++) {
      hist.fill(0);
      for (let dy = -r; dy <= r; dy++) {
        const yy = Math.min(h - 1, Math.max(0, y + dy)) * w;
        for (let dx = -r; dx <= r; dx++) hist[g[yy + Math.min(w - 1, Math.max(0, dx))]]++;
      }
      for (let x = 0; x < w; x++) {
        let acc = 0, v = 0;
        for (; v < 256; v++) { acc += hist[v]; if (acc >= half) break; }
        out[y * w + x] = v;
        const xo = Math.max(0, x - r), xi = Math.min(w - 1, x + r + 1);
        for (let dy = -r; dy <= r; dy++) {
          const yy = Math.min(h - 1, Math.max(0, y + dy)) * w;
          hist[g[yy + xo]]--; hist[g[yy + xi]]++;
        }
      }
    }
    return out;
  }

  function retoucheClassique(img) {
    const { width: w, height: h } = img, N = w * h, d = img.data;
    const R = new Float32Array(N), G = new Float32Array(N), B = new Float32Array(N), mean = new Uint8Array(N);
    for (let i = 0; i < N; i++) { R[i] = d[4 * i]; G[i] = d[4 * i + 1]; B[i] = d[4 * i + 2]; mean[i] = (R[i] + G[i] + B[i]) / 3; }

    // 1) blancs : moyenne des 10 % les plus clairs → neutre
    const p90 = percentile(mean, 90);
    let sr = 0, sg = 0, sb = 0, c = 0;
    for (let i = 0; i < N; i++) if (mean[i] > p90) { sr += R[i]; sg += G[i]; sb += B[i]; c++; }
    if (!c) { sr = sg = sb = 1; c = 1; }
    const m = (sr + sg + sb) / 3;
    let wr = m / sr, wg = m / sg, wb = m / sb;
    // fond coloré (papier rose, orange…) : on ne touche pas aux couleurs, sinon la bague changerait de teinte
    if (Math.max(wr, wg, wb) / Math.min(wr, wg, wb) > 1.06) wr = wg = wb = 1;
    wr = wg = wb = 1; // règle d'Amila : jamais toucher la couleur (mesure gardée pour plus tard)
    for (let i = 0; i < N; i++) { R[i] *= wr; G[i] *= wg; B[i] *= wb; mean[i] = Math.min(255, (R[i] + G[i] + B[i]) / 3); }

    // 2) lumière
    // on mesure sur le canal le plus fort : un fond rouge ou rose n'est pas « sombre », il ne doit pas pâlir
    const mx = new Uint8Array(N);
    for (let i = 0; i < N; i++) mx[i] = Math.min(255, Math.max(R[i], G[i], B[i]));
    const p97 = percentile(mx, 97);
    const k = p97 < 215 ? Math.min(1.3, 240 / Math.max(1, p97)) : 1; // on n'éclaire que si la photo est vraiment sombre

    // 3) contraste doux
    const curve = new Float32Array(1024);
    for (let j = 0; j < 1024; j++) {
      let t = Math.min(1, j / 1023 * k);
      curve[j] = (t * t * (3 - 2 * t) * 0.15 + t * 0.85) * 255;
    }
    const tone = v => curve[Math.min(1023, Math.max(0, Math.round(v / 255 * 1023)))];
    const out = new Uint8ClampedArray(d.length), gray = new Uint8Array(N);
    for (let i = 0; i < N; i++) {
      const r = tone(R[i]), g = tone(G[i]), b = tone(B[i]);
      out[4 * i] = r; out[4 * i + 1] = g; out[4 * i + 2] = b; out[4 * i + 3] = 255;
      gray[i] = 0.299 * r + 0.587 * g + 0.114 * b;
    }

    // 4) poussières : petits points isolés, seulement sur zones lisses (jamais sur la gravure)
    const med = median5(gray, w, h);
    const sm = boxBlur(gray, w, h, 3, 3);
    const spot = new Uint8Array(N);
    for (let y = 1; y < h - 1; y++) for (let x = 1; x < w - 1; x++) {
      const i = y * w + x;
      const lap = sm[i - 1] + sm[i + 1] + sm[i - w] + sm[i + w] - 4 * sm[i];
      if (Math.abs(gray[i] - med[i]) > 40 && Math.abs(lap) < 1.2) spot[i] = 1;
    }
    // ne garder que les taches de 25 px max
    const lab = new Int32Array(N), stack = [], mask = new Uint8Array(N);
    let nb = 0;
    for (let i = 0; i < N; i++) {
      if (!spot[i] || lab[i]) continue;
      const comp = [i]; lab[i] = 1; stack.push(i);
      while (stack.length) {
        const q = stack.pop(), qx = q % w, qy = (q - qx) / w;
        for (let dy = -1; dy <= 1; dy++) for (let dx = -1; dx <= 1; dx++) {
          const nx = qx + dx, ny = qy + dy;
          if (nx < 0 || ny < 0 || nx >= w || ny >= h) continue;
          const n2 = ny * w + nx;
          if (spot[n2] && !lab[n2]) { lab[n2] = 1; stack.push(n2); if (comp.length <= 26) comp.push(n2); }
        }
      }
      if (comp.length <= 25) { nb++; for (const q of comp) { const qx = q % w, qy = (q - qx) / w;
        for (let dy = -1; dy <= 1; dy++) for (let dx = -1; dx <= 1; dx++) {
          const nx = qx + dx, ny = qy + dy; if (nx >= 0 && ny >= 0 && nx < w && ny < h) mask[ny * w + nx] = 1; } } }
    }
    if (nb) {
      // remplir chaque tache avec la moyenne des pixels sains autour (rayon 4)
      const keep = new Float32Array(N);
      for (let i = 0; i < N; i++) keep[i] = mask[i] ? 0 : 1;
      const wsum = boxBlur(keep, w, h, 4, 1);
      for (let ch = 0; ch < 3; ch++) {
        const pl = new Float32Array(N);
        for (let i = 0; i < N; i++) pl[i] = out[4 * i + ch] * keep[i];
        const s = boxBlur(pl, w, h, 4, 1);
        for (let i = 0; i < N; i++) if (mask[i] && wsum[i] > 0.01) out[4 * i + ch] = s[i] / wsum[i];
      }
    }

    // 5) netteté légère
    for (let ch = 0; ch < 3; ch++) {
      const pl = new Float32Array(N);
      for (let i = 0; i < N; i++) pl[i] = out[4 * i + ch];
      const bl = boxBlur(pl, w, h, 1, 3);
      for (let i = 0; i < N; i++) out[4 * i + ch] = pl[i] + 0.45 * (pl[i] - bl[i]);
    }
    return { data: out, width: w, height: h, poussieres: nb };
  }

  const api = { retoucheClassique };
  if (typeof module !== "undefined" && module.exports) module.exports = api;
  else global.RetoucheClassique = api;
})(typeof window !== "undefined" ? window : globalThis);
