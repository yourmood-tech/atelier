import { NextRequest, NextResponse } from "next/server";
import { kv } from "@vercel/kv";
import { lireConsignes, ecrireConsignes } from "@/lib/delais/consignes";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

// Veilleur des emails fournisseurs (décision Philippe 02.12.2026) : toutes les 2 heures, un assistant
// sur le Mac de Philippe lit ses emails, repère un fournisseur qui annonce un délai de livraison et
// écrit la nouvelle indication DIRECTEMENT dans le tableau blanc des délais (celui de /delais, lu par
// les postes SAV via /api/sav/faits → aucun poste à réinstaller). Philippe est prévenu à chaque
// changement et corrige sur la page /delais. Chaque changement est gardé avec l'email qui l'a causé.
// GET  → { tableauBlanc, historique }
// POST { fournisseur, indication, source: { de, sujet, date, phrase, lien } } avec l'en-tête x-sav-cle.
const HISTO = "delais:consignes:historique";

function autorise(req: NextRequest) {
  const cle = process.env.SAV_POSTE_CLE;
  return !!cle && req.headers.get("x-sav-cle") === cle;
}

export async function GET(req: NextRequest) {
  if (!autorise(req)) return NextResponse.json({ erreur: "non autorisé" }, { status: 401 });
  const [tableauBlanc, historique] = await Promise.all([lireConsignes(), kv.lrange(HISTO, 0, 49).catch(() => [])]);
  return NextResponse.json({ tableauBlanc, historique });
}

export async function POST(req: NextRequest) {
  if (!autorise(req)) return NextResponse.json({ erreur: "non autorisé" }, { status: 401 });
  const c = (await req.json().catch(() => ({}))) as { fournisseur?: string; indication?: string; source?: Record<string, unknown> };
  const fournisseur = String(c.fournisseur ?? "").replace(/\s+/g, " ").trim().slice(0, 80);
  const indication = String(c.indication ?? "").replace(/\s+/g, " ").trim().slice(0, 80);
  if (!fournisseur || !indication) return NextResponse.json({ erreur: "fournisseur et indication requis" }, { status: 400 });
  const avant = await lireConsignes();
  const ancien = avant.parFournisseur[fournisseur] ?? "";
  if (ancien === indication) return NextResponse.json({ ok: true, change: false, ancien, tableauBlanc: avant });
  const apres = await ecrireConsignes({ ...avant.parFournisseur, [fournisseur]: indication });
  await kv.lpush(HISTO, { le: new Date().toISOString(), fournisseur, ancien, indication, par: "veilleur emails", source: c.source ?? null });
  await kv.ltrim(HISTO, 0, 199);
  return NextResponse.json({ ok: true, change: true, ancien, tableauBlanc: apres });
}
