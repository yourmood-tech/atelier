// Moodboards de l'année — l'adjoint prépare pour une pièce :
//  - action "plan"  : place les pierres sur le dessin (plan de sertissage), positions en fractions du dessin
//  - action "fiche" : fiche fournisseur complète en français ET en anglais
import { NextResponse } from "next/server";
import { auth } from "@/auth";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";
export const maxDuration = 300;

const CLE = process.env.ANTHROPIC_API_KEY || "";
const MODELES = ["claude-sonnet-5-5", "claude-sonnet-4-6"];

type Pierre = { n?: number; type?: string; taille?: string };
type Piece = {
  nom?: string; format?: string; matiere?: string; couleurs?: string; finition?: string; gravure?: string;
  pierres?: Pierre[]; fournisseur?: string; quantite?: string; delai?: string; notes?: string; taille?: string;
  dessin?: { url?: string; w?: number; h?: number }; croquis?: string; fichiers?: { url: string; name?: string }[];
  plan?: { positions?: { n: number; type: string; taille: string; x: number; y: number }[]; url?: string };
};

async function demander(contenu: unknown[], maxTokens: number): Promise<string> {
  let derniere = "";
  for (const model of MODELES) {
    const r = await fetch("https://api.anthropic.com/v1/messages", {
      method: "POST",
      headers: { "x-api-key": CLE, "anthropic-version": "2023-06-01", "content-type": "application/json" },
      body: JSON.stringify({
        model, max_tokens: maxTokens,
        system: "Tu réponds UNIQUEMENT avec du JSON valide, sans balises ni texte autour. Le premier caractère est { et le dernier }.",
        messages: [{ role: "user", content: contenu }],
      }),
    });
    if (!r.ok) { derniere = `${model} ${r.status} ${(await r.text()).slice(0, 200)}`; continue; }
    const j = (await r.json()) as { content?: { type: string; text?: string }[] };
    const t = (j.content || []).filter((c) => c.type === "text").map((c) => c.text).join("").trim();
    if (t) return t;
  }
  throw new Error("l'adjoint n'a pas répondu (" + derniere + ")");
}
function lireJson<T>(t: string): T {
  const a = t.indexOf("{"), b = t.lastIndexOf("}");
  return JSON.parse(t.slice(a, b + 1)) as T;
}
// hauteur de l'anneau (cote atelier) selon le format
function hauteur(format = ""): number {
  const f = format.toLowerCase();
  if (f.includes("deux")) return 4.85;
  if (f.includes("medium")) return 2.45;
  if (f.includes("mini")) return 1.2;
  return 7.1;
}

export async function POST(request: Request) {
  const session = await auth();
  if (!session) return NextResponse.json({ error: "non connecté" }, { status: 401 });
  if (!CLE) return NextResponse.json({ error: "clé de l'adjoint absente" }, { status: 500 });
  let body: { action?: string; piece?: Piece; board?: { titre?: string; theme?: string; sortie?: string; annee?: number } };
  try { body = await request.json(); } catch { return NextResponse.json({ error: "demande illisible" }, { status: 400 }); }
  const p = body.piece || {};
  try {
    if (body.action === "plan") {
      if (!p.dessin?.url) return NextResponse.json({ error: "ajoute d'abord le dessin de la pièce (image)" }, { status: 400 });
      const liste: { n: number; type: string; taille: string }[] = [];
      for (const g of p.pierres || []) for (let i = 0; i < Math.max(0, Number(g.n) || 0); i++) liste.push({ n: liste.length + 1, type: g.type || "diamant", taille: g.taille || "1" });
      if (!liste.length) return NextResponse.json({ error: "indique d'abord les pierres (nombre, sorte, taille)" }, { status: 400 });
      const img = await fetch(p.dessin.url);
      if (!img.ok) return NextResponse.json({ error: "dessin illisible" }, { status: 400 });
      const buf = Buffer.from(await img.arrayBuffer());
      const mime = (img.headers.get("content-type") || "image/jpeg").split(";")[0];
      const H = hauteur(p.format);
      const w = p.dessin.w || 0, h = p.dessin.h || 0;
      const mmParPx = h ? H / h : 0;
      const consigne = `Tu es sertisseur-dessinateur chez Mood Collection (bagues à clic suisses). Voici le dessin à plat (déroulé) d'un anneau « ${p.format || "addon"} » en ${p.matiere || "métal"} : la hauteur de l'image = la hauteur de l'anneau (${H} mm)${w && h ? `, l'image fait ${w}×${h} px, donc 1 px ≈ ${mmParPx.toFixed(4)} mm et la longueur totale ≈ ${(w * mmParPx).toFixed(1)} mm` : ""}.
Pierres à placer (${liste.length}) : ${liste.map((s) => `n°${s.n} ${s.type} ${s.taille} mm`).join(" ; ")}.
${p.notes ? "Indications de la créatrice : " + p.notes + "\n" : ""}Règles de sertissage :
- chaque pierre va dans un espace VIDE du dessin ou au centre d'un motif (cœur d'une fleur, centre d'un cœur, étoile…), JAMAIS sur un trait gravé ;
- garder au moins 0,3 mm de métal entre deux pierres et entre une pierre et un trait, et au moins 0,5 mm du bord haut et du bas de l'anneau (y entre 0.12 et 0.88 environ selon la taille de la pierre) ;
- répartir harmonieusement sur toute la longueur, en alternant les sortes de pierres ; les plus grosses aux endroits forts du dessin.
Réponds en JSON : {"pierres":[{"n":1,"x":0.123,"y":0.45}, ...], "remarque":"une phrase en français sur ton placement"} — x et y = position du CENTRE de la pierre en fraction de la largeur et de la hauteur de l'image (0 à 1), une entrée par pierre n°1 à ${liste.length}.`;
      const t = await demander([{ type: "image", source: { type: "base64", media_type: mime, data: buf.toString("base64") } }, { type: "text", text: consigne }], 3000);
      const r = lireJson<{ pierres: { n: number; x: number; y: number }[]; remarque?: string }>(t);
      // sécurité : si l'adjoint répond en millimètres (ou en %) au lieu de fractions, on remet à l'échelle
      const xs = r.pierres.map((z) => Number(z.x)), ys = r.pierres.map((z) => Number(z.y));
      if (Math.max(...xs) > 1.001 || Math.max(...ys) > 1.001) {
        const pourcent = Math.max(...ys) > H + 1;
        const L = pourcent ? 100 : (w && h ? (w * H) / h : Math.max(...xs) * 1.05);
        r.pierres = r.pierres.map((z) => ({ ...z, x: Number(z.x) / L, y: Number(z.y) / (pourcent ? 100 : H) }));
      }
      const positions = liste.map((s) => {
        const q = r.pierres.find((z) => Number(z.n) === s.n) || { x: s.n / (liste.length + 1), y: 0.5 };
        return { ...s, x: Math.min(0.99, Math.max(0.01, Number(q.x))), y: Math.min(0.95, Math.max(0.05, Number(q.y))) };
      });
      return NextResponse.json({ ok: true, positions, remarque: r.remarque || "", hauteur: H });
    }
    if (body.action === "dessin") {
      const H = hauteur(p.format);
      const t58 = Number(String(p.taille || "58").replace(/[^0-9.]/g, "")) || 58;
      // longueurs réelles des fichiers de gravure en taille 58 : addon 69,1 mm · deux tiers 67 mm
      const L = Math.round(t58 * (H >= 7 ? 69.1 / 58 : 67 / 58) * 10) / 10;
      if (!p.croquis && !p.gravure && !p.notes) return NextResponse.json({ error: "ajoute un croquis du motif ou décris la gravure" }, { status: 400 });
      const contenu: unknown[] = [];
      if (p.croquis) {
        const img = await fetch(p.croquis);
        if (img.ok) contenu.push({ type: "image", source: { type: "base64", media_type: (img.headers.get("content-type") || "image/jpeg").split(";")[0], data: Buffer.from(await img.arrayBuffer()).toString("base64") } });
      }
      contenu.push({ type: "text", text: `Tu es dessinateur de gravure chez Mood Collection (bagues suisses à clic). Dessine le DESSIN À PLAT (anneau déroulé) d'un ${p.format || "addon"} en ${p.matiere || "métal"} : un rectangle de ${L} mm de long sur ${H} mm de haut (taille ${t58}).
${p.croquis ? "L'image jointe est le croquis / l'inspiration du motif : reprends fidèlement le style des motifs (même caractère du trait, mêmes formes)." : ""}
Décor demandé : ${p.gravure || "-"}
${p.notes ? "Indications : " + p.notes : ""}
Règles :
- SVG avec viewBox="0 0 ${L} ${H}" (unités = millimètres), width="${L}mm" height="${H}mm".
- Pas de <use>, pas de <symbol> : écris chaque motif en entier (tu peux utiliser <g transform="translate(...) rotate(...)">).
- Uniquement des traits : <path> en courbes de Bézier (C, Q, S) lisses et continues, fill="none", stroke="#000", stroke-width="0.11", stroke-linecap="round", stroke-linejoin="round". Petits points décoratifs = <circle> pleins de rayon 0.12 à 0.18.
- Belles courbes régulières, pas de zigzag ni de tremblement, traits d'un seul geste comme un dessin à la main maîtrisé.
- Motifs répartis sur TOUTE la longueur, rythme régulier, tailles et angles variés si le croquis le suggère ; un motif peut sortir du bord haut/bas (coupé) ; les deux bouts du rectangle doivent se raccorder sans trou ni barre droite.
- Garder 0,3 mm minimum entre deux traits parallèles (gravable).
- Enveloppe tout dans <g clip-path="url(#bande)"> avec <clipPath id="bande"><rect width="${L}" height="${H}"/></clipPath>, et ajoute à la fin un contour <rect width="${L}" height="${H}" fill="none" stroke="#e00" stroke-width="0.05"/>.
Réponds en JSON : {"svg":"<svg ...>...</svg>","remarque":"une phrase en français sur ton dessin"}` });
      const t = await demander(contenu, 32000);
      const r = lireJson<{ svg: string; remarque?: string }>(t);
      if (!r.svg || !r.svg.includes("<svg")) throw new Error("dessin vide");
      return NextResponse.json({ ok: true, svg: r.svg, remarque: r.remarque || "", longueur: L, hauteur: H });
    }
    if (body.action === "fiche") {
      const b = body.board || {};
      const pierres = (p.pierres || []).filter((g) => Number(g.n) > 0).map((g) => `${g.n} × ${g.type || "diamant"} ${g.taille || ""} mm`).join(", ");
      const consigne = `Tu prépares la FICHE FOURNISSEUR d'une pièce Mood Collection (bagues suisses à clic interchangeables, Orbe). Le fournisseur doit pouvoir fabriquer la pièce sans poser de question. Rédige en FRANÇAIS et en ANGLAIS (anglais technique de joaillerie, naturel). N'invente AUCUNE donnée absente : si une info manque, mets-la dans "a_confirmer".
Données :
- Collection / moodboard : ${b.titre || "-"} ${b.theme ? "(" + b.theme + ")" : ""}, sortie prévue : ${b.sortie || "-"} ${b.annee || ""}
- Pièce : ${p.nom || "-"} — format : ${p.format || "-"} (hauteur atelier ${hauteur(p.format)} mm)
- Matière : ${p.matiere || "-"} — couleurs : ${p.couleurs || "-"} — finition : ${p.finition || "-"}
- Gravure / décor : ${p.gravure || "-"}
- Pierres : ${pierres || "aucune"}${p.plan?.positions?.length ? " — plan de sertissage numéroté joint (" + p.plan.positions.length + " pierres)" : ""}
- Taille de référence : ${p.taille || "58"} — quantité : ${p.quantite || "-"} — délai souhaité : ${p.delai || "-"}
- Fournisseur : ${p.fournisseur || "-"}
- Fichiers joints : ${(p.fichiers || []).map((f) => f.name || "fichier").join(", ") || "aucun"}${p.dessin?.url ? ", dessin à plat" : ""}
- Notes de la créatrice : ${p.notes || "-"}
Réponds en JSON : {"fr":{"titre":"NOM DE LA PIÈCE (court, ex. ZENA & LYRA)","court":"2 à 3 phrases très courtes et factuelles façon planche de présentation (ex. MINI AND MEDIUM IN POLISHED 3D SILVER. ONE RECTANGULAR MOTIF, AND ANOTHER ROUNDED ONE (LIKE A HALF TUBE).)","resume":"2-3 phrases claires","caracteristiques":[["Libellé","Valeur"],...],"instructions":["étape ou consigne de fabrication", ...],"controle":["point de contrôle qualité", ...],"a_confirmer":["..."]},"en":{ même structure en anglais }}`;
      const t = await demander([{ type: "text", text: consigne }], 4000);
      const fiche = lireJson<Record<string, unknown>>(t);
      return NextResponse.json({ ok: true, fiche });
    }
    return NextResponse.json({ error: "action inconnue" }, { status: 400 });
  } catch (e) {
    return NextResponse.json({ error: String((e as Error)?.message || e) }, { status: 500 });
  }
}
