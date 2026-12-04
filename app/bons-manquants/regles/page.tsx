"use client";

import { useEffect, useState } from "react";
import Link from "next/link";

type Fiche = {
  productId: string;
  titre: string;
  skus: string[];
  regle: string | null;
  pourquoi?: string;
  corrigees: { orderName: string; quantite: number; enPlus: number; ateliers: string[] }[];
  sansCorrection: { orderName: string; quantite: number }[];
};
type Analyse = { ok: boolean; message?: string; seuil: number; depuis: string | null; sure: Fiche[]; trancher: Fiche[]; observation: Fiche[] };

function Carte({ f, couleur }: { f: Fiche; couleur: string }) {
  return (
    <div className={`rounded-xl border border-zinc-800 border-l-4 ${couleur} p-4`}>
      <p className="font-semibold">{f.titre}</p>
      {f.skus.length > 0 && <p className="text-xs text-zinc-500">{f.skus.join(" · ")}</p>}
      {f.regle && !f.pourquoi && <p className="mt-2 font-semibold text-emerald-400">{f.regle}</p>}
      {f.pourquoi && <p className="mt-2 text-sm text-red-300">Pourquoi je ne tranche pas : {f.pourquoi}</p>}
      <p className="mt-2 text-xs text-zinc-400">
        Corrigées : {f.corrigees.length} commande(s) —{" "}
        {f.corrigees.map(c => `${c.orderName} (${c.quantite} pce → +${c.enPlus} ${c.ateliers.join("/")})`).join(", ")}
      </p>
      {f.sansCorrection.length > 0 && (
        <p className="mt-1 text-xs text-zinc-400">Sorties sans correction : {f.sansCorrection.map(c => c.orderName).join(", ")}</p>
      )}
    </div>
  );
}

function Bloc({ titre, sousTitre, liste, couleur }: { titre: string; sousTitre: string; liste: Fiche[]; couleur: string }) {
  return (
    <section className="mt-8">
      <h2 className="text-lg font-semibold">
        {titre} <span className="ml-1 rounded-full bg-zinc-800 px-2 py-0.5 text-xs">{liste.length}</span>
      </h2>
      <p className="mb-3 text-sm text-zinc-500">{sousTitre}</p>
      <div className="flex flex-col gap-3">
        {liste.length ? liste.map(f => <Carte key={f.productId} f={f} couleur={couleur} />) : <p className="text-sm text-zinc-600">Rien pour l&apos;instant.</p>}
      </div>
    </section>
  );
}

export default function ReglesPage() {
  const [analyse, setAnalyse] = useState<Analyse | null>(null);

  useEffect(() => {
    fetch("/api/bons-manquants", { cache: "no-store" })
      .then(r => r.json())
      .then(setAnalyse)
      .catch(err => setAnalyse({ ok: false, message: (err as Error).message } as Analyse));
  }, []);

  return (
    <main className="min-h-screen bg-black text-white flex flex-col items-center justify-start pt-16 px-4 pb-16">
      <div className="w-full max-w-2xl">
        <div className="mb-8">
          <Link href="/bons-manquants" className="text-zinc-500 hover:text-white text-sm transition-colors">
            ← Écran de scan
          </Link>
        </div>
        <h1 className="text-2xl font-semibold mb-1">Règles à valider</h1>
        {!analyse && <p className="text-zinc-400 text-sm">Chargement…</p>}
        {analyse && !analyse.ok && <p className="rounded-xl bg-red-950 px-4 py-3 text-sm text-red-300">{analyse.message}</p>}
        {analyse?.ok && (
          <>
            <p className="text-zinc-400 text-sm">
              Comparaison des commandes imprimées toutes seules
              {analyse.depuis ? ` depuis le ${analyse.depuis.split("-").reverse().join(".")}` : " (aucune encore notée)"} et des bons ajoutés par scan.
              Une commande d&apos;aujourd&apos;hui sans correction n&apos;est comptée que demain.
            </p>
            <Bloc
              titre="Règles sûres"
              sousTitre={`Au moins ${analyse.seuil} commandes corrigées, toutes de la même façon, aucune sortie sans correction.`}
              liste={analyse.sure}
              couleur="border-l-emerald-500"
            />
            <Bloc
              titre="À trancher par Philippe"
              sousTitre="Les corrections ne collent pas entre elles : pas de règle automatique."
              liste={analyse.trancher}
              couleur="border-l-red-500"
            />
            <Bloc
              titre="En observation"
              sousTitre={`Tout colle, mais moins de ${analyse.seuil} commandes : on attend d'en voir plus.`}
              liste={analyse.observation}
              couleur="border-l-yellow-500"
            />
          </>
        )}
      </div>
    </main>
  );
}
