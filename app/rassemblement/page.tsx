"use client";

import { useEffect, useRef, useState } from "react";
import type { OrderFulfillmentData, FulfillmentLineItemData } from "@/lib/types";
import type { PiecePack } from "@/lib/katana";

type Phase = "order" | "items" | "coffret-count" | "disambiguate" | "submitting" | "error";

type ProdState =
  | { type: "done" }
  | { type: "coffret"; current: number; total: number };

type HistoryEntry = {
  orderName: string;
  orderId: number;
  scannedAt: string;
};

const HISTORY_KEY = "rassemblement_history";

function loadHistory(): HistoryEntry[] {
  try {
    return JSON.parse(localStorage.getItem(HISTORY_KEY) ?? "[]") as HistoryEntry[];
  } catch { return []; }
}

function saveHistory(entries: HistoryEntry[]) {
  localStorage.setItem(HISTORY_KEY, JSON.stringify(entries.slice(0, 3)));
}

function skuKey(sku: string): string {
  return sku.replace(/[^a-zA-Z0-9-_]/g, "");
}

function isCoffret(title: string) {
  const t = title.toLowerCase();
  return t.includes("pack") || t.startsWith("coffret");
}

// Lignes qui peuvent être un pack / coffret / bague complète : on lit leur
// recette Katana pour les décortiquer (seulement si elle compte ≥ 2 pièces).
function peutEtrePack(li: FulfillmentLineItemData): boolean {
  return /pack|coffret|bague compl|bague mood/i.test(li.title)
    || /^(CO|COF|COFFRET|PACK|PAKC|BOX|STARTERPACK|2MINI)-/i.test(li.sku);
}

// Pack sans recette dont la cliente a choisi les pièces (ex. « Couleur 1 : noir,
// Couleur 2 : turquoise… ») : une pièce par choix. null si aucun choix sur la ligne.
function piecesChoisies(li: FulfillmentLineItemData): PiecePack[] | null {
  const choix = (li.proprietes ?? []).filter(p => /couleur|color|colour|farbe|choix|pi[eè]ce/i.test(p.name));
  if (choix.length < 2) return null;
  const parValeur = new Map<string, PiecePack>();
  for (const c of choix) {
    const v = c.value.trim().toLowerCase();
    const e = parValeur.get(v);
    if (e) { e.quantite++; continue; }
    let h = 0; for (const ch of v) h = (h * 31 + ch.charCodeAt(0)) % 99999989;
    parValeur.set(v, { id: 900000000 + h, nom: c.value.trim(), details: "choix de la cliente", quantite: 1 });
  }
  return [...parValeur.values()];
}

// Pièces cochées avant le 05.12 (identifiant = pièce sans le rang de note) : relues aussi
function lirePartie(parties: Map<string, number>, lineItemId: number, id: number): number | undefined {
  return parties.get(`${lineItemId}:${id}`) ?? (id % 10 === 0 && id < 900000000 ? parties.get(`${lineItemId}:${id / 10}`) : undefined);
}

// Pièces amenées par pack : clé « lineItemId:pieceId » → nombre (tags prod-ok-part-PIECE-N-LINE)
function parsePartStates(tags: string[]): Map<string, number> {
  const m = new Map<string, number>();
  for (const t of tags) {
    const r = t.match(/^prod-ok-part-(\d+)-(\d+)-(\d+)$/);
    if (r) m.set(`${r[3]}:${r[1]}`, Number(r[2]));
  }
  return m;
}

// Nombre d'éléments par coffret, relu dans les étiquettes coffret-count-LINEID-N
function countsFromTags(tags: string[], lineItems: FulfillmentLineItemData[]): Record<string, number> {
  const counts: Record<string, number> = {};
  for (const li of lineItems) {
    if (!isCoffret(li.title)) continue;
    const prefix = `coffret-count-${li.lineItemId}-`;
    const countTag = tags.find(t => t.startsWith(prefix));
    const n = countTag ? Number(countTag.slice(prefix.length)) : 0;
    if (n > 0) counts[String(li.lineItemId)] = n;
  }
  return counts;
}

const NOMS_ATELIERS: Record<string, string> = {
  "picking": "Picking",
  "picking-base": "Picking bases",
  "perso": "Gravure perso",
  "reassort": "Réassort",
};
function nomAtelier(a: string): string {
  return NOMS_ATELIERS[a] ?? a.charAt(0).toUpperCase() + a.slice(1).replace(/-/g, " ");
}

// Map keyed by String(lineItemId) — unique per line, immune aux collisions SKU
function parseProdStates(tags: string[], lineItems: FulfillmentLineItemData[]): Map<string, ProdState> {
  const states = new Map<string, ProdState>();

  // lineItemId set for new-format tag detection
  const lineItemIdSet = new Set(lineItems.map(li => String(li.lineItemId)));
  // skuPart → lineItemIds pour rétrocompat avec anciens tags SKU-based
  const skuToIds = new Map<string, number[]>();
  for (const li of lineItems) {
    const k = skuKey(li.sku);
    if (!skuToIds.has(k)) skuToIds.set(k, []);
    skuToIds.get(k)!.push(li.lineItemId);
  }

  for (const tag of tags) {
    // Coffret: prod-ok-N-sur-TOTAL-PART
    const coffret = tag.match(/^prod-ok-(\d+)-sur-(\d+)-(.+)$/);
    if (coffret) {
      const n = Number(coffret[1]), total = Number(coffret[2]), part = coffret[3];
      const ids = lineItemIdSet.has(part) ? [Number(part)] : (skuToIds.get(part) ?? []);
      for (const id of ids) {
        const key = String(id);
        const existing = states.get(key);
        if (!existing || (existing.type === "coffret" && n > existing.current))
          states.set(key, { type: "coffret", current: n, total });
      }
      continue;
    }
    // Regular: prod-ok-ddmmyy-PART
    const regular = tag.match(/^prod-ok-(\d{6})-(.+)$/);
    if (regular) {
      const part = regular[2];
      if (lineItemIdSet.has(part)) {
        // Nouveau format : PART = lineItemId
        states.set(part, { type: "done" });
      } else {
        // Rétrocompat : PART = skuPart
        for (const id of skuToIds.get(part) ?? []) states.set(String(id), { type: "done" });
      }
    }
  }

  return states;
}

export default function RassemblementPage() {
  const [phase, setPhase] = useState<Phase>("order");
  const [scanInput, setScanInput] = useState("");
  const [order, setOrder] = useState<OrderFulfillmentData | null>(null);
  const [coffretCounts, setCoffretCounts] = useState<Record<string, number>>({});
  const [prodStates, setProdStates] = useState<Map<string, ProdState>>(new Map());
  const [pendingMatches, setPendingMatches] = useState<FulfillmentLineItemData[]>([]);
  const [message, setMessage] = useState("");
  const [history, setHistory] = useState<HistoryEntry[]>([]);
  // Packs décortiqués : lineItemId → pièces (recette Katana) ; parties = pièces amenées
  const [contenus, setContenus] = useState<Record<string, PiecePack[]>>({});
  const [contenusEnCours, setContenusEnCours] = useState<Set<string>>(new Set());
  const [parties, setParties] = useState<Map<string, number>>(new Map());
  const orderRef = useRef<OrderFulfillmentData | null>(null);
  // Les clics sur les pièces s'enregistrent l'un après l'autre (jamais deux
  // écritures en même temps sur la même commande), sans faire attendre l'écran.
  const fileRef = useRef<Promise<void>>(Promise.resolve());
  const enAttenteRef = useRef(0);

  // Coffret count prompt state
  const [pendingProduct, setPendingProduct] = useState<FulfillmentLineItemData | null>(null);
  const [coffretCountInput, setCoffretCountInput] = useState("");
  const [coffretReadyInput, setCoffretReadyInput] = useState("1");

  const inputRef = useRef<HTMLInputElement>(null);
  const coffretCountRef = useRef<HTMLInputElement>(null);
  const coffretReadyRef = useRef<HTMLInputElement>(null);

  useEffect(() => { setHistory(loadHistory()); }, []);
  useEffect(() => { orderRef.current = order; }, [order]);

  useEffect(() => {
    if (phase !== "coffret-count") {
      setScanInput("");
      setTimeout(() => inputRef.current?.focus(), 50);
    } else {
      setCoffretCountInput("");
      setCoffretReadyInput("1");
      setTimeout(() => coffretCountRef.current?.focus(), 50);
    }
  }, [phase]);

  // garderSiIntrouvable : scan fait pendant qu'une commande est ouverte — si ce
  // n'est pas une commande non plus, on reste sur la commande en cours.
  async function handleOrderScan(value: string, garderSiIntrouvable = false) {
    const cleaned = value.trim().replace(/^#/, "");
    if (!cleaned) return;
    setPhase("submitting");
    setMessage("Chargement…");
    try {
      const res = await fetch(`/api/rassemblement?order=${encodeURIComponent(cleaned)}`);
      const json = await res.json() as {
        ok: boolean;
        data?: OrderFulfillmentData;
        error?: string;
      };
      if (!json.ok || !json.data) throw new Error(json.error ?? "Commande introuvable");

      const entry: HistoryEntry = {
        orderName: json.data.orderName,
        orderId: json.data.orderId,
        scannedAt: new Date().toISOString(),
      };
      const updated = [entry, ...loadHistory().filter(h => h.orderId !== json.data!.orderId)];
      saveHistory(updated);
      setHistory(updated.slice(0, 3));

      setOrder(json.data);
      orderRef.current = json.data;
      setCoffretCounts(countsFromTags(json.data.tags, json.data.lineItems));
      setProdStates(parseProdStates(json.data.tags, json.data.lineItems));
      setParties(parsePartStates(json.data.tags));
      setContenus({});
      void chargerContenus(json.data);
      setMessage("");
      setPhase("items");
    } catch (err) {
      if (garderSiIntrouvable && order) {
        setMessage(`« ${cleaned} » : ni un article de cette commande, ni une commande`);
        setTimeout(() => setMessage(""), 3000);
        setPhase("items");
        return;
      }
      setMessage(err instanceof Error ? err.message : "Erreur");
      setPhase("error");
    }
  }

  // Contenu des packs : chargé à côté, la commande s'affiche tout de suite
  async function chargerContenus(o: OrderFulfillmentData) {
    const lignes = o.lineItems.filter(li => li.fulfillmentStatus !== "fulfilled" && li.sku && peutEtrePack(li));
    if (!lignes.length) { setContenusEnCours(new Set()); return; }
    setContenusEnCours(new Set(lignes.map(li => String(li.lineItemId))));
    try {
      const skus = [...new Set(lignes.map(li => li.sku))];
      const res = await fetch(`/api/rassemblement/contenu?skus=${encodeURIComponent(skus.join(","))}`);
      const json = await res.json() as { ok: boolean; contenus?: Record<string, PiecePack[] | null> };
      if (orderRef.current?.orderId !== o.orderId) return;
      const trouves: Record<string, PiecePack[]> = {};
      for (const li of lignes) {
        const pieces = json.contenus?.[li.sku] ?? piecesChoisies(li);
        if (pieces && pieces.reduce((n, p) => n + p.quantite, 0) >= 2) trouves[String(li.lineItemId)] = pieces;
      }
      setContenus(trouves);
    } catch { /* pas de contenu : la ligne reste comme avant */ }
    finally { if (orderRef.current?.orderId === o.orderId) setContenusEnCours(new Set()); }
  }

  // Pièces d'un pack amenées : l'écran change tout de suite, l'enregistrement suit
  function noterPieces(item: FulfillmentLineItemData, pieces: { pieceId: number; n: number }[]) {
    const o = orderRef.current;
    if (!o) return;
    inputRef.current?.focus();
    setParties(prev => {
      const next = new Map(prev);
      for (const p of pieces) next.set(`${item.lineItemId}:${p.pieceId}`, p.n);
      return next;
    });
    enAttenteRef.current++;
    fileRef.current = fileRef.current.then(async () => {
      try {
        const res = await fetch("/api/rassemblement", {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({ orderId: o.orderId, lineItemId: item.lineItemId, parties: pieces }),
        });
        const json = await res.json() as { ok: boolean; tags?: string[]; error?: string };
        if (!json.ok) throw new Error(json.error ?? "Erreur Shopify");
        enAttenteRef.current--;
        // Dernier clic enregistré → l'écran se recale sur ce qui est vraiment sauvé
        if (enAttenteRef.current === 0 && json.tags && orderRef.current?.orderId === o.orderId) appliquerTags(json.tags);
      } catch (err) {
        enAttenteRef.current--;
        setMessage(`Pièce NON enregistrée (${err instanceof Error ? err.message : "erreur"}) — rescanne la commande`);
      }
    });
  }

  function cliquerPiece(item: FulfillmentLineItemData, piece: PiecePack) {
    const besoin = piece.quantite * item.quantity;
    const actuel = lirePartie(parties, item.lineItemId, piece.id) ?? 0;
    noterPieces(item, [{ pieceId: piece.id, n: actuel >= besoin ? 0 : actuel + 1 }]);
  }

  function cliquerPack(item: FulfillmentLineItemData, pieces: PiecePack[]) {
    const complet = pieces.every(p => (lirePartie(parties, item.lineItemId, p.id) ?? 0) >= p.quantite * item.quantity);
    noterPieces(item, pieces.map(p => ({ pieceId: p.id, n: complet ? 0 : p.quantite * item.quantity })));
  }

  // Après chaque enregistrement : l'écran se recale sur les étiquettes réellement
  // écrites dans Shopify (plus d'écart entre ce qu'on voit et ce qui est sauvé).
  function appliquerTags(tags: string[] | undefined) {
    const o = orderRef.current;
    if (!o || !tags) return;
    const maj = { ...o, tags };
    orderRef.current = maj;
    setOrder(maj);
    setCoffretCounts(countsFromTags(tags, o.lineItems));
    setProdStates(parseProdStates(tags, o.lineItems));
    setParties(parsePartStates(tags));
  }

  // Appelé depuis un clic direct sur une ligne — lineItemId connu, pas d'ambiguïté
  async function handleLineItemSelect(lineItemId: number) {
    if (!order) return;
    const item = order.lineItems.find(li => li.lineItemId === lineItemId);
    if (!item) return;
    const pieces = contenus[String(item.lineItemId)];
    if (pieces) { cliquerPack(item, pieces); return; }
    await processItem(item);
  }

  // Appelé depuis le scan barcode — productId seulement, peut matcher plusieurs variantes
  async function handleProductScan(value: string) {
    const cleaned = value.trim().replace(/^#/, "");
    const productId = Number(cleaned);
    if (!order) return;

    const matches = productId ? order.lineItems.filter(li => li.productId === productId) : [];
    if (!matches.length) {
      // Pas un article de cette commande → c'est sans doute la commande suivante
      // (code-barres du bon ou numéro tapé à la main)
      if (/^\d+$/.test(cleaned)) {
        await handleOrderScan(cleaned, true);
        return;
      }
      setMessage(`« ${value.trim()} » : ni un article de cette commande, ni un numéro de commande`);
      setTimeout(() => setMessage(""), 2500);
      return;
    }

    const nonDone = matches.filter(li => {
      const s = prodStates.get(String(li.lineItemId));
      return !s || (s.type === "coffret" && s.current < s.total);
    });

    // Plusieurs variantes non-faites → demander laquelle a été préparée
    if (nonDone.length > 1) {
      setPendingMatches(nonDone);
      setPhase("disambiguate");
      return;
    }

    const item = nonDone[0] ?? matches[matches.length - 1];
    if (contenus[String(item.lineItemId)]) {
      setMessage(`${item.title} — pack décortiqué : touche les pièces amenées`);
      setTimeout(() => setMessage(""), 3000);
      return;
    }
    await processItem(item);
  }

  async function processItem(item: FulfillmentLineItemData) {
    if (!order) return;
    const productId = item.productId;
    const state = prodStates.get(String(item.lineItemId));

    if (isCoffret(item.title)) {
      const total = coffretCounts[String(item.lineItemId)] ?? (state?.type === "coffret" ? state.total : null);

      if (state?.type === "coffret" && state.current >= state.total) {
        await handleDeselect(item);
        return;
      }

      if (total === null) {
        setPendingProduct(item);
        setPhase("coffret-count");
        return;
      }

      await submitCoffretScan(productId, item, total, state);
    } else {
      if (state?.type === "done") {
        await handleDeselect(item);
        return;
      }
      await submitRegularScan(productId, item.sku, item.lineItemId);
    }
  }

  async function submitRegularScan(productId: number, sku: string, lineItemId: number) {
    if (!order) return;
    setPhase("submitting");
    setMessage("Enregistrement…");
    try {
      const res = await fetch("/api/rassemblement", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ orderId: order.orderId, productId, sku, lineItemId }),
      });
      const json = await res.json() as { ok: boolean; tag?: string; tags?: string[]; error?: string };
      if (!json.ok) throw new Error(json.error ?? "Erreur Shopify");

      if (json.tags) appliquerTags(json.tags);
      else setProdStates(prev => new Map(prev).set(String(lineItemId), { type: "done" }));
      setMessage(`✓ ${json.tag ?? "prod-ok enregistré"}`);
      setTimeout(() => setMessage(""), 2000);
      setPhase("items");
    } catch (err) {
      setMessage(err instanceof Error ? err.message : "Erreur");
      setPhase("error");
    }
  }

  async function submitCoffretScan(
    productId: number,
    item: FulfillmentLineItemData,
    total: number,
    currentState: ProdState | undefined,
    markCount: number = 1,
    coffretCount?: number
  ) {
    if (!order) return;
    const currentN = currentState?.type === "coffret" ? currentState.current : 0;
    const n = Math.min(currentN + markCount, total);

    setPhase("submitting");
    setMessage("Enregistrement…");
    try {
      const res = await fetch("/api/rassemblement", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ orderId: order.orderId, productId, sku: item.sku, lineItemId: item.lineItemId, n, total, coffretCount }),
      });
      const json = await res.json() as { ok: boolean; tags?: string[]; error?: string };
      if (!json.ok) throw new Error(json.error ?? "Erreur Shopify");

      if (json.tags) appliquerTags(json.tags);
      else {
        setCoffretCounts(prev => ({ ...prev, [String(item.lineItemId)]: total }));
        setProdStates(prev => new Map(prev).set(String(item.lineItemId), { type: "coffret", current: n, total }));
      }
      const msg = n >= total
        ? `✓ ${item.title} — ${n}/${total} complet !`
        : `✓ ${item.title} — ${n}/${total} enregistré`;
      setMessage(msg);
      setTimeout(() => setMessage(""), 2500);
      setPhase("items");
    } catch (err) {
      setMessage(err instanceof Error ? err.message : "Erreur");
      setPhase("error");
    }
  }

  async function handleDeselect(item: FulfillmentLineItemData) {
    if (!order) return;
    setPhase("submitting");
    setMessage("Annulation…");
    try {
      const res = await fetch("/api/rassemblement", {
        method: "DELETE",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ orderId: order.orderId, lineItemId: item.lineItemId }),
      });
      const json = await res.json() as { ok: boolean; tags?: string[]; error?: string };
      if (!json.ok) throw new Error(json.error ?? "Erreur Shopify");
      if (json.tags) appliquerTags(json.tags);
      else setProdStates(prev => { const next = new Map(prev); next.delete(String(item.lineItemId)); return next; });
      setMessage(`↩ ${item.title} — annulé`);
      setTimeout(() => setMessage(""), 2000);
      setPhase("items");
    } catch (err) {
      setMessage(err instanceof Error ? err.message : "Erreur");
      setPhase("error");
    }
  }

  async function handleCoffretCountConfirm() {
    const count = parseInt(coffretCountInput.trim(), 10);
    if (!pendingProduct || isNaN(count) || count < 1) return;

    const productId = pendingProduct.productId;
    const readyCount = Math.min(
      Math.max(1, parseInt(coffretReadyInput.trim(), 10) || 1),
      count
    );

    // Nombre d'éléments + pièces prêtes enregistrés en UNE écriture
    // (avant : deux écritures en même temps, la seconde effaçait la première)
    const item = pendingProduct;
    setPendingProduct(null);
    const state = prodStates.get(String(item.lineItemId));
    await submitCoffretScan(productId, item, count, state, readyCount, count);
  }

  function handleKeyDown(e: React.KeyboardEvent<HTMLInputElement>) {
    if (e.key === "Tab") {
      e.preventDefault();
      if (phase === "items") {
        if (scanInput.trim()) {
          void handleProductScan(scanInput.trim());
        } else {
          setOrder(null);
          setProdStates(new Map());
          setCoffretCounts({});
          setPendingMatches([]);
          setMessage("");
          setPhase("order");
        }
      }
      return;
    }
    if (e.key === "Enter") {
      e.preventDefault();
      const value = scanInput.trim();
      if (!value) return;
      if (phase === "order") {
        void handleOrderScan(value);
      } else if (phase === "items") {
        void handleProductScan(value);
        setScanInput("");
      }
    }
  }

  const lineItems = order?.lineItems ?? [];
  const fulfilled = lineItems.filter(li => li.fulfillmentStatus === "fulfilled");
  const pending = lineItems.filter(li => li.fulfillmentStatus !== "fulfilled");

  return (
    <div className="min-h-screen bg-zinc-950 text-zinc-100 flex flex-col items-center justify-start pt-10 px-4 font-mono">
      <div className="w-full max-w-lg space-y-6">

        {/* Header */}
        <div className="flex items-center justify-between">
          <h1 className="text-lg font-bold tracking-widest uppercase text-zinc-400">
            Rassemblement
          </h1>
          {order && phase !== "error" && phase !== "coffret-count" && (
            <button
              onClick={() => { setOrder(null); setProdStates(new Map()); setCoffretCounts({}); setPendingMatches([]); setMessage(""); setPhase("order"); }}
              className="text-xs text-zinc-500 hover:text-zinc-300"
            >
              ✕ annuler
            </button>
          )}
        </div>

        {/* Coffret count prompt */}
        {phase === "coffret-count" && pendingProduct && (
          <div className="rounded-lg bg-zinc-900 border border-amber-700 p-4 space-y-3">
            <p className="text-sm text-zinc-300 font-medium">{pendingProduct.title}</p>

            <div className="space-y-1">
              <label className="text-xs text-amber-400 uppercase tracking-widest">Nb d&apos;éléments dans ce coffret</label>
              <input
                ref={coffretCountRef}
                type="number"
                min={1}
                value={coffretCountInput}
                onChange={(e) => setCoffretCountInput(e.target.value)}
                onKeyDown={(e) => {
                  if (e.key === "Enter") { e.preventDefault(); coffretReadyRef.current?.focus(); }
                  if (e.key === "Escape") { setPendingProduct(null); setPhase("items"); }
                }}
                className="w-full bg-zinc-800 border border-zinc-600 focus:border-amber-400 rounded-lg px-4 py-3 text-lg font-mono outline-none caret-white"
                placeholder="ex : 3"
              />
            </div>

            <div className="space-y-1">
              <label className="text-xs text-amber-400 uppercase tracking-widest">Combien sont prêts maintenant ?</label>
              <input
                ref={coffretReadyRef}
                type="number"
                min={1}
                value={coffretReadyInput}
                onChange={(e) => setCoffretReadyInput(e.target.value)}
                onKeyDown={(e) => {
                  if (e.key === "Enter") { e.preventDefault(); void handleCoffretCountConfirm(); }
                  if (e.key === "Escape") { setPendingProduct(null); setPhase("items"); }
                }}
                className="w-full bg-zinc-800 border border-zinc-600 focus:border-amber-400 rounded-lg px-4 py-3 text-lg font-mono outline-none caret-white"
                placeholder="1"
              />
            </div>

            <div className="flex gap-2">
              <button
                onClick={() => void handleCoffretCountConfirm()}
                className="flex-1 py-2 rounded-lg bg-amber-700 hover:bg-amber-600 text-sm font-bold"
              >
                Confirmer
              </button>
              <button
                onClick={() => { setPendingProduct(null); setPhase("items"); }}
                className="px-4 py-2 rounded-lg bg-zinc-800 hover:bg-zinc-700 text-sm text-zinc-400"
              >
                Annuler
              </button>
            </div>
          </div>
        )}

        {/* Disambiguation — plusieurs variantes non-faites pour le même produit */}
        {phase === "disambiguate" && pendingMatches.length > 0 && (
          <div className="rounded-lg bg-zinc-900 border border-blue-700 p-4 space-y-3">
            <p className="text-xs text-blue-400 uppercase tracking-widest">Quelle variante avez-vous préparée ?</p>
            <div className="space-y-2">
              {pendingMatches.map(li => (
                <button
                  key={li.lineItemId}
                  onClick={() => { setPendingMatches([]); setPhase("items"); void processItem(li); }}
                  className="w-full text-left rounded-lg bg-zinc-800 hover:bg-zinc-700 border border-zinc-600 hover:border-blue-500 px-4 py-3 transition-colors"
                >
                  <span className="font-bold text-zinc-200">{li.title}</span>
                  {li.variantTitle && li.variantTitle !== "Default Title" && (
                    <span className="ml-2 text-zinc-400">— {li.variantTitle}</span>
                  )}
                  {li.sku && <p className="text-xs text-zinc-500 mt-1">{li.sku}</p>}
                </button>
              ))}
            </div>
            <button
              onClick={() => { setPendingMatches([]); setPhase("items"); }}
              className="w-full py-2 rounded-lg bg-zinc-800 hover:bg-zinc-700 text-sm text-zinc-500"
            >
              Annuler
            </button>
          </div>
        )}

        {/* Order info */}
        {order && (phase === "items" || phase === "submitting") && (
          <div className="rounded-lg bg-zinc-900 border border-zinc-800 p-4 space-y-3">
            <div className="flex items-baseline justify-between gap-3">
              <div className="text-xl font-bold">{order.orderName}</div>
              {order.imprimee !== undefined && (
                <span className={`text-xs ${order.imprimee ? "text-green-500" : "text-amber-500"}`}>
                  {order.imprimee ? "bons imprimés" : "bons pas encore confirmés imprimés"}
                </span>
              )}
            </div>

            <div className="rounded-md bg-zinc-800/60 border border-zinc-700 px-3 py-2 space-y-1">
              <p className="text-xs text-zinc-400 uppercase tracking-widest">Zones de l&apos;atelier</p>
              {order.zones && order.zones.length > 0 ? order.zones.map(z => (
                <div key={z.stepKey} className="flex items-center justify-between gap-3 text-sm">
                  <span className="font-bold text-zinc-100">{z.nom}</span>
                  <span className={z.statut === "in" ? "text-amber-400" : "text-green-400"}>
                    {z.statut === "in" ? `▶ encore dedans · entrée ${z.quand}` : `◀ sortie ${z.quand}`}
                  </span>
                </div>
              )) : (
                <p className="text-sm text-zinc-500">Aucune zone scannée pour cette commande</p>
              )}
            </div>

            {order.etapes && order.etapes.length > 0 && (() => {
              const total = order.etapes.reduce((n, e) => n + e.bons, 0);
              return (
                <div className="rounded-md bg-zinc-800/60 border border-zinc-700 px-3 py-2 space-y-1">
                  <p className="text-xs text-zinc-400 uppercase tracking-widest">
                    {total > 1 ? `Commande en ${total} bons — à rassembler` : "Un seul bon"}
                  </p>
                  <div className="flex flex-wrap gap-2">
                    {order.etapes.map(e => (
                      <span key={e.atelier} className="text-sm rounded bg-zinc-700 px-2 py-0.5 text-zinc-100">
                        {nomAtelier(e.atelier)}{e.bons > 1 ? ` ×${e.bons}` : ""}
                      </span>
                    ))}
                  </div>
                </div>
              );
            })()}

            {pending.length > 0 && (
              <div className="space-y-1">
                <p className="text-xs text-zinc-500 uppercase tracking-widest">En attente</p>
                {pending.map(li => {
                  const pieces = contenus[String(li.lineItemId)];
                  if (pieces) {
                    return (
                      <PackRow
                        key={li.lineItemId}
                        item={li}
                        pieces={pieces}
                        parties={parties}
                        actif={phase === "items"}
                        onPack={() => cliquerPack(li, pieces)}
                        onPiece={(p) => cliquerPiece(li, p)}
                      />
                    );
                  }
                  return (
                    <div key={li.lineItemId}>
                      <LineItemRow
                        item={li}
                        state={prodStates.get(String(li.lineItemId))}
                        coffretTotal={isCoffret(li.title) ? (coffretCounts[String(li.lineItemId)] ?? null) : null}
                        onSelect={phase === "items" ? () => void handleLineItemSelect(li.lineItemId) : undefined}
                      />
                      {contenusEnCours.has(String(li.lineItemId)) && (
                        <p className="text-xs text-zinc-600 pl-10 animate-pulse">lecture du contenu…</p>
                      )}
                    </div>
                  );
                })}
              </div>
            )}

            {fulfilled.length > 0 && (
              <div className="space-y-1">
                <p className="text-xs text-zinc-500 uppercase tracking-widest">Déjà livré</p>
                {fulfilled.map(li => (
                  <LineItemRow
                    key={li.lineItemId}
                    item={li}
                    state={undefined}
                    coffretTotal={null}
                    fulfilled
                  />
                ))}
              </div>
            )}
          </div>
        )}

        {/* Scan input */}
        {(phase === "order" || phase === "items") && (
          <div className="space-y-2">
            <label className="text-xs text-zinc-500 uppercase tracking-widest">
              {phase === "order" && "Scanner le bon ou taper le numéro de commande"}
              {phase === "items" && "Scanner article terminé · scanner un autre bon → commande suivante"}
            </label>
            <input
              ref={inputRef}
              type="text"
              value={scanInput}
              onChange={(e) => setScanInput(e.target.value)}
              onKeyDown={handleKeyDown}
              autoFocus
              className="w-full bg-zinc-900 border border-zinc-700 focus:border-zinc-400 rounded-lg px-4 py-3 text-lg font-mono outline-none caret-white"
              placeholder={phase === "order" ? "#394907" : "scan produit…"}
            />
          </div>
        )}

        {/* History */}
        {phase === "order" && history.length > 0 && (
          <div className="space-y-2">
            <p className="text-xs text-zinc-600 uppercase tracking-widest">Récent</p>
            {history.map((h) => {
              const t = new Date(h.scannedAt);
              const time = t.toLocaleTimeString("fr-CH", { hour: "2-digit", minute: "2-digit" });
              const date = t.toLocaleDateString("fr-CH", { day: "2-digit", month: "2-digit" });
              return (
                <button
                  key={h.orderId}
                  onClick={() => void handleOrderScan(h.orderName)}
                  className="w-full text-left rounded-lg bg-zinc-900 border border-zinc-800 hover:border-zinc-600 px-4 py-3 flex items-center justify-between transition-colors"
                >
                  <span className="font-bold text-zinc-200">{h.orderName}</span>
                  <span className="text-xs text-zinc-500">{date} {time}</span>
                </button>
              );
            })}
          </div>
        )}

        {/* Status */}
        {message && phase !== "coffret-count" && (
          <div className={`rounded-lg px-4 py-3 text-sm font-medium ${
            phase === "error" ? "bg-red-900 text-red-200 border border-red-700" :
            "bg-zinc-800 text-zinc-300"
          }`}>
            {message}
          </div>
        )}

        {phase === "error" && (
          <button
            onClick={() => { setOrder(null); setProdStates(new Map()); setCoffretCounts({}); setPendingMatches([]); setMessage(""); setPhase("order"); }}
            className="w-full py-2 rounded-lg bg-zinc-800 hover:bg-zinc-700 text-sm text-zinc-300"
          >
            ← Recommencer
          </button>
        )}

        {phase === "submitting" && (
          <div className="text-zinc-500 text-sm animate-pulse">{message || "En cours…"}</div>
        )}
      </div>
    </div>
  );
}

function PackRow({
  item,
  pieces,
  parties,
  actif,
  onPack,
  onPiece,
}: {
  item: FulfillmentLineItemData;
  pieces: PiecePack[];
  parties: Map<string, number>;
  actif: boolean;
  onPack: () => void;
  onPiece: (p: PiecePack) => void;
}) {
  const etat = pieces.map(p => {
    const besoin = p.quantite * item.quantity;
    const n = Math.min(lirePartie(parties, item.lineItemId, p.id) ?? 0, besoin);
    return { p, besoin, n };
  });
  const totalBesoin = etat.reduce((s, e) => s + e.besoin, 0);
  const totalN = etat.reduce((s, e) => s + e.n, 0);
  const complet = totalN >= totalBesoin;
  const entame = totalN > 0 && !complet;

  return (
    <div className={`rounded border ${complet ? "border-blue-700 bg-blue-900/30" : entame ? "border-amber-800 bg-amber-900/20" : "border-zinc-700 bg-zinc-800/30"}`}>
      <div
        onClick={actif ? onPack : undefined}
        onMouseDown={(e) => e.preventDefault()}
        className={`px-3 py-2 flex items-center gap-3 ${actif ? "cursor-pointer active:opacity-70" : ""}`}
      >
        <span className={`w-4 h-4 rounded-sm border flex-shrink-0 flex items-center justify-center text-xs ${
          complet ? "bg-blue-500 border-blue-400 text-white" : entame ? "bg-amber-600 border-amber-500 text-white" : "border-zinc-600 bg-zinc-800"
        }`}>{complet ? "★" : entame ? "…" : ""}</span>
        <span className={`flex-1 text-sm ${complet ? "text-zinc-200" : entame ? "text-amber-200" : "text-zinc-300"}`}>
          {item.title}
          {item.variantTitle && item.variantTitle !== "Default Title" && <span className="ml-1 text-zinc-500">— {item.variantTitle}</span>}
          {item.quantity > 1 && <span className="ml-1 text-zinc-400">×{item.quantity}</span>}
          {item.atelier && <span className="block text-xs text-zinc-500 mt-0.5">bon {nomAtelier(item.atelier)} · pack décortiqué</span>}
        </span>
        <span className={`text-xs whitespace-nowrap ${complet ? "text-blue-400" : entame ? "text-amber-400" : "text-zinc-500"}`}>
          {totalN}/{totalBesoin} pièces
        </span>
      </div>
      <div className="pb-2 space-y-1">
        {etat.map(({ p, besoin, n }) => {
          const ok = n >= besoin;
          return (
            <div
              key={p.id}
              onClick={actif ? () => onPiece(p) : undefined}
              onMouseDown={(e) => e.preventDefault()}
              className={`ml-8 mr-2 rounded px-3 py-1.5 flex items-center gap-3 text-sm ${actif ? "cursor-pointer active:opacity-70" : ""} ${
                ok ? "bg-blue-900/40 text-zinc-200" : n > 0 ? "bg-amber-900/30 text-amber-200" : "bg-zinc-800/50 text-zinc-400 hover:bg-zinc-800"
              }`}
            >
              <span className={`w-3.5 h-3.5 rounded-sm border flex-shrink-0 flex items-center justify-center text-[10px] ${
                ok ? "bg-blue-500 border-blue-400 text-white" : n > 0 ? "bg-amber-600 border-amber-500 text-white" : "border-zinc-600"
              }`}>{ok ? "✓" : ""}</span>
              <span className="flex-1">
                {p.nom}
                {p.details && <span className="ml-1 text-zinc-500">· {p.details}</span>}
              </span>
              <span className="text-xs whitespace-nowrap">{n}/{besoin}</span>
            </div>
          );
        })}
      </div>
    </div>
  );
}

function LineItemRow({
  item,
  state,
  coffretTotal,
  fulfilled = false,
  onSelect,
}: {
  item: FulfillmentLineItemData;
  state: ProdState | undefined;
  coffretTotal: number | null;
  fulfilled?: boolean;
  onSelect?: () => void;
}) {
  const isCoffretItem = coffretTotal !== null || state?.type === "coffret";
  const coffretCurrent = state?.type === "coffret" ? state.current : 0;
  const total = coffretTotal ?? (state?.type === "coffret" ? state.total : null);
  const coffretDone = isCoffretItem && total !== null && coffretCurrent >= total;

  const isDone = fulfilled || state?.type === "done" || coffretDone;
  const isPartial = isCoffretItem && coffretCurrent > 0 && !coffretDone;

  return (
    <div
      onClick={onSelect}
      onMouseDown={(e) => e.preventDefault()}
      className={`rounded px-3 py-2 flex items-center gap-3 transition-colors ${
        onSelect ? "cursor-pointer active:opacity-70" : ""
      } ${
        fulfilled ? "bg-green-900/30 border border-green-800" :
        isDone ? "bg-blue-900/40 border border-blue-700 hover:bg-red-900/30 hover:border-red-700/60 group" :
        isPartial ? "bg-amber-900/30 border border-amber-800 hover:bg-red-900/30 hover:border-red-700/60 group" :
        onSelect ? "bg-zinc-800/30 border border-transparent hover:border-zinc-600 hover:bg-zinc-800/60" :
        "bg-zinc-800/30 border border-transparent"
      }`}
    >
      <span className={`w-4 h-4 rounded-sm border flex-shrink-0 flex items-center justify-center text-xs ${
        fulfilled ? "border-green-600 bg-green-800 text-green-300" :
        isDone ? "bg-blue-500 border-blue-400 text-white" :
        isPartial ? "bg-amber-600 border-amber-500 text-white" :
        "border-zinc-600 bg-zinc-800"
      }`}>
        {fulfilled ? "✓" : isDone ? <><span className="group-hover:hidden">★</span><span className="hidden group-hover:inline">↩</span></> : isPartial ? <><span className="group-hover:hidden">…</span><span className="hidden group-hover:inline">↩</span></> : ""}
      </span>

      <span className={`flex-1 text-sm ${
        fulfilled ? "text-green-300" :
        isDone ? "text-zinc-200" :
        isPartial ? "text-amber-200" :
        "text-zinc-400"
      }`}>
        {item.title}
        {item.variantTitle && item.variantTitle !== "Default Title" && (
          <span className={`ml-1 ${fulfilled ? "text-green-600" : "text-zinc-500"}`}>— {item.variantTitle}</span>
        )}
        {!fulfilled && item.atelier && (
          <span className="block text-xs text-zinc-500 mt-0.5">bon {nomAtelier(item.atelier)}</span>
        )}
      </span>

      <span className="text-xs text-right whitespace-nowrap">
        {fulfilled && <span className="text-green-600">livré</span>}
        {!fulfilled && isDone && !isCoffretItem && <span className="text-blue-400">prod-ok</span>}
        {!fulfilled && isCoffretItem && total !== null && (
          <span className={coffretDone ? "text-blue-400" : coffretCurrent > 0 ? "text-amber-400" : "text-zinc-500"}>
            {coffretCurrent}/{total}
          </span>
        )}
        {!fulfilled && isCoffretItem && total === null && (
          <span className="text-amber-500">? éléments</span>
        )}
        {!fulfilled && !isCoffretItem && !isDone && <span className="text-zinc-600">×{item.quantity}</span>}
      </span>
    </div>
  );
}
