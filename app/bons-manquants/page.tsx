"use client";

import { useEffect, useRef, useState } from "react";
import Link from "next/link";

type Article = { lineId: string; titre: string; taille: string; quantite: number; atelier: string; enPlus: number };
type Commande = {
  orderId: string;
  name: string;
  bonsAuto: string;
  nbAuto: number;
  articles: Article[];
  extras: { id: string; titre: string; atelier: string }[];
};
type Reponse = { ok: boolean; message?: string; commande?: Commande | null };

async function envoyer(action: string, data: Record<string, unknown>): Promise<Reponse> {
  try {
    const res = await fetch("/api/bons-manquants", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ action, ...data }),
    });
    return (await res.json()) as Reponse;
  } catch (err) {
    return { ok: false, message: `Erreur réseau : ${(err as Error).message}` };
  }
}

export default function BonsManquantsPage() {
  const [code, setCode] = useState("");
  const [enCours, setEnCours] = useState(false);
  const [message, setMessage] = useState<{ ok: boolean; texte: string } | null>(null);
  const [commande, setCommande] = useState<Commande | null>(null);
  const champ = useRef<HTMLInputElement>(null);

  useEffect(() => {
    if (!enCours) champ.current?.focus();
  }, [enCours, commande]);

  async function scanner(e: React.FormEvent) {
    e.preventDefault();
    const valeur = code.trim();
    setCode("");
    if (!valeur || enCours) return;
    setEnCours(true);
    const r = await envoyer("scan", { code: valeur, orderId: commande?.orderId ?? null });
    setMessage({ ok: r.ok, texte: r.message ?? "" });
    if (r.commande) setCommande(r.commande);
    setEnCours(false);
  }

  async function retirerDernier() {
    if (!commande?.extras.length) return;
    const dernier = commande.extras[commande.extras.length - 1];
    const r = await envoyer("retirer", { id: dernier.id, orderId: commande.orderId });
    setMessage({ ok: r.ok, texte: r.ok ? "Dernier ajout retiré de la liste (le bon déjà sorti reste sorti)." : "Rien à retirer." });
    if (r.commande) setCommande(r.commande);
  }

  async function termine() {
    if (commande) await envoyer("termine", { orderId: commande.orderId });
    setCommande(null);
    setMessage({ ok: true, texte: "Terminé. Scanne la commande suivante quand tu veux." });
  }

  return (
    <main
      className="min-h-screen bg-black text-white flex flex-col items-center justify-start pt-16 px-4"
      onClick={e => {
        const t = e.target as HTMLElement;
        if (t.tagName !== "BUTTON" && t.tagName !== "A") champ.current?.focus();
      }}
    >
      <div className="w-full max-w-xl">
        <div className="mb-8">
          <Link href="/" className="text-zinc-500 hover:text-white text-sm transition-colors">
            ← Accueil
          </Link>
        </div>
        <h1 className="text-2xl font-semibold mb-1">Bons manquants</h1>
        <p className="text-zinc-400 text-sm mb-6">
          Scanne le code-barres de la commande, puis celui de chaque article qui n&apos;a pas eu son bon — une fois par bon qui manque.
        </p>

        <form onSubmit={scanner}>
          <input
            ref={champ}
            value={code}
            onChange={e => setCode(e.target.value)}
            disabled={enCours}
            autoComplete="off"
            autoFocus
            placeholder={enCours ? "En cours…" : "Scanner ici…"}
            className="w-full rounded-xl border-2 border-white bg-zinc-950 px-4 py-4 text-xl outline-none disabled:opacity-50"
          />
        </form>

        {message && message.texte && (
          <p className={`mt-4 rounded-xl px-4 py-3 text-sm ${message.ok ? "bg-emerald-950 text-emerald-300" : "bg-red-950 text-red-300"}`}>
            {message.texte}
          </p>
        )}

        {commande && (
          <div className="mt-6 rounded-xl border border-zinc-800 p-4">
            <h2 className="text-lg font-semibold">Commande {commande.name}</h2>
            <p className="text-zinc-400 text-sm mb-3">
              Sortis tout seuls : {commande.bonsAuto || "—"} ({commande.nbAuto} bon{commande.nbAuto > 1 ? "s" : ""})
              {commande.extras.length > 0 && ` · en plus aujourd'hui : ${commande.extras.length}`}
            </p>
            <ul className="divide-y divide-zinc-800 text-sm">
              {commande.articles.map(a => (
                <li key={a.lineId} className="flex items-start gap-3 py-2">
                  <span className="text-zinc-500 w-8">{a.quantite}×</span>
                  <span className="flex-1">
                    {a.titre}
                    {a.taille && <span className="text-zinc-500"> · {a.taille}</span>}
                    <span className="block text-xs uppercase tracking-wide text-zinc-500">{a.atelier}</span>
                  </span>
                  {a.enPlus > 0 && <span className="font-semibold text-emerald-400">+{a.enPlus}</span>}
                </li>
              ))}
            </ul>
            <div className="mt-4 flex items-center gap-3">
              <button onClick={termine} className="rounded-xl bg-white px-6 py-3 font-semibold text-black">
                Terminé
              </button>
              {commande.extras.length > 0 && (
                <button onClick={retirerDernier} className="rounded-xl border border-zinc-700 px-4 py-3 text-sm text-zinc-300">
                  Retirer le dernier ajout
                </button>
              )}
            </div>
          </div>
        )}

        <p className="mt-10 text-sm text-zinc-500">
          <Link href="/bons-manquants/regles" className="underline hover:text-white">Règles à valider</Link>
        </p>
      </div>
    </main>
  );
}
