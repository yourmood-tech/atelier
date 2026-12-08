import { NextRequest, NextResponse } from "next/server";
import { kv } from "@vercel/kv";
import { estCron } from "@/lib/est-cron";
import { ticketsCompletsDeLaVue, getTicketMessages, assignTicket, spamsRecents, sortirDuSpam } from "@/lib/gorgias";
import { callClaudeJson } from "@/lib/claude-ai";
import { heuresOuvrees, estWeekEnd, heureSuisse } from "@/lib/sav/heures";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";
export const maxDuration = 120;

// Le veilleur SAV (décision Philippe 10.11.2026) : chaque heure, il regarde l'inbox Gorgias de chaque
// poste SAV (tickets ouverts attribués à la personne) et prévient Philippe sur Slack quand une demande
// cliente attend une réponse depuis plus de 24 heures, sans compter vendredi 17h → lundi 9h.
// Les tickets « rangés » (étiquette SAV-range : pas une demande de cliente) ne comptent pas.
// Chaque attente n'est signalée qu'une fois ; un rappel groupé part le matin à 9h s'il reste du retard.
// Lancement à la main : ?cle=… (SAV_POSTE_CLE), &essai=1 pour voir sans écrire sur Slack ni attribuer.
//
// Attribution — REMPLACÉE le 08.12.2026 (voir attribuerSansPersonne). Historique : (décision Philippe 12.11.2026) : à chaque passage, les demandes ouvertes de la vue
// « SAV - division 5 » qui n'ont encore personne sont attribuées à Marlène — de jour comme de nuit.
//
// Élargi (décision Philippe 25.11.2026) : aussi les emails/chats de clientes ouverts qui n'ont NI personne
// NI équipe (vue « Unassigned »), sauf WhatsApp/concours et les mêmes exclusions que la vue division 5 —
// avant, ces demandes n'arrivaient chez personne (ex. 10 emails du 15 au 25.11).
const VUE_SANS_PERSONNE = 1408972;
// Élargi encore (Philippe 25.11.2026) : l'équipe « Service Client » sans personne va aussi chez Marlène.
const EQUIPE_SERVICE_CLIENT = 4379;
const MARLENE = 1174596829;   // agent Gorgias de Marlène Epars


type Attribue = { id: number; client: string; sujet: string };

async function attribuerSansPersonne(essai: boolean): Promise<{ attribues: Attribue[]; echecs: { id: number; erreur: string }[] }> {
  const attribues: Attribue[] = []; const echecs: { id: number; erreur: string }[] = [];
  // Règle Philippe 08.12.2026 : SEULEMENT les tickets ouverts de l'équipe « Service Client » sans personne.
  // Tout le reste (sans équipe = « Nouveaux tickets », division 5, etc.) n'est plus attribué automatiquement.
  const aPrendre = (await ticketsCompletsDeLaVue(VUE_SANS_PERSONNE))
    .filter((t) => (t.assignee_team as { id?: number } | null)?.id === EQUIPE_SERVICE_CLIENT);
  for (const t of aPrendre) {
    if ((t.assignee_user as { id?: number } | null)?.id) continue;
    const id = Number(t.id);
    try {
      if (!essai) await assignTicket(id, MARLENE);
      const c = (t.customer as Record<string, unknown>) ?? {};
      attribues.push({ id, client: String(c.name || c.email || "cliente"), sujet: String(t.subject || "(sans sujet)").slice(0, 70) });
    } catch (e) {
      echecs.push({ id, erreur: e instanceof Error ? e.message : String(e) });
    }
  }
  return { attribues, echecs };
}

// Chasse aux spams (décision Philippe 08.12.2026) : à chaque passage, les tickets classés « spam » par Gorgias
// des 48 dernières heures sont relus par Claude ; les vraies demandes de clientes sont remises dans
// « Nouveaux tickets » (ouvert, sans personne, sans équipe). Chaque ticket n'est jugé qu'une fois par message reçu.
const VUE_SPAM = 1408977;
const FENETRE_SPAM_MS = 48 * 3600 * 1000;

const CONSIGNE_SPAM = `Tu tries la boîte de support de mood, marque suisse de bagues interchangeables (site yourmood.net, boutiques à Orbe, Fribourg, Zermatt, Zurich, Carouge, Martigny).
Gorgias a classé ce message en SPAM. Dis s'il s'agit en réalité d'une VRAIE CLIENTE (ou client) qui écrit à mood.

VRAIE CLIENTE (cliente=true) : quelqu'un qui parle de SA commande, de son produit, d'une livraison, d'un délai, d'une taille, d'un échange, d'un retour, d'une réparation (pierre tombée…), d'une annulation, d'un code promo qui ne marche pas, d'une facture mood, de la newsletter mood (trop d'emails, n'en reçoit plus), qui répond à un email de mood (« Re: Commande #40xxxx », « Re: Confirmation »), ou qui pose une question précise sur un produit mood. Souvent un numéro de commande, une adresse personnelle suisse/française/allemande (bluewin, gmx, hotmail, icloud…), un ton personnel.

PAS UNE CLIENTE (cliente=false) : agences et freelances (site web, SEO, pub, Instagram, « je peux t'apporter X commandes », commission), fournisseurs et fabricants qui proposent leurs produits, salons, prêts et crédits, dons et héritages, faux avis Meta/Facebook/CapCut/badge bleu/droits d'auteur, fausses factures PayPal/Microsoft/Amazon/DHL/Hermes/OVH/Shopify, messages de « produit défectueux » GÉNÉRIQUES sans numéro de commande ni nom de produit (arnaque connue), questions d'une ligne sans contexte (« do you ship to L.A.? », « can I order from France? », « can I confirm? »), messages d'erreur de livraison (mailer-daemon), réponses automatiques d'absence, newsletters d'autres entreprises.

En cas de doute réel sur une personne qui semble parler d'un achat mood → cliente=true.
Réponds en JSON : {"cliente": true|false, "raison": "quelques mots"}`;

type SortiSpam = { id: number; client: string; sujet: string; raison: string };

async function chasserLesSpams(essai: boolean): Promise<{ sortis: SortiSpam[]; juges: number; echecs: { id: number; erreur: string }[] }> {
  const sortis: SortiSpam[] = []; const echecs: { id: number; erreur: string }[] = [];
  let juges = 0;
  const spams = await spamsRecents(VUE_SPAM, FENETRE_SPAM_MS);
  for (const t of spams) {
    const id = Number(t.id);
    const cle = `sav:spam-juge:${id}:${String(t.last_received_message_datetime || t.created_datetime || "")}`;
    if (!essai && (await kv.get(cle))) continue;
    const c = (t.customer as Record<string, unknown>) ?? {};
    const texte = `Expéditeur : ${String(c.email || "?")} (${String(c.name || "")})\nSujet : ${String(t.subject || "(sans sujet)")}\nCanal : ${String(t.channel || "")}\nDébut du message : ${String(t.excerpt || "").replace(/\s+/g, " ").slice(0, 1200)}`;
    const avis = (await callClaudeJson<{ cliente?: boolean; raison?: string }>({ prompt: `${CONSIGNE_SPAM}\n\n---\n${texte}`, model: "claude-haiku-5-5", temperature: 0, maxTokens: 120 }))
      ?? (await callClaudeJson<{ cliente?: boolean; raison?: string }>({ prompt: `${CONSIGNE_SPAM}\n\n---\n${texte}`, temperature: 0, maxTokens: 120 }));
    if (!avis || typeof avis.cliente !== "boolean") { echecs.push({ id, erreur: "pas d'avis de Claude" }); continue; }
    juges++;
    try {
      if (avis.cliente && !essai) await sortirDuSpam(id);
      if (avis.cliente) sortis.push({ id, client: String(c.name || c.email || "cliente"), sujet: String(t.subject || "(sans sujet)").slice(0, 70), raison: String(avis.raison || "") });
      if (!essai) await kv.set(cle, avis.cliente ? "cliente" : "spam", { ex: 86400 * 30 });
    } catch (e) {
      echecs.push({ id, erreur: e instanceof Error ? e.message : String(e) });
    }
  }
  return { sortis, juges, echecs };
}

// Délais (décision Philippe 08.12.2026) : TOUTE demande de délai ouverte (équipe « Délais de livraison »)
// QUI N'A ENCORE PERSONNE est attribuée à Philippe à chaque passage. Celles déjà attribuées à quelqu'un restent où elles sont.
const VUE_DELAIS_OUVERTS = 2371957;   // vue Gorgias « Délais ouverts (robot) » : équipe 4403 + ouvert
const PHILIPPE = 15486626;

async function attribuerDelaisAPhilippe(essai: boolean): Promise<{ attribues: Attribue[]; echecs: { id: number; erreur: string }[] }> {
  const attribues: Attribue[] = []; const echecs: { id: number; erreur: string }[] = [];
  for (const t of await ticketsCompletsDeLaVue(VUE_DELAIS_OUVERTS)) {
    if ((t.assignee_user as { id?: number } | null)?.id) continue;   // déjà chez quelqu'un (Philippe compris) : on ne touche pas
    const id = Number(t.id);
    try {
      if (!essai) await assignTicket(id, PHILIPPE);
      const c = (t.customer as Record<string, unknown>) ?? {};
      attribues.push({ id, client: String(c.name || c.email || "cliente"), sujet: String(t.subject || "(sans sujet)").slice(0, 70) });
    } catch (e) {
      echecs.push({ id, erreur: e instanceof Error ? e.message : String(e) });
    }
  }
  return { attribues, echecs };
}

const POSTES: { nom: string; vue: number }[] = (() => {
  try { const v = JSON.parse(process.env.SAV_VEILLE_POSTES ?? ""); if (Array.isArray(v) && v.length) return v; } catch { /* défaut */ }
  return [{ nom: "Marlène", vue: 2227936 }];   // vue Gorgias privée « Marlene » = son inbox
})();
const LIMITE = 24;
const RANGE = "sav-range";

type Retard = { poste: string; id: number; client: string; sujet: string; heures: number; depuis: string };

async function enRetard(): Promise<{ retards: Retard[]; ouverts: Record<string, number> }> {
  const retards: Retard[] = []; const ouverts: Record<string, number> = {};
  for (const p of POSTES) {
    const tickets = await ticketsCompletsDeLaVue(p.vue);
    ouverts[p.nom] = 0;
    for (const t of tickets) {
      const tags = ((t.tags as { name: string }[]) ?? []).map((x) => x.name.toLowerCase());
      if (tags.includes(RANGE)) continue;
      ouverts[p.nom]++;
      const recu = t.last_received_message_datetime as string | null;
      if (!recu || heuresOuvrees(recu) < LIMITE) continue;
      // une réponse publique de l'équipe après le dernier message de la cliente = pas en retard
      const msgs = await getTicketMessages(Number(t.id));
      const dernierClient = [...msgs].reverse().find((m) => !m.from_agent && m.public !== false);
      const depuis = (dernierClient?.created_datetime as string) ?? recu;
      const repondu = msgs.some((m) => m.from_agent && m.public !== false && m.channel !== "internal-note" && String(m.created_datetime) > depuis);
      if (repondu) continue;
      const h = heuresOuvrees(depuis);
      if (h < LIMITE) continue;
      const c = (t.customer as Record<string, unknown>) ?? {};
      retards.push({ poste: p.nom, id: Number(t.id), client: String(c.name || c.email || "cliente"), sujet: String(t.subject || "(sans sujet)").slice(0, 70), heures: Math.round(h), depuis });
    }
  }
  retards.sort((a, b) => b.heures - a.heures);
  return { retards, ouverts };
}

const lien = (id: number) => `https://yourmood.gorgias.com/app/ticket/${id}`;
const ligne = (r: Retard) => `• <${lien(r.id)}|${r.client} — ${r.sujet}> : ${r.heures} h (inbox de ${r.poste})`;

async function slack(texte: string): Promise<boolean> {
  const url = process.env.SLACK_SAV_WEBHOOK;
  if (!url) return false;
  const res = await fetch(url, { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ text: texte }) });
  return res.ok;
}

export async function GET(req: NextRequest) {
  const p = req.nextUrl.searchParams;
  const cle = process.env.SAV_POSTE_CLE;
  if (!estCron(req) && !(cle && p.get("cle") === cle)) return NextResponse.json({ erreur: "non autorisé" }, { status: 401 });
  const essai = p.get("essai") === "1";
  try {
    // d'abord attribuer, pour que les nouvelles demandes entrent aussitôt dans l'inbox de Marlène
    const delais = await attribuerDelaisAPhilippe(essai);
    const attribution = await attribuerSansPersonne(essai);
    // les vraies clientes repêchées dans les spams vont dans « Nouveaux tickets » (jamais attribuées d'office)
    let spams: Awaited<ReturnType<typeof chasserLesSpams>> | { erreur: string };
    try { spams = await chasserLesSpams(essai); } catch (e) { spams = { erreur: e instanceof Error ? e.message : String(e) }; }
    const { retards, ouverts } = await enRetard();
    const maintenant = new Date();
    const silence = estWeekEnd(maintenant) || heureSuisse(maintenant) < 8 || heureSuisse(maintenant) >= 19;
    let envoye = false, raison = "";
    if (essai) raison = "essai : rien envoyé";
    else if (silence) raison = "hors des heures de travail : rien envoyé";
    else if (!process.env.SLACK_SAV_WEBHOOK) raison = "adresse Slack du veilleur pas encore posée";
    else {
      const nouveaux: Retard[] = [];
      for (const r of retards) if (!(await kv.get(`sav:alerte:${r.id}:${r.depuis}`))) nouveaux.push(r);
      const rappel = heureSuisse(maintenant) === 9 && retards.length > 0 && !(await kv.get(`sav:rappel:${maintenant.toISOString().slice(0, 10)}`));
      if (rappel) {
        envoye = await slack(`☀️ SAV — ${retards.length} demande${retards.length > 1 ? "s" : ""} en retard (plus de 24 h sans réponse) :\n${retards.map(ligne).join("\n")}`);
        if (envoye) await kv.set(`sav:rappel:${maintenant.toISOString().slice(0, 10)}`, 1, { ex: 86400 * 2 });
      } else if (nouveaux.length) {
        envoye = await slack(`⏰ SAV — ${nouveaux.length > 1 ? `${nouveaux.length} demandes passent` : "une demande passe"} les 24 h sans réponse :\n${nouveaux.map(ligne).join("\n")}`);
      }
      if (envoye) for (const r of retards) await kv.set(`sav:alerte:${r.id}:${r.depuis}`, 1, { ex: 86400 * 30 });
      raison = envoye ? "envoyé" : "rien de nouveau";
    }
    return NextResponse.json({ ok: true, attribution: { ...attribution, essai }, delais, spams, ouverts, retards, envoye, raison });
  } catch (e) {
    return NextResponse.json({ erreur: e instanceof Error ? e.message : String(e) }, { status: 500 });
  }
}
