"use client";

// Contrôle d'une commande Icelea (05.12.2026, demande de Philippe)
// Après la création du bon, on rescanne tous les articles des commandes clientes
// (uniquement les articles, pas les commandes). Chaque article est traduit en pièces
// Icelea exactement comme à la création du bon (recette Katana), puis comparé au bon.
// Fin du contrôle → rapport imprimable : articles scannés, vérification ligne par ligne,
// pièces scannées qui ne sont PAS dans le bon.

import { useEffect, useRef, useState } from "react";

type Ingredient = { variantId: number; name: string; sku: string | null };
type ScannedVariant = { title: string; sku: string };

type Item = {
  localId: string;
  key: string | null;           // clé de regroupement (SKU produit) : rescanner = +1
  productName: string;
  productSku: string | null;
  variants: ScannedVariant[];
  icelea: Ingredient[];
  excludedVariantIds: number[];
  quantity: number;
  status: "loading" | "selecting_size" | "resolving" | "ok" | "error";
  error?: string;
  selectedSize?: string;
  manual?: boolean;
};

type PORow = { variantId: number; sku: string | null; name: string; quantity: number };
type PO = { id: number; orderNo: string; status: string; createdDate: string | null; rows: PORow[] };
type POListItem = { id: number; orderNo: string; status: string; rowCount: number; createdDate: string | null };
type ProductHit = { productId: number; title: string; status: string; variants: { sku: string; title: string }[] };

type Phase = "setup" | "scanning" | "report";

const SIZES = [48, 50, 52, 54, 56, 58, 60, 62, 64, 66, 68, 70, 72, 74];
const STATUTS: Record<string, string> = {
  NOT_RECEIVED: "pas encore reçu",
  PARTIALLY_RECEIVED: "reçu en partie",
  RECEIVED: "reçu",
};

function variantsForSize(variants: ScannedVariant[], size: number): ScannedVariant[] {
  const t = String(size);
  return variants.filter((v) => v.title.split(/[\s/-]+/).some((p) => p === t));
}

function dateCourte(d: string | null) {
  return d ? new Date(d).toLocaleDateString("fr-CH") : "";
}

const cleSauvegarde = (poId: number) => `icelea-controle:${poId}`;

export default function IceleaControlePage() {
  const [phase, setPhase] = useState<Phase>("setup");
  const [pos, setPos] = useState<POListItem[]>([]);
  const [posLoading, setPosLoading] = useState(true);
  const [poNoManuel, setPoNoManuel] = useState("");
  const [po, setPo] = useState<PO | null>(null);
  const [poLoading, setPoLoading] = useState(false);
  const [poError, setPoError] = useState<string | null>(null);
  const [items, setItems] = useState<Item[]>([]);
  const [buffer, setBuffer] = useState("");
  const [lastStatus, setLastStatus] = useState("Scannez les articles");
  const [finiLe, setFiniLe] = useState<Date | null>(null);

  // Ajout à la main (comme dans la commande Icelea) : par nom de produit ou par SKU de pièce
  const [manuel, setManuel] = useState<{
    mode: "product" | "sku";
    query: string;
    hits: ProductHit[] | null;
    selected: ProductHit | null;
    loading: boolean;
    error: string | null;
  } | null>(null);

  const lastAcceptedRef = useRef<{ barcode: string; ts: number } | null>(null);
  const barcodeSkuRef = useRef<Map<string, { sku: string; name: string }>>(new Map());
  const scanHandlerRef = useRef<(barcode: string) => void>(() => {});

  // ── Bons Icelea récents ────────────────────────────────────────────────────
  useEffect(() => {
    fetch("/api/icelea-controle/pos")
      .then((r) => r.json())
      .then((d: { pos?: POListItem[] }) => setPos(d.pos ?? []))
      .catch(() => setPos([]))
      .finally(() => setPosLoading(false));
  }, []);

  // ── Sauvegarde du contrôle en cours (rechargement de page, pause) ─────────
  useEffect(() => {
    if (!po || phase === "setup") return;
    const aGarder = items.filter((i) => i.status === "ok" || i.status === "error");
    try {
      localStorage.setItem(cleSauvegarde(po.id), JSON.stringify(aGarder));
    } catch {}
  }, [items, po, phase]);

  async function chargerPO(ref: { id?: number; no?: string }) {
    setPoLoading(true);
    setPoError(null);
    try {
      const q = ref.id ? `id=${ref.id}` : `no=${encodeURIComponent(ref.no ?? "")}`;
      const res = await fetch(`/api/icelea-controle/po?${q}`);
      const d = (await res.json()) as { ok?: boolean; po?: PO; error?: string };
      if (!res.ok || !d.ok || !d.po) throw new Error(d.error ?? "Bon introuvable");
      setPo(d.po);
      let repris: Item[] = [];
      try {
        repris = JSON.parse(localStorage.getItem(cleSauvegarde(d.po.id)) ?? "[]") as Item[];
      } catch {}
      setItems(repris);
      setLastStatus(repris.length ? `Contrôle repris : ${repris.length} article(s) déjà scanné(s)` : "Scannez les articles");
      setPhase("scanning");
    } catch (err) {
      setPoError(err instanceof Error ? err.message : "Erreur");
    } finally {
      setPoLoading(false);
    }
  }

  function playBeep(freq = 880) {
    try {
      const ctx = new window.AudioContext();
      const osc = ctx.createOscillator();
      const gain = ctx.createGain();
      osc.type = "sine";
      osc.frequency.value = freq;
      gain.gain.value = 0.03;
      osc.connect(gain);
      gain.connect(ctx.destination);
      osc.start();
      osc.stop(ctx.currentTime + (freq < 500 ? 0.25 : 0.08));
    } catch {}
  }

  // Après résolution : signale tout de suite une pièce absente du bon.
  function annoncer(nom: string, pieces: Ingredient[]) {
    const dansBon = new Set((po?.rows ?? []).map((r) => r.variantId));
    const absentes = pieces.filter((p) => !dansBon.has(p.variantId));
    if (absentes.length) {
      setLastStatus(`⚠ ${nom} — PAS dans le bon : ${absentes.map((a) => a.name).join(", ")}`);
      playBeep(300);
    } else {
      setLastStatus(`✓ ${nom}`);
      playBeep();
    }
  }

  // Regroupe : si le même article (même SKU) est déjà dans la liste, on ajoute la quantité.
  function poserResultat(localId: string, key: string, patch: Partial<Item>) {
    setItems((prev) => {
      const courant = prev.find((i) => i.localId === localId);
      const jumeau = prev.find((i) => i.localId !== localId && i.status === "ok" && i.key === key);
      if (courant && jumeau) {
        return prev
          .filter((i) => i.localId !== localId)
          .map((i) => (i.localId === jumeau.localId ? { ...i, quantity: i.quantity + courant.quantity } : i));
      }
      return prev.map((i) => (i.localId === localId ? { ...i, ...patch, key, status: "ok" } : i));
    });
  }

  async function resoudre(localId: string, sku: string, nomAffiche: string) {
    setItems((prev) => prev.map((i) => (i.localId === localId ? { ...i, status: "resolving", productSku: sku } : i)));
    try {
      const res = await fetch("/api/icelea-po/resolve", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ sku }),
      });
      const d = (await res.json()) as { ok?: boolean; icelea?: Ingredient[]; error?: string };
      if (!res.ok || !d.ok) throw new Error(d.error ?? "Introuvable");
      const pieces = (d.icelea ?? []).map((x) => ({ variantId: x.variantId, name: x.name, sku: x.sku ?? null }));
      poserResultat(localId, sku, { icelea: pieces, excludedVariantIds: [], productSku: sku, selectedSize: undefined });
      annoncer(nomAffiche, pieces);
    } catch (err) {
      setItems((prev) =>
        prev.map((i) => (i.localId === localId ? { ...i, status: "error", error: err instanceof Error ? err.message : "Erreur" } : i))
      );
      setLastStatus(`✗ ${err instanceof Error ? err.message : "Erreur"}`);
      playBeep(300);
    }
  }

  function choisirTaille(item: Item, size: number) {
    const m = variantsForSize(item.variants, size);
    if (m.length === 0) {
      setLastStatus(`✗ Taille ${size} introuvable pour ${item.productName}`);
      return;
    }
    if (m.length === 1) {
      void resoudre(item.localId, m[0].sku, `${item.productName} · ${m[0].title}`);
      return;
    }
    setItems((prev) => prev.map((i) => (i.localId === item.localId ? { ...i, selectedSize: String(size) } : i)));
    setLastStatus(`Taille ${size} — choisissez la couleur`);
  }

  // ── Scan d'un article ──────────────────────────────────────────────────────
  useEffect(() => {
    scanHandlerRef.current = async (barcode: string) => {
      if (phase !== "scanning") return;
      const now = Date.now();
      const last = lastAcceptedRef.current;
      if (last && last.barcode === barcode && now - last.ts < 200) return;
      lastAcceptedRef.current = { barcode, ts: now };

      // Code déjà connu (article à taille unique déjà scanné) : +1 direct, sans attendre.
      const connu = barcodeSkuRef.current.get(barcode);
      const it = connu ? items.find((i) => i.status === "ok" && i.key === connu.sku) : undefined;
      if (connu && it) {
        setItems((prev) => prev.map((i) => (i.localId === it.localId ? { ...i, quantity: i.quantity + 1 } : i)));
        annoncer(`${connu.name} (+1 → ${it.quantity + 1})`, it.icelea.filter((x) => !it.excludedVariantIds.includes(x.variantId)));
        return;
      }

      const localId = crypto.randomUUID();
      setLastStatus(`Recherche ${barcode}…`);
      setItems((prev) => [
        { localId, key: null, productName: barcode, productSku: null, variants: [], icelea: [], excludedVariantIds: [], quantity: 1, status: "loading" },
        ...prev,
      ]);
      try {
        const res = await fetch("/api/icelea-po/lookup", {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({ barcode }),
        });
        const d = (await res.json()) as {
          ok?: boolean;
          type?: "product" | "variant";
          productName?: string;
          variants?: ScannedVariant[];
          variantTitle?: string;
          sku?: string;
          error?: string;
        };
        if (!res.ok || !d.ok) throw new Error(d.error ?? "Introuvable");
        if (d.type === "product") {
          setItems((prev) =>
            prev.map((i) =>
              i.localId === localId ? { ...i, status: "selecting_size", productName: d.productName ?? barcode, variants: d.variants ?? [] } : i
            )
          );
          setLastStatus(`${d.productName} — choisissez la taille`);
        } else if (d.type === "variant" && d.sku) {
          const nom = `${d.productName ?? barcode}${d.variantTitle ? ` · ${d.variantTitle}` : ""}`;
          barcodeSkuRef.current.set(barcode, { sku: d.sku, name: nom });
          setItems((prev) => prev.map((i) => (i.localId === localId ? { ...i, productName: nom, productSku: d.sku ?? null } : i)));
          await resoudre(localId, d.sku, nom);
        }
      } catch (err) {
        setItems((prev) =>
          prev.map((i) => (i.localId === localId ? { ...i, status: "error", error: err instanceof Error ? err.message : "Erreur" } : i))
        );
        setLastStatus(`✗ ${err instanceof Error ? err.message : "Erreur"}`);
        playBeep(300);
      }
    };
  });

  // Douchette : les touches arrivent hors des champs de saisie.
  useEffect(() => {
    if (phase !== "scanning") return;
    const buf = { value: "" };
    const onKey = (e: KeyboardEvent) => {
      const tag = (document.activeElement as HTMLElement | null)?.tagName ?? "";
      if (tag === "INPUT" || tag === "TEXTAREA" || tag === "SELECT") return;
      if (e.key === "Enter") {
        if (buf.value) {
          e.preventDefault();
          const v = buf.value;
          buf.value = "";
          setBuffer("");
          void scanHandlerRef.current(v);
        }
      } else if (e.key === "Backspace") {
        buf.value = buf.value.slice(0, -1);
        setBuffer(buf.value);
      } else if (e.key.length === 1 && !e.ctrlKey && !e.metaKey && !e.altKey) {
        buf.value += e.key;
        setBuffer(buf.value);
      }
    };
    document.addEventListener("keydown", onKey);
    return () => document.removeEventListener("keydown", onKey);
  }, [phase]);

  // ── Ajout à la main ───────────────────────────────────────────────────────
  async function chercherProduits() {
    if (!manuel?.query.trim()) return;
    setManuel((m) => (m ? { ...m, loading: true, hits: null, selected: null, error: null } : m));
    try {
      const res = await fetch(`/api/icelea-po/search-product?q=${encodeURIComponent(manuel.query.trim())}`);
      const d = (await res.json()) as { ok?: boolean; products?: ProductHit[]; error?: string };
      const hits = d.products ?? [];
      setManuel((m) => (m ? { ...m, loading: false, hits, error: !res.ok || !d.ok ? d.error ?? "Introuvable" : hits.length ? null : "Aucun produit trouvé" } : m));
    } catch {
      setManuel((m) => (m ? { ...m, loading: false, error: "Erreur réseau" } : m));
    }
  }

  function ajouterVariante(p: ProductHit, v: { sku: string; title: string }) {
    const localId = crypto.randomUUID();
    const nom = p.variants.length > 1 ? `${p.title} · ${v.title}` : p.title;
    setItems((prev) => [
      { localId, key: null, productName: nom, productSku: v.sku, variants: [], icelea: [], excludedVariantIds: [], quantity: 1, status: "resolving", manual: true },
      ...prev,
    ]);
    setManuel(null);
    void resoudre(localId, v.sku, nom);
  }

  async function ajouterPieceParSku() {
    const sku = manuel?.query.trim();
    if (!sku) return;
    setManuel((m) => (m ? { ...m, loading: true, error: null } : m));
    try {
      const res = await fetch(`/api/icelea-po/search-ingredient?sku=${encodeURIComponent(sku)}`);
      const d = (await res.json()) as { ok?: boolean; result?: Ingredient; error?: string };
      if (!res.ok || !d.ok || !d.result) throw new Error(d.error ?? "Introuvable");
      const piece = { variantId: d.result.variantId, name: d.result.name, sku: d.result.sku ?? null };
      const localId = crypto.randomUUID();
      setItems((prev) => [
        { localId, key: null, productName: piece.name, productSku: piece.sku, variants: [], icelea: [], excludedVariantIds: [], quantity: 1, status: "resolving", manual: true },
        ...prev,
      ]);
      poserResultat(localId, `piece:${piece.variantId}`, { icelea: [piece], excludedVariantIds: [] });
      annoncer(piece.name, [piece]);
      setManuel(null);
    } catch (err) {
      setManuel((m) => (m ? { ...m, loading: false, error: err instanceof Error ? err.message : "Erreur" } : m));
    }
  }

  function changerQuantite(localId: string, q: number) {
    if (q < 1) return;
    setItems((prev) => prev.map((i) => (i.localId === localId ? { ...i, quantity: q } : i)));
  }
  function retirer(localId: string) {
    setItems((prev) => prev.filter((i) => i.localId !== localId));
  }
  function basculerPiece(localId: string, variantId: number) {
    setItems((prev) =>
      prev.map((i) =>
        i.localId !== localId
          ? i
          : {
              ...i,
              excludedVariantIds: i.excludedVariantIds.includes(variantId)
                ? i.excludedVariantIds.filter((x) => x !== variantId)
                : [...i.excludedVariantIds, variantId],
            }
      )
    );
  }

  function recommencer() {
    if (!po) return;
    if (!confirm("Effacer tout ce qui a été scanné pour ce bon et recommencer le contrôle ?")) return;
    try {
      localStorage.removeItem(cleSauvegarde(po.id));
    } catch {}
    setItems([]);
    barcodeSkuRef.current.clear();
    setLastStatus("Scannez les articles");
  }

  function changerDeBon() {
    setPhase("setup");
    setPo(null);
    setItems([]);
    setManuel(null);
    barcodeSkuRef.current.clear();
  }

  // ── Comparaison ───────────────────────────────────────────────────────────
  const controle = new Map<number, { name: string; sku: string | null; quantity: number }>();
  for (const it of items) {
    if (it.status !== "ok") continue;
    for (const p of it.icelea) {
      if (it.excludedVariantIds.includes(p.variantId)) continue;
      const c = controle.get(p.variantId);
      if (c) c.quantity += it.quantity;
      else controle.set(p.variantId, { name: p.name, sku: p.sku, quantity: it.quantity });
    }
  }
  const lignes = (po?.rows ?? []).map((r) => {
    const scanne = controle.get(r.variantId)?.quantity ?? 0;
    return { ...r, scanne, ecart: scanne - r.quantity };
  });
  const dansBon = new Set((po?.rows ?? []).map((r) => r.variantId));
  const horsBon = [...controle.entries()]
    .filter(([id]) => !dansBon.has(id))
    .map(([variantId, c]) => ({ variantId, ...c }))
    .sort((a, b) => a.name.localeCompare(b.name, "fr"));
  const totalCommande = lignes.reduce((s, l) => s + l.quantity, 0);
  const totalVerifie = lignes.reduce((s, l) => s + Math.min(l.scanne, l.quantity), 0);
  const nbOk = lignes.filter((l) => l.ecart === 0).length;
  const nbManque = lignes.filter((l) => l.ecart < 0).length;
  const nbTrop = lignes.filter((l) => l.ecart > 0).length;
  const articlesOk = items.filter((i) => i.status === "ok");
  const articlesErreur = items.filter((i) => i.status === "error");
  const totalArticles = articlesOk.reduce((s, i) => s + i.quantity, 0);
  const enAttente = items.some((i) => i.status === "loading" || i.status === "resolving" || i.status === "selecting_size");

  // ── RAPPORT ───────────────────────────────────────────────────────────────
  if (phase === "report" && po) {
    const ordre = (e: number) => (e < 0 ? 0 : e > 0 ? 1 : 2);
    const lignesTriees = [...lignes].sort((a, b) => ordre(a.ecart) - ordre(b.ecart) || a.name.localeCompare(b.name, "fr"));
    const toutBon = nbManque === 0 && nbTrop === 0 && horsBon.length === 0 && articlesErreur.length === 0;
    return (
      <div style={{ ...s.container, maxWidth: 900 }}>
        <style>{`
          @media print {
            .no-print { display: none !important; }
            body { margin: 0; }
            table { font-size: 10.5px; }
            h2, h3 { break-after: avoid; }
            tr { break-inside: avoid; }
            @page { size: A4; margin: 12mm; }
          }
        `}</style>
        <div className="no-print" style={{ display: "flex", gap: 8, marginBottom: 16 }}>
          <button style={s.btn} onClick={() => window.print()}>🖨️ Imprimer le rapport</button>
          <button style={{ ...s.btn, background: "#666" }} onClick={() => setPhase("scanning")}>← Reprendre le scan</button>
          <button style={{ ...s.btn, background: "#999" }} onClick={changerDeBon}>Autre bon</button>
        </div>

        <h2 style={{ margin: "0 0 4px" }}>Contrôle de la commande Icelea {po.orderNo}</h2>
        <div style={{ color: "#555", fontSize: 13, marginBottom: 12 }}>
          Bon créé le {dateCourte(po.createdDate)} · {STATUTS[po.status] ?? po.status} · contrôle terminé le{" "}
          {(finiLe ?? new Date()).toLocaleString("fr-CH", { dateStyle: "short", timeStyle: "short" })}
        </div>

        <div style={{ ...s.resume, background: toutBon ? "#e8f5e9" : "#fff8e1", borderColor: toutBon ? "#a5d6a7" : "#ffe082" }}>
          <strong>{toutBon ? "✓ Tout correspond au bon." : "⚠ Des écarts sont à regarder."}</strong>
          <div style={{ marginTop: 6 }}>
            Pièces commandées : <strong>{totalCommande}</strong> · retrouvées au contrôle : <strong>{totalVerifie}</strong> (
            {totalCommande ? Math.round((totalVerifie / totalCommande) * 100) : 0} %)
          </div>
          <div>
            Lignes du bon : {lignes.length} · justes : {nbOk} · manquantes : {nbManque} · en trop : {nbTrop} · pièces hors du bon : {horsBon.length}
          </div>
          <div>Articles scannés : {totalArticles}{articlesErreur.length ? ` · ${articlesErreur.length} article(s) sans pièce Icelea trouvée` : ""}</div>
        </div>

        <h3 style={s.h3}>1. Vérification du bon, ligne par ligne</h3>
        <table style={s.table}>
          <thead>
            <tr>
              <th style={s.th}>Pièce Icelea</th>
              <th style={s.th}>Référence</th>
              <th style={{ ...s.th, textAlign: "right" }}>Commandé</th>
              <th style={{ ...s.th, textAlign: "right" }}>Contrôlé</th>
              <th style={{ ...s.th, textAlign: "right" }}>Écart</th>
              <th style={s.th}></th>
            </tr>
          </thead>
          <tbody>
            {lignesTriees.map((l) => (
              <tr key={l.variantId} style={{ background: l.ecart < 0 ? "#fdecea" : l.ecart > 0 ? "#fff8e1" : undefined }}>
                <td style={s.td}>{l.name}</td>
                <td style={{ ...s.td, color: "#666", fontSize: 11 }}>{l.sku ?? ""}</td>
                <td style={{ ...s.td, textAlign: "right" }}>{l.quantity}</td>
                <td style={{ ...s.td, textAlign: "right" }}>{l.scanne}</td>
                <td style={{ ...s.td, textAlign: "right", fontWeight: l.ecart ? 700 : 400 }}>{l.ecart > 0 ? `+${l.ecart}` : l.ecart}</td>
                <td style={s.td}>{l.ecart === 0 ? "✓" : l.ecart < 0 ? "manque" : "en trop"}</td>
              </tr>
            ))}
          </tbody>
        </table>

        <h3 style={s.h3}>2. Scanné au contrôle mais PAS dans le bon ({horsBon.length})</h3>
        {horsBon.length === 0 ? (
          <p style={{ fontSize: 13, color: "#2e7d32" }}>Aucune pièce hors du bon.</p>
        ) : (
          <table style={s.table}>
            <thead>
              <tr>
                <th style={s.th}>Pièce Icelea</th>
                <th style={s.th}>Référence</th>
                <th style={{ ...s.th, textAlign: "right" }}>Quantité scannée</th>
              </tr>
            </thead>
            <tbody>
              {horsBon.map((h) => (
                <tr key={h.variantId} style={{ background: "#fdecea" }}>
                  <td style={s.td}>{h.name}</td>
                  <td style={{ ...s.td, color: "#666", fontSize: 11 }}>{h.sku ?? ""}</td>
                  <td style={{ ...s.td, textAlign: "right", fontWeight: 700 }}>{h.quantity}</td>
                </tr>
              ))}
            </tbody>
          </table>
        )}

        <h3 style={s.h3}>3. Articles scannés au contrôle ({totalArticles})</h3>
        <table style={s.table}>
          <thead>
            <tr>
              <th style={s.th}>Article</th>
              <th style={s.th}>Pièces Icelea comptées</th>
              <th style={{ ...s.th, textAlign: "right" }}>Quantité</th>
            </tr>
          </thead>
          <tbody>
            {[...articlesOk]
              .sort((a, b) => a.productName.localeCompare(b.productName, "fr"))
              .map((i) => (
                <tr key={i.localId}>
                  <td style={s.td}>
                    {i.productName}
                    {i.manual ? <span style={{ color: "#888", fontSize: 11 }}> (ajouté à la main)</span> : null}
                  </td>
                  <td style={{ ...s.td, fontSize: 11, color: "#555" }}>
                    {i.icelea
                      .filter((p) => !i.excludedVariantIds.includes(p.variantId))
                      .map((p) => p.name)
                      .join(", ") || "—"}
                  </td>
                  <td style={{ ...s.td, textAlign: "right" }}>{i.quantity}</td>
                </tr>
              ))}
            {articlesErreur.map((i) => (
              <tr key={i.localId} style={{ background: "#fdecea" }}>
                <td style={s.td}>{i.productName}</td>
                <td style={{ ...s.td, fontSize: 11 }}>✗ {i.error}</td>
                <td style={{ ...s.td, textAlign: "right" }}>{i.quantity}</td>
              </tr>
            ))}
          </tbody>
        </table>
      </div>
    );
  }

  // ── SCAN ──────────────────────────────────────────────────────────────────
  if (phase === "scanning" && po) {
    return (
      <div style={s.container}>
        <div style={s.header}>
          <div style={{ minWidth: 0 }}>
            <div style={s.title}>🔎 Contrôle {po.orderNo}</div>
            <div style={{ color: "#555", fontSize: 13 }}>
              {totalVerifie} / {totalCommande} pièces retrouvées · {nbOk}/{lignes.length} lignes justes
              {horsBon.length ? ` · ${horsBon.length} hors du bon` : ""}
            </div>
          </div>
          <button
            style={{ ...s.btn, flexShrink: 0, background: enAttente ? "#ccc" : "#111", cursor: enAttente ? "not-allowed" : "pointer" }}
            disabled={enAttente}
            onClick={() => {
              setFiniLe(new Date());
              setPhase("report");
            }}
          >
            Terminer → rapport
          </button>
        </div>

        <div style={{ ...s.modeBanner, background: "#e3f2fd", borderColor: "#90caf9", color: "#0d47a1" }}>
          📋 Scannez les articles uniquement (pas les commandes). Le même article scanné plusieurs fois s&apos;additionne.
        </div>

        <div style={s.statusBar}>{buffer ? `> ${buffer}` : lastStatus}</div>

        {/* Ajout à la main */}
        {!manuel ? (
          <button style={s.manuelBtn} onClick={() => setManuel({ mode: "product", query: "", hits: null, selected: null, loading: false, error: null })}>
            + Ajouter un article à la main
          </button>
        ) : (
          <div style={s.panel}>
            <div style={{ display: "flex", gap: 6, alignItems: "center", marginBottom: 8 }}>
              {(["product", "sku"] as const).map((m) => (
                <button
                  key={m}
                  onClick={() => setManuel((x) => (x ? { ...x, mode: m, hits: null, selected: null, error: null } : x))}
                  style={{ ...s.onglet, background: manuel.mode === m ? "#111" : "#eee", color: manuel.mode === m ? "#fff" : "#666" }}
                >
                  {m === "product" ? "Par nom de produit" : "Par SKU de pièce Icelea"}
                </button>
              ))}
              <div style={{ flex: 1 }} />
              <button onClick={() => setManuel(null)} style={{ background: "none", border: "none", color: "#aaa", cursor: "pointer", fontSize: 16 }}>✕</button>
            </div>
            {!manuel.selected && (
              <div style={{ display: "flex", gap: 6, marginBottom: 6 }}>
                <input
                  autoFocus
                  type="text"
                  placeholder={manuel.mode === "product" ? "Nom du produit (ex : Aura titane)" : "SKU de la pièce (ex : MTRL-MD-RI-119-…)"}
                  value={manuel.query}
                  onChange={(e) => setManuel((x) => (x ? { ...x, query: e.target.value, error: null } : x))}
                  onKeyDown={(e) => {
                    if (e.key === "Enter") {
                      e.preventDefault();
                      void (manuel.mode === "product" ? chercherProduits() : ajouterPieceParSku());
                    }
                    if (e.key === "Escape") setManuel(null);
                  }}
                  style={s.input}
                />
                <button
                  onClick={() => void (manuel.mode === "product" ? chercherProduits() : ajouterPieceParSku())}
                  disabled={manuel.loading || !manuel.query.trim()}
                  style={{ ...s.btnPetit, opacity: manuel.loading || !manuel.query.trim() ? 0.4 : 1 }}
                >
                  {manuel.loading ? "…" : manuel.mode === "product" ? "Chercher" : "Ajouter"}
                </button>
              </div>
            )}
            {manuel.mode === "product" && !manuel.selected && manuel.hits && manuel.hits.length > 0 && (
              <div style={{ display: "flex", flexDirection: "column", gap: 4 }}>
                {manuel.hits.map((p) => (
                  <button
                    key={p.productId}
                    disabled={p.variants.length === 0}
                    onClick={() => (p.variants.length === 1 ? ajouterVariante(p, p.variants[0]) : setManuel((x) => (x ? { ...x, selected: p } : x)))}
                    style={{ ...s.hit, opacity: p.variants.length ? 1 : 0.5 }}
                  >
                    <span style={{ fontWeight: 600, flex: 1 }}>{p.title}</span>
                    <span style={{ color: "#888", fontSize: 11 }}>{p.variants.length ? `${p.variants.length} taille(s)` : "aucun SKU"}</span>
                  </button>
                ))}
              </div>
            )}
            {manuel.selected && (
              <div>
                <div style={{ display: "flex", alignItems: "center", gap: 8, marginBottom: 6 }}>
                  <span style={{ fontWeight: 600, fontSize: 13, flex: 1 }}>{manuel.selected.title}</span>
                  <button onClick={() => setManuel((x) => (x ? { ...x, selected: null } : x))} style={s.lien}>changer</button>
                </div>
                <div style={{ display: "flex", flexWrap: "wrap", gap: 6 }}>
                  {manuel.selected.variants.map((v) => (
                    <button key={v.sku} title={v.sku} onClick={() => ajouterVariante(manuel.selected!, v)} style={s.sizeBtn}>
                      {v.title}
                    </button>
                  ))}
                </div>
              </div>
            )}
            {manuel.error && <div style={{ color: "#c62828", fontSize: 12, marginTop: 6 }}>{manuel.error}</div>}
          </div>
        )}

        {items.length === 0 && <div style={s.empty}>Scannez le premier article</div>}

        <div>
          {items.map((item) => (
            <div key={item.localId} style={s.itemRow}>
              <div style={{ flex: 1, minWidth: 0 }}>
                {item.status === "loading" && <div style={{ color: "#888", fontSize: 14 }}>Recherche…</div>}
                {item.status === "resolving" && <div style={{ color: "#888", fontSize: 14 }}>{item.productName} — lecture de la recette…</div>}
                {item.status === "error" && (
                  <div style={{ color: "#c62828", fontSize: 13 }}>
                    <strong>{item.productName}</strong>
                    <br />
                    <span style={{ fontStyle: "italic" }}>{item.error}</span>
                  </div>
                )}
                {item.status === "selecting_size" && (
                  <>
                    <div style={{ fontWeight: 600, fontSize: 14, marginBottom: 8 }}>{item.productName}</div>
                    {!item.selectedSize ? (
                      <div style={{ display: "flex", flexWrap: "wrap", gap: 6 }}>
                        {SIZES.filter((t) => variantsForSize(item.variants, t).length > 0).map((t) => (
                          <button key={t} style={s.sizeBtn} onClick={() => choisirTaille(item, t)}>{t}</button>
                        ))}
                      </div>
                    ) : (
                      <>
                        <div style={{ fontSize: 11, color: "#888", marginBottom: 6 }}>
                          Taille {item.selectedSize} — couleur{" "}
                          <button style={s.lien} onClick={() => setItems((p) => p.map((i) => (i.localId === item.localId ? { ...i, selectedSize: undefined } : i)))}>
                            ← retour
                          </button>
                        </div>
                        <div style={{ display: "flex", flexWrap: "wrap", gap: 6 }}>
                          {variantsForSize(item.variants, Number(item.selectedSize)).map((v) => (
                            <button key={v.sku} style={s.sizeBtn} onClick={() => void resoudre(item.localId, v.sku, `${item.productName} · ${v.title}`)}>
                              {v.title}
                            </button>
                          ))}
                        </div>
                      </>
                    )}
                  </>
                )}
                {item.status === "ok" && (
                  <>
                    <div style={{ fontSize: 12, color: "#888", marginBottom: 6 }}>
                      {item.productName}
                      {item.manual ? " · ajouté à la main" : ""}
                    </div>
                    <div style={{ display: "flex", flexWrap: "wrap", gap: 6 }}>
                      {item.icelea.map((p) => {
                        const exclu = item.excludedVariantIds.includes(p.variantId);
                        const absent = !dansBon.has(p.variantId);
                        return (
                          <button
                            key={p.variantId}
                            onClick={() => basculerPiece(item.localId, p.variantId)}
                            title={exclu ? "Pièce non comptée (cliquer pour la compter)" : "Cliquer pour ne pas compter cette pièce"}
                            style={{
                              ...s.piece,
                              border: `1px solid ${exclu ? "#ddd" : absent ? "#c62828" : "#111"}`,
                              background: exclu ? "#f5f5f5" : absent ? "#c62828" : "#111",
                              color: exclu ? "#bbb" : "#fff",
                              textDecoration: exclu ? "line-through" : "none",
                            }}
                          >
                            {p.name}
                            {absent && !exclu ? " · pas dans le bon" : ""}
                          </button>
                        );
                      })}
                    </div>
                  </>
                )}
              </div>
              {(item.status === "ok" || item.status === "error") && (
                <div style={s.qtyControl}>
                  <button style={s.qtyBtn} onClick={() => changerQuantite(item.localId, item.quantity - 1)}>−</button>
                  <span style={{ minWidth: 22, textAlign: "center", fontWeight: 700 }}>{item.quantity}</span>
                  <button style={s.qtyBtn} onClick={() => changerQuantite(item.localId, item.quantity + 1)}>+</button>
                </div>
              )}
              <button style={s.removeBtn} onClick={() => retirer(item.localId)} title="Retirer">✕</button>
            </div>
          ))}
        </div>

        <div style={{ display: "flex", gap: 12, marginTop: 24, fontSize: 12 }}>
          <button style={s.lien} onClick={changerDeBon}>← Choisir un autre bon</button>
          <button style={{ ...s.lien, color: "#c62828" }} onClick={recommencer}>Recommencer ce contrôle à zéro</button>
        </div>
      </div>
    );
  }

  // ── CHOIX DU BON ──────────────────────────────────────────────────────────
  return (
    <div style={s.container}>
      <div style={s.title}>🔎 Contrôle d&apos;une commande Icelea</div>
      <p style={{ color: "#555", fontSize: 14, marginTop: 4 }}>
        On rescanne tous les articles des commandes clientes pour vérifier que rien n&apos;a été oublié dans le bon Icelea.
        Le contrôle est gardé sur cet ordinateur : on peut s&apos;arrêter et reprendre.
      </p>

      <label style={s.label}>Bon Icelea à contrôler</label>
      {posLoading ? (
        <div style={{ color: "#888", fontSize: 14 }}>Chargement des bons…</div>
      ) : (
        <div style={{ display: "flex", flexDirection: "column", gap: 6, marginBottom: 16 }}>
          {pos.slice(0, 15).map((p) => (
            <button key={p.id} style={s.hit} disabled={poLoading} onClick={() => void chargerPO({ id: p.id })}>
              <span style={{ fontWeight: 600, flex: 1 }}>{p.orderNo}</span>
              <span style={{ color: "#888", fontSize: 12 }}>
                {dateCourte(p.createdDate)} · {p.rowCount} lignes · {STATUTS[p.status] ?? p.status}
              </span>
            </button>
          ))}
        </div>
      )}

      <label style={s.label}>…ou taper le n° du bon</label>
      <div style={{ display: "flex", gap: 6 }}>
        <input
          type="text"
          placeholder="ex : ICE-20261128-CNE4"
          value={poNoManuel}
          onChange={(e) => setPoNoManuel(e.target.value)}
          onKeyDown={(e) => {
            if (e.key === "Enter" && poNoManuel.trim()) void chargerPO({ no: poNoManuel.trim() });
          }}
          style={s.input}
        />
        <button style={s.btnPetit} disabled={!poNoManuel.trim() || poLoading} onClick={() => void chargerPO({ no: poNoManuel.trim() })}>
          →
        </button>
      </div>
      {poLoading && <div style={{ color: "#888", fontSize: 14, marginTop: 10 }}>Lecture du bon dans Katana…</div>}
      {poError && <div style={{ ...s.errorBox, marginTop: 10 }}>{poError}</div>}
    </div>
  );
}

const s = {
  container: { fontFamily: "sans-serif", maxWidth: 560, margin: "0 auto", padding: "24px 16px", color: "#111" } as React.CSSProperties,
  header: { display: "flex", justifyContent: "space-between", alignItems: "flex-start", marginBottom: 12, gap: 12 } as React.CSSProperties,
  title: { fontSize: 20, fontWeight: 700, marginBottom: 4 } as React.CSSProperties,
  modeBanner: { border: "1px solid", borderRadius: 6, padding: "8px 12px", fontSize: 13, fontWeight: 500, marginBottom: 10 } as React.CSSProperties,
  statusBar: { background: "#f5f5f5", borderRadius: 6, padding: "10px 14px", fontSize: 14, color: "#333", marginBottom: 12, minHeight: 40 } as React.CSSProperties,
  errorBox: { background: "#fef2f2", border: "1px solid #fca5a5", borderRadius: 6, padding: "10px 14px", fontSize: 13, color: "#c62828" } as React.CSSProperties,
  empty: { textAlign: "center" as const, color: "#aaa", fontSize: 15, padding: "40px 0" },
  itemRow: { display: "flex", alignItems: "center", gap: 10, padding: "12px 0", borderBottom: "1px solid #f0f0f0" } as React.CSSProperties,
  sizeBtn: { padding: "6px 14px", border: "1px solid #ddd", borderRadius: 6, background: "#fff", cursor: "pointer", fontSize: 15, fontWeight: 600 } as React.CSSProperties,
  qtyControl: { display: "flex", alignItems: "center", gap: 6, fontSize: 15, flexShrink: 0 } as React.CSSProperties,
  qtyBtn: { width: 28, height: 28, border: "1px solid #ddd", borderRadius: 4, background: "#fff", cursor: "pointer", fontSize: 16 } as React.CSSProperties,
  removeBtn: { background: "none", border: "none", color: "#aaa", cursor: "pointer", fontSize: 14, padding: "4px 6px", flexShrink: 0 } as React.CSSProperties,
  btn: { padding: "10px 20px", background: "#111", color: "#fff", border: "none", borderRadius: 6, fontSize: 15, cursor: "pointer" } as React.CSSProperties,
  btnPetit: { padding: "8px 16px", background: "#111", color: "#fff", border: "none", borderRadius: 6, fontSize: 14, cursor: "pointer" } as React.CSSProperties,
  label: { display: "block", fontSize: 13, color: "#555", margin: "12px 0 6px" } as React.CSSProperties,
  input: { flex: 1, padding: "8px 12px", border: "1px solid #ddd", borderRadius: 6, fontSize: 14, outline: "none" } as React.CSSProperties,
  hit: { display: "flex", alignItems: "center", gap: 8, width: "100%", textAlign: "left" as const, padding: "10px 12px", background: "#fff", border: "1px solid #ddd", borderRadius: 6, cursor: "pointer", fontSize: 14 } as React.CSSProperties,
  manuelBtn: { padding: "6px 12px", border: "1px dashed #bbb", borderRadius: 20, background: "none", color: "#666", fontSize: 13, cursor: "pointer", marginBottom: 8 } as React.CSSProperties,
  panel: { background: "#f9f9f9", border: "1px solid #e0e0e0", borderRadius: 8, padding: "10px 12px", marginBottom: 8 } as React.CSSProperties,
  onglet: { padding: "4px 10px", border: "none", borderRadius: 20, fontSize: 12, cursor: "pointer" } as React.CSSProperties,
  lien: { background: "none", border: "none", color: "#666", fontSize: 12, cursor: "pointer", textDecoration: "underline", padding: 0 } as React.CSSProperties,
  piece: { padding: "5px 12px", borderRadius: 20, fontSize: 13, fontWeight: 600, cursor: "pointer" } as React.CSSProperties,
  resume: { border: "1px solid", borderRadius: 8, padding: "12px 14px", fontSize: 13, marginBottom: 8 } as React.CSSProperties,
  h3: { fontSize: 15, margin: "20px 0 8px" } as React.CSSProperties,
  table: { width: "100%", borderCollapse: "collapse" as const, fontSize: 12.5 },
  th: { textAlign: "left" as const, borderBottom: "2px solid #111", padding: "6px 6px", fontWeight: 700 } as React.CSSProperties,
  td: { borderBottom: "1px solid #e5e5e5", padding: "5px 6px", verticalAlign: "top" as const } as React.CSSProperties,
};
