import { NextRequest, NextResponse } from "next/server";
import {
  getOrderFulfillmentData,
  modifierEtiquettesRassemblement,
  setOrderCoffretCountTag,
} from "@/lib/shopify";
import { supabaseAdmin } from "@/lib/supabase-admin";
import type { ZoneProduction } from "@/lib/types";

// Tags posés par l'écran Production du scanner : « gravure-in-041226-14h40 »
const TAG_ZONE = /^(.+)-(in|out)-(\d{2})(\d{2})(\d{2})-(\d{2})h(\d{2})$/;

async function zonesDeProduction(tags: string[]): Promise<ZoneProduction[]> {
  const parZone = new Map<string, { statut: "in" | "out"; cle: string; quand: string; scans: number }>();
  for (const t of tags) {
    const m = t.match(TAG_ZONE);
    if (!m) continue;
    const [, stepKey, sens, jj, mm, aa, hh, mi] = m;
    const cle = `${aa}${mm}${jj}${hh}${mi}${sens === "out" ? "1" : "0"}`; // ordre chronologique
    const z = parZone.get(stepKey);
    const scans = (z?.scans ?? 0) + 1;
    if (!z || cle > z.cle) parZone.set(stepKey, { statut: sens as "in" | "out", cle, quand: `${jj}.${mm} ${hh}h${mi}`, scans });
    else z.scans = scans;
  }
  if (!parZone.size) return [];
  const noms = new Map<string, { nom: string; ordre: number }>();
  try {
    const { data } = await supabaseAdmin.from("production_steps").select("step_key,name,sort_order");
    for (const s of data ?? []) noms.set(s.step_key as string, { nom: s.name as string, ordre: Number(s.sort_order) || 0 });
  } catch { /* noms par défaut */ }
  return [...parZone]
    .map(([stepKey, z]) => ({
      stepKey,
      nom: noms.get(stepKey)?.nom ?? stepKey.charAt(0).toUpperCase() + stepKey.slice(1),
      statut: z.statut, quand: z.quand, scans: z.scans,
    }))
    .sort((a, b) => (noms.get(a.stepKey)?.ordre ?? 99) - (noms.get(b.stepKey)?.ordre ?? 99));
}

function fmtDate(d: Date): string {
  const dd = String(d.getDate()).padStart(2, "0");
  const mm = String(d.getMonth() + 1).padStart(2, "0");
  const yy = String(d.getFullYear()).slice(2);
  return `${dd}${mm}${yy}`;
}

// GET /api/rassemblement?order=394907
// Returns order data + coffretCounts map for Pack/Coffret items
export async function GET(req: NextRequest) {
  const orderParam = req.nextUrl.searchParams.get("order")?.trim() ?? "";
  if (!orderParam) {
    return NextResponse.json({ ok: false, error: "Paramètre 'order' requis" }, { status: 400 });
  }
  try {
    const data = await getOrderFulfillmentData(orderParam);
    data.zones = await zonesDeProduction(data.tags);
    return NextResponse.json({ ok: true, data });
  } catch (err) {
    return NextResponse.json({ ok: false, error: err instanceof Error ? err.message : "Erreur" }, { status: 500 });
  }
}

// POST /api/rassemblement
// Regular item:   { orderId, productId, sku }          → tag prod-ok:ddmmyy:SKU
// Coffret item:   { orderId, productId, sku, n, total, coffretCount? } → tag prod-ok-N-sur-TOTAL-LINEID
//                 (+ coffret-count-LINEID-TOTAL dans la même écriture quand coffretCount est donné)
// Réponse : { ok, tag, tags } — tags = étiquettes de la commande après écriture
export async function POST(req: NextRequest) {
  try {
    const brut = await req.clone().json() as { orderId?: number; lineItemId?: number; parties?: { pieceId: number; n: number }[] };
    // Pack décortiqué : { orderId, lineItemId, parties: [{ pieceId, n }] }
    if (brut.parties) {
      if (!brut.orderId || !brut.lineItemId || !brut.parties.length) {
        return NextResponse.json({ ok: false, error: "orderId, lineItemId et parties requis" }, { status: 400 });
      }
      const pieces = brut.parties.map((p) => ({ pieceId: Number(p.pieceId), n: Math.max(0, Math.floor(Number(p.n) || 0)) }));
      const tags = await modifierEtiquettesRassemblement(brut.orderId, brut.lineItemId, { type: "parties", pieces });
      return NextResponse.json({ ok: true, tags });
    }

    const body = await req.json() as { orderId: number; productId: number; sku?: string; lineItemId: number; n?: number; total?: number; coffretCount?: number };
    const { orderId, lineItemId, n, total, coffretCount } = body;

    // productId n'est pas exigé : une ligne ajoutée à la main sur la commande (sans fiche produit) doit pouvoir être cochée
    if (!orderId || !lineItemId) {
      return NextResponse.json({ ok: false, error: "orderId et lineItemId requis" }, { status: 400 });
    }

    const tag = (n !== undefined && total !== undefined)
      ? `prod-ok-${n}-sur-${total}-${lineItemId}`
      : `prod-ok-${fmtDate(new Date())}-${lineItemId}`;

    const tags = await modifierEtiquettesRassemblement(orderId, lineItemId, {
      type: "prod-ok",
      tag,
      coffretCount: coffretCount && coffretCount > 0 ? coffretCount : undefined,
    });
    return NextResponse.json({ ok: true, tag, tags });
  } catch (err) {
    const msg = err instanceof Error ? err.message : "Erreur";
    return NextResponse.json({ ok: false, error: msg }, { status: 500 });
  }
}

// PATCH /api/rassemblement
// { orderId, sku, count } → saves coffret-count-SKUPART-N tag on order
export async function PATCH(req: NextRequest) {
  try {
    const { orderId, lineItemId, count } = await req.json() as { orderId: number; lineItemId: number; count: number };
    if (!orderId || !lineItemId || !count || count < 1) {
      return NextResponse.json({ ok: false, error: "orderId, lineItemId et count requis" }, { status: 400 });
    }
    await setOrderCoffretCountTag(orderId, String(lineItemId), count);
    return NextResponse.json({ ok: true });
  } catch (err) {
    return NextResponse.json({ ok: false, error: err instanceof Error ? err.message : "Erreur" }, { status: 500 });
  }
}

// DELETE /api/rassemblement
// { orderId, sku } → retire tous les tags prod-ok-*-{skuKey} de la commande
export async function DELETE(req: NextRequest) {
  try {
    const { orderId, lineItemId } = await req.json() as { orderId: number; lineItemId: number };
    if (!orderId || !lineItemId) {
      return NextResponse.json({ ok: false, error: "orderId et lineItemId requis" }, { status: 400 });
    }
    const tags = await modifierEtiquettesRassemblement(orderId, lineItemId, { type: "annuler" });
    return NextResponse.json({ ok: true, tags });
  } catch (err) {
    return NextResponse.json({ ok: false, error: err instanceof Error ? err.message : "Erreur" }, { status: 500 });
  }
}

