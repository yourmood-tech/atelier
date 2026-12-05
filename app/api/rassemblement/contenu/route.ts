import { NextRequest, NextResponse } from "next/server";
import { unstable_cache } from "next/cache";
import { contenuPack, type PiecePack } from "@/lib/katana";

// Contenu des packs / coffrets pour l'écran de rassemblement.
// Gardé 12 h en mémoire : le premier scan d'un pack attend ~1 s, les suivants rien.
const contenuEnMemoire = unstable_cache(
  async (sku: string) => contenuPack(sku),
  ["rassemblement-contenu-pack-v4"],
  { revalidate: 43200 },
);

// GET /api/rassemblement/contenu?skus=CO-...,PACK-...
export async function GET(req: NextRequest) {
  const skus = [...new Set((req.nextUrl.searchParams.get("skus") ?? "").split(",").map((s) => s.trim()).filter(Boolean))].slice(0, 20);
  const contenus: Record<string, PiecePack[] | null> = {};
  await Promise.all(
    skus.map(async (sku) => {
      try { contenus[sku] = await contenuEnMemoire(sku); } catch { contenus[sku] = null; }
    }),
  );
  return NextResponse.json({ ok: true, contenus });
}
