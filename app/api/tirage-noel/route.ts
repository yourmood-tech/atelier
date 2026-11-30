// Roue du Père Noël (visite Noël) : une participation par e-mail et par jour, le lot est tiré ici (pas dans la page).
// Lots : bons de 5.– / 10.– / 15.– / 20.–. Liste des gagnant·es réservée à l'équipe (code). Stockage Vercel KV.
import { NextResponse } from "next/server";
import { kv } from "@vercel/kv";

const CODE = "M00d2025";
const LOTS = [ { v: 0, p: 35 }, { v: 5, p: 30 }, { v: 10, p: 20 }, { v: 15, p: 10 }, { v: 20, p: 5 } ]; // 0 = « retente ta chance demain »
const jour = (d = new Date()) => new Intl.DateTimeFormat("fr-CA", { timeZone: "Europe/Zurich" }).format(d);
function tire() { let r = Math.random() * 100; for (const l of LOTS) { if ((r -= l.p) < 0) return l.v; } return 0; }

export async function POST(request: Request) {
  let body: Record<string, unknown>;
  try { body = await request.json(); } catch { return NextResponse.json({ error: "JSON invalide" }, { status: 400 }); }
  const mail = String(body.mail || "").trim().toLowerCase();
  const prenom = String(body.prenom || "").trim().slice(0, 60);
  if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(mail)) return NextResponse.json({ error: "e-mail invalide" }, { status: 400 });
  const j = jour(), cle = `roue-noel:${j}`;
  try {
    const deja = (await kv.hget(cle, mail)) as unknown;
    if (deja) { const o = (typeof deja === "string" ? JSON.parse(deja) : deja) as { lot: number }; return NextResponse.json({ ok: true, deja: true, lot: o.lot, jour: j }); }
    const lot = tire();
    await kv.hset(cle, { [mail]: JSON.stringify({ lot, prenom, t: new Date().toISOString() }) });
    await kv.sadd("roue-noel:jours", j);
    return NextResponse.json({ ok: true, deja: false, lot, jour: j });
  } catch (e) {
    return NextResponse.json({ error: String((e as Error)?.message || e) }, { status: 500 });
  }
}

// GET ?code=…[&jour=AAAA-MM-JJ] → gagnant·es du jour (e-mail, prénom, lot) pour envoyer les bons.
export async function GET(request: Request) {
  const u = new URL(request.url);
  if (u.searchParams.get("code") !== CODE) return NextResponse.json({ error: "accès refusé" }, { status: 403 });
  const j = u.searchParams.get("jour") || jour();
  const h = ((await kv.hgetall(`roue-noel:${j}`)) || {}) as Record<string, unknown>;
  const liste = Object.entries(h).map(([mail, v]) => ({ mail, ...(typeof v === "string" ? JSON.parse(v) : (v as object)) }));
  const jours = (((await kv.smembers("roue-noel:jours")) as string[]) || []).sort();
  return NextResponse.json({ jour: j, participants: liste.length, liste, jours });
}
