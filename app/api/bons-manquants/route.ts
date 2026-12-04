import { NextRequest, NextResponse } from "next/server";
import { getAtelierTunnelUrl } from "@/lib/shopify";

// Relais vers le serveur d'impression du Mac de l'atelier (écran « Bons manquants »).
// POST { action: "scan" | "retirer" | "termine", ... }  ·  GET → règles à valider
const ACTIONS = new Set(["scan", "retirer", "termine"]);

async function tunnel() {
  const url = await getAtelierTunnelUrl();
  if (!url) throw new Error("Serveur d'impression non démarré sur le Mac de l'atelier");
  return url;
}

export async function POST(req: NextRequest) {
  const body = (await req.json()) as { action?: string } & Record<string, unknown>;
  if (!body.action || !ACTIONS.has(body.action)) {
    return NextResponse.json({ ok: false, message: "Action inconnue" }, { status: 400 });
  }
  try {
    const url = await tunnel();
    const res = await fetch(`${url}/bons-manquants/${body.action}`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify(body),
      signal: AbortSignal.timeout(25_000),
    });
    if (!res.ok) throw new Error(`le serveur d'impression a répondu ${res.status}`);
    return NextResponse.json(await res.json());
  } catch (err) {
    return NextResponse.json({ ok: false, message: `Mac de l'atelier injoignable : ${(err as Error).message}` }, { status: 502 });
  }
}

export async function GET() {
  try {
    const url = await tunnel();
    const res = await fetch(`${url}/bons-manquants/regles.json`, { signal: AbortSignal.timeout(15_000), cache: "no-store" });
    if (!res.ok) throw new Error(`le serveur d'impression a répondu ${res.status}`);
    return NextResponse.json({ ok: true, ...(await res.json()) });
  } catch (err) {
    return NextResponse.json({ ok: false, message: `Mac de l'atelier injoignable : ${(err as Error).message}` }, { status: 502 });
  }
}
