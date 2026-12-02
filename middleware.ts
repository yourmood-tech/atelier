import { auth } from "@/auth";
import { NextResponse } from "next/server";

const WINEUR_ALLOWED = new Set([
  "philippe@yourmood.net",
  "stephanie@yourmood.net",
  "eric@yourmood.net",
  "eric.chenaux@yourmood.net",
  "fabienne@yourmood.net",
]);

export default auth((req) => {
  const { pathname } = req.nextUrl;

  // Fichiers statiques publics servis depuis /public (vidéos de fond, images, polices…)
  if (/\.(mp4|webm|mov|jpe?g|png|webp|gif|svg|ico|css|js|woff2?)$/i.test(pathname)) {
    return;
  }

  // /visite-noel (aperçu du site habillé pour Noël, à montrer à Stéphanie — pages fixes dans /public)
  if (pathname === "/visite-noel" || pathname.startsWith("/visite-noel/")) {
    return;
  }

  // /coffret3d (maquette 3D du coffret en forme de bague)
  if (pathname === "/coffret3d" || pathname.startsWith("/coffret3d/")) {
    return;
  }

  // /bague3d (maquette 3D d'une bague — lien à montrer à l'équipe)
  if (pathname === "/bague3d" || pathname.startsWith("/bague3d/")) {
    return;
  }

  // /essayage (essai de la bague sur la main, par la caméra)
  if (pathname === "/essayage" || pathname.startsWith("/essayage/")) {
    return;
  }

  // /halloween (maquette de la page Halloween — lien à montrer à l'équipe)
  if (pathname === "/halloween" || pathname.startsWith("/halloween/")) {
    return;
  }

  // lecture des photos Halloween (la page /halloween en a besoin) + les photos ajoutées
  if (pathname === "/api/hw-photos" || pathname === "/api/hw-photo") {
    return;
  }

  // blocage automatique des chiffres R&D chaque mercredi à minuit (protégé dans la route)
  if (pathname === "/api/r-and-d/figer") {
    return;
  }

  // le réveil automatique du calendrier (protégé par une clé dans la route)
  if (pathname === "/api/calendrier-reveil") {
    return;
  }

  // poste SAV (faits d'une commande) et veilleur SAV des 24 h (protégés par une clé dans la route)
  if (pathname === "/api/sav/faits" || pathname === "/api/sav/veille" || pathname === "/api/sav/tableau-blanc") {
    return;
  }

  // compteur anti-saturation (tâche planifiée, protégé par une clé dans la route)
  if (pathname === "/api/compteur" || pathname === "/api/compteur-libres" || pathname === "/api/carnet" || pathname === "/api/pepites") {
    return;
  }

  // calcul de nuit « Prête à partir / Fabriquée pour vous » (protégé par une clé dans la route)
  if (pathname === "/api/delai-fabrication") {
    return;
  }

  // décompte public des box restantes
  if (pathname === "/api/box-reste") {
    return;
  }

  // /box (maquette de la page « On n'en a jamais trop » — lien à montrer à l'équipe)
  if (pathname === "/box" || pathname.startsWith("/box/")) {
    return;
  }

  // /aura (page de la famille Aura — lien à montrer à l'équipe)
  if (pathname === "/aura" || pathname === "/aura-xs" || pathname === "/dernier-jour" || pathname === "/les-oubliees" || pathname === "/les-discretes" || pathname === "/refonte" || pathname === "/api/refonte" || pathname === "/catalogue-noel" || pathname === "/calendrier" || pathname === "/calendrier-essai" || pathname === "/calendrier-decembre" || pathname === "/calendrier-maison" || pathname === "/sertis-noel" || pathname === "/black-pass-neige" || pathname === "/droits-de-l-homme" || pathname === "/api/droits-homme" || pathname === "/avant-premiere" || pathname === "/email-hiver" || pathname.startsWith("/aura/")) {
    return;
  }

  // /guide (la mascotte qui guide les nouvelles clientes) + ses réponses
  if (pathname === "/guide" || pathname === "/api/guide" || pathname === "/api/guide/voix") {
    return;
  }

  // la fiche d'un bijou lue par le catalogue de Noël (lecture seule)
  if (pathname === "/api/catalogue-produits" || pathname === "/api/catalogue-liste") {
    return;
  }

  // les cases déjà ouvertes du calendrier de décembre (public, lecture seule)
  if (pathname === "/api/calendrier-jours") return;

  // le service qui prépare le panier du calendrier (prix calendrier appliqués par une remise)
  if (pathname === "/api/calendrier-panier") {
    return;
  }

  // le service qui prépare le panier de la Grande Valise
  if (pathname === "/api/valise-panier") {
    return;
  }

  // /valise (maquette de la page « La valise de Noël » — lien à montrer à l'équipe)
  if (pathname === "/valise" || pathname.startsWith("/valise/")) {
    return;
  }

  // /mix (offre 1 mini + 1 aura, -52%)
  if (pathname === "/mix" || pathname.startsWith("/mix/")) {
    return;
  }

  // /yarrow (page joaillerie Yarrow)
  if (pathname === "/yarrow" || pathname.startsWith("/yarrow/")) {
    return;
  }

  // /erable-kyoto (maquette de la page Érable de Kyoto)
  if (pathname === "/erable-kyoto" || pathname.startsWith("/erable-kyoto/")) {
    return;
  }
  // /noel-serti (page des 5 addons Noël serti 2026 — lien à montrer à l'équipe)
  if (pathname === "/noel-serti") {
    return;
  }

  // /chromaline (maquette de la page Chromaline — lien à montrer à l'équipe)
  if (pathname === "/chromaline" || pathname.startsWith("/chromaline/")) {
    return;
  }

  // /premiere-bague (maquette du guide « Ma première bague » pour les nouvelles clientes)
  if (pathname === "/premiere-bague" || pathname.startsWith("/premiere-bague/")) {
    return;
  }

  // /infinity (maquette de lancement de la boîte Infinity OO N°3 — lien à montrer à l'équipe)
  if (pathname === "/infinity" || pathname.startsWith("/infinity/")) {
    return;
  }

  // /xsmax (maquette de lancement de la base mood XS MAX — lien à montrer à l'équipe)
  if (pathname === "/xsmax" || pathname.startsWith("/xsmax/")) {
    return;
  }

  // /sondage (page publique pour clientes) — exclut /sondage/admin
  if (pathname === "/sondage" || (pathname.startsWith("/sondage/") && !pathname.startsWith("/sondage/admin"))) {
    return;
  }

  // /projet-joaillerie (formulaire public clientes) — exclut /projet-joaillerie/admin
  if (pathname === "/projet-joaillerie" || (pathname.startsWith("/projet-joaillerie/") && !pathname.startsWith("/projet-joaillerie/admin"))) {
    return;
  }

  // /motif (configurateur public clientes — « Créez votre bague en pierres ») — exclut /motif/admin
  if (pathname === "/motif" || (pathname.startsWith("/motif/") && !pathname.startsWith("/motif/admin"))) {
    return;
  }

  // /armoire (espace client public — Mon Armoire Mood) — exclut /armoire/admin (staff)
  if (pathname === "/armoire" || (pathname.startsWith("/armoire/") && !pathname.startsWith("/armoire/admin"))) {
    return;
  }

  // /quiz-garde-mood (quizz public clientes — « Quel garde-mood est fait pour toi ? »)
  if (pathname === "/quiz-garde-mood" || pathname.startsWith("/quiz-garde-mood/")) {
    return;
  }

  // /quiz (quizz public clientes — « Quel starter pack es-tu ? »)
  if (pathname === "/quiz" || pathname.startsWith("/quiz/")) {
    return;
  }

  // /pronostics (jeu-concours public clientes — Mondial 2026) — exclut /pronostics/admin (staff)
  if (pathname === "/pronostics" || (pathname.startsWith("/pronostics/") && !pathname.startsWith("/pronostics/admin"))) {
    return;
  }

  // /concours (Le Grand Concours Mood — page publique clientes). L'espace mood est protégé par code côté API.
  if (pathname === "/concours") {
    return;
  }

  // /carnet + son contenu : consultable sans login Google (on envoie le lien, la personne voit tout de suite).
  // L'écriture (créer/éditer les fiches) reste protégée dans /api/carnet lui-même (login + Amila uniquement).
  // L'onglet « Projet Icelea » a sa propre protection par code.
  if (pathname === "/carnet" || pathname === "/api/carnet-fiches" || pathname === "/api/carnet/icelea" || pathname === "/api/carnet/icelea-upload" || pathname === "/api/carnet/icelea-stock") {
    return;
  }

  if (!req.auth) {
    return NextResponse.redirect(new URL("/login", req.url));
  }

  // /pilotage-boutiques (achats des boutiques face aux ventes) → Philippe, Stéphanie, Fabienne
  if (pathname.startsWith("/pilotage-boutiques") || pathname.startsWith("/api/pilotage-boutiques")) {
    const email = req.auth.user?.email ?? "";
    if (!["philippe@yourmood.net", "stephanie@yourmood.net", "fabienne@yourmood.net"].includes(email)) {
      return new NextResponse("Accès non autorisé", { status: 403 });
    }
  }

  // /delais (assistant des délais) → Philippe uniquement
  if (pathname.startsWith("/delais") || pathname.startsWith("/api/delais")) {
    if ((req.auth.user?.email ?? "") !== "philippe@yourmood.net") {
      return new NextResponse("Accès non autorisé", { status: 403 });
    }
  }

  // /wineur (page) → restreint aux 4 utilisateurs autorisés
  // /api/wineur/* → exclu du middleware (appels internes depuis generate)
  //   mais la page /wineur qui les déclenche est elle protégée
  if (pathname.startsWith("/wineur")) {
    const email = req.auth.user?.email ?? "";
    if (!WINEUR_ALLOWED.has(email)) {
      return new NextResponse("Accès non autorisé", { status: 403 });
    }
  }
});

export const config = {
  matcher: [
    // Protect all routes except auth, login, gorgias webhook, shopify callback, public client perso pages, sondage public, and Next.js internals
    "/((?!api/auth|api/wineur|api/gorgias-webhook|api/orders-webhook|api/produits/shopify-callback|api/creer-demande|api/creer-cart-shopify|api/creer-argent-cart-shopify|api/design|api/design-argent|api/admin|api/quiz-submit|api/quiz-lead|api/quiz-garde-mood-lead|api/mood-lovers|api/sondage|api/pronostics/save|api/projet-joaillerie-submit|api/motif-submit|api/concours-submit|api/tirage-noel|api/concours-public|api/concours-list|api/concours-detail|api/concours-image|api/concours-action|api/concours-vote|api/armoire/verify|api/armoire/save|api/armoire/unlock|api/armoire/moodailles-list|api/armoire/play|jeu|admin|creer|creer-argent|aluminium|argent|sertissages|login|_next/static|_next/image|favicon.ico).*)",
  ],
};
