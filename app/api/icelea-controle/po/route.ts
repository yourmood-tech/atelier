import { NextRequest, NextResponse } from "next/server";
import { getPOForControl } from "@/lib/katana";

// GET /api/icelea-controle/po?id=3120304  ou  ?no=ICE-20261128-CNE4
//   → { ok, po: { id, orderNo, status, createdDate, rows: [{ variantId, sku, name, quantity }] } }
export async function GET(req: NextRequest) {
  try {
    const id = Number(req.nextUrl.searchParams.get("id")) || undefined;
    const orderNo = req.nextUrl.searchParams.get("no")?.trim() || undefined;
    if (!id && !orderNo) return NextResponse.json({ error: "id ou no requis" }, { status: 400 });
    const po = await getPOForControl({ id, orderNo });
    if (!po) return NextResponse.json({ error: `Bon ${orderNo ?? id} introuvable dans Katana` }, { status: 404 });
    return NextResponse.json({ ok: true, po });
  } catch (err) {
    return NextResponse.json({ error: err instanceof Error ? err.message : "Erreur" }, { status: 500 });
  }
}
