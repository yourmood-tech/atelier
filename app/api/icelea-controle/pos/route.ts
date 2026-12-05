import { NextResponse } from "next/server";
import { listRecentIceleaPOs } from "@/lib/katana";

// GET /api/icelea-controle/pos → bons Icelea récents (tous états)
export async function GET() {
  try {
    return NextResponse.json({ pos: await listRecentIceleaPOs() });
  } catch (err) {
    return NextResponse.json({ error: err instanceof Error ? err.message : "Erreur" }, { status: 500 });
  }
}
