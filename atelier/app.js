// ============================================================
// Atelier — Horlogerie Haratyk
// Gestion des tickets de dépôt client
// Stack : Firebase Auth + Firestore, Cloudinary, Netlify Functions
// ============================================================

import { initializeApp } from "https://www.gstatic.com/firebasejs/10.12.2/firebase-app.js";
import {
  getAuth, signInWithEmailAndPassword, onAuthStateChanged, signOut
} from "https://www.gstatic.com/firebasejs/10.12.2/firebase-auth.js";
import {
  getFirestore, setDoc, collection, doc, addDoc, getDoc, getDocs, updateDoc, deleteDoc,
  query, where, orderBy, limit, onSnapshot, runTransaction,
  serverTimestamp, arrayUnion
} from "https://www.gstatic.com/firebasejs/10.12.2/firebase-firestore.js";

// ------------------------------------------------------------
// ⚠ CONFIG : copie ici le firebaseConfig de ton site boutique
// (le même projet Firebase — même Firestore)
// ------------------------------------------------------------
const firebaseConfig = {
  apiKey: "AIzaSyBdhXev9PvfrQIBKktIJJ58vEsP-Db-mpc",
  authDomain: "horlogerie-haratyk.firebaseapp.com",
  projectId: "horlogerie-haratyk",
  storageBucket: "horlogerie-haratyk.firebasestorage.app",
  messagingSenderId: "90184929449",
  appId: "1:90184929449:web:03bc08665e0577ac6399b8"
};

const CLOUDINARY_CLOUD = "dhdgbhuq8";
const CLOUDINARY_PRESET = "site web";

// Numéro de départ si le compteur n'existe pas encore (suit ta série 3XXX)
const NUMERO_DEPART = 3113;

const app = initializeApp(firebaseConfig);
const auth = getAuth(app);

// ------------------------------------------------------------
// Notification push sur les PC / téléphones du client pro
// (sans effet si le client n'est pas pro ou n'a pas activé les notifications)
// ------------------------------------------------------------
// En-têtes des appels aux fonctions Netlify : jeton du compte atelier
// (les fonctions d'email refusent tout appel qui ne vient pas de ce compte)
async function enTetesAtelier() {
  const h = { "Content-Type": "application/json" };
  try { if (auth.currentUser) h.Authorization = "Bearer " + await auth.currentUser.getIdToken(); } catch {}
  return h;
}

async function notifierPro(t, type) {
  if (!t || !t.clientPro) return;
  try {
    const jeton = await auth.currentUser.getIdToken();
    const r = await fetch("/.netlify/functions/notifier-pro", {
      method: "POST",
      headers: { "Content-Type": "application/json", Authorization: "Bearer " + jeton },
      body: JSON.stringify({ ticketId: t.id, type })
    });
    const res = await r.json().catch(() => ({}));
    if (r.ok && res.envoyes > 0) {
      setTimeout(() => toast(`🔔 Notification envoyée à ${t.clientNom} (${res.envoyes} appareil${res.envoyes > 1 ? "s" : ""})`), 1800);
    } else if (r.ok) {
      setTimeout(() => toast(`🔕 ${t.clientNom} n'a pas activé les notifications sur son espace pro`), 1800);
    } else {
      setTimeout(() => toast("🔕 Notification non envoyée : " + (res.error || "erreur " + r.status), true), 1800);
    }
  } catch (e) {
    console.warn("Notification pro non envoyée :", e);
  }
}
const db = getFirestore(app);

// ------------------------------------------------------------
// Statuts
// ------------------------------------------------------------
const STATUTS = [
  { id: "depose",       label: "Déposé" },
  { id: "diagnostic",   label: "En diagnostic" },
  { id: "devis_envoye", label: "Devis envoyé" },
  { id: "accepte",      label: "Devis accepté" },
  { id: "piece_attente", label: "Pièce en attente" },
  { id: "en_cours",     label: "En réparation" },
  { id: "pret",         label: "Prêt" },
  { id: "rendu",        label: "Rendu" },
  { id: "refuse",       label: "Devis refusé" }
];
const statutLabel = id => (STATUTS.find(s => s.id === id) || {}).label || id;

// ------------------------------------------------------------
// Petits helpers
// ------------------------------------------------------------
const $ = sel => document.querySelector(sel);
const $$ = sel => [...document.querySelectorAll(sel)];

function toast(msg, erreur = false) {
  const t = $("#toast");
  t.textContent = msg;
  t.classList.toggle("toast-erreur", erreur);
  t.hidden = false;
  clearTimeout(t._timer);
  t._timer = setTimeout(() => (t.hidden = true), 3500);
}

function fmtDate(ts) {
  if (!ts) return "—";
  const d = ts.toDate ? ts.toDate() : new Date(ts);
  return d.toLocaleDateString("fr-FR") + " " +
         d.toLocaleTimeString("fr-FR", { hour: "2-digit", minute: "2-digit" });
}

// Formatage téléphone : espaces tous les 2 chiffres, France (+33) par défaut
function fmtTel(brut) {
  if (!brut) return "";
  let n = String(brut).replace(/[^\d+]/g, "");
  // 9 chiffres sans 0 initial ni indicatif : numéro français saisi sans le 0
  if (/^[1-9]\d{8}$/.test(n)) n = "0" + n;
  // 0X XX XX XX XX
  if (/^0\d{9}$/.test(n)) return n.replace(/(\d{2})(?=\d)/g, "$1 ").trim();
  // +33 X XX XX XX XX
  if (/^(\+|00)33\d{9}$/.test(n)) {
    const reste = n.replace(/^(\+|00)33/, "");
    return "+33 " + reste[0] + " " + reste.slice(1).replace(/(\d{2})(?=\d)/g, "$1 ").trim();
  }
  // autre indicatif international : paires
  if (n.startsWith("+")) return n.replace(/(\d{2})(?=\d)/g, "$1 ").trim();
  return brut;
}

// Formatage en direct pendant la frappe : paires de chiffres au fil de l'eau
function fmtTelDirect(valeur) {
  let n = String(valeur).replace(/[^\d+]/g, "");
  if (n.startsWith("+33")) {
    const reste = n.slice(3, 12);
    return ("+33 " + (reste ? reste[0] + " " : "") +
      reste.slice(1).replace(/(\d{2})(?=\d)/g, "$1 ")).trim();
  }
  if (n.startsWith("+")) {
    return (n.slice(0, 3) + " " + n.slice(3).replace(/(\d{2})(?=\d)/g, "$1 ")).trim();
  }
  n = n.slice(0, 10);
  return n.replace(/(\d{2})(?=\d)/g, "$1 ").trim();
}

function brancherFormatTel(input) {
  input.addEventListener("input", () => {
    input.value = fmtTelDirect(input.value);
  });
  input.addEventListener("blur", () => {
    const f = fmtTel(input.value);
    if (f) input.value = f;
  });
}

function echap(s) {
  const div = document.createElement("div");
  div.textContent = s ?? "";
  return div.innerHTML;
}
const echapAttr = s => echap(s).replace(/"/g, "&quot;");

// ------------------------------------------------------------
// Auth
// ------------------------------------------------------------
console.log("Atelier app.js chargé — version 7.0");
const EMAIL_ADMIN = "haratykviktor@gmail.com";
window.addEventListener("error", e => {
  const el = document.getElementById("login-erreur");
  if (el) el.textContent = "Erreur JS : " + e.message;
});

$("#btn-login").addEventListener("click", async () => {
  $("#login-erreur").textContent = "Connexion en cours…";
  try {
    const cred = await signInWithEmailAndPassword(auth, $("#login-email").value.trim(), $("#login-mdp").value);
    if (cred.user.email === EMAIL_ADMIN) $("#login-erreur").textContent = "";
  } catch (e) {
    console.error("Erreur de connexion :", e.code, e.message);
    const messages = {
      "auth/invalid-credential": "Email ou mot de passe incorrect.",
      "auth/wrong-password": "Mot de passe incorrect.",
      "auth/user-not-found": "Aucun compte avec cet email.",
      "auth/invalid-email": "Format d'email invalide.",
      "auth/too-many-requests": "Trop de tentatives, réessaie dans quelques minutes.",
      "auth/network-request-failed": "Pas de connexion réseau vers Firebase.",
      "auth/invalid-api-key": "Config Firebase invalide (ancien fichier en cache ?)."
    };
    $("#login-erreur").textContent = messages[e.code] || ("Erreur : " + (e.code || e.message));
  }
});
$("#login-mdp").addEventListener("keydown", e => { if (e.key === "Enter") $("#btn-login").click(); });
$("#btn-logout").addEventListener("click", () => signOut(auth));

onAuthStateChanged(auth, user => {
  // L'atelier est réservé au compte admin : tout autre compte est éjecté
  if (user && user.email !== EMAIL_ADMIN) {
    signOut(auth);
    const err = $("#login-erreur");
    if (err) err.innerHTML = "Ce compte est un compte client professionnel.<br>Cet espace est r\u00e9serv\u00e9 \u00e0 l'atelier.<br>Votre espace de suivi : <a href='/pro/' style='color:var(--laiton)'>horlogerie-haratyk.fr/pro/</a>";
    return;
  }
  const login = $("#ecran-login");
  const appEl = $("#app");
  login.hidden = !!user;
  appEl.hidden = !user;
  // Forçage direct (contourne tout conflit CSS/cache)
  login.style.display = user ? "none" : "flex";
  appEl.style.display = user ? "block" : "none";
  if (user) {
    console.log("Connecté :", user.email);
    demarrerEcouteTickets();
  }
});

// ------------------------------------------------------------
// Navigation
// ------------------------------------------------------------
let modePro = false; // vue tickets : false = clients atelier, true = pros
let modePendule = false; // vue tickets : true = pendules uniquement

function montrerVue(nom) {
  $$(".vue").forEach(v => (v.hidden = true));
  $("#vue-" + nom).hidden = false;
  $$(".nav-btn").forEach(b => {
    const actif = b.dataset.vue === nom &&
      (nom !== "tickets" || ((b.dataset.pendule === "1") === modePendule
        && (modePendule || (b.dataset.pro === "1") === modePro)));
    b.classList.toggle("actif", actif);
  });
  if (nom === "tickets") {
    $("#tickets-titre").textContent = modePendule ? "Pendules" : (modePro ? "Tickets professionnels" : "Tickets atelier client");
    rendreListe();
  }
  $("#btn-atelier").classList.toggle("actif", nom === "bilan" || nom === "analyse");
  if (nom === "bilan") rendreBilan();
  if (nom === "analyse") ouvrirAnalyse();
  if (nom === "pieces") rendrePieces();
  if (nom === "reglages") { rendreTableHoraires(); rendreEditeursListes(); majBoutonNotifAtelier(); }
  window.scrollTo(0, 0);
}
$$(".nav-btn").forEach(b => b.addEventListener("click", () => {
  if (b.dataset.vue === "tickets") {
    modePendule = b.dataset.pendule === "1";
    modePro = b.dataset.pro === "1";
  }
  montrerVue(b.dataset.vue);
}));
$("#btn-retour").addEventListener("click", () => montrerVue("tickets"));
$("#btn-atelier").addEventListener("click", () => montrerVue("bilan"));

// ------------------------------------------------------------
// Pastilles (sélecteurs tactiles)
// ------------------------------------------------------------
function initPastilles(conteneurId, multi = false) {
  const c = document.getElementById(conteneurId);
  c.addEventListener("click", e => {
    const p = e.target.closest(".pastille");
    if (!p) return;
    if (multi) {
      p.classList.toggle("actif");
    } else {
      c.querySelectorAll(".pastille").forEach(x => x.classList.remove("actif"));
      p.classList.add("actif");
    }
  });
}
initPastilles("type-objet");
initPastilles("client-civilite");
brancherFormatTel($("#client-tel"));
initPastilles("etat-objet", true);
initPastilles("demande-client", true);

const pastilleVal = id => $("#" + id + " .pastille.actif")?.dataset.val || "";
const pastillesVals = id => $$("#" + id + " .pastille.actif").map(p => p.dataset.val);

// ------------------------------------------------------------
// Recherche client existant
// ------------------------------------------------------------
let clientChoisi = null;

// Fermer les suggestions dès qu'on clique/tape ailleurs
document.addEventListener("click", e => {
  if (!e.target.closest(".champ")) $("#client-suggestions").hidden = true;
});
document.addEventListener("focusin", e => {
  if (!e.target.closest(".champ")) $("#client-suggestions").hidden = true;
});
document.addEventListener("keydown", e => {
  if (e.key === "Escape") $("#client-suggestions").hidden = true;
});

// Afficher SIRET quand "professionnel" est coché
$("#client-pro").addEventListener("change", e => {
  $("#client-siret").hidden = !e.target.checked;
  $("#client-email2").hidden = !e.target.checked;
});

// Cache clients : une seule lecture Firestore par session,
// la recherche filtre ensuite en mémoire (0 lecture par frappe)
let cacheClients = null;
async function chargerClients() {
  if (cacheClients) return cacheClients;
  const snap = await getDocs(query(collection(db, "clients"), orderBy("nomMin"), limit(1000)));
  cacheClients = [];
  snap.forEach(d => cacheClients.push({ id: d.id, ...d.data() }));
  return cacheClients;
}

$("#client-recherche").addEventListener("input", async e => {
  const q$ = e.target.value.trim().toLowerCase();
  const box = $("#client-suggestions");
  if (q$.length < 2) { box.hidden = true; return; }
  const clients = await chargerClients();
  const resultats = clients.filter(c =>
    (c.nomMin || "").includes(q$) ||
    (c.tel || "").replace(/\s/g, "").includes(q$.replace(/\s/g, ""))
  );
  box.innerHTML = resultats.slice(0, 8).map(c =>
    `<div class="suggestion" data-id="${c.id}">${echap(c.nom)} — ${echap(fmtTel(c.tel) || "")}${c.pro ? " · PRO" : ""}</div>`
  ).join("") || `<div class="suggestion suggestion-vide">Aucun client trouvé</div>`;
  box.hidden = false;
  box.querySelectorAll(".suggestion[data-id]").forEach(el => {
    el.addEventListener("click", () => {
      const c = resultats.find(r => r.id === el.dataset.id);
      choisirClient(c);
    });
  });
});

function choisirClient(c) {
  clientChoisi = c;
  $("#client-suggestions").hidden = true;
  $("#client-recherche").value = "";
  $("#client-nouveau").hidden = true;
  $("#client-choisi").hidden = false;
  $("#client-choisi-nom").textContent = (c.civilite ? c.civilite + " " : "") + c.nom + (c.tel ? " — " + fmtTel(c.tel) : "") + (c.pro ? " · PRO" : "");
  // Rappeler la civilité sur les pastilles (modifiable si absente ou erronée)
  $$("#client-civilite .pastille").forEach(p => p.classList.toggle("actif", p.dataset.val === c.civilite));
  // Client pro : permettre de voir/compléter le 2e email (fiche mise à jour à la création)
  const zone = $("#client-choisi-emails");
  if (c.pro) {
    zone.hidden = false;
    $("#client-choisi-email1").value = c.email || "";
    $("#client-choisi-email2").value = c.email2 || "";
  } else {
    zone.hidden = true;
  }
}
$("#btn-client-changer").addEventListener("click", () => {
  clientChoisi = null;
  $("#client-choisi").hidden = true;
  $("#client-choisi-emails").hidden = true;
  $("#client-nouveau").hidden = false;
});

// ------------------------------------------------------------
// Photos → Cloudinary
// ------------------------------------------------------------
let photosDepot = [];

async function traiterPhotos(e) {
  for (const fichier of e.target.files) {
    const apercu = document.createElement("div");
    apercu.className = "photo-item photo-chargement";
    apercu.textContent = "⏳";
    $("#photos-apercu").appendChild(apercu);
    try {
      const url = await uploadCloudinary(fichier);
      photosDepot.push(url);
      apercu.className = "photo-item";
      apercu.innerHTML = `<img src="${url.replace("/upload/", "/upload/w_200,h_200,c_fill/")}" alt="photo dépôt">`;
    } catch {
      apercu.remove();
      toast("Échec de l'envoi d'une photo", true);
    }
  }
  e.target.value = "";
}
$("#photo-camera").addEventListener("change", traiterPhotos);
$("#photo-input").addEventListener("change", traiterPhotos);

// Compression avant envoi : max 1600px, JPEG qualité 80 %
// (une photo de tablette passe de ~4 Mo à ~300 Ko, largement
// suffisant pour documenter l'état d'une montre)
async function compresserImage(fichier, maxCote = 1600, qualite = 0.8) {
  try {
    const bitmap = await createImageBitmap(fichier);
    const ratio = Math.min(1, maxCote / Math.max(bitmap.width, bitmap.height));
    const larg = Math.round(bitmap.width * ratio);
    const haut = Math.round(bitmap.height * ratio);
    const canvas = document.createElement("canvas");
    canvas.width = larg;
    canvas.height = haut;
    canvas.getContext("2d").drawImage(bitmap, 0, 0, larg, haut);
    bitmap.close();
    const blob = await new Promise(res => canvas.toBlob(res, "image/jpeg", qualite));
    // si la compression échoue ou n'apporte rien, garder l'original
    return (blob && blob.size < fichier.size) ? blob : fichier;
  } catch {
    return fichier; // format non géré (HEIC exotique…) : envoi tel quel
  }
}

async function uploadCloudinary(fichier) {
  const image = await compresserImage(fichier);
  const fd = new FormData();
  fd.append("file", image);
  fd.append("upload_preset", CLOUDINARY_PRESET);
  const r = await fetch(`https://api.cloudinary.com/v1_1/${CLOUDINARY_CLOUD}/image/upload`, { method: "POST", body: fd });
  if (!r.ok) throw new Error("upload");
  const j = await r.json();
  return j.secure_url;
}

// ------------------------------------------------------------
// Création du ticket
// ------------------------------------------------------------
// ------------------------------------------------------------
// Dépôt multi-montres : chaque montre = un ticket, saisie en une fois
// ------------------------------------------------------------
let objetsLot = [];

function lireObjetCourant() {
  return {
    typeObjet: pastilleVal("type-objet"),
    marque: $("#objet-marque").value.trim(),
    modele: $("#objet-modele").value.trim(),
    numSerie: $("#objet-serie").value.trim(),
    etat: pastillesVals("etat-objet"),
    etatTexte: $("#etat-texte").value.trim(),
    demande: pastillesVals("demande-client").join(", "),
    demandeTexte: $("#demande-texte").value.trim(),
    photos: [...photosDepot]
  };
}

function viderObjetCourant() {
  ["objet-marque", "objet-modele", "objet-serie"].forEach(id => ($("#" + id).value = ""));
  $("#etat-texte").value = ""; $("#demande-texte").value = "";
  $$("#type-objet .pastille, #etat-objet .pastille, #demande-client .pastille")
    .forEach(p => p.classList.remove("actif"));
  $("#photos-apercu").innerHTML = "";
  photosDepot = [];
}

function rendreLot() {
  $("#lot-objets").innerHTML = objetsLot.map((o, i) => `
    <div class="lot-chip">
      <span>${i + 1}. ${echap([o.typeObjet, o.marque, o.modele].filter(Boolean).join(" "))}${o.numSerie ? " · " + echap(o.numSerie) : ""}</span>
      <button type="button" class="lot-suppr" data-i="${i}">✕</button>
    </div>`).join("");
  $$(".lot-suppr").forEach(b => b.addEventListener("click", () => {
    objetsLot.splice(parseInt(b.dataset.i), 1);
    rendreLot();
  }));
  const n = objetsLot.length;
  $("#btn-creer-ticket").textContent = n
    ? `Créer les ${n + 1} tickets de dépôt`
    : "Créer le ticket de dépôt";
}

$("#btn-ajouter-objet").addEventListener("click", () => {
  const o = lireObjetCourant();
  if (!o.typeObjet) return toast("Choisis le type d'objet", true);
  if (!o.demande) return toast("Choisis la demande du client", true);
  objetsLot.push(o);
  viderObjetCourant();
  rendreLot();
  toast("Montre " + objetsLot.length + " ajoutée — saisis la suivante");
  document.querySelector("#type-objet").scrollIntoView({ behavior: "smooth", block: "center" });
});

$("#btn-creer-ticket").addEventListener("click", async () => {
  const btn = $("#btn-creer-ticket");

  // Client : existant ou nouveau
  let client;
  if (clientChoisi) {
    client = { ...clientChoisi };
    client.civilite = pastilleVal("client-civilite") || client.civilite || "";
    client.adresse = clientChoisi.adresse || "";
    if (client.pro) {
      client.email = $("#client-choisi-email1").value.trim();
      client.email2 = $("#client-choisi-email2").value.trim();
    }
  } else {
    const nom = $("#client-nom").value.trim();
    const tel = fmtTel($("#client-tel").value.trim()) || $("#client-tel").value.trim();
    if (!nom || !tel) return toast("Nom et téléphone du client obligatoires", true);
    client = {
      nom, tel,
      civilite: pastilleVal("client-civilite"),
      adresse: $("#client-adresse").value.trim(),
      email: $("#client-email").value.trim(),
      email2: $("#client-pro").checked ? $("#client-email2").value.trim() : "",
      pro: $("#client-pro").checked,
      siret: $("#client-pro").checked ? $("#client-siret").value.trim() : "",
      nomMin: nom.toLowerCase()
    };
  }

  // Objets : ceux mis de côté + celui en cours de saisie s'il est entamé
  const objets = [...objetsLot];
  const courant = lireObjetCourant();
  const courantEntame = courant.typeObjet || courant.marque || courant.demande
    || courant.etat.length || courant.photos.length;
  if (courantEntame) {
    if (!courant.typeObjet) return toast("Choisis le type d'objet", true);
    if (!courant.demande) return toast("Choisis la demande du client", true);
    objets.push(courant);
  }
  if (!objets.length) return toast("Renseigne au moins une montre", true);

  btn.disabled = true;
  btn.textContent = "Création…";

  try {
    // Enregistrer le client s'il est nouveau, ou mettre à jour sa fiche
    let clientId = client.id;
    if (!clientId) {
      const ref = await addDoc(collection(db, "clients"), {
        ...client, createdAt: serverTimestamp()
      });
      clientId = ref.id;
      cacheClients = null;
    } else {
      const majClient = {};
      if (client.pro && (client.email !== clientChoisi.email || client.email2 !== clientChoisi.email2)) {
        majClient.email = client.email || "";
        majClient.email2 = client.email2 || "";
      }
      if (client.civilite !== (clientChoisi.civilite || "")) majClient.civilite = client.civilite;
      if (Object.keys(majClient).length) {
        await updateDoc(doc(db, "clients", clientId), majClient);
        cacheClients = null;
      }
    }

    const lotId = objets.length > 1 ? crypto.randomUUID() : null;
    const crees = [];

    for (const o of objets) {
      const numero = await prochainNumero();
      const ticket = {
        numero,
        clientId,
        clientNom: client.nom,
        clientCivilite: client.civilite || "",
        clientTel: client.tel,
        clientEmail: client.email || "",
        clientEmails: [client.email, client.email2].filter(Boolean).map(e => e.toLowerCase()),
        clientPro: !!client.pro,
        typeObjet: o.typeObjet,
        marque: o.marque,
        modele: o.modele,
        numSerie: o.numSerie,
        clientAdresse: client.adresse || "",
        etat: o.etat,
        etatTexte: o.etatTexte,
        demande: o.demande,
        demandeTexte: o.demandeTexte,
        photos: o.photos,
        pieces: [],
        notes: [],
        statut: "depose",
        historique: [{ statut: "depose", date: new Date().toISOString() }],
        notifie: false,
        ...(lotId ? { lot: lotId } : {}),
        createdAt: serverTimestamp(),
        updatedAt: serverTimestamp()
      };
      const ref = await addDoc(collection(db, "tickets"), ticket);
      crees.push({ id: ref.id, ...ticket, createdAt: new Date() });
    }

    toast(crees.length > 1
      ? `${crees.length} tickets créés (n° ${crees[0].numero} à ${crees[crees.length - 1].numero})`
      : `Ticket n° ${crees[0].numero} créé`);

    // Récapitulatif par email (remplace le ticket papier ; réimprimable depuis la fiche)
    const destinataires = [client.email, client.email2].filter(Boolean).join(", ");
    if (destinataires) {
      try {
        const r = await fetch("/.netlify/functions/send-depot", {
          method: "POST",
          headers: await enTetesAtelier(),
          body: JSON.stringify({
            email: destinataires,
            horaires: configAtelier.horaires,
            nom: client.nom,
            civilite: client.civilite || "",
            tickets: crees.map(t => ({
              numero: t.numero,
              objet: [t.typeObjet, t.marque, t.modele].filter(Boolean).join(" · "),
              numSerie: t.numSerie,
              etat: [...(t.etat || []), t.etatTexte].filter(Boolean).join(", "),
              demande: [t.demande, t.demandeTexte].filter(Boolean).join(" — ")
            }))
          })
        });
        toast(r.ok ? "Récapitulatif envoyé par email ✓" : "Tickets créés, mais échec de l'email", !r.ok);
      } catch {
        toast("Tickets créés, mais échec de l'email", true);
      }
    } else {
      toast("Pas d'email client — pense au ticket papier (bouton 🖨 sur la fiche)", true);
    }
    reinitFormDepot();
  } catch (e) {
    console.error(e);
    toast("Erreur lors de la création", true);
  } finally {
    btn.disabled = false;
    btn.textContent = "Créer le ticket de dépôt";
  }
});

async function prochainNumero() {
  const ref = doc(db, "compteurs", "tickets");
  return runTransaction(db, async tx => {
    const snap = await tx.get(ref);
    const valeur = snap.exists() ? snap.data().valeur + 1 : NUMERO_DEPART;
    tx.set(ref, { valeur });
    return valeur;
  });
}

function reinitFormDepot() {
  $$("#form-depot input[type=text], #form-depot input[type=tel], #form-depot input[type=email]").forEach(i => (i.value = ""));
  $$("#form-depot textarea").forEach(t => (t.value = ""));
  $$("#form-depot .pastille").forEach(p => p.classList.remove("actif"));
  $("#client-pro").checked = false;
  $("#client-siret").hidden = true;
  $("#client-email2").hidden = true;
  $("#photos-apercu").innerHTML = "";
  photosDepot = [];
  clientChoisi = null;
  $("#client-choisi").hidden = true;
  $("#client-choisi-emails").hidden = true;
  $("#client-nouveau").hidden = false;
  objetsLot = [];
  rendreLot();
}

// ------------------------------------------------------------
// Liste des tickets (temps réel)
// ------------------------------------------------------------
let tousTickets = [];
let filtreActif = "a_deviser";

const HORAIRES_DEFAUT = "Mercredi & jeudi 10h–18h · Samedi 10h–14h";
let configAtelier = { horaires: HORAIRES_DEFAUT };

async function chargerConfig() {
  try {
    const snap = await getDoc(doc(db, "config", "atelier"));
    if (snap.exists()) configAtelier = { horaires: HORAIRES_DEFAUT, ...snap.data() };
  } catch (e) { console.error("Config non chargée :", e); }
  rendreListesParametrees();
}

// ------------------------------------------------------------
// Listes paramétrables (Réglages) : fournisseurs, objets, états, demandes
// Stockées dans config/atelier — valeurs par défaut tant que rien n'est enregistré
// ------------------------------------------------------------
const LISTES_DEFAUT = {
  fournisseurs: ["Cousins UK", "Général Ressort", "Boley", "AliExpress", "Meranom", "Vostok-Watches24", "eBay"]
    .map(nom => ({ nom, site: "" })),
  typesObjet: ["Montre quartz", "Montre mécanique", "Montre automatique", "Pendule", "Autre"],
  etats: ["Verre rayé", "Verre fêlé/cassé", "Verre manquant", "Boîte rayée", "Bracelet usé",
          "Bracelet absent", "Couronne absente", "Ne fonctionne pas", "Traces d'oxydation"],
  demandes: ["Révision complète", "Changement de pile", "Réparation", "Devis / diagnostic",
             "Remplacement de mouvement", "Remplacement du verre", "Bracelet"]
};
const TYPE_PENDULE = "Pendule"; // alimente l'onglet Pendules : non supprimable

function lireListe(cle) {
  const v = configAtelier[cle];
  const brut = Array.isArray(v) ? v : LISTES_DEFAUT[cle];
  if (cle === "fournisseurs") {
    return brut.map(f => typeof f === "string" ? { nom: f, site: "" } : { nom: f.nom || "", site: f.site || "" })
               .filter(f => f.nom);
  }
  const liste = brut.filter(Boolean);
  if (cle === "typesObjet" && !liste.includes(TYPE_PENDULE)) liste.push(TYPE_PENDULE);
  return liste;
}

function listeFournisseurs() { return lireListe("fournisseurs"); }
function siteFournisseur(nom) {
  const f = listeFournisseurs().find(x => x.nom.toLowerCase() === String(nom || "").toLowerCase());
  if (!f || !f.site) return "";
  return /^https?:\/\//i.test(f.site) ? f.site : "https://" + f.site;
}

function rendrePastilles(id, valeurs) {
  const c = document.getElementById(id);
  if (!c) return;
  const actifs = new Set([...c.querySelectorAll(".pastille.actif")].map(p => p.dataset.val));
  c.innerHTML = valeurs.map(v =>
    `<button type="button" class="pastille ${actifs.has(v) ? "actif" : ""}" data-val="${echapAttr(v)}">${echap(v)}</button>`
  ).join("");
}

const CLE_DERNIER_FOURN = "atelier.dernierFournisseur";
function dernierFournisseur() {
  try { return localStorage.getItem(CLE_DERNIER_FOURN) || ""; } catch { return ""; }
}
function memoriserFournisseur(nom) {
  try { if (nom) localStorage.setItem(CLE_DERNIER_FOURN, nom); } catch {}
}

function rendreSelectsFournisseurs() {
  const fourn = listeFournisseurs();
  $$(".select-fournisseur").forEach(sel => {
    const courant = sel.value || dernierFournisseur();
    const noms = fourn.map(f => f.nom);
    const extra = courant && !noms.includes(courant) ? [courant] : [];
    sel.innerHTML = `<option value="">— Fournisseur —</option>` +
      [...noms, ...extra].map(n => `<option value="${echapAttr(n)}">${echap(n)}</option>`).join("");
    sel.value = courant;
  });
}

function rendreListesParametrees() {
  rendrePastilles("type-objet", lireListe("typesObjet"));
  rendrePastilles("etat-objet", lireListe("etats"));
  rendrePastilles("demande-client", lireListe("demandes"));
  rendreSelectsFournisseurs();
  rendreDevisPresets();
  if (!$("#vue-reglages").hidden) rendreEditeursListes();
}

async function sauverListe(cle, valeurs) {
  try {
    await setDoc(doc(db, "config", "atelier"), { [cle]: valeurs }, { merge: true });
    configAtelier[cle] = valeurs;
    rendreListesParametrees();
    return true;
  } catch (e) {
    console.error(e);
    toast(e.code === "permission-denied"
      ? "Règle Firestore manquante pour « config » — publie les règles"
      : "Erreur d'enregistrement", true);
    return false;
  }
}

function rendreEditeurPresets() {
  const zone = $("#cfg-devisPresets");
  if (!zone) return;
  const liste = lireDevisPresets();
  zone.innerHTML = liste.map((p, i) => `
    <div class="cfg-item cfg-preset" data-i="${i}">
      <div class="cfg-preset-vue">
        <span class="cfg-nom">${echap(p.nom)}${p.prix !== "" && p.prix != null ? ` <span class="pastille-prix">${parseFloat(p.prix)} €</span>` : ""}</span>
        <span class="cfg-preset-texte">${htmlDesignation(p.texte)}</span>
      </div>
      <span class="cfg-actions">
        <button type="button" class="cfg-btn preset-act" data-act="haut" data-i="${i}" title="Monter" ${i === 0 ? "disabled" : ""}>↑</button>
        <button type="button" class="cfg-btn preset-act" data-act="modif" data-i="${i}" title="Modifier">✎</button>
        <button type="button" class="cfg-btn cfg-suppr preset-act" data-act="suppr" data-i="${i}" title="Supprimer">✕</button>
      </span>
    </div>`).join("") || "<p class='liste-vide'>Aucun raccourci.</p>";
}

async function sauverPresets(liste) {
  const ok = await sauverListe("devisPresets", liste);
  if (ok) { rendreDevisPresets(); rendreEditeurPresets(); }
  return ok;
}
function lireFormPreset(form) {
  const nom = form.querySelector(".pf-nom").value.trim();
  const prixTxt = form.querySelector(".pf-prix").value.trim();
  const texte = form.querySelector(".pf-texte").value.replace(/\n{3,}/g, "\n\n").trim();
  return { nom, prix: prixTxt === "" ? "" : parseFloat(prixTxt), texte: texte || nom };
}

document.addEventListener("click", async e => {
  const b = e.target.closest(".preset-act, .pf-ajouter, .pf-enregistrer, .pf-annuler");
  if (!b) return;
  const liste = lireDevisPresets().map(p => ({ ...p }));
  if (b.classList.contains("pf-ajouter")) {
    const form = b.closest(".cfg-preset-form");
    const p = lireFormPreset(form);
    if (!p.nom) return toast("Indique le nom du bouton", true);
    liste.push(p);
    if (await sauverPresets(liste)) { form.querySelectorAll("input, textarea").forEach(x => (x.value = "")); toast("Raccourci ajouté ✓"); }
    return;
  }
  if (b.classList.contains("pf-annuler")) return rendreEditeurPresets();
  if (b.classList.contains("pf-enregistrer")) {
    const i = parseInt(b.dataset.i);
    const p = lireFormPreset(b.closest(".cfg-preset-form"));
    if (!p.nom) return toast("Indique le nom du bouton", true);
    liste[i] = p;
    if (await sauverPresets(liste)) toast("Raccourci modifié ✓");
    return;
  }
  const i = parseInt(b.dataset.i), act = b.dataset.act;
  if (act === "haut" && i > 0) {
    [liste[i - 1], liste[i]] = [liste[i], liste[i - 1]];
    await sauverPresets(liste);
  } else if (act === "suppr") {
    if (!confirm(`Supprimer le raccourci « ${liste[i].nom} » ?`)) return;
    liste.splice(i, 1);
    if (await sauverPresets(liste)) toast("Raccourci supprimé");
  } else if (act === "modif") {
    const p = liste[i];
    const item = b.closest(".cfg-preset");
    item.innerHTML = `
      <div class="cfg-preset-form" style="width:100%;margin:0">
        <input type="text" class="pf-nom" value="${echapAttr(p.nom)}" placeholder="Nom du bouton">
        <input type="number" class="pf-prix" value="${p.prix === "" || p.prix == null ? "" : p.prix}" placeholder="Prix €" step="0.01" min="0" inputmode="decimal">
        <textarea class="pf-texte" rows="4">${echap(p.texte || "")}</textarea>
        <span class="pf-boutons">
          <button type="button" class="btn-lien pf-annuler">annuler</button>
          <button type="button" class="btn btn-principal pf-enregistrer" data-i="${i}">Enregistrer</button>
        </span>
      </div>`;
    const ta = item.querySelector(".pf-texte");
    ajusterHauteur(ta);
    ta.addEventListener("input", () => ajusterHauteur(ta));
    item.querySelector(".pf-nom").focus();
  }
});

function rendreEditeursListes() {
  rendreEditeurPresets();
  ["fournisseurs", "typesObjet", "etats", "demandes"].forEach(cle => {
    const zone = document.getElementById("cfg-" + cle);
    if (!zone) return;
    const liste = lireListe(cle);
    zone.innerHTML = liste.map((item, i) => {
      const nom = cle === "fournisseurs" ? item.nom : item;
      const verrou = cle === "typesObjet" && nom === TYPE_PENDULE;
      const site = cle === "fournisseurs" && item.site
        ? `<a class="cfg-site" href="${echapAttr(siteFournisseur(item.nom))}" target="_blank" rel="noopener">${echap(item.site)}</a>` : "";
      return `<div class="cfg-item">
        <span class="cfg-nom">${echap(nom)}${verrou ? ' <span class="cfg-verrou" title="Utilisé par l\'onglet Pendules">🔒</span>' : ""}</span>
        ${site}
        <span class="cfg-actions">
          <button type="button" class="cfg-btn" data-cle="${cle}" data-i="${i}" data-act="haut" title="Monter" ${i === 0 ? "disabled" : ""}>↑</button>
          <button type="button" class="cfg-btn" data-cle="${cle}" data-i="${i}" data-act="modif" title="Modifier" ${verrou ? "disabled" : ""}>✎</button>
          <button type="button" class="cfg-btn cfg-suppr" data-cle="${cle}" data-i="${i}" data-act="suppr" title="Supprimer" ${verrou ? "disabled" : ""}>✕</button>
        </span>
      </div>`;
    }).join("") || `<p class="liste-vide">Liste vide.</p>`;
  });
}

document.addEventListener("click", async e => {
  const b = e.target.closest(".cfg-btn");
  if (!b || !b.dataset.cle) return;
  const cle = b.dataset.cle, i = parseInt(b.dataset.i), act = b.dataset.act;
  const liste = lireListe(cle).map(x => (typeof x === "object" ? { ...x } : x));
  const nomDe = x => (cle === "fournisseurs" ? x.nom : x);
  if (act === "haut" && i > 0) {
    [liste[i - 1], liste[i]] = [liste[i], liste[i - 1]];
  } else if (act === "suppr") {
    if (!confirm(`Retirer « ${nomDe(liste[i])} » de la liste ?\n(les tickets existants ne sont pas modifiés)`)) return;
    liste.splice(i, 1);
  } else if (act === "modif") {
    const nouveau = prompt("Nouveau nom :", nomDe(liste[i]));
    if (nouveau === null || !nouveau.trim()) return;
    if (cle === "fournisseurs") {
      liste[i].nom = nouveau.trim();
      const site = prompt("Site web (laisser vide si aucun) :", liste[i].site || "");
      if (site !== null) liste[i].site = site.trim();
    } else {
      liste[i] = nouveau.trim();
    }
  } else return;
  if (await sauverListe(cle, liste)) toast("Liste mise à jour ✓");
});

$$("[data-ajout]").forEach(b => b.addEventListener("click", async () => {
  const cle = b.dataset.ajout;
  const champ = $("#cfg-" + cle + "-nom");
  const nom = champ.value.trim();
  if (!nom) return toast("Indique un nom", true);
  const liste = lireListe(cle);
  const noms = liste.map(x => (cle === "fournisseurs" ? x.nom : x).toLowerCase());
  if (noms.includes(nom.toLowerCase())) return toast("« " + nom + " » existe déjà", true);
  if (cle === "fournisseurs") {
    liste.push({ nom, site: $("#cfg-fournisseurs-site").value.trim() });
  } else {
    liste.push(nom);
  }
  if (await sauverListe(cle, liste)) {
    champ.value = "";
    if (cle === "fournisseurs") $("#cfg-fournisseurs-site").value = "";
    toast("« " + nom + " » ajouté ✓");
  }
}));
$$(".cfg-ajout input").forEach(inp => inp.addEventListener("keydown", e => {
  if (e.key === "Enter") inp.closest(".cfg-ajout").querySelector("[data-ajout]").click();
}));

$("#btn-cfg-sauver")?.addEventListener("click", async () => {
  const horaires = $("#cfg-horaires").value.trim();
  if (!horaires) return toast("Les horaires ne peuvent pas être vides", true);
  try {
    await setDoc(doc(db, "config", "atelier"), { horaires }, { merge: true });
    configAtelier.horaires = horaires;
    toast("Horaires enregistrés ✓ (emails et tickets à jour)");
  } catch (e) {
    console.error(e);
    toast(e.code === "permission-denied"
      ? "Règle Firestore manquante pour « config » — publie les règles"
      : "Erreur d'enregistrement", true);
  }
});

const JOURS_FR = ["Lundi", "Mardi", "Mercredi", "Jeudi", "Vendredi", "Samedi", "Dimanche"];
const JOURS_DEFAUT = [
  { actif: false, debut: "10:00", fin: "18:00" },
  { actif: false, debut: "10:00", fin: "18:00" },
  { actif: true,  debut: "10:00", fin: "18:00" },
  { actif: true,  debut: "10:00", fin: "18:00" },
  { actif: false, debut: "10:00", fin: "18:00" },
  { actif: true,  debut: "10:00", fin: "14:00" },
  { actif: false, debut: "10:00", fin: "14:00" }
];

function heureCourte(h) {
  if (!h) return "";
  const [hh, mm] = h.split(":");
  return parseInt(hh) + "h" + (mm && mm !== "00" ? mm : "");
}

function genererPhraseHoraires(jours) {
  // Regrouper les jours ouverts par plage identique, dans l'ordre de la semaine
  const groupes = [];
  jours.forEach((j, i) => {
    if (!j.actif) return;
    const sig = j.debut + "|" + j.fin;
    const g = groupes.find(x => x.sig === sig);
    if (g) g.noms.push(JOURS_FR[i]);
    else groupes.push({ sig, noms: [JOURS_FR[i]], debut: j.debut, fin: j.fin });
  });
  if (!groupes.length) return "Sur rendez-vous";
  return groupes.map(g => {
    const noms = g.noms.length > 1
      ? g.noms.slice(0, -1).map((n, idx) => idx === 0 ? n : n.toLowerCase()).join(", ") + " & " + g.noms[g.noms.length - 1].toLowerCase()
      : g.noms[0];
    return `${noms} ${heureCourte(g.debut)}–${heureCourte(g.fin)}`;
  }).join(" · ");
}

function rendreTableHoraires() {
  const jours = (configAtelier.jours && configAtelier.jours.length === 7) ? configAtelier.jours : JOURS_DEFAUT;
  $("#tbl-horaires").innerHTML = jours.map((j, i) => `
    <div class="jour-ligne ${j.actif ? "" : "ferme"}" data-i="${i}">
      <span class="jour-nom">${JOURS_FR[i]}</span>
      <label class="case-option"><input type="checkbox" class="jour-actif" ${j.actif ? "checked" : ""}> ouvert</label>
      <input type="time" class="jour-debut" value="${j.debut}" ${j.actif ? "" : "disabled"}>
      <span class="tiret">→</span>
      <input type="time" class="jour-fin" value="${j.fin}" ${j.actif ? "" : "disabled"}>
    </div>`).join("");

  const majApercu = () => $("#apercu-horaires-txt").textContent = genererPhraseHoraires(lireTableHoraires());
  $$("#tbl-horaires input").forEach(inp => inp.addEventListener("change", () => {
    if (inp.classList.contains("jour-actif")) {
      const ligne = inp.closest(".jour-ligne");
      ligne.classList.toggle("ferme", !inp.checked);
      ligne.querySelectorAll('input[type="time"]').forEach(t => t.disabled = !inp.checked);
    }
    majApercu();
  }));
  majApercu();
}

function lireTableHoraires() {
  return $$("#tbl-horaires .jour-ligne").map(l => ({
    actif: l.querySelector(".jour-actif").checked,
    debut: l.querySelector(".jour-debut").value || "10:00",
    fin: l.querySelector(".jour-fin").value || "18:00"
  }));
}

$("#btn-horaires-sauver").addEventListener("click", async () => {
  const jours = lireTableHoraires();
  const horaires = genererPhraseHoraires(jours);
  try {
    await setDoc(doc(db, "config", "atelier"), { jours, horaires }, { merge: true });
    configAtelier.jours = jours;
    configAtelier.horaires = horaires;
    toast("Horaires enregistrés ✓ — " + horaires);
  } catch (e) {
    console.error(e);
    toast(e.code === "permission-denied"
      ? "Règle Firestore manquante pour « config » — publie les règles"
      : "Erreur d'enregistrement", true);
  }
});

$("#btn-reglages").addEventListener("click", () => montrerVue("reglages"));

let filtreMoisInit = false;
function initFiltreMois() {
  if (filtreMoisInit) return;
  filtreMoisInit = true;
  const sel = $("#filtre-mois");
  const opts = ['<option value="">Tous les mois</option>'];
  const now = new Date();
  for (let i = 0; i < 12; i++) {
    const d = new Date(now.getFullYear(), now.getMonth() - i, 1);
    opts.push(`<option value="${d.getFullYear()}-${d.getMonth()}">${MOIS_FR[d.getMonth()]} ${d.getFullYear()}</option>`);
  }
  sel.innerHTML = opts.join("");
  sel.addEventListener("change", rendreListe);
}

function moisRestitution(t) {
  const d = dateStatut(t, "rendu") || (t.factureDate ? new Date(t.factureDate) : null);
  return d ? d.getFullYear() + "-" + d.getMonth() : null;
}

let ventesLibres = [];
let commandesLibres = [];
let facturesFourn = [];

function demarrerEcoutesAnnexes() {
  chargerConfig();
  onSnapshot(collection(db, "ventes"), snap => {
    ventesLibres = [];
    snap.forEach(d => ventesLibres.push({ id: d.id, ...d.data() }));
    if (!$("#vue-bilan").hidden) rendreBilan();
  }, err => {
    console.error("Lecture ventes refusée :", err);
    toast("Lecture « ventes » refusée — règles Firestore à publier puis recharger", true);
  });
  onSnapshot(collection(db, "commandes"), snap => {
    commandesLibres = [];
    // La collection « commandes » contient aussi les achats de la boutique (Stripe) :
    // on ne garde que les fournitures de l'atelier
    snap.forEach(d => {
      const c = d.data();
      if (c.sessionId || c.montreId || c.paymentIntent || !c.designation) return;
      commandesLibres.push({ id: d.id, ...c });
    });
    if (!$("#vue-bilan").hidden) rendreBilan();
    majBadgePieces();
    if (!$("#vue-pieces").hidden) rendrePieces();
  });
  onSnapshot(collection(db, "factures"), snap => {
    facturesFourn = [];
    snap.forEach(d => facturesFourn.push({ id: d.id, ...d.data() }));
    if (!$("#vue-bilan").hidden) rendreBilan();
  }, err => {
    console.error("Lecture factures refusée :", err);
    toast("Lecture « factures » refusée — ajoute la règle Firestore puis recharge", true);
  });
}

function demarrerEcouteTickets() {
  demarrerEcoutesAnnexes();
  const q$ = query(collection(db, "tickets"), orderBy("createdAt", "desc"), limit(500));
  onSnapshot(q$, snap => {
    tousTickets = [];
    snap.forEach(d => tousTickets.push({ id: d.id, ...d.data() }));
    rendreListe();
    // Arrivée depuis une notification : ?t=<id du ticket>
    if (ticketDemandeNotif && tousTickets.some(t => t.id === ticketDemandeNotif)) {
      const id = ticketDemandeNotif;
      ticketDemandeNotif = null;
      history.replaceState(null, "", location.pathname);
      setTimeout(() => ouvrirFiche(id), 0);
    }
    const actifs = t => !["rendu"].includes(t.statut);
    const nClient = tousTickets.filter(t => !t.clientPro && actifs(t)).length;
    const nPro = tousTickets.filter(t => t.clientPro && actifs(t)).length;
    $("#badge-client").textContent = nClient;
    $("#badge-client").hidden = nClient === 0;
    $("#badge-pro").textContent = nPro;
    $("#badge-pro").hidden = nPro === 0;
    if (!$("#vue-bilan").hidden) rendreBilan();
    if (!$("#vue-analyse").hidden) rendreAnalyse();
    majBadgePieces();
    if (!$("#vue-pieces").hidden) rendrePieces();
    // rafraîchir la fiche ouverte si besoin
    if (ticketOuvert) {
      const maj = tousTickets.find(t => t.id === ticketOuvert.id);
      if (maj) { ticketOuvert = maj; rendreFiche(); }
    }
  });
}

$$(".filtre").forEach(f => f.addEventListener("click", () => {
  $$(".filtre").forEach(x => x.classList.remove("actif"));
  f.classList.add("actif");
  filtreActif = f.dataset.statut;
  rendreListe();
}));
$("#tickets-recherche").addEventListener("input", rendreListe);

// ============================================================
// PIÈCES : à remplacer → à commander → commandée (en attente) → reçue / installée
// ============================================================
const ETATS_PIECE = [
  { id: "a_remplacer", label: "À remplacer",              court: "À remplacer",   icone: "🔧", couleur: "var(--texte-2)",   suivant: "a_commander", action: "📦 À commander" },
  { id: "a_commander", label: "À commander",              court: "À commander",   icone: "📦", couleur: "#E09A4E",          suivant: "commandee",   action: "🛒 Commandée" },
  { id: "commandee",   label: "En attente de livraison",  court: "Commandée",     icone: "🚚", couleur: "var(--acier-bleu)", suivant: "recue",       action: "✓ Reçue" },
  { id: "recue",       label: "Reçues / installées",      court: "Reçue",         icone: "✓",  couleur: "var(--emauxvert)", suivant: null,          action: "" }
];
const etatInfo = id => ETATS_PIECE.find(e => e.id === id) || ETATS_PIECE[0];
// Compatibilité : anciennes pièces sans « etat »
const etatPiece = p => p.etat || (p.aCommander ? "a_commander" : "recue");
const etatLibre = c => c.etat || (c.recu ? "recue" : "a_commander");

function selectEtatPiece(etat, attrs, classe) {
  const e = etatInfo(etat);
  return `<select class="etat-piece ${classe}" ${attrs} style="--c:${e.couleur}" title="Statut de la pièce">
    ${ETATS_PIECE.map(x => `<option value="${x.id}" ${x.id === etat ? "selected" : ""}>${x.court}</option>`).join("")}
  </select>`;
}

const JOURS_RECUES = 30; // les pièces reçues restent visibles 30 jours
function recente(iso) { return iso && (Date.now() - new Date(iso).getTime()) < JOURS_RECUES * 864e5; }

// Toutes les pièces suivies (tickets en cours + fournitures atelier)
function toutesLesPieces() {
  const liste = [];
  tousTickets.forEach(t => {
    const actif = !["rendu", "refuse"].includes(t.statut);
    (t.pieces || []).forEach((p, i) => {
      const etat = etatPiece(p);
      if (etat === "recue" ? (p.dateRecue ? recente(p.dateRecue) : actif) : actif) {
        liste.push({ cle: t.id + "#" + i, t, p, i, etat });
      }
    });
  });
  commandesLibres.forEach(c => {
    const etat = etatLibre(c);
    if (etat !== "recue" || recente(c.dateRecue)) liste.push({ cle: "L#" + c.id, libre: c, p: c, etat });
  });
  return liste;
}

function comptesPieces() {
  const c = Object.fromEntries(ETATS_PIECE.map(e => [e.id, 0]));
  toutesLesPieces().forEach(x => c[x.etat]++);
  return c;
}

function majBadgePieces() {
  const c = comptesPieces();
  const n = c.a_commander;
  const b = $("#badge-pieces");
  if (!b) return;
  b.textContent = n;
  b.hidden = !n;
}

// Change le statut d'une ou plusieurs pièces d'un ticket (+ statut du ticket si pertinent)
async function changerEtatPieces(t, indices, etat) {
  const maintenant = new Date().toISOString();
  const pieces = (t.pieces || []).map((p, i) => {
    if (!indices.includes(i)) return p;
    const { aCommander, ...reste } = p;
    const n = { ...reste, etat };
    if (etat === "commandee" && !n.dateCommande) n.dateCommande = maintenant;
    if (etat === "recue") n.dateRecue = maintenant;
    if (etat === "a_remplacer" || etat === "a_commander") { delete n.dateCommande; delete n.dateRecue; }
    if (etat === "commandee") delete n.dateRecue;
    return n;
  });
  const maj = { pieces, updatedAt: serverTimestamp() };
  let info = "";
  // Pièce commandée sur une montre en réparation → ticket « Pièce en attente »
  if (etat === "commandee" && ["accepte", "en_cours"].includes(t.statut)) {
    maj.statut = "piece_attente";
    maj.historique = arrayUnion({ statut: "piece_attente", date: maintenant });
    info = " · ticket passé en « Pièce en attente »";
  }
  // Plus aucune pièce en attente → retour « En réparation »
  if (t.statut === "piece_attente" && pieces.every(p => ["recue", "a_remplacer"].includes(etatPiece(p)))) {
    maj.statut = "en_cours";
    maj.historique = arrayUnion({ statut: "en_cours", date: maintenant });
    info = " · ticket repassé « En réparation »";
  }
  try {
    await updateDoc(doc(db, "tickets", t.id), maj);
    toast(`${indices.length > 1 ? indices.length + " pièces" : "Pièce"} : ${etatInfo(etat).court.toLowerCase()} ✓${info}`);
    if (maj.statut === "piece_attente") notifierPro(t, "piece");
  } catch (e) {
    console.error(e);
    toast("Erreur de mise à jour de la pièce", true);
  }
}

async function changerEtatLibre(c, etat) {
  const maj = { etat, recu: etat === "recue" };
  if (etat === "commandee" && !c.dateCommande) maj.dateCommande = new Date().toISOString();
  if (etat === "recue") maj.dateRecue = new Date().toISOString();
  await updateDoc(doc(db, "commandes", c.id), maj);
  toast("Fourniture : " + etatInfo(etat).court.toLowerCase() + " ✓");
}

async function changerEtatItems(items, etat) {
  // regroupe par ticket pour une seule écriture par ticket
  const parTicket = {};
  for (const x of items) {
    if (x.libre) await changerEtatLibre(x.libre, etat);
    else (parTicket[x.t.id] = parTicket[x.t.id] || { t: x.t, ind: [] }).ind.push(x.i);
  }
  for (const { t, ind } of Object.values(parTicket)) await changerEtatPieces(t, ind, etat);
}

let ongletPieces = "a_commander";
let piecesIndex = {};

function depuisJours(iso) {
  if (!iso) return null;
  return Math.floor((Date.now() - new Date(iso).getTime()) / 864e5);
}

function cartePieceHtml(x) {
  const e = etatInfo(x.etat);
  const t = x.t;
  const montre = t ? [t.typeObjet, t.marque, t.modele].filter(Boolean).join(" · ") : "";
  const jCmd = depuisJours(x.p.dateCommande);
  const dates = x.etat === "commandee" && jCmd !== null
    ? `<span class="pc-attente ${jCmd >= 14 ? "long" : ""}">commandée ${jCmd === 0 ? "aujourd'hui" : jCmd === 1 ? "hier" : "il y a " + jCmd + " j"}</span>`
    : x.etat === "recue" && x.p.dateRecue ? `<span class="pc-date">reçue le ${new Date(x.p.dateRecue).toLocaleDateString("fr-FR")}</span>` : "";
  const fourn = x.p.fournisseur
    ? `<span class="pc-fourn">${echap(x.p.fournisseur)}</span>`
    : `<select class="bilan-select pc-choix-fourn" data-cle="${echapAttr(x.cle)}"><option value="">— choisir le fournisseur —</option>${listeFournisseurs().map(f => `<option value="${echapAttr(f.nom)}">${echap(f.nom)}</option>`).join("")}</select>`;
  return `
  <div class="piece-carte" style="--c:${e.couleur}">
    ${t ? vignetteTicket(t) : `<div class="tc-photo tc-photo-vide">🛠</div>`}
    <div class="pc-corps">
      <div class="pc-piece">${echap(x.p.designation)}${x.p.ref ? ` <span class="pc-ref">${echap(x.p.ref)}</span>` : ""}</div>
      <div class="pc-montre">
        ${t ? `<button type="button" class="pc-ticket" data-ticket="${t.id}">N° ${t.numero}</button> ${echap(t.clientNom)}${t.clientPro ? ' <span class="tag-pro">PRO</span>' : ""} — ${echap(montre)}`
            : `<span class="cmd-libre-tag">ATELIER</span> fourniture ajoutée le ${new Date(x.libre.date).toLocaleDateString("fr-FR")}`}
      </div>
      <div class="pc-meta">${fourn}${dates}${x.p.prix ? `<span class="pc-prix">${eur(parseFloat(x.p.prix) || 0)}</span>` : ""}</div>
    </div>
    <div class="pc-actions">
      ${e.suivant ? `<button type="button" class="btn btn-secondaire pc-suivant" data-cle="${echapAttr(x.cle)}">${e.action}</button>` : ""}
      ${selectEtatPiece(x.etat, `data-cle="${echapAttr(x.cle)}"`, "pc-etat")}
      ${x.libre ? `<button type="button" class="pc-suppr" data-cle="${echapAttr(x.cle)}" title="Supprimer cette fourniture">🗑</button>` : ""}
    </div>
  </div>`;
}

function rendrePieces() {
  const tout = toutesLesPieces();
  piecesIndex = Object.fromEntries(tout.map(x => [x.cle, x]));
  const cpt = Object.fromEntries(ETATS_PIECE.map(e => [e.id, 0]));
  tout.forEach(x => cpt[x.etat]++);

  $("#pieces-etapes").innerHTML = ETATS_PIECE.map((e, i) => `
    <button type="button" class="flux-etape ${ongletPieces === e.id ? "actif" : ""}" data-etat="${e.id}" style="--c:${e.couleur}">
      <span class="flux-libelle">${e.icone} ${e.label}</span>
      <span class="flux-n">${cpt[e.id]}</span>
    </button>${i < ETATS_PIECE.length - 1 ? '<span class="flux-fleche">›</span>' : ""}`).join("");
  $$("#pieces-etapes .flux-etape").forEach(b => b.addEventListener("click", () => {
    ongletPieces = b.dataset.etat;
    rendrePieces();
  }));

  const rech = $("#pieces-recherche").value.trim();
  const champsPiece = x => [x.p.designation, x.p.ref, x.p.fournisseur, x.t && x.t.numero, x.t && x.t.clientNom,
    x.t && x.t.marque, x.t && x.t.modele, x.libre && "atelier"];
  let liste = tout.filter(x => x.etat === ongletPieces);
  let ailleursP = 0;
  if (rech) {
    ailleursP = tout.filter(x => x.etat !== ongletPieces && contientMots(champsPiece(x), rech)).length;
    liste = liste.filter(x => contientMots(champsPiece(x), rech));
  }

  // Regroupement : par fournisseur pour commander / attendre, par montre sinon
  const parFourn = ["a_commander", "commandee"].includes(ongletPieces);
  const groupes = {};
  liste.forEach(x => {
    const cle = parFourn ? (x.p.fournisseur || "Fournisseur non renseigné")
                         : (x.t ? "T" + x.t.id : "Fournitures atelier");
    (groupes[cle] = groupes[cle] || []).push(x);
  });
  const cles = Object.keys(groupes).sort((a, b) => {
    if (a === "Fournisseur non renseigné") return 1;
    if (b === "Fournisseur non renseigné") return -1;
    if (!parFourn) return (groupes[b][0].t?.numero || 0) - (groupes[a][0].t?.numero || 0);
    return a.localeCompare(b);
  });

  const vide = {
    a_remplacer: "Aucune pièce à remplacer. Ajoute les pièces depuis la fiche d'un ticket (section Pièces).",
    a_commander: "Rien à commander pour le moment 👍",
    commandee: "Aucune commande en attente de livraison.",
    recue: `Aucune pièce reçue ces ${JOURS_RECUES} derniers jours.`
  };

  $("#pieces-contenu").innerHTML = (rech ? `<div class="recherche-info">${liste.length} résultat${liste.length > 1 ? "s" : ""} dans « ${etatInfo(ongletPieces).label} »${ailleursP ? ` · ${ailleursP} autre${ailleursP > 1 ? "s" : ""} dans d'autres étapes (touche l'étape en haut)` : ""}</div>` : "") +
    (cles.map(cle => {
      const items = groupes[cle];
      let titre;
      if (parFourn) {
        const site = siteFournisseur(cle);
        titre = `<span class="pg-nom">${echap(cle)}</span><span class="pg-n">${items.length} pièce${items.length > 1 ? "s" : ""}</span>
          ${site ? `<a class="cmd-site" href="${echapAttr(site)}" target="_blank" rel="noopener">↗ commander</a>` : ""}
          ${`<span class="pg-actions">
            <button type="button" class="btn-lien pg-copier" data-groupe="${echapAttr(cle)}">📋 Copier la liste</button>
            ${ongletPieces === "a_commander" ? `<button type="button" class="btn btn-secondaire pg-tout" data-groupe="${echapAttr(cle)}" data-etat="commandee">🛒 Tout commandé</button>` : ""}
            ${ongletPieces === "commandee" ? `<button type="button" class="btn btn-secondaire pg-tout" data-groupe="${echapAttr(cle)}" data-etat="recue">✓ Tout reçu</button>` : ""}
          </span>`}`;
      } else {
        const t = items[0].t;
        titre = t
          ? `<button type="button" class="pc-ticket" data-ticket="${t.id}">N° ${t.numero}</button><span class="pg-nom">${echap(t.clientNom)}</span><span class="pg-n">${echap([t.marque, t.modele].filter(Boolean).join(" ") || t.typeObjet || "")} · ${statutLabel(t.statut)}</span>`
          : `<span class="pg-nom">Fournitures atelier</span>`;
      }
      return `<div class="pieces-groupe"><div class="pg-tete">${titre}</div>${items.map(cartePieceHtml).join("")}</div>`;
    }).join("") || `<p class="liste-vide pieces-vide">${rech ? "Aucune pièce ne correspond." : vide[ongletPieces]}</p>`);

  window.__piecesGroupes = groupes;
}

// Délégation des actions de la page Pièces
document.addEventListener("click", async e => {
  if (!e.target.closest("#vue-pieces")) return;
  const tk = e.target.closest(".pc-ticket");
  if (tk) return ouvrirFiche(tk.dataset.ticket);
  const suiv = e.target.closest(".pc-suivant");
  if (suiv) {
    const x = piecesIndex[suiv.dataset.cle];
    if (x) { suiv.disabled = true; await changerEtatItems([x], etatInfo(x.etat).suivant); }
    return;
  }
  const sup = e.target.closest(".pc-suppr");
  if (sup) {
    const x = piecesIndex[sup.dataset.cle];
    if (x && x.libre && confirm(`Supprimer « ${x.libre.designation} » ?`)) {
      await deleteDoc(doc(db, "commandes", x.libre.id));
      toast("Fourniture supprimée");
    }
    return;
  }
  const tout = e.target.closest(".pg-tout");
  if (tout) {
    const items = (window.__piecesGroupes || {})[tout.dataset.groupe] || [];
    const etat = tout.dataset.etat;
    if (!items.length || !confirm(`Marquer ${items.length} pièce(s) de ${tout.dataset.groupe} comme « ${etatInfo(etat).court.toLowerCase()} » ?`)) return;
    tout.disabled = true;
    await changerEtatItems(items, etat);
    return;
  }
  const cop = e.target.closest(".pg-copier");
  if (cop) {
    const items = (window.__piecesGroupes || {})[cop.dataset.groupe] || [];
    const texte = items.map(x => "- " + x.p.designation + (x.p.ref ? " — réf. " + x.p.ref : "")
      + (x.t ? " (ticket " + x.t.numero + ")" : "")).join("\n");
    try { await navigator.clipboard.writeText(texte); toast("Liste copiée ✓ — colle-la dans ta commande"); }
    catch { prompt("Copie la liste :", texte.replace(/\n/g, " | ")); }
  }
});
document.addEventListener("change", async e => {
  if (!e.target.closest("#vue-pieces")) return;
  const sel = e.target.closest(".pc-etat");
  if (sel) {
    const x = piecesIndex[sel.dataset.cle];
    if (x) await changerEtatItems([x], sel.value);
    return;
  }
  const f = e.target.closest(".pc-choix-fourn");
  if (f && f.value) {
    const x = piecesIndex[f.dataset.cle];
    if (!x) return;
    if (x.libre) await updateDoc(doc(db, "commandes", x.libre.id), { fournisseur: f.value });
    else {
      const pieces = (x.t.pieces || []).map((p, i) => (i === x.i ? { ...p, fournisseur: f.value } : p));
      await updateDoc(doc(db, "tickets", x.t.id), { pieces, updatedAt: serverTimestamp() });
    }
    memoriserFournisseur(f.value);
    toast("Fournisseur : " + f.value + " ✓");
  }
});
$("#pieces-recherche").addEventListener("input", rendrePieces);

// Vignette photo sur les cartes (clic = photo en grand, sans ouvrir la fiche)
function vignetteTicket(t) {
  const u = t.photos && t.photos[0];
  if (!u) return `<div class="tc-photo tc-photo-vide">${t.typeObjet === TYPE_PENDULE ? "🕰" : "⌚"}</div>`;
  const plus = t.photos.length > 1 ? `<span class="tc-photo-n">${t.photos.length}</span>` : "";
  return `<a class="tc-photo" href="${echapAttr(u)}" target="_blank" rel="noopener" title="Voir la photo">
    <img src="${echapAttr(u.replace("/upload/", "/upload/w_160,h_160,c_fill/"))}" alt="" loading="lazy">${plus}</a>`;
}

// Groupes de statuts pour les filtres de la liste
const FILTRES = {
  a_deviser:    t => ["depose", "diagnostic"].includes(t.statut),
  devis_envoye: t => t.statut === "devis_envoye",
  accepte:      t => ["accepte", "piece_attente", "en_cours"].includes(t.statut),
  pret:         t => t.statut === "pret",
  rendu:        t => t.statut === "rendu" && !t.facture && montantTicket(t) > 0,
  facture:      t => !!t.facture,
  refuse:       t => t.statut === "refuse",
  tous:         () => true
};

// Chiffres seuls, format national : "+33 6 12…" / "0033…" → "06 12…"
function chiffresTel(s) {
  const brut = String(s || "").trim();
  let n = brut.replace(/\D/g, "");
  if (brut.startsWith("+33") || n.startsWith("0033")) n = "0" + n.replace(/^(00)?33/, "");
  else if (n.startsWith("33") && n.length === 11) n = "0" + n.slice(2);
  return n;
}

// Texte normalisé pour la recherche : sans accents, minuscules, tirets/apostrophes → espaces
function normRech(v) {
  return String(v ?? "").normalize("NFD").replace(/[\u0300-\u036f]/g, "")
    .toLowerCase().replace(/[-'’.,/]/g, " ").replace(/\s+/g, " ").trim();
}
// Tous les mots tapés doivent apparaître, dans n'importe quel ordre
function contientMots(champs, rech) {
  const texte = " " + champs.map(normRech).join(" ") + " ";
  return normRech(rech).split(" ").filter(Boolean).every(m => texte.includes(m));
}

function correspondRecherche(t, rech) {
  const chiffres = chiffresTel(rech);
  // 3 chiffres ou plus : recherche téléphone (+ numéro de ticket)
  if (chiffres.length >= 3 && /^[\d\s.+()-]+$/.test(rech)) {
    const sansZero = chiffres.replace(/^0/, "");
    const tel = chiffresTel(t.clientTel);
    return String(t.numero).includes(chiffres) || tel.includes(chiffres) || (sansZero.length >= 3 && tel.includes(sansZero));
  }
  return contientMots([t.numero, t.clientCivilite, t.clientNom, t.marque, t.modele, t.numSerie,
    t.contremarque, t.clientEmail, t.typeObjet, t.clientAdresse], rech);
}

function rendreListe() {
  initFiltreMois();
  const rech = $("#tickets-recherche").value.trim().toLowerCase();
  const base = modePendule
    ? tousTickets.filter(t => t.typeObjet === TYPE_PENDULE)
    : tousTickets.filter(t => !!t.clientPro === modePro && t.typeObjet !== TYPE_PENDULE);

  let liste;
  const info = $("#recherche-info");
  if (rech) {
    // Recherche limitée à l'onglet (Client / Pro / Pendules) ET à l'état sélectionné
    const filtre = FILTRES[filtreActif] || FILTRES.tous;
    liste = base.filter(filtre).filter(t => correspondRecherche(t, rech));
    const ailleurs = filtreActif === "tous" ? 0
      : base.filter(t => !filtre(t) && correspondRecherche(t, rech)).length;
    const nomFiltre = ($(`.filtre[data-statut="${filtreActif}"]`)?.childNodes[0]?.textContent || "").trim();
    info.hidden = false;
    info.innerHTML = `${liste.length} résultat${liste.length > 1 ? "s" : ""} dans « ${echap(nomFiltre)} »`
      + (liste.length && new Set(liste.map(t => t.clientId || t.clientNom)).size === 1
          ? ` — <b>${echap(liste[0].clientNom)}</b> · ${echap(fmtTel(liste[0].clientTel))}` : "")
      + (ailleurs ? ` · <button type="button" class="btn-lien" id="rech-voir-tous">${ailleurs} autre${ailleurs > 1 ? "s" : ""} dans d'autres états → voir dans « Tous »</button>` : "");
    $("#rech-voir-tous")?.addEventListener("click", () => {
      filtreActif = "tous";
      $$(".filtre").forEach(x => x.classList.toggle("actif", x.dataset.statut === "tous"));
      rendreListe();
    });
  } else {
    info.hidden = true;
    liste = base.filter(FILTRES[filtreActif] || FILTRES.tous);
  }

  const selMois = $("#filtre-mois");
  selMois.hidden = !["rendu", "facture"].includes(filtreActif);
  if (!selMois.hidden && selMois.value) {
    liste = liste.filter(t => moisRestitution(t) === selMois.value);
  }

  const comptes = {};
  Object.keys(FILTRES).forEach(k => (comptes[k] = base.filter(FILTRES[k]).length));
  $$(".filtre-n").forEach(el => {
    const n = comptes[el.dataset.n];
    el.textContent = n || "";
    el.hidden = !n;
  });
  // Le filtre « Refusés » n'apparaît que s'il y a des montres à rendre
  const btnRefuse = $('.filtre[data-statut="refuse"]');
  btnRefuse.hidden = !comptes.refuse && filtreActif !== "refuse";

  $("#liste-tickets").innerHTML = liste.map(t => `
    <div class="ticket-carte" data-id="${t.id}">
      ${vignetteTicket(t)}
      <div class="tc-num">N° ${t.numero}</div>
      <div class="tc-corps">
        <div class="tc-client">${echap(t.clientNom)}${t.clientPro ? ' <span class="tag-pro">PRO</span>' : ""}</div>
        <div class="tc-objet">${echap([t.typeObjet, t.marque, t.modele].filter(Boolean).join(" · "))}${t.contremarque ? " · CM " + echap(t.contremarque) : ""}${rech ? " · " + echap(fmtTel(t.clientTel)) : ""}</div>
      </div>
      ${!rech && ["rendu", "facture"].includes(filtreActif) ? (() => {
        const d = dateStatut(t, "rendu");
        const m = montantTicket(t);
        return `<div class="tc-rendu">${d ? "Rendu le " + d.toLocaleDateString("fr-FR") : ""}${m ? "<br><b>" + eur(m) + "</b>" : ""}</div>`;
      })() : ""}
      ${t.statut === "rendu" && t.facture
        ? `<div class="tc-statut statut-facture" title="Facturé le ${fmtDate(t.factureDate)}">Rendu · Facturé</div>`
        : `<div class="tc-statut statut-${t.statut}">${statutLabel(t.statut)}</div>`}
    </div>
  `).join("") || `<p class="liste-vide">Aucun ticket ici pour l'instant.</p>`;

  $$(".ticket-carte").forEach(c => c.addEventListener("click", e => {
    if (e.target.closest(".tc-photo[href]")) return;
    ouvrirFiche(c.dataset.id);
  }));
}

// ------------------------------------------------------------
// Fiche ticket
// ------------------------------------------------------------
let ticketOuvert = null;

function ouvrirFiche(id) {
  ticketOuvert = tousTickets.find(t => t.id === id);
  if (!ticketOuvert) return;
  rendreFiche();
  $$(".vue").forEach(v => (v.hidden = true));
  $("#vue-fiche").hidden = false;
  window.scrollTo(0, 0);
}

function dateVersInput(ts) {
  if (!ts) return "";
  const d = ts.toDate ? ts.toDate() : new Date(ts);
  return d.getFullYear() + "-" + String(d.getMonth() + 1).padStart(2, "0") + "-" + String(d.getDate()).padStart(2, "0");
}

async function modifierDateDepot() {
  const t = ticketOuvert;
  const val = $("#edit-date-depot").value;
  if (!t || !val) return;
  const ancienne = t.createdAt?.toDate ? t.createdAt.toDate() : new Date(t.createdAt || Date.now());
  const [a, m, j] = val.split("-").map(Number);
  // conserver l'heure d'origine, ne changer que le jour
  const nouvelle = new Date(a, m - 1, j, ancienne.getHours(), ancienne.getMinutes(), ancienne.getSeconds());
  if (!confirm(`Changer la date de dépôt du ticket n° ${t.numero} au ${nouvelle.toLocaleDateString("fr-FR")} ?`)) return;
  await updateDoc(doc(db, "tickets", t.id), {
    createdAt: nouvelle,
    updatedAt: serverTimestamp()
  });
  toast("Date de dépôt modifiée ✓");
}

async function corrigerCoordonnees() {
  const t = ticketOuvert;
  const tel = fmtTel($("#coord-tel").value.trim()) || $("#coord-tel").value.trim();
  const email1 = $("#coord-email1").value.trim().toLowerCase();
  const email2El = $("#coord-email2");
  const email2 = email2El ? email2El.value.trim().toLowerCase() : "";
  const adresse = $("#coord-adresse").value.trim();
  if (!tel) return toast("Le téléphone ne peut pas être vide", true);
  const emails = [email1, email2].filter(Boolean);

  if (!confirm("Enregistrer ces coordonnées sur le ticket ET la fiche client ?")) return;
  try {
    await updateDoc(doc(db, "tickets", t.id), {
      clientTel: tel,
      clientEmail: email1,
      clientEmails: emails,
      clientAdresse: adresse,
      updatedAt: serverTimestamp()
    });
    if (t.clientId) {
      const majClient = { tel, email: email1, adresse };
      if (email2El) majClient.email2 = email2;
      await updateDoc(doc(db, "clients", t.clientId), majClient);
      cacheClients = null;
    }
    toast("Coordonnées corrigées ✓");
  } catch (e) {
    console.error(e);
    toast("Erreur lors de la correction", true);
  }
}

function rendreFiche() {
  const t = ticketOuvert;
  $("#fiche-numero").textContent = "N° " + t.numero;

  // Statuts
  $("#fiche-statuts").innerHTML = STATUTS.map(s =>
    `<button class="pastille ${t.statut === s.id ? "actif" : ""}" data-statut="${s.id}">${s.label}</button>`
  ).join("");
  $$("#fiche-statuts .pastille").forEach(b => b.addEventListener("click", () => changerStatut(b.dataset.statut)));

  // Zone notification
  const zone = $("#fiche-notif");
  zone.hidden = t.statut !== "pret";
  $("#notif-info").textContent = t.notifie ? "✓ Client déjà notifié" : (t.clientEmail ? "" : "Pas d'email enregistré — appelle le " + fmtTel(t.clientTel));
  $("#btn-notifier").disabled = !t.clientEmail || t.notifie;

  // Infos
  $("#fiche-infos").innerHTML = `
    <div><span>Client</span><b>${echap((t.clientCivilite ? t.clientCivilite + " " : "") + t.clientNom)}${t.clientPro ? " · PRO" : ""}</b></div>
    ${t.contremarque ? `<div><span>Contremarque</span><b>${echap(t.contremarque)}</b></div>` : ""}
    <div><span>Téléphone</span><b>${echap(fmtTel(t.clientTel))}</b></div>
    ${(t.clientAdresse || t.adresse) ? `<div><span>Adresse</span><b>${echap(t.clientAdresse || t.adresse)}</b></div>` : ""}
    ${(t.clientEmails && t.clientEmails.length ? t.clientEmails : [t.clientEmail]).filter(Boolean).map(e => `<div><span>Email</span><b>${echap(e)}</b></div>`).join("")}
    <div><span></span><button type="button" id="btn-coord" class="btn-lien">✎ Corriger téléphone / email</button></div>
    <div id="edit-coord" class="edit-coord" hidden>
      <input type="tel" id="coord-tel" placeholder="Téléphone" value="${echap(fmtTel(t.clientTel))}">
      <input type="email" id="coord-email1" placeholder="Email" value="${echap((t.clientEmails && t.clientEmails[0]) || t.clientEmail || "")}">
      <input type="text" id="coord-adresse" placeholder="Adresse" value="${echap(t.clientAdresse || t.adresse || "")}">
      ${t.clientPro ? `<input type="email" id="coord-email2" placeholder="Email 2 (associé / collègue)" value="${echap((t.clientEmails && t.clientEmails[1]) || "")}">` : ""}
      <button type="button" id="btn-coord-sauver" class="btn btn-principal">Enregistrer</button>
    </div>
    <div><span>Objet</span><b>${echap([t.typeObjet, t.marque, t.modele].filter(Boolean).join(" · "))}</b></div>
    ${t.numSerie ? `<div><span>N° série</span><b>${echap(t.numSerie)}</b></div>` : ""}
    <div><span>État au dépôt</span><b>${echap([...(t.etat || []), t.etatTexte].filter(Boolean).join(", ") || "RAS")}</b></div>
    <div><span>Demande</span><b>${echap([t.demande, t.demandeTexte].filter(Boolean).join(" — "))}</b></div>
    <div><span>Déposé le</span><b>${fmtDate(t.createdAt)}</b>
      <input type="date" id="edit-date-depot" class="edit-date" value="${dateVersInput(t.createdAt)}">
      <button type="button" id="btn-date-depot" class="btn-lien">modifier</button>
    </div>
    ${t.lot ? (() => { const freres = tousTickets.filter(x => x.lot === t.lot && x.id !== t.id).map(x => "n° " + x.numero).join(", "); return freres ? `<div><span>Déposé avec</span><b>${freres}</b></div>` : ""; })() : ""}
    ${t.facture ? `<div><span>Facturation</span><b style="color:var(--emauxvert)">✓ Facturé le ${fmtDate(t.factureDate)}</b></div>` : ""}
  `;
  $("#fiche-photos").innerHTML = (t.photos || []).map(u =>
    `<a class="photo-item" href="${u}" target="_blank"><img src="${u.replace("/upload/", "/upload/w_200,h_200,c_fill/")}"></a>`
  ).join("");

  $("#btn-facturer").textContent = t.facture ? "↩ Annuler facturé" : "✓ Facturé";
  $("#btn-date-depot").addEventListener("click", modifierDateDepot);
  $("#btn-coord").addEventListener("click", () => {
    const z = $("#edit-coord");
    z.hidden = !z.hidden;
  });
  brancherFormatTel($("#coord-tel"));
  $("#btn-coord-sauver").addEventListener("click", corrigerCoordonnees);

  // Devis
  rendreDevis(t);

  // Contrôle final
  const c = t.controle || {};
  $("#ctrl-marche").value = c.marche || "";
  $("#ctrl-amplitude").value = c.amplitude || "";
  $("#ctrl-reserve").value = c.reserve || "";
  $("#ctrl-remarque").value = c.remarque || "";

  // Pièces
  const pieces = t.pieces || [];
  const total = pieces.reduce((s, p) => s + (parseFloat(p.prix) || 0), 0);
  $("#fiche-pieces").innerHTML = pieces.map((p, i) => `
    <div class="piece-ligne">
      <span>${echap(p.designation)}${p.ref ? ` <em>(${echap(p.ref)})</em>` : ""}${p.fournisseur ? ` <em>· ${echap(p.fournisseur)}</em>` : ""}
        ${selectEtatPiece(etatPiece(p), `data-i="${i}"`, "piece-etat-fiche")}
      </span>
      <b>${(parseFloat(p.prix) || 0).toFixed(2)} €</b>
    </div>
  `).join("") + (pieces.length ? (() => {
    const cout = pieces.reduce((s, p) => s + (parseFloat(p.cout) || 0), 0);
    return `<div class="piece-ligne piece-total"><span>Total pièces${cout ? ` <em style="font-weight:400">· coût d'achat ${cout.toFixed(2)} €</em>` : ""}</span><b>${total.toFixed(2)} €</b></div>`;
  })() : "<p class='liste-vide'>Aucune pièce pour l'instant.</p>");

  $$(".piece-etat-fiche").forEach(sel => sel.addEventListener("change", () =>
    changerEtatPieces(t, [parseInt(sel.dataset.i)], sel.value)));

  // Notes
  $("#fiche-notes").innerHTML = (t.notes || []).map(n =>
    `<div class="note"><div class="note-date">${fmtDate(n.date)}</div>${echap(n.texte)}</div>`
  ).join("") || "<p class='liste-vide'>Aucune note.</p>";

  // Historique
  $("#fiche-historique").innerHTML = (t.historique || []).map(h =>
    `<div class="hist-ligne"><span>${fmtDate(h.date)}</span><b>${statutLabel(h.statut)}</b></div>`
  ).join("");
}

async function changerStatut(nouveau) {
  if (!ticketOuvert || ticketOuvert.statut === nouveau) return;
  const maj = {
    statut: nouveau,
    historique: arrayUnion({ statut: nouveau, date: new Date().toISOString() }),
    updatedAt: serverTimestamp()
  };
  // Accord/refus donné de vive voix : synchroniser l'état du devis
  const d = ticketOuvert.devis;
  if (["accepte", "refuse"].includes(nouveau) && d && d.lignes && d.lignes.length
      && !["accepte", "refuse"].includes(d.statut)) {
    maj["devis.statut"] = nouveau;
    maj["devis.dateReponse"] = new Date().toISOString();
  }
  await updateDoc(doc(db, "tickets", ticketOuvert.id), maj);
  toast("Statut : " + statutLabel(nouveau));
  if (nouveau === "pret") notifierPro(ticketOuvert, "pret");
  if (nouveau === "piece_attente") notifierPro(ticketOuvert, "piece");

  // Restitution : email de remerciement + avis Google (une seule fois)
  const t = ticketOuvert;
  if (nouveau === "rendu" && !t.renduNotifie) {
    const destinataires = (t.clientEmails && t.clientEmails.length ? t.clientEmails : [t.clientEmail]).filter(Boolean).join(", ");
    if (destinataires) {
      try {
        const r = await fetch("/.netlify/functions/send-rendu", {
          method: "POST",
          headers: await enTetesAtelier(),
          body: JSON.stringify({
        horaires: configAtelier.horaires,
            email: destinataires,
            nom: t.clientNom,
            civilite: t.clientCivilite || "",
            numero: t.numero,
            objet: [t.typeObjet, t.marque, t.modele].filter(Boolean).join(" "),
            garantie: !!(t.controle && (t.controle.marche || t.controle.amplitude))
          })
        });
        if (r.ok) {
          await updateDoc(doc(db, "tickets", t.id), { renduNotifie: true });
          toast("Email de restitution envoyé ✓");
        }
      } catch (e) {
        console.error(e);
      }
    }
  }
}

$("#btn-ajouter-piece").addEventListener("click", async () => {
  const designation = $("#piece-designation").value.trim();
  if (!designation) return;
  const piece = {
    designation,
    ref: $("#piece-ref").value.trim(),
    fournisseur: $("#piece-fournisseur").value,
    prix: parseFloat($("#piece-prix").value) || 0,
    cout: parseFloat($("#piece-cout").value) || 0,
    date: new Date().toISOString()
  };
  piece.etat = $("#piece-etat").value || "a_remplacer";
  if (piece.etat === "commandee") piece.dateCommande = new Date().toISOString();
  if (piece.etat === "recue") piece.dateRecue = new Date().toISOString();
  memoriserFournisseur(piece.fournisseur);
  await updateDoc(doc(db, "tickets", ticketOuvert.id), {
    pieces: arrayUnion(piece),
    updatedAt: serverTimestamp()
  });
  $("#piece-designation").value = ""; $("#piece-ref").value = ""; $("#piece-prix").value = "";
  $("#piece-cout").value = "";
});

$("#btn-ajouter-note").addEventListener("click", async () => {
  const texte = $("#note-texte").value.trim();
  if (!texte) return;
  await updateDoc(doc(db, "tickets", ticketOuvert.id), {
    notes: arrayUnion({ texte, date: new Date().toISOString() }),
    updatedAt: serverTimestamp()
  });
  $("#note-texte").value = "";
});

// ------------------------------------------------------------
// Devis
// ------------------------------------------------------------
function rendreDevis(t) {
  const devis = t.devis || { lignes: [] };
  const lignes = devis.lignes || [];
  const repondu = ["accepte", "refuse"].includes(devis.statut);
  const totalBase = lignes.filter(l => !l.optionnelle).reduce((s, l) => s + (parseFloat(l.prix) || 0), 0);
  const totalOptions = lignes.filter(l => l.optionnelle && !(repondu && l.refusee)).reduce((s, l) => s + (parseFloat(l.prix) || 0), 0);

  $("#fiche-devis").innerHTML = lignes.map((l, i) => {
    const refusee = l.optionnelle && repondu && l.refusee;
    const tag = l.optionnelle
      ? (repondu ? (refusee ? '<span class="tag-option tag-refuse">option refusée</span>' : '<span class="tag-option tag-ok">option acceptée</span>')
                 : '<span class="tag-option">option</span>')
      : "";
    const enEdition = devisEdition && devisEdition.ticketId === t.id && devisEdition.index === i;
    return `
    <div class="piece-ligne devis-ligne ${refusee ? "ligne-refusee" : ""} ${enEdition ? "devis-ligne-edit" : ""}">
      <span class="dv-texte">${htmlDesignation(l.designation)} ${tag}</span>
      <span class="dv-droite">
        <b>${(parseFloat(l.prix) || 0).toFixed(2)} €</b>
        <span class="dv-actions">
          ${i > 0 ? `<button class="btn-lien devis-haut" data-i="${i}" title="Monter">↑</button>` : ""}
          <button class="btn-lien devis-modif" data-i="${i}" title="Modifier">✎</button>
          <button class="btn-lien devis-suppr" data-i="${i}" title="Supprimer">✕</button>
        </span>
      </span>
    </div>`;
  }).join("") + (lignes.length
    ? `<div class="piece-ligne piece-total"><span>Total ${repondu ? "retenu" : "base"} (TVA non applicable)</span><b>${(totalBase + (repondu ? totalOptions : 0)).toFixed(2)} €</b></div>`
      + (!repondu && totalOptions ? `<div class="piece-ligne"><span style="color:var(--texte-2)">dont options proposées</span><b style="color:var(--texte-2)">+ ${totalOptions.toFixed(2)} €</b></div>` : "")
    : "<p class='liste-vide'>Aucune ligne de devis.</p>");

  if (devisEdition && devisEdition.ticketId !== t.id) quitterEditionDevis();
  $$(".devis-suppr").forEach(b => b.addEventListener("click", async () => {
    if (!confirm("Supprimer cette ligne du devis ?")) return;
    const nouvelles = lignes.filter((_, i) => i !== parseInt(b.dataset.i));
    quitterEditionDevis();
    await updateDoc(doc(db, "tickets", t.id), {
      "devis.lignes": nouvelles, updatedAt: serverTimestamp()
    });
  }));
  $$(".devis-haut").forEach(b => b.addEventListener("click", async () => {
    const i = parseInt(b.dataset.i);
    const nouvelles = [...lignes];
    [nouvelles[i - 1], nouvelles[i]] = [nouvelles[i], nouvelles[i - 1]];
    quitterEditionDevis();
    await updateDoc(doc(db, "tickets", t.id), { "devis.lignes": nouvelles, updatedAt: serverTimestamp() });
  }));
  $$(".devis-modif").forEach(b => b.addEventListener("click", () => {
    const i = parseInt(b.dataset.i);
    const l = lignes[i];
    devisEdition = { ticketId: t.id, index: i };
    $("#devis-designation").value = l.designation || "";
    $("#devis-prix").value = l.prix || "";
    $("#devis-option").checked = !!l.optionnelle;
    ajusterHauteur($("#devis-designation"));
    $("#btn-ajouter-devis").textContent = "Mettre à jour la ligne";
    $("#btn-annuler-devis").hidden = false;
    $$(".devis-ligne-edit").forEach(x => x.classList.remove("devis-ligne-edit"));
    b.closest(".devis-ligne").classList.add("devis-ligne-edit");
    $("#devis-designation").focus();
  }));

  const parQui = devis.repondant ? " par " + devis.repondant : "";
  const infos = {
    envoye: "Devis envoyé le " + (devis.dateEnvoi ? fmtDate(devis.dateEnvoi) : ""),
    accepte: "✓ Devis accepté" + parQui + (devis.dateReponse ? " le " + fmtDate(devis.dateReponse) : ""),
    refuse: "✗ Devis refusé" + parQui + (devis.dateReponse ? " le " + fmtDate(devis.dateReponse) : "")
  };
  $("#devis-info").textContent = infos[devis.statut] || "";
  if (t.clientPro) {
    $("#btn-envoyer-devis").disabled = !lignes.length;
    $("#btn-envoyer-devis").textContent = devis.statut === "envoye"
      ? "↻ Republier le devis (espace pro)" : "▸ Publier le devis sur l'espace pro";
  } else {
    $("#btn-envoyer-devis").disabled = !lignes.length || !t.clientEmail;
    $("#btn-envoyer-devis").textContent = !t.clientEmail
      ? "Pas d'email client enregistré"
      : (devis.statut === "envoye" ? "✉ Renvoyer le devis" : "✉ Envoyer le devis au client");
  }
}

// ------------------------------------------------------------
// Raccourcis de devis (paramétrables dans Réglages)
// ------------------------------------------------------------
const DEVIS_PRESETS_DEFAUT = [
  { nom: "Révision méca", prix: 130, texte: "Révision complète mouvement mécanique\n– démontage, nettoyage, lubrification, réglage" },
  { nom: "Révision auto", prix: 140, texte: "Révision complète mouvement automatique\n– démontage, nettoyage, lubrification, réglage" },
  { nom: "Mouvement quartz", prix: "", texte: "Remplacement mouvement quartz\n– fourniture + pose" },
  { nom: "Verre", prix: "", texte: "Remplacement du verre\n– fourniture + pose" },
  { nom: "Pile", prix: "", texte: "Changement de pile + contrôle" }
];
function lireDevisPresets() {
  const v = configAtelier.devisPresets;
  return (Array.isArray(v) ? v : DEVIS_PRESETS_DEFAUT).filter(p => p && p.nom);
}
function rendreDevisPresets() {
  const c = $("#devis-presets");
  if (!c) return;
  c.innerHTML = lireDevisPresets().map((p, i) =>
    `<button type="button" class="pastille" data-i="${i}" title="${echapAttr(p.texte || "")}">${echap(p.nom)}${p.prix !== "" && p.prix != null ? ` <span class="pastille-prix">${parseFloat(p.prix)} €</span>` : ""}</button>`
  ).join("");
}
$("#devis-presets").addEventListener("click", e => {
  const b = e.target.closest(".pastille");
  if (!b) return;
  const p = lireDevisPresets()[parseInt(b.dataset.i)];
  if (!p) return;
  $("#devis-designation").value = p.texte || p.nom;
  ajusterHauteur($("#devis-designation"));
  $("#devis-prix").value = p.prix !== "" && p.prix != null ? p.prix : "";
  $("#devis-prix").focus();
});

// Texte de ligne de devis : 1re ligne = titre, lignes suivantes = détail
function htmlDesignation(txt) {
  const lignes = String(txt || "").split(/\r?\n/).map(l => l.trim()).filter(Boolean);
  const [titre = "", ...detail] = lignes;
  return `<span class="dv-titre">${echap(titre)}</span>` +
    (detail.length ? `<span class="dv-detail">${detail.map(echap).join("<br>")}</span>` : "");
}

function ajusterHauteur(ta) {
  ta.style.height = "auto";
  ta.style.height = Math.min(ta.scrollHeight + 2, 320) + "px";
}
$("#devis-designation").addEventListener("input", e => ajusterHauteur(e.target));
// Ctrl+Entrée = ajouter la ligne
$("#devis-designation").addEventListener("keydown", e => {
  if (e.key === "Enter" && (e.ctrlKey || e.metaKey)) { e.preventDefault(); $("#btn-ajouter-devis").click(); }
});

let devisEdition = null; // { ticketId, index } quand on modifie une ligne existante
function quitterEditionDevis() {
  devisEdition = null;
  $("#devis-designation").value = ""; $("#devis-prix").value = ""; $("#devis-option").checked = false;
  ajusterHauteur($("#devis-designation"));
  $("#btn-ajouter-devis").textContent = "Ajouter";
  $("#btn-annuler-devis").hidden = true;
  $$(".devis-ligne-edit").forEach(x => x.classList.remove("devis-ligne-edit"));
}
$("#btn-annuler-devis").addEventListener("click", quitterEditionDevis);

$("#btn-ajouter-devis").addEventListener("click", async () => {
  const designation = $("#devis-designation").value.replace(/\n{3,}/g, "\n\n").trim();
  const prix = parseFloat($("#devis-prix").value) || 0;
  if (!designation) return;
  const t = ticketOuvert;
  const ligne = { designation, prix };
  if ($("#devis-option").checked) ligne.optionnelle = true;
  const actuelles = [...((t.devis && t.devis.lignes) || [])];
  if (devisEdition && devisEdition.ticketId === t.id && actuelles[devisEdition.index]) {
    const ancienne = actuelles[devisEdition.index];
    if (ancienne.refusee) ligne.refusee = ancienne.refusee;
    actuelles[devisEdition.index] = ligne;
  } else {
    actuelles.push(ligne);
  }
  await updateDoc(doc(db, "tickets", t.id), {
    "devis.lignes": actuelles, updatedAt: serverTimestamp()
  });
  toast(devisEdition ? "Ligne modifiée ✓" : "Ligne ajoutée ✓");
  quitterEditionDevis();
});

$("#btn-envoyer-devis").addEventListener("click", async () => {
  const t = ticketOuvert;
  const btn = $("#btn-envoyer-devis");
  const lignes = (t.devis && t.devis.lignes) || [];
  if (!lignes.length) return;
  if (!t.clientPro && !t.clientEmail) return;
  btn.disabled = true;
  btn.textContent = t.clientPro ? "Publication…" : "Envoi…";
  try {
    const token = (t.devis && t.devis.token) || crypto.randomUUID();

    // Particulier : email avec boutons Accepter/Refuser.
    // Pro : PAS d'email — le devis apparaît sur l'espace pro, tu le préviens toi-même.
    if (!t.clientPro) {
      const r = await fetch("/.netlify/functions/send-devis", {
        method: "POST",
        headers: await enTetesAtelier(),
        body: JSON.stringify({
        horaires: configAtelier.horaires,
          email: (t.clientEmails && t.clientEmails.length ? t.clientEmails : [t.clientEmail]).join(", "),
          nom: t.clientNom,
          numero: t.numero,
          contremarque: t.contremarque || "",
          objet: [t.typeObjet, t.marque, t.modele].filter(Boolean).join(" "),
          lignes,
          token
        })
      });
      if (!r.ok) throw new Error();
    }

    await updateDoc(doc(db, "tickets", t.id), {
      "devis.statut": "envoye",
      "devis.token": token,
      "devis.dateEnvoi": new Date().toISOString(),
      statut: "devis_envoye",
      historique: arrayUnion({ statut: "devis_envoye", date: new Date().toISOString() }),
      updatedAt: serverTimestamp()
    });
    toast(t.clientPro ? "Devis publié sur l'espace pro ✓" : "Devis envoyé par email ✓");
    if (t.clientPro) notifierPro(t, "devis");
  } catch {
    toast("Échec de l'envoi du devis", true);
    btn.disabled = false;
  }
});

// ------------------------------------------------------------
// Suppression de ticket
// ------------------------------------------------------------
$("#btn-facturer").addEventListener("click", async () => {
  const t = ticketOuvert;
  if (!t) return;
  if (t.facture) {
    await updateDoc(doc(db, "tickets", t.id), { facture: false, updatedAt: serverTimestamp() });
    toast("Marquage facturé annulé");
    return;
  }
  await updateDoc(doc(db, "tickets", t.id), {
    facture: true, factureDate: new Date().toISOString(), updatedAt: serverTimestamp()
  });
  toast("Ticket n° " + t.numero + " marqué facturé ✓");
});

$("#btn-supprimer").addEventListener("click", async () => {
  const t = ticketOuvert;
  if (!t) return;
  if (!confirm(`Supprimer définitivement le ticket n° ${t.numero} (${t.clientNom}) ?`)) return;
  if (!confirm("Cette action est irréversible. Confirmer la suppression ?")) return;
  try {
    await deleteDoc(doc(db, "tickets", t.id));
    ticketOuvert = null;
    toast(`Ticket n° ${t.numero} supprimé`);
    montrerVue("tickets");
  } catch (e) {
    console.error(e);
    toast("Échec de la suppression", true);
  }
});

// ------------------------------------------------------------
// Notification "montre prête" (fonction Netlify + Nodemailer)
// ------------------------------------------------------------
$("#btn-notifier").addEventListener("click", async () => {
  const t = ticketOuvert;
  const btn = $("#btn-notifier");
  btn.disabled = true;
  btn.textContent = "Envoi…";
  try {
    const r = await fetch("/.netlify/functions/notify-ready", {
      method: "POST",
      headers: await enTetesAtelier(),
      body: JSON.stringify({
        horaires: configAtelier.horaires,
        email: (t.clientEmails && t.clientEmails.length ? t.clientEmails : [t.clientEmail]).join(", "),
        nom: t.clientNom,
        numero: t.numero,
        objet: [t.typeObjet, t.marque, t.modele].filter(Boolean).join(" ")
      })
    });
    if (!r.ok) throw new Error();
    await updateDoc(doc(db, "tickets", t.id), { notifie: true });
    toast("Client notifié par email ✓");
  } catch {
    toast("Échec de l'envoi de l'email", true);
  } finally {
    btn.textContent = "✉ Prévenir le client (montre prête)";
  }
});


// ------------------------------------------------------------
// Bilan
// ------------------------------------------------------------
const MOIS_FR = ["janvier","février","mars","avril","mai","juin","juillet","août","septembre","octobre","novembre","décembre"];

function montantTicket(t) {
  const devis = t.devis || {};
  // Devis refusé : aucune prestation facturable, quel que soit le statut du ticket
  if (devis.statut === "refuse" || t.statut === "refuse") return 0;
  const lignes = devis.lignes || [];
  if (lignes.length) {
    const accepte = devis.statut === "accepte";
    return lignes
      .filter(l => !l.optionnelle || (accepte && !l.refusee))
      .reduce((s, l) => s + (parseFloat(l.prix) || 0), 0);
  }
  return (t.pieces || []).reduce((s, p) => s + (parseFloat(p.prix) || 0), 0);
}

function coutPieces(t) {
  return (t.pieces || []).reduce((s, p) => s + (parseFloat(p.cout) || 0), 0);
}

function dateStatut(t, statut) {
  const h = (t.historique || []).filter(x => x.statut === statut);
  return h.length ? new Date(h[h.length - 1].date) : null;
}

function initBilanMois() {
  const sel = $("#bilan-mois");
  if (sel.options.length) return;
  const maintenant = new Date();
  for (let i = 0; i < 12; i++) {
    const d = new Date(maintenant.getFullYear(), maintenant.getMonth() - i, 1);
    const opt = document.createElement("option");
    opt.value = d.getFullYear() + "-" + String(d.getMonth() + 1).padStart(2, "0");
    opt.textContent = MOIS_FR[d.getMonth()] + " " + d.getFullYear();
    sel.appendChild(opt);
  }
  sel.addEventListener("change", rendreBilan);
  // ‹ mois précédent  ·  mois suivant ›  (les options vont du plus récent au plus ancien)
  $("#mois-prec").addEventListener("click", () => {
    if (sel.selectedIndex < sel.options.length - 1) { sel.selectedIndex++; rendreBilan(); }
  });
  $("#mois-suiv").addEventListener("click", () => {
    if (sel.selectedIndex > 0) { sel.selectedIndex--; rendreBilan(); }
  });
}

const eur = n => n.toLocaleString("fr-FR", { minimumFractionDigits: 2, maximumFractionDigits: 2 }) + " €";

$("#btn-cmd-libre").addEventListener("click", async () => {
  const designation = $("#cmd-designation").value.trim();
  if (!designation) return toast("Indique la fourniture à commander", true);
  try {
    await addDoc(collection(db, "commandes"), {
      designation,
      ref: $("#cmd-ref").value.trim(),
      fournisseur: $("#cmd-fournisseur").value,
      etat: "a_commander",
      date: new Date().toISOString(),
      createdAt: serverTimestamp()
    });
    memoriserFournisseur($("#cmd-fournisseur").value);
    $("#cmd-designation").value = ""; $("#cmd-ref").value = "";
    toast("Ajouté à la liste de commandes ✓");
  } catch (e) {
    console.error(e);
    toast(e.code === "permission-denied"
      ? "Règle Firestore manquante pour « commandes » — publie les règles"
      : "Erreur d'enregistrement", true);
  }
});

$("#btn-pile").addEventListener("click", async () => {
  try {
    await addDoc(collection(db, "ventes"), {
      type: "pile", designation: "Remplacement de pile", montant: 10, cout: 0.84,
      date: new Date().toISOString(), createdAt: serverTimestamp()
    });
    toast("Pile enregistrée : +10 € ✓");
  } catch (e) {
    console.error(e);
    toast(e.code === "permission-denied"
      ? "Règle Firestore manquante pour « ventes » — publie les règles"
      : "Erreur d'enregistrement de la pile", true);
  }
});

$("#btn-pile-annuler").addEventListener("click", async () => {
  const piles = ventesLibres.filter(v => v.type === "pile")
    .sort((a, b) => new Date(b.date) - new Date(a.date));
  if (!piles.length) return;
  if (!confirm("Annuler la dernière pile enregistrée (" + new Date(piles[0].date).toLocaleString("fr-FR") + ") ?")) return;
  await deleteDoc(doc(db, "ventes", piles[0].id));
  toast("Pile annulée");
});

$("#btn-vente-ajouter")?.addEventListener("click", async () => {
  const designation = $("#vente-designation").value.trim();
  const montant = parseFloat($("#vente-montant").value);
  if (!designation) return toast("Indique ce que tu as vendu", true);
  if (!montant || montant <= 0) return toast("Indique le montant de la vente", true);
  try {
    await addDoc(collection(db, "ventes"), {
      type: $("#vente-type").value,
      designation,
      montant,
      cout: parseFloat($("#vente-cout").value) || 0,
      date: new Date().toISOString(),
      createdAt: serverTimestamp()
    });
    $("#vente-designation").value = ""; $("#vente-montant").value = ""; $("#vente-cout").value = "";
    toast("Vente enregistrée ✓");
  } catch (e) {
    console.error(e);
    toast("Erreur d'enregistrement de la vente", true);
  }
});

let porteeInit = false;
let journalSource = { liste: [], tout: false };

// Journal replié par défaut (état mémorisé sur cet appareil)
const CLE_JOURNAL = "atelier.journalOuvert";
function journalOuvert() { try { return localStorage.getItem(CLE_JOURNAL) === "1"; } catch { return false; } }
function appliquerJournal(ouvert) {
  $("#bilan-journal").hidden = !ouvert;
  $("#btn-journal-afficher").textContent = ouvert ? "📕 Masquer le journal" : "📒 Afficher le journal";
}
appliquerJournal(journalOuvert());
$("#btn-journal-afficher").addEventListener("click", () => {
  const ouvert = $("#bilan-journal").hidden;
  try { localStorage.setItem(CLE_JOURNAL, ouvert ? "1" : "0"); } catch {}
  appliquerJournal(ouvert);
});

// Téléchargement du journal (CSV lisible par Excel : séparateur ; + BOM UTF-8)
$("#btn-journal-csv").addEventListener("click", () => {
  const { liste, tout } = journalSource;
  if (!liste.length) return toast("Aucune vente à exporter", true);
  const tri = [...liste].sort((a, b) => new Date(a.date) - new Date(b.date));
  const cell = v => { const x = String(v ?? ""); return /[";\n]/.test(x) ? `"${x.replace(/"/g, '""')}"` : x; };
  const nb = n => (parseFloat(n) || 0).toFixed(2).replace(".", ",");
  const lignes = [["Date", "Heure", "Type", "Désignation", "Vendu (€)", "Coût (€)", "Marge (€)"]];
  tri.forEach(v => {
    const d = new Date(v.date);
    lignes.push([d.toLocaleDateString("fr-FR"), d.toLocaleTimeString("fr-FR", { hour: "2-digit", minute: "2-digit" }),
      v.type || "", v.designation || "", nb(v.montant), nb(v.cout), nb((parseFloat(v.montant) || 0) - (parseFloat(v.cout) || 0))]);
  });
  const tot = k => tri.reduce((s, v) => s + (parseFloat(v[k]) || 0), 0);
  lignes.push(["Total", "", "", tri.length + " ventes", nb(tot("montant")), nb(tot("cout")), nb(tot("montant") - tot("cout"))]);
  const csv = "\uFEFF" + lignes.map(l => l.map(cell).join(";")).join("\r\n");
  let nom = "tout";
  if (!tout) {
    const [a, m] = $("#bilan-mois").value.split("-");
    nom = a + "-" + m;
  }
  const url = URL.createObjectURL(new Blob([csv], { type: "text/csv;charset=utf-8" }));
  const lien = document.createElement("a");
  lien.href = url;
  lien.download = `journal-ventes-${nom}.csv`;
  document.body.appendChild(lien);
  lien.click();
  lien.remove();
  setTimeout(() => URL.revokeObjectURL(url), 1000);
  toast("Journal téléchargé ✓");
});
function rendreJournalVentes(ventesMois) {
  const zone = $("#bilan-journal");
  if (!zone) return;
  if (!porteeInit) {
    porteeInit = true;
    $("#journal-portee").addEventListener("change", rendreBilan);
  }
  const tout = $("#journal-portee").value === "tout";
  const src = tout ? ventesLibres : ventesMois;
  const totalResume = src.reduce((s, v) => s + (parseFloat(v.montant) || 0), 0);
  $("#journal-resume").textContent = src.length
    ? `${src.length} vente${src.length > 1 ? "s" : ""} · ${eur(totalResume)}`
    : (tout ? "aucune vente" : "aucune vente ce mois-ci");
  journalSource = { liste: src, tout };
  const source = tout ? ventesLibres : ventesMois;
  const tri = [...source].sort((a, b) => new Date(b.date) - new Date(a.date));
  zone.innerHTML = tri.length ? tri.map(v => `
    <div class="cmd-ligne">
      <div class="cmd-info">
        ${echap(v.designation || v.type)}
        <span class="cmd-ref"> · ${new Date(v.date).toLocaleDateString("fr-FR")}</span>
        <div class="cmd-ticket">${echap(v.type || "vente")}${v.cout ? " — coût " + eur(v.cout) : ""}</div>
      </div>
      <b style="font-family:'JetBrains Mono',monospace;color:var(--laiton);white-space:nowrap">${eur(v.montant)}</b>
      <button class="btn-recue btn-vente-suppr" data-id="${v.id}" style="border-color:var(--emauxrouge);color:var(--emauxrouge)">🗑</button>
    </div>`).join("")
    : "<p class='liste-vide'>" + (tout ? "Aucune vente enregistrée." : "Aucune vente ce mois-ci.") + "</p>";
  if (tri.length) {
    const total = tri.reduce((s, v) => s + (parseFloat(v.montant) || 0), 0);
    zone.innerHTML += `<div class="cmd-ligne" style="border-bottom:none;font-weight:700">
      <div class="cmd-info">Total ${tout ? "historique" : "du mois"} — ${tri.length} vente${tri.length > 1 ? "s" : ""}</div>
      <b style="font-family:'JetBrains Mono',monospace;color:var(--laiton)">${eur(total)}</b><span></span>
    </div>`;
  }
  $$(".btn-vente-suppr").forEach(b => b.addEventListener("click", async () => {
    if (!confirm("Supprimer cette vente du journal ?")) return;
    await deleteDoc(doc(db, "ventes", b.dataset.id));
    toast("Vente supprimée");
  }));
}

function ventesDuMois(annee, mois) {
  return ventesLibres.filter(v => {
    const d = new Date(v.date);
    return d.getFullYear() === annee && d.getMonth() + 1 === mois;
  });
}

// ------------------------------------------------------------
// Factures fournisseurs (collection « factures ») → rentabilité réelle
// ------------------------------------------------------------
const CATEGORIES_FACTURE = ["Pièces & fournitures", "Consommables", "Outillage", "Frais généraux", "Autre"];
const dateFacture = f => new Date((f.date || "") + "T12:00:00");
function facturesDuMois(annee, mois) {
  return facturesFourn.filter(f => {
    const d = dateFacture(f);
    return d.getFullYear() === annee && d.getMonth() + 1 === mois;
  });
}
function aujourdhuiISO() {
  const d = new Date();
  return d.getFullYear() + "-" + String(d.getMonth() + 1).padStart(2, "0") + "-" + String(d.getDate()).padStart(2, "0");
}

let factureFichier = null;          // URL Cloudinary de la pièce jointe en cours
let factSource = { liste: [], libelle: "" };

async function uploadPieceJointe(fichier) {
  // Photo : compressée comme les photos de dépôt. PDF : envoyé tel quel.
  if (fichier.type.startsWith("image/")) return uploadCloudinary(fichier);
  const fd = new FormData();
  fd.append("file", fichier);
  fd.append("upload_preset", CLOUDINARY_PRESET);
  const r = await fetch(`https://api.cloudinary.com/v1_1/${CLOUDINARY_CLOUD}/auto/upload`, { method: "POST", body: fd });
  if (!r.ok) throw new Error("upload");
  return (await r.json()).secure_url;
}

function initFactures() {
  $("#fact-categorie").innerHTML = CATEGORIES_FACTURE.map(c => `<option>${echap(c)}</option>`).join("");
  $("#fact-date").value = aujourdhuiISO();

  const ouvrirForm = ouvert => {
    $("#fact-form").hidden = !ouvert;
    $("#btn-fact-nouvelle").textContent = ouvert ? "✕ Fermer" : "＋ Ajouter une facture";
    if (ouvert) { rendreSelectsFournisseurs(); $("#fact-montant").focus(); }
  };
  $("#btn-fact-nouvelle").addEventListener("click", () => ouvrirForm($("#fact-form").hidden));

  const CLE = "atelier.facturesOuvert";
  const appliquer = o => {
    $("#fact-liste").hidden = !o;
    $("#btn-fact-afficher").textContent = o ? "📕 Masquer" : "📂 Afficher les factures";
  };
  try { appliquer(localStorage.getItem(CLE) === "1"); } catch { appliquer(false); }
  $("#btn-fact-afficher").addEventListener("click", () => {
    const o = $("#fact-liste").hidden;
    try { localStorage.setItem(CLE, o ? "1" : "0"); } catch {}
    appliquer(o);
  });
  $("#fact-portee").addEventListener("change", rendreBilan);

  $("#fact-fichier").addEventListener("change", async e => {
    const f = e.target.files[0];
    if (!f) return;
    const info = $("#fact-fichier-info");
    info.textContent = "⏳ envoi…";
    try {
      factureFichier = await uploadPieceJointe(f);
      info.innerHTML = `✓ <a href="${echapAttr(factureFichier)}" target="_blank" rel="noopener">${echap(f.name)}</a>`;
    } catch {
      factureFichier = null;
      info.textContent = "";
      toast("Échec de l'envoi du fichier", true);
    }
    e.target.value = "";
  });

  $("#btn-fact-enregistrer").addEventListener("click", async () => {
    const montant = parseFloat($("#fact-montant").value);
    const fournisseur = $("#fact-fournisseur").value;
    if (!fournisseur) return toast("Choisis le fournisseur", true);
    if (!montant || montant <= 0) return toast("Indique le montant de la facture", true);
    try {
      await addDoc(collection(db, "factures"), {
        date: $("#fact-date").value || aujourdhuiISO(),
        fournisseur,
        numero: $("#fact-numero").value.trim(),
        categorie: $("#fact-categorie").value,
        montant,
        note: $("#fact-note").value.trim(),
        fichier: factureFichier || "",
        createdAt: serverTimestamp()
      });
      memoriserFournisseur(fournisseur);
      $("#fact-montant").value = ""; $("#fact-numero").value = ""; $("#fact-note").value = "";
      $("#fact-fichier-info").textContent = ""; factureFichier = null;
      toast("Facture enregistrée ✓ — " + eur(montant));
    } catch (e) {
      console.error(e);
      toast(e.code === "permission-denied"
        ? "Règle Firestore manquante pour « factures » — publie les règles"
        : "Erreur d'enregistrement", true);
    }
  });

  $("#btn-fact-csv").addEventListener("click", () => {
    const { liste, libelle } = factSource;
    if (!liste.length) return toast("Aucune facture à exporter", true);
    const cell = v => { const x = String(v ?? ""); return /[";\n]/.test(x) ? `"${x.replace(/"/g, '""')}"` : x; };
    const nb = n => (parseFloat(n) || 0).toFixed(2).replace(".", ",");
    const tri = [...liste].sort((a, b) => dateFacture(a) - dateFacture(b));
    const lignes = [["Date", "Fournisseur", "N° facture", "Catégorie", "Montant (€)", "Note", "Fichier"]];
    tri.forEach(f => lignes.push([dateFacture(f).toLocaleDateString("fr-FR"), f.fournisseur, f.numero, f.categorie, nb(f.montant), f.note, f.fichier]));
    lignes.push(["Total", "", "", tri.length + " factures", nb(tri.reduce((s, f) => s + (parseFloat(f.montant) || 0), 0)), "", ""]);
    const csv = "﻿" + lignes.map(l => l.map(cell).join(";")).join("\r\n");
    const url = URL.createObjectURL(new Blob([csv], { type: "text/csv;charset=utf-8" }));
    const a = document.createElement("a");
    a.href = url; a.download = `factures-fournisseurs-${libelle}.csv`;
    document.body.appendChild(a); a.click(); a.remove();
    setTimeout(() => URL.revokeObjectURL(url), 1000);
    toast("Factures téléchargées ✓");
  });
}
initFactures();

function rendreFactures(annee, mois) {
  const portee = $("#fact-portee").value;
  let liste, libelle;
  if (portee === "annee") {
    liste = facturesFourn.filter(f => dateFacture(f).getFullYear() === annee);
    libelle = String(annee);
  } else if (portee === "tout") {
    liste = facturesFourn; libelle = "tout";
  } else {
    liste = facturesDuMois(annee, mois);
    libelle = annee + "-" + String(mois).padStart(2, "0");
  }
  factSource = { liste, libelle };
  const total = liste.reduce((s, f) => s + (parseFloat(f.montant) || 0), 0);
  const nomPortee = { mois: MOIS_FR[mois - 1] + " " + annee, annee: "année " + annee, tout: "depuis le début" }[portee];
  $("#fact-resume").textContent = liste.length
    ? `${liste.length} facture${liste.length > 1 ? "s" : ""} · ${eur(total)} — ${nomPortee}`
    : "aucune facture — " + nomPortee;
  $("#fact-titre").textContent = "Factures fournisseurs" + (liste.length ? " — " + eur(total) : "");

  // Répartition par fournisseur (barres proportionnelles)
  const parF = {};
  liste.forEach(f => (parF[f.fournisseur] = (parF[f.fournisseur] || 0) + (parseFloat(f.montant) || 0)));
  const rangs = Object.entries(parF).sort((a, b) => b[1] - a[1]);
  const maxF = rangs.length ? rangs[0][1] : 1;
  $("#fact-repartition").innerHTML = rangs.map(([nom, v]) => `
    <div class="fact-rep-ligne">
      <span class="fact-rep-nom">${echap(nom)}</span>
      <span class="fact-rep-barre"><i style="width:${Math.max(2, v / maxF * 100)}%"></i></span>
      <b>${eur(v)}</b>
    </div>`).join("");

  const tri = [...liste].sort((a, b) => dateFacture(b) - dateFacture(a));
  $("#fact-liste").innerHTML = tri.length ? tri.map(f => `
    <div class="cmd-ligne">
      <div class="cmd-info">
        ${echap(f.fournisseur)}${f.numero ? `<span class="cmd-ref"> · n° ${echap(f.numero)}</span>` : ""}
        <div class="cmd-ticket">${dateFacture(f).toLocaleDateString("fr-FR")} · ${echap(f.categorie || "")}${f.note ? " — " + echap(f.note) : ""}</div>
      </div>
      ${f.fichier ? `<a class="fact-pj" href="${echapAttr(f.fichier)}" target="_blank" rel="noopener" title="Voir la facture">📎</a>` : ""}
      <b style="font-family:'JetBrains Mono',monospace;white-space:nowrap">${eur(parseFloat(f.montant) || 0)}</b>
      <button class="btn-recue btn-fact-suppr" data-id="${f.id}" style="border-color:var(--emauxrouge);color:var(--emauxrouge)">🗑</button>
    </div>`).join("") : "<p class='liste-vide'>Aucune facture sur cette période.</p>";
  $$(".btn-fact-suppr").forEach(b => b.addEventListener("click", async () => {
    if (!confirm("Supprimer cette facture ?")) return;
    await deleteDoc(doc(db, "factures", b.dataset.id));
    toast("Facture supprimée");
  }));
}

function rendreBilan() {
  initBilanMois();
  const [annee, mois] = $("#bilan-mois").value.split("-").map(Number);
  const dansLeMois = d => d && d.getFullYear() === annee && d.getMonth() + 1 === mois;
  const somme = l => l.reduce((s, t) => s + montantTicket(t), 0);
  const repartition = l => {
    const nPro = l.filter(t => t.clientPro).length;
    const nCli = l.length - nPro;
    return [nCli ? nCli + " client" + (nCli > 1 ? "s" : "") : "", nPro ? nPro + " pro" : ""].filter(Boolean).join(" · ");
  };

  // ---------- 1. Le mois : encaissé, coûts, marge ----------
  const chiffresMois = (a, m) => {
    const rendus = tousTickets.filter(t => {
      const d = t.statut === "rendu" ? dateStatut(t, "rendu") : null;
      return d && d.getFullYear() === a && d.getMonth() + 1 === m;
    });
    const ventes = ventesDuMois(a, m);
    const prest = somme(rendus);
    const vent = ventes.reduce((s, v) => s + (parseFloat(v.montant) || 0), 0);
    const couts = rendus.reduce((s, t) => s + coutPieces(t), 0) + ventes.reduce((s, v) => s + (parseFloat(v.cout) || 0), 0);
    return { rendus, ventes, prest, vent, couts, total: prest + vent, marge: prest + vent - couts };
  };
  const c = chiffresMois(annee, mois);
  const precedent = mois === 1 ? chiffresMois(annee - 1, 12) : chiffresMois(annee, mois - 1);
  const ventesMois = c.ventes;

  $("#fin-titre").textContent = MOIS_FR[mois - 1] + " " + annee;
  $("#fin-total").textContent = eur(c.total);
  const ev = $("#fin-evol");
  if (precedent.total > 0) {
    const pct = Math.round((c.total - precedent.total) / precedent.total * 100);
    ev.textContent = (pct >= 0 ? "▲ +" : "▼ ") + pct + " % vs " + MOIS_FR[(mois + 10) % 12];
    ev.className = "fin-evol " + (pct >= 0 ? "hausse" : "baisse");
  } else {
    ev.textContent = precedent.total === 0 && c.total > 0 ? "premier mois encaissé" : "";
    ev.className = "fin-evol";
  }
  const nPiles = ventesMois.filter(v => v.type === "pile").length;
  const aujourdHui = new Date();
  const pilesJour = ventesLibres.filter(v => {
    if (v.type !== "pile") return false;
    const d = new Date(v.date);
    return d.toDateString() === aujourdHui.toDateString();
  }).length;
  // Rentabilité réelle : encaissé − factures fournisseurs du mois
  const factMois = facturesDuMois(annee, mois);
  const totalFact = factMois.reduce((s, f) => s + (parseFloat(f.montant) || 0), 0);
  const resultat = c.total - totalFact;
  const tauxRes = c.total ? Math.round(resultat / c.total * 100) : 0;
  $("#fin-lignes").innerHTML = `
    <div class="fin-ligne"><span>Prestations <em>${c.rendus.length} montre${c.rendus.length > 1 ? "s" : ""} rendue${c.rendus.length > 1 ? "s" : ""}</em></span><b>${eur(c.prest)}</b></div>
    <div class="fin-ligne"><span>Ventes <em>${ventesMois.length} vente${ventesMois.length > 1 ? "s" : ""} dont ${nPiles} pile${nPiles > 1 ? "s" : ""}</em></span><b>${eur(c.vent)}</b></div>
    <div class="fin-ligne fin-cout"><span>Factures fournisseurs <em>${factMois.length ? factMois.length + " facture" + (factMois.length > 1 ? "s" : "") : "aucune saisie"}</em></span><b>− ${eur(totalFact)}</b></div>
    <div class="fin-ligne fin-marge ${resultat < 0 ? "negatif" : ""}"><span>Résultat du mois${c.total ? ` <em>${tauxRes} %</em>` : ""}</span><b>${resultat >= 0 ? "" : "− "}${eur(Math.abs(resultat))}</b></div>
    ${factMois.length ? "" : `<div class="fin-note">Sans facture saisie ce mois : marge estimée sur les coûts des tickets ${eur(c.marge)}</div>`}`;
  $("#fin-piles").textContent = "🔋 " + pilesJour + " pile" + (pilesJour > 1 ? "s" : "") + " aujourd'hui";
  $("#btn-pile-annuler").hidden = !ventesLibres.some(v => v.type === "pile");

  rendreJournalVentes(ventesMois);
  rendreFactures(annee, mois);

  // ---------- 2. L'atelier maintenant ----------
  const etapes = [
    { id: "a_deviser", libelle: "Devis à effectuer", couleur: "var(--texte-2)", liste: tousTickets.filter(t => ["depose", "diagnostic"].includes(t.statut)) },
    { id: "devis_envoye", libelle: "Devis en attente", couleur: "var(--laiton)", liste: tousTickets.filter(t => t.statut === "devis_envoye") },
    { id: "accepte", libelle: "En réparation", couleur: "var(--acier-bleu)", liste: tousTickets.filter(t => ["accepte", "en_cours", "piece_attente"].includes(t.statut)) },
    { id: "pret", libelle: "Prêts à retirer", couleur: "var(--emauxvert)", liste: tousTickets.filter(t => t.statut === "pret") }
  ];
  $("#bilan-flux").innerHTML = etapes.map((e, i) => `
    <button type="button" class="flux-etape" data-filtre="${e.id}" style="--c:${e.couleur}">
      <span class="flux-libelle">${e.libelle}</span>
      <span class="flux-n">${e.liste.length}</span>
      <span class="flux-eur">${somme(e.liste) ? eur(somme(e.liste)) : "—"}</span>
      <span class="flux-rep">${repartition(e.liste) || "&nbsp;"}</span>
    </button>${i < etapes.length - 1 ? '<span class="flux-fleche">›</span>' : ""}`).join("");
  $$("#bilan-flux .flux-etape").forEach(b => b.addEventListener("click", () => {
    // Ouvre l'onglet Client si l'étape contient des clients, sinon Pro, sinon Pendules
    const liste = etapes.find(e => e.id === b.dataset.filtre).liste;
    const nClient = liste.filter(t => !t.clientPro && t.typeObjet !== TYPE_PENDULE).length;
    const nPro = liste.filter(t => t.clientPro && t.typeObjet !== TYPE_PENDULE).length;
    modePendule = !nClient && !nPro && liste.length > 0;
    modePro = !nClient && nPro > 0;
    filtreActif = b.dataset.filtre;
    $$(".filtre").forEach(x => x.classList.toggle("actif", x.dataset.statut === filtreActif));
    montrerVue("tickets");
  }));

  // ---------- 3. À relancer ----------
  const JOUR = 864e5;
  const depuis = d => d ? Math.floor((Date.now() - d.getTime()) / JOUR) : 0;
  const relances = [
    ...tousTickets.filter(t => t.statut === "devis_envoye").map(t => {
      const d = t.devis && t.devis.dateEnvoi ? new Date(t.devis.dateEnvoi) : dateStatut(t, "devis_envoye");
      return { t, j: depuis(d), motif: "devis sans réponse", seuil: 7 };
    }),
    ...tousTickets.filter(t => t.statut === "pret").map(t => ({ t, j: depuis(dateStatut(t, "pret")), motif: "prête, pas retirée", seuil: 14 }))
  ].filter(r => r.j >= r.seuil).sort((a, b) => b.j - a.j);
  $("#bilan-relances").innerHTML = relances.length ? relances.map(r => `
    <div class="relance" data-id="${r.t.id}">
      <span class="relance-num">N° ${r.t.numero}</span>
      <span class="relance-client">${echap(r.t.clientNom)}${r.t.clientPro ? ' <span class="tag-pro">PRO</span>' : ""}
        <em>${echap([r.t.marque, r.t.modele].filter(Boolean).join(" ") || r.t.typeObjet || "")}</em></span>
      <span class="relance-motif" title="${r.motif}">${r.motif.startsWith("devis") ? "devis" : "prête"} · <b>${r.j} j</b></span>
      <a class="relance-tel" href="tel:${echapAttr(chiffresTel(r.t.clientTel))}" title="${echapAttr(fmtTel(r.t.clientTel))}">📞</a>
    </div>`).join("")
    : "<p class='liste-vide'>Rien à relancer.</p>";
  $("#bloc-relances h2").textContent = "À relancer" + (relances.length ? " (" + relances.length + ")" : "");
  $$("#bilan-relances .relance").forEach(el => el.addEventListener("click", e => {
    if (e.target.closest("a")) return;
    ouvrirFiche(el.dataset.id);
  }));

  // ---------- 4. Pièces : résumé (détail sur la page Pièces) ----------
  const cptP = comptesPieces();
  $("#bilan-pieces").innerHTML = ETATS_PIECE.map(e => `
    <button type="button" class="pieces-resume-ligne" data-etat="${e.id}" style="--c:${e.couleur}">
      <span>${e.icone} ${e.label}</span><b>${cptP[e.id]}</b>
    </button>`).join("") + `<button type="button" class="btn btn-secondaire pieces-resume-ouvrir" data-etat="">Ouvrir la page Pièces ›</button>`;
  $$("#bilan-pieces [data-etat]").forEach(b => b.addEventListener("click", () => {
    if (b.dataset.etat) ongletPieces = b.dataset.etat;
    montrerVue("pieces");
  }));

  // --- Dû par les clients pro ---
  // À facturer : UNIQUEMENT les montres rendues (non facturées), devis validé ou accord oral.
  // En atelier : travail engagé (accepté / en réparation / prêt), pas encore rendu.
  const proTickets = tousTickets.filter(t => t.clientPro && montantTicket(t) > 0);
  const parClient = {};
  proTickets.forEach(t => {
    const c = parClient[t.clientNom] || (parClient[t.clientNom] = { enCours: 0, nEnCours: 0, du: 0, nDu: 0, cumul: 0, nCumul: 0, tickets: [] });
    if (t.statut === "rendu") {
      if (!t.facture) { c.du += montantTicket(t); c.nDu++; c.tickets.push(t); }
      else { c.cumul += montantTicket(t); c.nCumul++; }
    } else if (["accepte", "piece_attente", "en_cours", "pret"].includes(t.statut)) {
      c.enCours += montantTicket(t); c.nEnCours++;
    }
  });
  const noms = Object.keys(parClient).sort();
  let totalEnCours = 0, totalDu = 0, totalCumul = 0;
  $("#bilan-pro").innerHTML = noms.length ? `
    <div class="bilan-ligne bilan-ligne-pro bilan-ligne-titre">
      <span>Client</span><span>En atelier</span><span>À facturer</span><span>Facturé (cumul)</span><span></span>
    </div>
    ${noms.map((n, idx) => {
      const c = parClient[n];
      totalEnCours += c.enCours; totalDu += c.du; totalCumul += c.cumul;
      return `<div class="bilan-ligne bilan-ligne-pro">
        <span>${echap(n)}</span>
        <span>${c.nEnCours ? eur(c.enCours) + " (" + c.nEnCours + ")" : "—"}</span>
        <span>${c.nDu ? eur(c.du) + " (" + c.nDu + ")" : "—"}</span>
        <span>${c.nCumul ? eur(c.cumul) : "—"}</span>
        <span>${c.nDu ? `<button class="btn-facture" data-client="${echap(n)}">✓ Facturé</button>` : ""}</span>
      </div>`;
    }).join("")}
    <div class="bilan-ligne bilan-ligne-pro bilan-ligne-total">
      <span>Total</span><span>${eur(totalEnCours)}</span><span>${eur(totalDu)}</span><span>${eur(totalCumul)}</span><span></span>
    </div>`
    : "<p class='liste-vide'>Aucun devis pro accepté pour l'instant.</p>";

  // Bouton "Facturé" : remet le solde du client à zéro (marque les tickets rendus comme facturés)
  $$(".btn-facture").forEach(b => b.addEventListener("click", async () => {
    const nom = b.dataset.client;
    const c = parClient[nom];
    if (!c || !c.tickets.length) return;
    if (!confirm(`Marquer comme facturés les ${c.nDu} ticket(s) de ${nom} (${eur(c.du)}) ?\nLe solde "À facturer" repassera à zéro.`)) return;
    const dateFacture = new Date().toISOString();
    try {
      await Promise.all(c.tickets.map(t => updateDoc(doc(db, "tickets", t.id), {
        facture: true, factureDate: dateFacture, updatedAt: serverTimestamp()
      })));
      toast(`${nom} : ${eur(c.du)} marqués facturés ✓`);
    } catch (e) {
      console.error(e);
      toast("Erreur lors du marquage", true);
    }
  }));


  rendreCourbe(annee, mois);
}

const MOIS_COURT = ["jan", "fév", "mars", "avr", "mai", "juin", "juil", "août", "sep", "oct", "nov", "déc"];
function rendreCourbe(anneeSel, moisSel) {
  // Barres empilées : prestations (tickets rendus) + ventes, 12 derniers mois
  const maintenant = new Date();
  const points = [];
  for (let i = 11; i >= 0; i--) {
    const d = new Date(maintenant.getFullYear(), maintenant.getMonth() - i, 1);
    points.push({ a: d.getFullYear(), m: d.getMonth(), prest: 0, vent: 0, fact: 0 });
  }
  const cible = d => points.find(x => x.a === d.getFullYear() && x.m === d.getMonth());
  tousTickets.filter(t => t.statut === "rendu").forEach(t => {
    const d = dateStatut(t, "rendu");
    const p = d && cible(d);
    if (p) p.prest += montantTicket(t);
  });
  ventesLibres.forEach(v => {
    const p = cible(new Date(v.date));
    if (p) p.vent += parseFloat(v.montant) || 0;
  });
  facturesFourn.forEach(f => {
    const p = cible(dateFacture(f));
    if (p) p.fact += parseFloat(f.montant) || 0;
  });

  const C_PREST = "#B58C38", C_VENTE = "#4A8BD6";
  const L = 640, H = 210, bas = 172, haut = 26, marge = 14;
  const max = Math.max(...points.map(p => p.prest + p.vent), 1);
  const pas = (L - marge * 2) / 12;
  const larg = Math.min(30, pas * 0.56);
  const hauteur = v => (v / max) * (bas - haut);
  const barre = (x, y, w, h, coul, arrondi) => {
    if (h <= 0) return "";
    const r = Math.min(4, h, w / 2);
    // coins arrondis seulement en haut (extrémité des données)
    return arrondi
      ? `<path d="M${x},${y + h} V${y + r} Q${x},${y} ${x + r},${y} H${x + w - r} Q${x + w},${y} ${x + w},${y + r} V${y + h} Z" fill="${coul}"/>`
      : `<rect x="${x}" y="${y}" width="${w}" height="${h}" fill="${coul}"/>`;
  };

  const barres = points.map((p, i) => {
    const x = marge + i * pas + (pas - larg) / 2;
    const hP = hauteur(p.prest), hV = hauteur(p.vent);
    const gap = hP > 0 && hV > 0 ? 2 : 0;
    const sel = p.a === anneeSel && p.m === moisSel - 1;
    const total = p.prest + p.vent;
    return `<g class="barre-mois ${sel ? "sel" : ""}" data-mois="${p.a}-${String(p.m + 1).padStart(2, "0")}"
        data-info="${MOIS_FR[p.m]} ${p.a}|${eur(p.prest)}|${eur(p.vent)}|${eur(total)}|${eur(p.fact)}|${(total - p.fact < 0 ? "− " : "") + eur(Math.abs(total - p.fact))}">
      <rect class="zone" x="${marge + i * pas}" y="0" width="${pas}" height="${H}" fill="transparent"/>
      ${barre(x, bas - hP, larg, hP, C_PREST, hV === 0)}
      ${barre(x, bas - hP - gap - hV, larg, hV, C_VENTE, true)}
      ${sel && total ? `<text x="${x + larg / 2}" y="${bas - hP - gap - hV - 8}" text-anchor="middle" class="barre-val">${Math.round(total)}</text>` : ""}
      <text x="${x + larg / 2}" y="${bas + 20}" text-anchor="middle" class="barre-mois-lib">${MOIS_COURT[p.m]}${p.m === 0 ? " " + String(p.a).slice(2) : ""}</text>
      ${sel ? `<line x1="${x}" x2="${x + larg}" y1="${bas + 28}" y2="${bas + 28}" stroke="var(--laiton)" stroke-width="2" stroke-linecap="round"/>` : ""}
    </g>`;
  }).join("");

  $("#bilan-courbe").innerHTML = `
    <div class="graph-legende">
      <span><i style="background:${C_PREST}"></i>Prestations</span>
      <span><i style="background:${C_VENTE}"></i>Ventes</span>
      <span class="graph-aide">touchez une barre pour afficher le mois</span>
    </div>
    <div class="graph-zone">
      <svg viewBox="0 0 ${L} ${H}" style="width:100%;height:auto;display:block" xmlns="http://www.w3.org/2000/svg" role="img" aria-label="Encaissé par mois sur 12 mois">
        <line x1="${marge}" y1="${bas}" x2="${L - marge}" y2="${bas}" stroke="var(--ligne)" stroke-width="1"/>
        ${barres}
      </svg>
      <div class="graph-bulle" hidden></div>
    </div>`;

  const bulle = $("#bilan-courbe .graph-bulle");
  $$("#bilan-courbe .barre-mois").forEach(g => {
    g.addEventListener("mouseenter", () => {
      const [nom, pr, ve, to, fa, re] = g.dataset.info.split("|");
      bulle.innerHTML = `<b>${nom}</b><div><i style="background:${C_PREST}"></i>Prestations <span>${pr}</span></div><div><i style="background:${C_VENTE}"></i>Ventes <span>${ve}</span></div><div class="bulle-total">Encaissé <span>${to}</span></div><div>Factures <span>− ${fa}</span></div><div class="bulle-total">Résultat <span>${re}</span></div>`;
      const zone = g.querySelector(".zone").getBoundingClientRect();
      const parent = bulle.parentElement.getBoundingClientRect();
      bulle.hidden = false;
      let gauche = zone.left - parent.left + zone.width / 2 - bulle.offsetWidth / 2;
      gauche = Math.max(0, Math.min(parent.width - bulle.offsetWidth, gauche));
      bulle.style.left = gauche + "px";
    });
    g.addEventListener("mouseleave", () => (bulle.hidden = true));
    g.addEventListener("click", () => {
      const sel = $("#bilan-mois");
      if ([...sel.options].some(o => o.value === g.dataset.mois)) {
        sel.value = g.dataset.mois;
        rendreBilan();
      }
    });
  });
}

// ------------------------------------------------------------
// Contrôle final + certificat de révision
// ------------------------------------------------------------
$("#btn-sauver-controle").addEventListener("click", async () => {
  const t = ticketOuvert;
  await updateDoc(doc(db, "tickets", t.id), {
    controle: {
      marche: $("#ctrl-marche").value.trim(),
      amplitude: $("#ctrl-amplitude").value.trim(),
      reserve: $("#ctrl-reserve").value.trim(),
      remarque: $("#ctrl-remarque").value.trim(),
      date: new Date().toISOString()
    },
    updatedAt: serverTimestamp()
  });
  toast("Contrôle enregistré ✓");
});

$("#btn-certificat").addEventListener("click", () => {
  const t = ticketOuvert;
  const c = t.controle || {
    marche: $("#ctrl-marche").value.trim(),
    amplitude: $("#ctrl-amplitude").value.trim(),
    reserve: $("#ctrl-reserve").value.trim(),
    remarque: $("#ctrl-remarque").value.trim()
  };
  imprimerPages(pageCertifHTML(t, c));
});

// ------------------------------------------------------------
// Impression ticket A6
// ------------------------------------------------------------
$("#btn-imprimer").addEventListener("click", () => { if (ticketOuvert) imprimerTicket(ticketOuvert); });

$("#btn-renvoyer-depot").addEventListener("click", async () => {
  const t = ticketOuvert;
  if (!t) return;
  const destinataires = (t.clientEmails && t.clientEmails.length ? t.clientEmails : [t.clientEmail]).filter(Boolean).join(", ");
  if (!destinataires) return toast("Aucun email sur ce ticket — corrige-le d'abord (✎)", true);
  const btn = $("#btn-renvoyer-depot");
  btn.disabled = true;
  try {
    const r = await fetch("/.netlify/functions/send-depot", {
      method: "POST",
      headers: await enTetesAtelier(),
      body: JSON.stringify({
        email: destinataires,
        horaires: configAtelier.horaires,
        nom: t.clientNom,
        civilite: t.clientCivilite || "",
        tickets: [{
          numero: t.numero,
          objet: [t.typeObjet, t.marque, t.modele].filter(Boolean).join(" · "),
          numSerie: t.numSerie,
          etat: [...(t.etat || []), t.etatTexte].filter(Boolean).join(", "),
          demande: [t.demande, t.demandeTexte].filter(Boolean).join(" — ")
        }]
      })
    });
    toast(r.ok ? "Ticket de dépôt renvoyé ✓" : "Échec du renvoi", !r.ok);
  } catch {
    toast("Échec du renvoi", true);
  } finally {
    btn.disabled = false;
  }
});

function pageTicketHTML(t) {
  const d = t.createdAt?.toDate ? t.createdAt.toDate() : new Date(t.createdAt || Date.now());
  return `<div class="pt-page">
  <div class="pt-entete">
    <div class="pt-marque">HORLOGERIE HARATYK</div>
    <div class="pt-coord">43 rue du Vieux Four · 59700 Marcq-en-Barœul<br>07 85 85 10 80 · horlogerie-haratyk.fr</div>
  </div>
  <div class="pt-numero">TICKET DE DÉPÔT N° ${t.numero}</div>
  ${t.contremarque ? `<div class="pt-date" style="font-weight:600">Contremarque : ${echap(t.contremarque)}</div>` : ""}
  <div class="pt-date">Déposé le ${d.toLocaleDateString("fr-FR")}</div>
  <div class="pt-section">
    <div class="pt-ligne"><span>Client</span><b>${echap((t.clientCivilite ? t.clientCivilite + " " : "") + t.clientNom)}</b></div>
    <div class="pt-ligne"><span>Téléphone</span><b>${echap(fmtTel(t.clientTel))}</b></div>
  </div>
  <div class="pt-section">
    <div class="pt-ligne"><span>Objet</span><b>${echap([t.typeObjet, t.marque, t.modele].filter(Boolean).join(" · "))}</b></div>
    ${t.numSerie ? `<div class="pt-ligne"><span>N° série</span><b>${echap(t.numSerie)}</b></div>` : ""}
    <div class="pt-ligne"><span>État constaté</span><span>${echap([...(t.etat || []), t.etatTexte].filter(Boolean).join(", ") || "RAS")}</span></div>
    <div class="pt-ligne"><span>Demande</span><span>${echap([t.demande, t.demandeTexte].filter(Boolean).join(" — "))}</span></div>
  </div>
  <div class="pt-pied">
    À présenter lors du retrait.<br>
    ${echap(configAtelier.horaires)}.<br>
    Paiement : espèces ou chèque.
  </div>
</div>`;
}

function pageCertifHTML(t, c) {
  return `<div class="pt-page">
  <div class="pt-entete">
    <div class="pt-marque">HORLOGERIE HARATYK</div>
    <div class="pt-coord">43 rue du Vieux Four · 59700 Marcq-en-Barœul<br>07 85 85 10 80 · horlogerie-haratyk.fr · SIRET 988 378 378</div>
  </div>
  <div class="pt-numero">CERTIFICAT DE RÉVISION</div>
  <div class="pt-date">Ticket n° ${t.numero} — le ${new Date().toLocaleDateString("fr-FR")}</div>
  <div class="pt-section">
    <div class="pt-ligne"><span>Objet</span><b>${echap([t.typeObjet, t.marque, t.modele].filter(Boolean).join(" · "))}</b></div>
    ${t.numSerie ? `<div class="pt-ligne"><span>N° série</span><b>${echap(t.numSerie)}</b></div>` : ""}
    <div class="pt-ligne"><span>Client</span><b>${echap((t.clientCivilite ? t.clientCivilite + " " : "") + t.clientNom)}</b></div>
  </div>
  <div class="pt-section">
    <div class="pt-ligne"><span>Interventions</span><span>${echap((t.pieces || []).length
      ? "Révision complète — " + t.pieces.map(p => p.designation).join(", ")
      : "Révision complète (démontage, nettoyage, lubrification, réglage)")}</span></div>
  </div>
  <div class="pt-section">
    <div class="pt-ligne"><span>Marche</span><b>${echap(c.marche || "—")}</b></div>
    <div class="pt-ligne"><span>Amplitude</span><b>${echap(c.amplitude || "—")}</b></div>
    ${c.reserve ? `<div class="pt-ligne"><span>Réserve</span><b>${echap(c.reserve)}</b></div>` : ""}
    ${c.remarque ? `<div class="pt-ligne"><span>Remarque</span><span>${echap(c.remarque)}</span></div>` : ""}
  </div>
  <div class="pt-pied">
    Révision garantie <b>1 an</b> à compter du ${new Date().toLocaleDateString("fr-FR")}<br>
    (hors chocs, oxydation et usure du bracelet).<br>
    Viktor Haratyk — Artisan horloger, CAP Horlogerie
  </div>
</div>`;
}

function imprimerPages(html) {
  $("#print-zone").innerHTML = html;
  window.print();
}

function imprimerTicket(t) { imprimerPages(pageTicketHTML(t)); }
function imprimerTickets(liste) { imprimerPages(liste.map(pageTicketHTML).join("")); }

// Rendu initial des listes (valeurs par défaut, remplacées dès la config chargée)
rendreListesParametrees();

// ------------------------------------------------------------
// Notifications de l'atelier (devis acceptés / refusés par les clients)
// ------------------------------------------------------------
var ticketDemandeNotif = new URLSearchParams(location.search).get("t");
const VAPID_PUBLIC_KEY = "BAmRdio-yTF6aRvXkJRTzmm5WnvONSAJpYMFsv3ZR5fDCdp-Pkui-H3kd2rJ3OSAVGKsc-Ecv35wCalQ34tZt7A";
const pushDispo = () => "serviceWorker" in navigator && "PushManager" in window && "Notification" in window;

function cleVapid(base64) {
  const pad = "=".repeat((4 - base64.length % 4) % 4);
  const b = atob((base64 + pad).replace(/-/g, "+").replace(/_/g, "/"));
  return Uint8Array.from([...b].map(c => c.charCodeAt(0)));
}
async function idAbonnement(endpoint) {
  const h = await crypto.subtle.digest("SHA-256", new TextEncoder().encode(endpoint));
  return [...new Uint8Array(h)].map(x => x.toString(16).padStart(2, "0")).join("").slice(0, 40);
}
const swAtelier = () => navigator.serviceWorker.register("/atelier/sw.js", { scope: "/atelier/" });

async function sauverAbonnementAtelier(abo) {
  const user = auth.currentUser;
  if (!user) return;
  const j = abo.toJSON();
  await setDoc(doc(db, "pushAbonnements", await idAbonnement(j.endpoint)), {
    email: user.email, emailMin: user.email.toLowerCase(),
    endpoint: j.endpoint, keys: j.keys, role: "atelier",
    appareil: navigator.userAgent.slice(0, 180), majLe: serverTimestamp()
  });
}

async function majBoutonNotifAtelier() {
  const btn = $("#btn-notif-atelier"), test = $("#btn-notif-test"), info = $("#notif-atelier-info");
  if (!btn) return;
  if (!pushDispo()) {
    btn.disabled = true; test.hidden = true;
    info.textContent = "Ce navigateur ne gère pas les notifications (sur iPad/iPhone : ajouter l'atelier à l'écran d'accueil).";
    return;
  }
  if (Notification.permission === "denied") {
    btn.textContent = "🔕 Notifications bloquées"; btn.dataset.etat = "bloque"; test.hidden = true;
    info.textContent = "Autorise-les via le cadenas 🔒 à gauche de l'adresse.";
    return;
  }
  const reg = await navigator.serviceWorker.getRegistration("/atelier/");
  const abo = reg && await reg.pushManager.getSubscription();
  const actif = !!abo && Notification.permission === "granted";
  btn.textContent = actif ? "🔔 Notifications activées — désactiver" : "🔔 Activer les notifications";
  btn.dataset.etat = actif ? "actif" : "inactif";
  test.hidden = !actif;
  info.textContent = actif ? "Cet appareil sera prévenu des réponses aux devis." : "";
  if (actif) sauverAbonnementAtelier(abo).catch(() => {});
}

$("#btn-notif-atelier").addEventListener("click", async () => {
  const btn = $("#btn-notif-atelier");
  try {
    btn.disabled = true;
    if (btn.dataset.etat === "bloque") {
      alert("Les notifications sont bloquées pour ce site.\nClique sur le cadenas 🔒 à gauche de l'adresse, puis autorise « Notifications ».");
    } else if (btn.dataset.etat === "actif") {
      const reg = await navigator.serviceWorker.getRegistration("/atelier/");
      const abo = reg && await reg.pushManager.getSubscription();
      if (abo) {
        try { await deleteDoc(doc(db, "pushAbonnements", await idAbonnement(abo.endpoint))); } catch {}
        await abo.unsubscribe();
      }
      toast("Notifications désactivées sur cet appareil");
    } else {
      const perm = await Notification.requestPermission();
      if (perm !== "granted") { toast("Notifications non autorisées", true); return; }
      const reg = await swAtelier();
      await navigator.serviceWorker.ready;
      const abo = (await reg.pushManager.getSubscription())
        || await reg.pushManager.subscribe({ userVisibleOnly: true, applicationServerKey: cleVapid(VAPID_PUBLIC_KEY) });
      await sauverAbonnementAtelier(abo);
      toast("Notifications activées ✓ — tu seras prévenu des réponses aux devis");
    }
  } catch (e) {
    console.error(e);
    toast(e.code === "permission-denied" ? "Règle Firestore « pushAbonnements » manquante" : "Impossible d'activer les notifications ici", true);
  } finally {
    btn.disabled = false;
    majBoutonNotifAtelier();
  }
});

$("#btn-notif-test").addEventListener("click", async () => {
  const btn = $("#btn-notif-test");
  btn.disabled = true;
  try {
    const r = await fetch("/.netlify/functions/notifier-pro", {
      method: "POST",
      headers: { "Content-Type": "application/json", Authorization: "Bearer " + await auth.currentUser.getIdToken() },
      body: JSON.stringify({ type: "test" })
    });
    const res = await r.json().catch(() => ({}));
    if (r.ok && res.envoyes > 0) toast(`Test envoyé ✓ (${res.envoyes} appareil${res.envoyes > 1 ? "s" : ""}) — la notification doit apparaître`);
    else if (r.ok) toast("Aucun appareil de l'atelier abonné — active d'abord les notifications", true);
    else toast("Échec du test : " + (res.error || "erreur " + r.status), true);
  } catch {
    toast("Échec du test (connexion)", true);
  } finally {
    btn.disabled = false;
  }
});

// Clic sur une notification alors que l'atelier est déjà ouvert
if ("serviceWorker" in navigator) {
  navigator.serviceWorker.addEventListener("message", e => {
    if (e.data && e.data.type === "ouvrir") {
      const id = new URL(e.data.url, location.origin).searchParams.get("t");
      if (id && tousTickets.some(t => t.id === id)) ouvrirFiche(id);
      else if (id) ticketDemandeNotif = id;
    }
  });
  if (pushDispo() && Notification.permission === "granted") swAtelier().catch(() => {});
}

// ============================================================
// Analytique : statistiques détaillées de l'atelier
// ============================================================
let anaTickets = null;        // historique complet (chargé à l'ouverture)
let anaChargement = null;

const J = 86400000;
const dEntree = t => t.createdAt?.toDate ? t.createdAt.toDate() : (t.createdAt ? new Date(t.createdAt) : null);
const dIso = v => (v ? new Date(v) : null);
const jours = (a, b) => (a && b && b >= a ? (b - a) / J : null);
const moyenne = l => (l.length ? l.reduce((s, x) => s + x, 0) / l.length : null);
const mediane = l => {
  if (!l.length) return null;
  const s = [...l].sort((a, b) => a - b), m = Math.floor(s.length / 2);
  return s.length % 2 ? s[m] : (s[m - 1] + s[m]) / 2;
};
const fmtJ = v => {
  if (v == null) return "—";
  if (v < 1) return Math.max(1, Math.round(v * 24)) + " h";
  return (v < 10 ? v.toFixed(1).replace(".", ",") : Math.round(v)) + " j";
};
const fmtPct = v => (v == null ? "—" : Math.round(v * 100) + " %");
const cleMois = d => d.getFullYear() + "-" + String(d.getMonth() + 1).padStart(2, "0");
const MOIS_COURTS = ["janv.", "févr.", "mars", "avr.", "mai", "juin", "juil.", "août", "sept.", "oct.", "nov.", "déc."];
const libMois = (a, m, court) => (court ? MOIS_COURTS[m - 1] + " " + String(a).slice(2) : MOIS_FR[m - 1] + " " + a);
const estPendule = t => t.typeObjet === TYPE_PENDULE;

// Délais d'un ticket (en jours), null si l'étape n'a pas eu lieu
function delaisTicket(t) {
  const dv = t.devis || {};
  const entree = dEntree(t);
  const envoi = dIso(dv.dateEnvoi) || dateStatut(t, "devis_envoye");
  const reponse = dIso(dv.dateReponse);
  const accepte = dv.statut === "accepte" ? (reponse || dateStatut(t, "accepte")) : dateStatut(t, "accepte");
  const pret = dateStatut(t, "pret");
  const rendu = t.statut === "rendu" ? dateStatut(t, "rendu") : null;
  return {
    devis: jours(entree, envoi),                 // dépôt → devis envoyé
    reponse: jours(envoi, reponse),              // devis envoyé → réponse du client
    reparation: jours(accepte, pret),            // accord → prêt
    retrait: jours(pret, rendu),                 // prêt → rendu
    total: jours(entree, rendu)                  // dépôt → rendu
  };
}

async function ouvrirAnalyse() {
  if (!anaTickets) {
    $("#ana-source").textContent = "Chargement de tout l'historique…";
    rendreAnalyse(); // affichage immédiat avec les tickets déjà en mémoire
    if (!anaChargement) {
      anaChargement = getDocs(query(collection(db, "tickets"), orderBy("createdAt", "desc")))
        .then(snap => { anaTickets = []; snap.forEach(d => anaTickets.push({ id: d.id, ...d.data() })); })
        .catch(err => { console.error("Analytique : lecture complète refusée", err); anaTickets = null; })
        .finally(() => { anaChargement = null; });
    }
    await anaChargement;
  }
  if (!$("#vue-analyse").hidden) rendreAnalyse();
}

function ticketsAnalyse() {
  // Historique complet + versions à jour des tickets suivis en direct
  const parId = new Map((anaTickets || []).map(t => [t.id, t]));
  tousTickets.forEach(t => parId.set(t.id, t));
  return [...parId.values()].filter(t => !t.supprime);
}

function rendreAnalyse() {
  const tickets = ticketsAnalyse();
  const nMois = parseInt($("#ana-periode").value, 10) || 12;
  const auj = new Date();
  $("#ana-source").textContent = (anaTickets ? "Tout l'historique" : "Derniers tickets chargés")
    + " · " + tickets.length + " tickets analysés · mis à jour à "
    + auj.toLocaleTimeString("fr-FR", { hour: "2-digit", minute: "2-digit" });

  // ---------- Agrégats par mois ----------
  const mois = [];
  for (let i = nMois - 1; i >= 0; i--) {
    const d = new Date(auj.getFullYear(), auj.getMonth() - i, 1);
    mois.push({ a: d.getFullYear(), m: d.getMonth() + 1, cle: cleMois(d),
      entrees: 0, client: 0, pro: 0, pendule: 0, envoyes: 0, acceptes: 0, refuses: 0,
      delRep: [], rendus: 0, ca: 0, ventes: 0 });
  }
  const parCle = new Map(mois.map(x => [x.cle, x]));
  // mois suivant le même calendrier un an avant (comparaison N-1)
  const anPasse = new Map();

  tickets.forEach(t => {
    const e = dEntree(t);
    if (e) {
      const x = parCle.get(cleMois(e));
      if (x) {
        x.entrees++;
        if (estPendule(t)) x.pendule++; else if (t.clientPro) x.pro++; else x.client++;
      }
      const k = cleMois(e);
      anPasse.set(k, (anPasse.get(k) || 0) + 1);
    }
    const dv = t.devis || {};
    const envoi = dIso(dv.dateEnvoi);
    if (envoi) { const x = parCle.get(cleMois(envoi)); if (x) x.envoyes++; }
    const rep = dIso(dv.dateReponse);
    if (rep && (dv.statut === "accepte" || dv.statut === "refuse")) {
      const x = parCle.get(cleMois(rep));
      if (x) {
        if (dv.statut === "accepte") x.acceptes++; else x.refuses++;
        const r = jours(envoi, rep); if (r != null) x.delRep.push(r);
      }
    }
    if (t.statut === "rendu") {
      const r = dateStatut(t, "rendu");
      const x = r && parCle.get(cleMois(r));
      if (x) { x.rendus++; x.ca += montantTicket(t); }
    }
  });
  mois.forEach(x => { x.ventes = ventesDuMois(x.a, x.m).reduce((s, v) => s + (parseFloat(v.montant) || 0), 0); });

  // ---------- Tickets de la période ----------
  const debut = new Date(mois[0].a, mois[0].m - 1, 1);
  const dansPeriode = d => d && d >= debut;
  const entresPeriode = tickets.filter(t => dansPeriode(dEntree(t)));
  const rendusPeriode = tickets.filter(t => t.statut === "rendu" && dansPeriode(dateStatut(t, "rendu")));
  const repondus = tickets.filter(t => {
    const dv = t.devis || {};
    return (dv.statut === "accepte" || dv.statut === "refuse") && dansPeriode(dIso(dv.dateReponse));
  });
  const nAcc = repondus.filter(t => t.devis.statut === "accepte").length;
  const tauxAcc = repondus.length ? nAcc / repondus.length : null;
  const del = rendusPeriode.map(delaisTicket);
  const delRep = repondus.map(delaisTicket).map(d => d.reponse).filter(v => v != null);
  const caPeriode = rendusPeriode.reduce((s, t) => s + montantTicket(t), 0);
  const ventesPeriode = mois.reduce((s, x) => s + x.ventes, 0);
  const panier = rendusPeriode.length ? caPeriode / rendusPeriode.filter(t => montantTicket(t) > 0).length || 0 : 0;
  const enCours = tousTickets.filter(t => !["rendu", "refuse"].includes(t.statut));

  // ---------- KPI ----------
  const kpi = (lib, val, sous) => `<div class="ana-kpi"><div class="ana-kpi-lib">${lib}</div><div class="ana-kpi-val">${val}</div><div class="ana-kpi-sous">${sous || "&nbsp;"}</div></div>`;
  const nPro = entresPeriode.filter(t => t.clientPro).length;
  $("#ana-kpis").innerHTML = [
    kpi("Montres entrées", entresPeriode.length, `${(entresPeriode.length / nMois).toFixed(1).replace(".", ",")} / mois · ${entresPeriode.length ? Math.round(nPro / entresPeriode.length * 100) : 0} % pro`),
    kpi("Chiffre prestations", eur(caPeriode), `+ ${eur(ventesPeriode)} de ventes`),
    kpi("Panier moyen", panier ? eur(panier) : "—", `${rendusPeriode.length} montres rendues`),
    kpi("Taux d'acceptation", fmtPct(tauxAcc), `${nAcc} acceptés / ${repondus.length} réponses`),
    kpi("Réponse aux devis", fmtJ(moyenne(delRep)), `médiane ${fmtJ(mediane(delRep))}`),
    kpi("Dépôt → rendu", fmtJ(moyenne(del.map(d => d.total).filter(v => v != null))), `médiane ${fmtJ(mediane(del.map(d => d.total).filter(v => v != null)))}`),
    kpi("En atelier maintenant", enCours.length, eur(enCours.reduce((s, t) => s + montantTicket(t), 0)) + " en jeu"),
    kpi("Devis sans réponse", tousTickets.filter(t => t.statut === "devis_envoye").length,
      (() => { const v = tousTickets.filter(t => t.statut === "devis_envoye").map(t => jours(dIso((t.devis || {}).dateEnvoi), auj)).filter(x => x != null); return v.length ? "le plus ancien : " + fmtJ(Math.max(...v)) : "aucun"; })())
  ].join("");

  // ---------- Graphique : entrées par mois (barres empilées) ----------
  const maxE = Math.max(1, ...mois.map(x => x.entrees));
  const moyE = moyenne(mois.map(x => x.entrees)) || 0;
  $("#ana-graph").innerHTML = `
    <div class="ana-barres" style="--n:${mois.length}">
      <div class="ana-moy" style="bottom:${moyE / maxE * 100}%"><span>moy. ${moyE.toFixed(1).replace(".", ",")}</span></div>
      ${mois.map(x => `
        <div class="ana-col" title="${libMois(x.a, x.m)} : ${x.entrees} entrées (${x.client} client, ${x.pro} pro, ${x.pendule} pendule)">
          <div class="ana-pile" style="height:${x.entrees / maxE * 100}%">
            ${x.pendule ? `<i class="seg-pendule" style="flex:${x.pendule}"></i>` : ""}
            ${x.pro ? `<i class="seg-pro" style="flex:${x.pro}"></i>` : ""}
            ${x.client ? `<i class="seg-client" style="flex:${x.client}"></i>` : ""}
          </div>
          <b>${x.entrees || ""}</b>
          <span>${libMois(x.a, x.m, true)}</span>
        </div>`).join("")}
    </div>
    <div class="ana-legende"><span><i class="seg-client"></i>Client</span><span><i class="seg-pro"></i>Pro</span><span><i class="seg-pendule"></i>Pendule</span></div>`;

  // ---------- Tableau mensuel ----------
  const lignesM = [...mois].reverse();
  const tot = k => mois.reduce((s, x) => s + x[k], 0);
  const repTot = tot("acceptes") + tot("refuses");
  $("#ana-mensuel").innerHTML = `
    <table class="ana-table">
      <thead><tr><th>Mois</th><th>Entrées</th><th>Client</th><th>Pro</th><th>Pendule</th><th>Devis envoyés</th><th>Acceptés</th><th>Refusés</th><th>Taux</th><th>Réponse moy.</th><th>Rendues</th><th>Prestations</th><th>Ventes</th><th>Panier moy.</th></tr></thead>
      <tbody>${lignesM.map(x => {
        const rep = x.acceptes + x.refuses;
        return `<tr>
          <td>${libMois(x.a, x.m)}</td><td><b>${x.entrees}</b></td><td>${x.client}</td><td>${x.pro}</td><td>${x.pendule}</td>
          <td>${x.envoyes}</td><td>${x.acceptes}</td><td>${x.refuses}</td><td>${rep ? fmtPct(x.acceptes / rep) : "—"}</td>
          <td>${fmtJ(moyenne(x.delRep))}</td><td>${x.rendus}</td><td>${x.ca ? eur(x.ca) : "—"}</td><td>${x.ventes ? eur(x.ventes) : "—"}</td>
          <td>${x.rendus && x.ca ? eur(x.ca / x.rendus) : "—"}</td></tr>`;
      }).join("")}</tbody>
      <tfoot><tr><td>Total</td><td>${tot("entrees")}</td><td>${tot("client")}</td><td>${tot("pro")}</td><td>${tot("pendule")}</td>
        <td>${tot("envoyes")}</td><td>${tot("acceptes")}</td><td>${tot("refuses")}</td><td>${repTot ? fmtPct(tot("acceptes") / repTot) : "—"}</td>
        <td>${fmtJ(moyenne(mois.flatMap(x => x.delRep)))}</td><td>${tot("rendus")}</td><td>${eur(tot("ca"))}</td><td>${eur(tot("ventes"))}</td>
        <td>${tot("rendus") ? eur(tot("ca") / tot("rendus")) : "—"}</td></tr></tfoot>
    </table>`;

  // ---------- Délais ----------
  const etapesD = [
    ["devis", "Dépôt → devis envoyé", "Ton temps de diagnostic"],
    ["reponse", "Devis → réponse du client", "Temps de décision du client"],
    ["reparation", "Accord → montre prête", "Ton temps de réparation (pièces comprises)"],
    ["retrait", "Prête → rendue", "Temps avant que le client vienne la chercher"],
    ["total", "Dépôt → rendu", "Durée totale à l'atelier"]
  ];
  const groupes = [
    ["Tous", tickets.filter(t => dansPeriode(dEntree(t)) || dansPeriode(dateStatut(t, "rendu")))],
    ["Client", tickets.filter(t => !t.clientPro && !estPendule(t) && (dansPeriode(dEntree(t)) || dansPeriode(dateStatut(t, "rendu"))))],
    ["Pro", tickets.filter(t => t.clientPro && (dansPeriode(dEntree(t)) || dansPeriode(dateStatut(t, "rendu"))))]
  ].map(([nom, l]) => [nom, l.map(delaisTicket)]);
  $("#ana-delais").innerHTML = `
    <table class="ana-table">
      <thead><tr><th>Étape</th>${groupes.map(([n]) => `<th>${n} · moy.</th><th>${n} · médiane</th>`).join("")}<th>Mesures</th></tr></thead>
      <tbody>${etapesD.map(([k, lib, aide]) => {
        const vals = groupes.map(([, l]) => l.map(d => d[k]).filter(v => v != null));
        return `<tr><td>${lib}<small>${aide}</small></td>${vals.map(v => `<td>${fmtJ(moyenne(v))}</td><td>${fmtJ(mediane(v))}</td>`).join("")}<td>${vals[0].length}</td></tr>`;
      }).join("")}</tbody>
    </table>`;

  // ---------- Clients pro ----------
  const pros = new Map();
  tickets.filter(t => t.clientPro).forEach(t => {
    const n = t.clientNom || "—";
    if (!pros.has(n)) pros.set(n, { n, entrees: 0, ca: 0, rendus: 0, acc: 0, rep: 0, delRep: [], delTot: [] });
    const p = pros.get(n);
    if (dansPeriode(dEntree(t))) p.entrees++;
    const d = delaisTicket(t);
    if (t.statut === "rendu" && dansPeriode(dateStatut(t, "rendu"))) { p.rendus++; p.ca += montantTicket(t); if (d.total != null) p.delTot.push(d.total); }
    const dv = t.devis || {};
    if ((dv.statut === "accepte" || dv.statut === "refuse") && dansPeriode(dIso(dv.dateReponse))) {
      p.rep++; if (dv.statut === "accepte") p.acc++;
      if (d.reponse != null) p.delRep.push(d.reponse);
    }
  });
  const listePros = [...pros.values()].filter(p => p.entrees || p.rendus || p.rep).sort((a, b) => b.ca - a.ca || b.entrees - a.entrees);
  const caPros = listePros.reduce((s, p) => s + p.ca, 0);
  $("#ana-pros").innerHTML = listePros.length ? `
    <table class="ana-table">
      <thead><tr><th>Client pro</th><th>Montres entrées</th><th>Rendues</th><th>Prestations</th><th>Part du CA pro</th><th>Panier moy.</th><th>Taux d'acceptation</th><th>Réponse moy.</th><th>Durée moy. atelier</th></tr></thead>
      <tbody>${listePros.map(p => `<tr>
        <td>${echap(p.n)}</td><td>${p.entrees}</td><td>${p.rendus}</td><td>${p.ca ? eur(p.ca) : "—"}</td>
        <td><span class="ana-jauge"><i style="width:${caPros ? p.ca / caPros * 100 : 0}%"></i></span>${caPros ? Math.round(p.ca / caPros * 100) + " %" : "—"}</td>
        <td>${p.rendus && p.ca ? eur(p.ca / p.rendus) : "—"}</td><td>${p.rep ? fmtPct(p.acc / p.rep) : "—"}</td>
        <td>${fmtJ(moyenne(p.delRep))}</td><td>${fmtJ(moyenne(p.delTot))}</td></tr>`).join("")}</tbody>
    </table>` : "<p class='liste-vide'>Aucun ticket pro sur la période.</p>";

  // ---------- Classements : marques, types ----------
  const classement = (cle, cible, titre) => {
    const m = new Map();
    entresPeriode.forEach(t => {
      const v = (t[cle] || "").trim(); if (!v) return;
      const k = v.toUpperCase();
      if (!m.has(k)) m.set(k, { v, n: 0, ca: 0, acc: 0, rep: 0 });
      const x = m.get(k); x.n++;
      if (t.statut === "rendu") x.ca += montantTicket(t);
      const dv = t.devis || {};
      if (dv.statut === "accepte" || dv.statut === "refuse") { x.rep++; if (dv.statut === "accepte") x.acc++; }
    });
    const l = [...m.values()].sort((a, b) => b.n - a.n).slice(0, 12);
    const max = Math.max(1, ...l.map(x => x.n));
    $(cible).innerHTML = l.length ? `
      <table class="ana-table ana-table-compacte">
        <thead><tr><th>${titre}</th><th>Montres</th><th>Facturé</th><th>Taux acc.</th></tr></thead>
        <tbody>${l.map(x => `<tr><td><span class="ana-jauge"><i style="width:${x.n / max * 100}%"></i></span>${echap(x.v)}</td><td>${x.n}</td><td>${x.ca ? eur(x.ca) : "—"}</td><td>${x.rep ? fmtPct(x.acc / x.rep) : "—"}</td></tr>`).join("")}</tbody>
      </table>` : "<p class='liste-vide'>Pas encore de données.</p>";
  };
  classement("marque", "#ana-marques", "Marque");
  classement("typeObjet", "#ana-types", "Type");

  // ---------- Jours de dépôt ----------
  const JOURS = ["Lundi", "Mardi", "Mercredi", "Jeudi", "Vendredi", "Samedi", "Dimanche"];
  const parJour = JOURS.map(() => 0);
  entresPeriode.forEach(t => { parJour[(dEntree(t).getDay() + 6) % 7]++; });
  const maxJ = Math.max(1, ...parJour);
  $("#ana-jours").innerHTML = `<div class="ana-jours">${JOURS.map((j, i) => `
    <div class="ana-jour"><span>${j}</span><span class="ana-jauge large"><i style="width:${parJour[i] / maxJ * 100}%"></i></span><b>${parJour[i]}</b><em>${entresPeriode.length ? Math.round(parJour[i] / entresPeriode.length * 100) + " %" : ""}</em></div>`).join("")}</div>`;

  // ---------- Acceptation par tranche de montant ----------
  const tranches = [[0, 50], [50, 100], [100, 150], [150, 250], [250, Infinity]];
  $("#ana-tranches").innerHTML = `
    <table class="ana-table ana-table-compacte">
      <thead><tr><th>Montant du devis</th><th>Réponses</th><th>Acceptés</th><th>Taux</th><th>Réponse moy.</th></tr></thead>
      <tbody>${tranches.map(([a, b]) => {
        const l = repondus.filter(t => {
          const tot = (t.devis.lignes || []).filter(x => !x.optionnelle).reduce((s, x) => s + (parseFloat(x.prix) || 0), 0);
          return tot >= a && tot < b;
        });
        const acc = l.filter(t => t.devis.statut === "accepte").length;
        const r = l.map(delaisTicket).map(d => d.reponse).filter(v => v != null);
        return `<tr><td>${b === Infinity ? "≥ " + a + " €" : a + " – " + b + " €"}</td><td>${l.length}</td><td>${acc}</td>
          <td>${l.length ? `<span class="ana-jauge"><i style="width:${acc / l.length * 100}%"></i></span>${fmtPct(acc / l.length)}` : "—"}</td><td>${fmtJ(moyenne(r))}</td></tr>`;
      }).join("")}</tbody>
    </table>`;

  // ---------- Texte analytique ----------
  $("#ana-texte").innerHTML = texteAnalyse({ mois, tickets, anPasse, tauxAcc, delRep, listePros, caPros, parJour, JOURS, entresPeriode, nMois, groupes });
}

function texteAnalyse({ mois, anPasse, tauxAcc, delRep, listePros, caPros, parJour, JOURS, entresPeriode, nMois, groupes }) {
  const p = [];
  const evol = (a, b) => {
    if (!b) return "";
    const v = Math.round((a - b) / b * 100);
    return v === 0 ? `<span class="ana-stable">stable</span>`
      : `<span class="${v > 0 ? "ana-hausse" : "ana-baisse"}">${v > 0 ? "▲ +" : "▼ "}${v} %</span>`;
  };
  const cur = mois[mois.length - 1], prec = mois[mois.length - 2];
  const auj = new Date();
  const fraction = auj.getDate() / new Date(auj.getFullYear(), auj.getMonth() + 1, 0).getDate();

  // Entrées du mois en cours (projection) vs mois précédent et vs N-1
  if (cur && prec) {
    const proj = fraction > 0.15 ? Math.round(cur.entrees / fraction) : null;
    const n1 = anPasse.get(cur.a - 1 + "-" + String(cur.m).padStart(2, "0")) || 0;
    p.push(`<b>Entrées.</b> ${cur.entrees} montre${cur.entrees > 1 ? "s" : ""} entrée${cur.entrees > 1 ? "s" : ""} depuis le début de ${MOIS_FR[cur.m - 1]}`
      + (proj != null && fraction < 1 ? `, soit un rythme d'environ <b>${proj}</b> sur le mois ${evol(proj, prec.entrees)} par rapport à ${MOIS_FR[prec.m - 1]} (${prec.entrees})` : ` (${prec.entrees} en ${MOIS_FR[prec.m - 1]})`)
      + (n1 ? `. L'an dernier à la même période : ${n1} sur tout le mois.` : "."));
  }
  // Moyenne 3 derniers mois complets vs 3 précédents
  const complets = mois.slice(0, -1);
  if (complets.length >= 6) {
    const r3 = complets.slice(-3), a3 = complets.slice(-6, -3);
    const s = k => l => l.reduce((x, m) => x + m[k], 0);
    p.push(`<b>Tendance.</b> Sur les 3 derniers mois complets : ${s("entrees")(r3)} entrées ${evol(s("entrees")(r3), s("entrees")(a3))} et ${eur(s("ca")(r3))} de prestations ${evol(s("ca")(r3), s("ca")(a3))} par rapport aux 3 mois d'avant.`);
  }
  // Meilleur mois
  const best = [...mois].sort((a, b) => b.ca - a.ca)[0];
  if (best && best.ca) p.push(`<b>Meilleur mois</b> en prestations sur la période : ${libMois(best.a, best.m)} avec ${eur(best.ca)} (${best.rendus} montres rendues).`);

  // Devis
  if (tauxAcc != null) {
    const mRep = moyenne(delRep), medRep = mediane(delRep);
    const lents = delRep.filter(v => v > 7).length;
    p.push(`<b>Devis.</b> ${Math.round(tauxAcc * 100)} % des devis sont acceptés. Les clients répondent en ${fmtJ(mRep)} en moyenne (médiane ${fmtJ(medRep)})`
      + (lents ? ` ; ${lents} réponse${lents > 1 ? "s" : ""} ${lents > 1 ? "ont" : "a"} pris plus d'une semaine — une relance à J+3 pourrait raccourcir ce délai.` : "."));
  }
  // Client vs pro
  const g = Object.fromEntries(groupes.map(([n, l]) => [n, l]));
  const tc = moyenne((g.Client || []).map(d => d.total).filter(v => v != null));
  const tp = moyenne((g.Pro || []).map(d => d.total).filter(v => v != null));
  const rc = moyenne((g.Client || []).map(d => d.reponse).filter(v => v != null));
  const rp = moyenne((g.Pro || []).map(d => d.reponse).filter(v => v != null));
  if (tc != null && tp != null) {
    p.push(`<b>Client ou pro.</b> Une montre de particulier reste ${fmtJ(tc)} à l'atelier, une montre pro ${fmtJ(tp)}.`
      + (rc != null && rp != null ? ` Les particuliers répondent aux devis en ${fmtJ(rc)}, les pros en ${fmtJ(rp)}.` : ""));
  }
  // Goulot d'étranglement
  const tous = g.Tous || [];
  const etapes = [["devis", "le diagnostic avant devis"], ["reponse", "l'attente de la réponse du client"], ["reparation", "la réparation (pièces comprises)"], ["retrait", "l'attente du retrait"]]
    .map(([k, lib]) => [lib, moyenne(tous.map(d => d[k]).filter(v => v != null))]).filter(([, v]) => v != null).sort((a, b) => b[1] - a[1]);
  if (etapes.length) p.push(`<b>Là où le temps passe.</b> L'étape la plus longue est ${etapes[0][0]} (${fmtJ(etapes[0][1])} en moyenne)${etapes[1] ? `, devant ${etapes[1][0]} (${fmtJ(etapes[1][1])})` : ""}.`);

  // Pros
  if (listePros.length && caPros) {
    const top = listePros[0];
    const part = top.ca / caPros;
    p.push(`<b>Clients pro.</b> ${echap(top.n)} est ton premier client pro avec ${eur(top.ca)}, soit ${Math.round(part * 100)} % du chiffre pro`
      + (part > 0.4 ? " — une dépendance à surveiller." : ".")
      + (listePros.length > 1 ? ` Suivi de ${echap(listePros[1].n)} (${eur(listePros[1].ca)}).` : ""));
  }
  // Jour le plus chargé
  if (entresPeriode.length) {
    const i = parJour.indexOf(Math.max(...parJour));
    p.push(`<b>Affluence.</b> Le ${JOURS[i].toLowerCase()} concentre ${Math.round(parJour[i] / entresPeriode.length * 100)} % des dépôts sur les ${nMois} derniers mois.`);
  }
  return p.length ? p.map(x => `<p>${x}</p>`).join("") : "<p>Pas encore assez de données pour une analyse.</p>";
}

$("#btn-analyse").addEventListener("click", () => montrerVue("analyse"));
$("#btn-ana-retour").addEventListener("click", () => montrerVue("bilan"));
$("#ana-periode").addEventListener("change", rendreAnalyse);
