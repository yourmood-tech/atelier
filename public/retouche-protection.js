// Retouche fidèle — « zones protégées » (version douce validée par Amila le 07.12.2026)
// La retouche du moteur est recalée sur la vraie photo (même cadrage), puis, dans les zones
// entourées par Amila (bande alu, gravures de l'acier…), on garde la VRAIE photo : couleur,
// grain et gravure intacts. On n'y prend au moteur que les petits poils clairs qui dépassent
// des traits de gravure (là où il remet de la couleur d'alu). Tout se fait dans le navigateur.
(function (global) {
  const clamp01 = (v) => (v < 0 ? 0 : v > 1 ? 1 : v);

  function gray(img) {
    const { data, width, height } = img, g = new Float32Array(width * height);
    for (let i = 0, j = 0; i < g.length; i++, j += 4) g[i] = 0.299 * data[j] + 0.587 * data[j + 1] + 0.114 * data[j + 2];
    return g;
  }

  // réduction par moyenne de zone (src w×h → dw×dh)
  function shrink(src, w, h, dw, dh) {
    const out = new Float32Array(dw * dh);
    for (let y = 0; y < dh; y++) {
      const y0 = Math.floor((y * h) / dh), y1 = Math.max(y0 + 1, Math.floor(((y + 1) * h) / dh));
      for (let x = 0; x < dw; x++) {
        const x0 = Math.floor((x * w) / dw), x1 = Math.max(x0 + 1, Math.floor(((x + 1) * w) / dw));
        let s = 0, n = 0;
        for (let yy = y0; yy < y1; yy++) for (let xx = x0; xx < x1; xx++) { s += src[yy * w + xx]; n++; }
        out[y * dw + x] = s / n;
      }
    }
    return out;
  }

  function gradient(g, w, h) {
    const out = new Float32Array(w * h);
    for (let y = 1; y < h - 1; y++) for (let x = 1; x < w - 1; x++) {
      const i = y * w + x;
      out[i] = Math.abs(g[i + 1] - g[i - 1]) + Math.abs(g[i + w] - g[i - w]);
    }
    return out;
  }

  // flou rapide (3 passes de moyenne glissante ≈ flou gaussien), rayon r
  function boxBlur(src, w, h, r) {
    if (r < 1) return Float32Array.from(src);
    let a = Float32Array.from(src), b = new Float32Array(w * h);
    for (let pass = 0; pass < 3; pass++) {
      for (let y = 0; y < h; y++) {
        const o = y * w; let s = 0;
        for (let x = -r; x <= r; x++) s += a[o + Math.min(w - 1, Math.max(0, x))];
        for (let x = 0; x < w; x++) {
          b[o + x] = s / (2 * r + 1);
          s += a[o + Math.min(w - 1, x + r + 1)] - a[o + Math.max(0, x - r)];
        }
      }
      for (let x = 0; x < w; x++) {
        let s = 0;
        for (let y = -r; y <= r; y++) s += b[Math.min(h - 1, Math.max(0, y)) * w + x];
        for (let y = 0; y < h; y++) {
          a[y * w + x] = s / (2 * r + 1);
          s += b[Math.min(h - 1, y + r + 1) * w + x] - b[Math.max(0, y - r) * w + x];
        }
      }
    }
    return a;
  }

  // érosion / dilatation carrées (masques 0/1)
  function morph(m, w, h, r, dilate) {
    const t = new Uint8Array(w * h), out = new Uint8Array(w * h);
    for (let y = 0; y < h; y++) for (let x = 0; x < w; x++) {
      let v = dilate ? 0 : 1;
      for (let k = Math.max(0, x - r); k <= Math.min(w - 1, x + r); k++) {
        const p = m[y * w + k]; if (dilate ? p : !p) { v = dilate ? 1 : 0; break; }
      }
      t[y * w + x] = v;
    }
    for (let y = 0; y < h; y++) for (let x = 0; x < w; x++) {
      let v = dilate ? 0 : 1;
      for (let k = Math.max(0, y - r); k <= Math.min(h - 1, y + r); k++) {
        const p = t[k * w + x]; if (dilate ? p : !p) { v = dilate ? 1 : 0; break; }
      }
      out[y * w + x] = v;
    }
    return out;
  }

  function fillPolygons(polys, w, h) {
    const m = new Uint8Array(w * h);
    for (const P of polys) {
      if (!P || P.length < 3) continue;
      for (let y = 0; y < h; y++) {
        const xs = [], yc = y + 0.5;
        for (let i = 0, j = P.length - 1; i < P.length; j = i++) {
          const [xi, yi] = P[i], [xj, yj] = P[j];
          if ((yi > yc) !== (yj > yc)) xs.push(xi + ((yc - yi) * (xj - xi)) / (yj - yi));
        }
        xs.sort((a, b) => a - b);
        for (let k = 0; k + 1 < xs.length; k += 2) {
          const x0 = Math.max(0, Math.ceil(xs[k] - 0.5)), x1 = Math.min(w - 1, Math.floor(xs[k + 1] - 0.5));
          for (let x = x0; x <= x1; x++) m[y * w + x] = 1;
        }
      }
    }
    return m;
  }

  // Recale la retouche (zoom + décalage) sur la vraie photo. Renvoie {s, tx, ty} en pixels pleine taille,
  // modèle : pixel retouche recalé (x,y) = retouche ramenée à la taille de l'original, au point
  // ((x - cx - tx)/s + cx, (y - cy - ty)/s + cy).
  function align(orig, eng, box) {
    const W = orig.width, H = orig.height;
    const go = gray(orig), ge = gray(eng);
    // on recale sur la bague (zone entourée élargie), pas sur le fond : le moteur change parfois la taille de la bague seule
    const bx = box || [0, 0, W, H];
    function costAt(Go, Ge, w, h, s, tx, ty, step) {
      const cx = w / 2, cy = h / 2; let sum = 0, n = 0;
      const xa = Math.max(2, Math.floor((bx[0] * w) / W)), xb = Math.min(w - 2, Math.ceil((bx[2] * w) / W));
      const ya = Math.max(2, Math.floor((bx[1] * h) / H)), yb = Math.min(h - 2, Math.ceil((bx[3] * h) / H));
      const total = ((xb - xa) * (yb - ya)) / (step * step);
      for (let y = ya; y < yb; y += step) for (let x = xa; x < xb; x += step) {
        const ex = Math.round((x - cx - tx) / s + cx), ey = Math.round((y - cy - ty) / s + cy);
        if (ex < 1 || ey < 1 || ex >= w - 1 || ey >= h - 1) continue;
        sum += Math.abs(Go[y * w + x] - Ge[ey * w + ex]); n++;
      }
      return n > total * 0.5 ? sum / n : Infinity;
    }
    // niveau 1 (petit)
    const w1 = 96, h1 = Math.round((96 * H) / W);
    const O1 = gradient(shrink(go, W, H, w1, h1), w1, h1), E1 = gradient(shrink(ge, eng.width, eng.height, w1, h1), w1, h1);
    let best = { c: Infinity, s: 1, tx: 0, ty: 0 };
    for (let s = 0.6; s <= 1.4001; s += 0.02)
      for (let tx = -20; tx <= 20; tx++) for (let ty = -20; ty <= 20; ty++) {
        const c = costAt(O1, E1, w1, h1, s, tx, ty, 1);
        if (c < best.c) best = { c, s, tx, ty };
      }
    // niveau 2 (×4)
    const w2 = w1 * 4, h2 = Math.round((w2 * H) / W);
    const O2 = gradient(shrink(go, W, H, w2, h2), w2, h2), E2 = gradient(shrink(ge, eng.width, eng.height, w2, h2), w2, h2);
    let b2 = { c: Infinity, s: best.s, tx: best.tx * 4, ty: best.ty * 4 };
    for (let s = best.s - 0.024; s <= best.s + 0.0241; s += 0.004)
      for (let tx = best.tx * 4 - 6; tx <= best.tx * 4 + 6; tx++) for (let ty = best.ty * 4 - 6; ty <= best.ty * 4 + 6; ty++) {
        const c = costAt(O2, E2, w2, h2, s, tx, ty, 2);
        if (c < b2.c) b2 = { c, s, tx, ty };
      }
    return { s: b2.s, tx: (b2.tx * W) / w2, ty: (b2.ty * H) / h2 };
  }

  // retouche recalée à la taille de l'original (échantillonnage bilinéaire) + masque « couvert »
  function warp(eng, W, H, t) {
    const out = new Float32Array(W * H * 3), valid = new Uint8Array(W * H);
    const sx = eng.width / W, sy = eng.height / H, cx = W / 2, cy = H / 2, d = eng.data, ew = eng.width, eh = eng.height;
    for (let y = 0; y < H; y++) for (let x = 0; x < W; x++) {
      const fx = ((x - cx - t.tx) / t.s + cx) * sx, fy = ((y - cy - t.ty) / t.s + cy) * sy;
      if (fx < 0 || fy < 0 || fx > ew - 1 || fy > eh - 1) continue;
      const x0 = Math.floor(fx), y0 = Math.floor(fy), x1 = Math.min(ew - 1, x0 + 1), y1 = Math.min(eh - 1, y0 + 1), ax = fx - x0, ay = fy - y0;
      const i = y * W + x; valid[i] = 1;
      for (let c = 0; c < 3; c++) {
        const p00 = d[(y0 * ew + x0) * 4 + c], p10 = d[(y0 * ew + x1) * 4 + c], p01 = d[(y1 * ew + x0) * 4 + c], p11 = d[(y1 * ew + x1) * 4 + c];
        out[i * 3 + c] = (p00 * (1 - ax) + p10 * ax) * (1 - ay) + (p01 * (1 - ax) + p11 * ax) * ay;
      }
    }
    return { rgb: out, valid };
  }

  // orig / eng : {data, width, height} (RGBA) ; polys : [[[x,y],…], …] en pixels de l'original
  function fusionProtegee(orig, eng, polys) {
    const W = orig.width, H = orig.height, N = W * H, o = orig.data;
    let box = null;
    const pts = polys.flat();
    if (pts.length) {
      let x0 = Infinity, y0 = Infinity, x1 = -Infinity, y1 = -Infinity;
      for (const [x, y] of pts) { x0 = Math.min(x0, x); y0 = Math.min(y0, y); x1 = Math.max(x1, x); y1 = Math.max(y1, y); }
      const mx = (x1 - x0) * 0.35 + W * 0.03, my = (y1 - y0) * 0.35 + H * 0.03;
      box = [Math.max(0, x0 - mx), Math.max(0, y0 - my), Math.min(W, x1 + mx), Math.min(H, y1 + my)];
    }
    const t = align(orig, eng, box);
    const { rgb: e, valid } = warp(eng, W, H, t);
    const zone = fillPolygons(polys, W, H);

    // lumière : on éclaire la vraie photo comme la retouche (ton général seulement, sans changer la teinte)
    const lo = gray(orig), la = new Float32Array(N);
    for (let i = 0; i < N; i++) la[i] = valid[i] ? 0.299 * e[i * 3] + 0.587 * e[i * 3 + 1] + 0.114 * e[i * 3 + 2] : lo[i];
    const r40 = Math.max(8, Math.round(W / 60));
    const blo = boxBlur(lo, W, H, r40), bla = boxBlur(la, W, H, r40);
    const gain = new Float32Array(N);
    for (let i = 0; i < N; i++) gain[i] = Math.min(1.25, Math.max(0.85, (bla[i] + 1) / (blo[i] + 1)));

    // traits de gravure dans les zones : plus clairs / moins colorés que l'alu autour
    const V = new Float32Array(N), S = new Float32Array(N);
    for (let i = 0; i < N; i++) {
      const r = o[i * 4], g = o[i * 4 + 1], b = o[i * 4 + 2], mx = Math.max(r, g, b), mn = Math.min(r, g, b);
      V[i] = mx; S[i] = mx ? ((mx - mn) / mx) * 255 : 0;
    }
    const bV = boxBlur(V, W, H, 10), bS = boxBlur(S, W, H, 10);
    const E = new Uint8Array(N);
    for (let i = 0; i < N; i++) E[i] = zone[i] && (V[i] - bV[i] > 12 || bS[i] - S[i] > 18) ? 1 : 0;
    const Ecore = morph(morph(E, W, H, 2, false), W, H, 2, true);
    const Ed = morph(Ecore, W, H, 6, true), Ewide = morph(E, W, H, 2, true);
    const M = new Float32Array(N), alu = new Float32Array(N);
    for (let i = 0; i < N; i++) { M[i] = Ed[i] && !Ecore[i] && zone[i] ? 1 : 0; alu[i] = zone[i] && !Ewide[i] ? 1 : 0; }

    // couleur d'alu de référence autour de chaque point
    const bAlu = boxBlur(alu, W, H, 15), ref = [0, 1, 2].map((c) => {
      const ch = new Float32Array(N);
      for (let i = 0; i < N; i++) ch[i] = o[i * 4 + c] * alu[i];
      const bc = boxBlur(ch, W, H, 15);
      for (let i = 0; i < N; i++) bc[i] = bc[i] / (bAlu[i] + 1e-3);
      return bc;
    });
    // le moteur a effacé un poil clair ET remet de la couleur d'alu → on prend, sinon on garde la photo
    const take = new Float32Array(N);
    for (let i = 0; i < N; i++) {
      if (!M[i] || !valid[i]) continue;
      const darker = clamp01((lo[i] - la[i] - 4) / 12);
      const dr = e[i * 3] - ref[0][i], dg = e[i * 3 + 1] - ref[1][i], db = e[i * 3 + 2] - ref[2][i];
      take[i] = darker * clamp01((35 - Math.sqrt(dr * dr + dg * dg + db * db)) / 12);
    }
    const mTake = boxBlur(take, W, H, 1), mBorder = boxBlur(M, W, H, 1);
    const soft = boxBlur(Float32Array.from(zone), W, H, 2);

    const out = new Uint8ClampedArray(N * 4);
    for (let i = 0; i < N; i++) {
      const m = Math.min(mTake[i], mBorder[i]), z = valid[i] ? soft[i] : 1;
      for (let c = 0; c < 3; c++) {
        const photo = o[i * 4 + c] * gain[i];
        const inside = photo * (1 - m) + (valid[i] ? e[i * 3 + c] : photo) * m;
        const outside = valid[i] ? e[i * 3 + c] : photo;
        out[i * 4 + c] = outside * (1 - z) + inside * z;
      }
      out[i * 4 + 3] = 255;
    }
    return { data: out, width: W, height: H, recalage: t };
  }

  const api = { fusionProtegee, align };
  if (typeof module !== "undefined" && module.exports) module.exports = api;
  else global.RetoucheProtection = api;
})(typeof window !== "undefined" ? window : globalThis);
