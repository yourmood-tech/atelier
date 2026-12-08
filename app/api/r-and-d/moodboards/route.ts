// Moodboards de l'année (onglet R&D) — un moodboard = une fiche dans un tiroir partagé.
// Chaque moodboard est rangé séparément : modifier l'un n'écrase jamais les autres.
import { NextResponse } from "next/server";
import { kv } from "@vercel/kv";
import { auth } from "@/auth";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

const CLE = "rd:moodboards:v1";
const SAISONS = "rd:saisons:v1"; // une fiche par année : saisons, thèmes, à faire, notes

export async function GET() {
  const session = await auth();
  if (!session) return NextResponse.json({ error: "non connecté" }, { status: 401 });
  try {
    const tout = ((await kv.hgetall(CLE)) || {}) as Record<string, unknown>;
    const saisons = ((await kv.hgetall(SAISONS)) || {}) as Record<string, unknown>;
    return NextResponse.json({ boards: Object.values(tout), saisons });
  } catch (e) {
    return NextResponse.json({ error: String((e as Error)?.message || e) }, { status: 500 });
  }
}

// POST { board } → enregistre / met à jour ; POST { supprimer: id } → retire
export async function POST(request: Request) {
  const session = await auth();
  if (!session) return NextResponse.json({ error: "non connecté" }, { status: 401 });
  let body: { board?: Record<string, unknown> & { id?: string }; supprimer?: string; annee?: number; saisons?: unknown };
  try { body = await request.json(); } catch { return NextResponse.json({ error: "demande illisible" }, { status: 400 }); }
  try {
    if (body.annee && body.saisons) { await kv.hset(SAISONS, { [String(body.annee)]: { saisons: body.saisons, _par: session.user?.email || "", _le: new Date().toISOString() } }); return NextResponse.json({ ok: true }); }
    if (body.supprimer) { await kv.hdel(CLE, body.supprimer); return NextResponse.json({ ok: true }); }
    const b = body.board;
    if (!b || !b.id) return NextResponse.json({ error: "moodboard manquant" }, { status: 400 });
    const fiche = { ...b, _par: session.user?.email || "", _le: new Date().toISOString() };
    await kv.hset(CLE, { [b.id]: fiche });
    return NextResponse.json({ ok: true, _le: fiche._le });
  } catch (e) {
    return NextResponse.json({ error: String((e as Error)?.message || e) }, { status: 500 });
  }
}
