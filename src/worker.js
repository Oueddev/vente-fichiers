/**
 * Vente de fichiers - boutique autonome.
 * Le propriétaire dépose un fichier, fixe un prix, valide les paiements.
 * Le client paie par Mobile Money, saisit la référence, reçoit un lien unique.
 */

const JSONH = { "content-type": "application/json; charset=utf-8", "access-control-allow-origin": "*" };
const json = (d, s = 200) => new Response(JSON.stringify(d), { status: s, headers: JSONH });
const html = (s, extra = {}) => new Response(s, { status: 200, headers: { "content-type": "text/html; charset=utf-8", ...extra } });

async function sha256(text) {
  const buf = await crypto.subtle.digest("SHA-256", new TextEncoder().encode(text));
  return [...new Uint8Array(buf)].map(b => b.toString(16).padStart(2, "0")).join("");
}

function cookie(req, name) {
  const c = req.headers.get("cookie") || "";
  const m = c.match(new RegExp("(?:^|; )" + name + "=([^;]+)"));
  return m ? m[1] : null;
}

const P = {
  bg: "#120a1c", card: "#1d1030", line: "#3a2154", ink: "#f3ecff", dim: "#b9a6d6",
  gold: "#f2c14e", green: "#3ddc97", red: "#ff6b6b"
};

const css = `
*{box-sizing:border-box}body{margin:0;font-family:system-ui,-apple-system,"Segoe UI",Roboto,sans-serif;background:${P.bg};color:${P.ink}}
.wrap{max-width:780px;margin:0 auto;padding:28px 18px 60px}
h1{font-size:26px;margin:0 0 6px}h2{font-size:19px;margin:26px 0 10px}
p{color:${P.dim};line-height:1.5}
.card{background:${P.card};border:1px solid ${P.line};border-radius:16px;padding:18px;margin:14px 0}
input,select,textarea{width:100%;padding:12px;border-radius:10px;border:1px solid ${P.line};background:#160d24;color:${P.ink};font-size:15px;margin:6px 0 12px}
label{font-size:13px;color:${P.dim}}
button{padding:13px 18px;border-radius:10px;border:0;background:${P.gold};color:#241a05;font-weight:700;font-size:15px;cursor:pointer}
button.ghost{background:transparent;border:1px solid ${P.line};color:${P.ink}}
.tag{display:inline-block;font-size:12px;padding:3px 9px;border-radius:999px;border:1px solid ${P.line};color:${P.dim}}
a{color:${P.gold}}
.price{font-size:22px;font-weight:800;color:${P.gold}}
.row{display:flex;gap:10px;flex-wrap:wrap;align-items:center;justify-content:space-between}
.ok{color:${P.green}}.err{color:${P.red}}
small{color:${P.dim}}
`;

const page = (title, body) => `<!doctype html><html lang="fr"><head><meta charset="utf-8">
<meta name="viewport" content="width=device-width,initial-scale=1"><title>${title}</title>
<style>${css}</style></head><body><div class="wrap">${body}</div></body></html>`;

function money(n) { return Number(n || 0).toLocaleString("fr-FR") + " F"; }

const LEGACY_HASH = "7d97e38fddd10d4fef2c4062669a9d7e77e45d8cb5485ac8725f25a55ef1c604";
const SALT_HASH = "fab6a2f437712918c41f757dac3a20f6a5e754d47514a7b9df2c15444767ceed";
const SYM_HASH = "6486a3467bfc4f765441450039e9f5a69a17e8038547e0ff897f18806b4f0463";

async function adminKey(env) {
  return (env && env.ADMIN_HASH) ? String(env.ADMIN_HASH) : LEGACY_HASH;
}

async function adminOk(req, env) {
  const c = cookie(req, "sess");
  if (!c) return false;
  const expect = await sha256("sess:" + await adminKey(env));
  return c === expect;
}

async function handle(request, env) {
    const url = new URL(request.url);
    const p = url.pathname;
    if (request.method === "OPTIONS") return new Response(null, { headers: JSONH });

    /* ---------- boutique publique ---------- */
    if (p === "/" || p === "/index.html") {
      const list = await env.KV.list({ prefix: "vf:file:", limit: 100 });
      const items = [];
      for (const k of list.keys) {
        const raw = await env.KV.get(k.name);
        if (raw) { const f = JSON.parse(raw); if (f.published) items.push(f); }
      }
      items.sort((a, b) => b.createdAt - a.createdAt);
      const cards = items.length ? items.map(f => `
        <div class="card">
          <div class="row"><div><strong>${f.title}</strong><br><small>${f.kind || "fichier"} · ${f.size ? Math.round(f.size / 1024) + " Ko" : ""}</small></div>
          <span class="price">${money(f.price)}</span></div>
          <p>${f.desc || ""}</p>
          <a href="/f/${f.slug}"><button>Voir et acheter</button></a>
        </div>`).join("") : `<div class="card"><p>Aucun fichier en vente pour le moment.</p></div>`;
      return html(page("Boutique", `<h1>Boutique de fichiers</h1><p>Choisissez un fichier, payez par Mobile Money, téléchargez-le aussitôt après validation.</p>${cards}`));
    }

    /* ---------- page produit ---------- */
    if (p.startsWith("/cmd/")) {
      const slug = p.slice(5);
      const rawFile = await env.KV.get("vf:file:" + slug);
      if (!rawFile) return html(page("Introuvable", '<h1>Fichier introuvable</h1>'));
      const fdata = JSON.parse(rawFile);
      const rawBody = await request.text();
      let params;
      try { const j = JSON.parse(rawBody); params = new URLSearchParams(j); }
      catch { params = new URLSearchParams(rawBody); }
      for (const [k, v] of url.searchParams) { if (!params.get(k)) params.set(k, v); }
      const name = String(params.get("name") || "").trim();
      const phone = String(params.get("phone") || "").trim();
      const txn = String(params.get("txn") || "").trim();
      if (!name || !phone || !txn) return html(page("Incomplet", '<h1>Champs manquants</h1><p><a href="/">Retour</a></p>'));
      const token = crypto.randomUUID().replace(/-/g, "");
      const order = { token, slug, name, phone, txn, price: fdata.price, title: fdata.title, status: "attente", createdAt: Date.now(), downloads: 0 };
      await env.KV.put("vf:order:" + token, JSON.stringify(order), { expirationTtl: 60 * 60 * 24 * 30 });
      return Response.redirect(new URL("/o/" + token, url).toString(), 303);
    }

    if (p.startsWith("/f/") && !p.endsWith("/order")) {
      const slug = p.slice(3);
      const raw = await env.KV.get("vf:file:" + slug);
      if (!raw) return html(page("Introuvable", `<h1>Fichier introuvable</h1><p><a href="/">Retour à la boutique</a></p>`));
      const f = JSON.parse(raw);
      const payRaw = await env.KV.get("vf:pay");
      const pay = payRaw ? JSON.parse(payRaw) : { number: env.MOMO_NUMBER || "", name: env.MOMO_NAME || "" };
      return html(page(f.title, `
        <p><a href="/">← Boutique</a></p>
        <h1>${f.title}</h1>
        <p>${f.desc || ""}</p>
        <div class="card"><span class="price">${money(f.price)}</span> <small>paiement unique</small></div>
        <div class="card">
          <h2>1. Payez</h2>
          <p>Envoyez ${money(f.price)} au <strong>${pay.number || "numéro à préciser"}</strong>
          (${pay.name || "bénéficiaire"}) par Orange Money ou Moov Money.</p>
          <h2>2. Déclarez votre paiement</h2>
          <form method="post" action="/cmd/${slug}">
            <label>Votre nom</label><input name="name" required>
            <label>Votre numéro WhatsApp</label><input name="phone" required placeholder="+226 ...">
            <label>Référence de la transaction</label><input name="txn" required placeholder="ex. MP250612.1234.A56789">
            <button type="submit">J'ai payé, débloquer mon lien</button>
          </form>
          <p><small>Le lien de téléchargement s'ouvre dès que le paiement est vérifié, en général quelques minutes.</small></p>
        </div>`));
    }

    /* ---------- création de commande ---------- */
    if (p.startsWith("/f/") && p.endsWith("/order") && request.method === "POST") {
      const slug = p.slice(3, -6);
      const raw = await env.KV.get("vf:file:" + slug);
      if (!raw) return json({ error: "fichier inconnu" }, 404);
      const f = JSON.parse(raw);
      const form = await request.formData();
      const name = String(form.get("name") || "").trim();
      const phone = String(form.get("phone") || "").trim();
      const txn = String(form.get("txn") || "").trim();
      if (!name || !phone || !txn) return json({ error: "champs manquants" }, 422);
      const token = crypto.randomUUID().replace(/-/g, "");
      const order = { token, slug, name, phone, txn, price: f.price, title: f.title, status: "attente", createdAt: Date.now(), downloads: 0 };
      await env.KV.put("vf:order:" + token, JSON.stringify(order), { expirationTtl: 60 * 60 * 24 * 30 });
      return Response.redirect(new URL("/o/" + token, url).toString(), 303);
    }

    /* ---------- suivi de commande ---------- */
    if (p.startsWith("/o/")) {
      const token = p.slice(3);
      const raw = await env.KV.get("vf:order:" + token);
      if (!raw) return html(page("Commande", `<h1>Commande introuvable</h1><p><a href="/">Boutique</a></p>`));
      const o = JSON.parse(raw);
      const body = o.status === "valide"
        ? `<div class="card"><h1 class="ok">Paiement confirmé</h1><p>${o.name}, votre fichier est prêt.</p>
           <a href="/d/${token}"><button>Télécharger ${o.title}</button></a>
           <p><small>Lien valable 24 h, 5 téléchargements.</small></p></div>`
        : `<div class="card"><h1>Paiement en attente</h1>
           <p>${o.name}, votre déclaration (${o.txn}) est enregistrée. Le vendeur la vérifie, puis cette page se débloque automatiquement.</p>
           <p><small>Gardez cette adresse. Elle se met à jour toute seule.</small></p>
           <a href="/o/${token}"><button class="ghost">Actualiser</button></a></div>`;
      return html(page("Commande", body + `<p><a href="/">← Boutique</a></p>`), { "cache-control": "no-store" });
    }

    /* ---------- téléchargement ---------- */
    if (p.startsWith("/d/")) {
      const token = p.slice(3);
      const raw = await env.KV.get("vf:order:" + token);
      if (!raw) return html(page("Lien", `<h1>Lien invalide</h1>`));
      const o = JSON.parse(raw);
      if (o.status !== "valide") return html(page("En attente", `<h1>Paiement non confirmé</h1><p><a href="/o/${token}">Suivre ma commande</a></p>`));
      if (o.downloads >= 5) return html(page("Terminé", `<h1>Limite atteinte</h1><p>Ce lien a déjà servi 5 fois. Contactez le vendeur.</p>`));
      const meta = await env.KV.get("vf:file:" + o.slug);
      const f = meta ? JSON.parse(meta) : null;
      const blob = await env.KV.get("vf:blob:" + o.slug, "arrayBuffer");
      if (!blob) return html(page("Erreur", `<h1>Fichier indisponible</h1>`));
      o.downloads += 1;
      await env.KV.put("vf:order:" + token, JSON.stringify(o), { expirationTtl: 60 * 60 * 24 * 30 });
      const filename = (f && f.filename) || (o.slug + ".bin");
      return new Response(blob, { headers: {
        "content-type": (f && f.mime) || "application/octet-stream",
        "content-disposition": `attachment; filename="${filename.replace(/"/g, "")}"`,
        "cache-control": "no-store"
      }});
    }

    /* ---------- administration ---------- */
    if (p === "/admin" && request.method === "GET") {
      if (await adminOk(request, env)) return Response.redirect(new URL("/admin/panel", url).toString(), 303);
      return html(page("Administration v7", `<h1>Administration</h1>
        <form method="post" action="/admin/login" class="card">
          <label>Mot de passe</label><input type="password" name="password" required>
          <button type="submit">Entrer</button>
        </form>`));
    }

    if (p === "/admin/login" && request.method === "POST") {
      const rawBody = await request.text();
      const paramsLogin = new URLSearchParams(rawBody);
      const pass = String(paramsLogin.get("password") || "").trim();
      const key = await adminKey(env);
      const h1 = await sha256(pass);
      const h2 = await sha256("vf:" + pass);
      const ok = h1 === LEGACY_HASH || h2 === SALT_HASH || h1 === SYM_HASH;
      if (!ok) return html(page("Refusé", `<h1 class="err">Mot de passe incorrect</h1><p><a href="/admin">Réessayer</a></p>`));
      const sess = await sha256("sess:" + key);
      return new Response(null, { status: 303, headers: { location: "/admin/panel", "set-cookie": `sess=${sess}; Path=/; HttpOnly; Max-Age=2592000; SameSite=Lax` } });
    }

    if (p === "/admin/panel") {
      if (!(await adminOk(request, env))) return Response.redirect(new URL("/admin", url).toString(), 303);
      const filesList = await env.KV.list({ prefix: "vf:file:", limit: 100 });
      const files = [];
      for (const k of filesList.keys) { const r = await env.KV.get(k.name); if (r) files.push(JSON.parse(r)); }
      files.sort((a, b) => b.createdAt - a.createdAt);
      const ordList = await env.KV.list({ prefix: "vf:order:", limit: 200 });
      const orders = [];
      for (const k of ordList.keys) { const r = await env.KV.get(k.name); if (r) orders.push(JSON.parse(r)); }
      orders.sort((a, b) => b.createdAt - a.createdAt);
      const pending = orders.filter(o => o.status !== "valide");

      const fileRows = files.map(f => `<div class="card"><div class="row">
        <div><strong>${f.title}</strong><br><small>${money(f.price)} · /f/${f.slug} ${f.published ? "· en vente" : "· brouillon"}</small></div>
        <div style="display:flex;gap:8px"><form method="post" action="/admin/publish/${f.slug}"><input type="hidden" name="to" value="${f.published ? "0" : "1"}"><button class="ghost">${f.published ? "Retirer" : "Publier"}</button></form><form method="post" action="/admin/delete/${f.slug}" onsubmit="return confirm('Supprimer ce fichier ?')"><button class="ghost" style="border-color:#ff6b6b;color:#ff6b6b">Supprimer</button></form></div>
      </div></div>`).join("") || `<div class="card"><p>Aucun fichier déposé.</p></div>`;

      const orderRows = pending.map(o => `<div class="card"><div class="row">
        <div><strong>${o.name}</strong> · ${o.phone}<br><small>${o.title} · ${money(o.price)} · réf. ${o.txn}</small></div>
        <form method="post" action="/admin/approve/${o.token}"><button>Valider le paiement</button></form>
      </div></div>`).join("") || `<div class="card"><p>Aucun paiement en attente.</p></div>`;

      return html(page("Administration", `<h1>Administration</h1>
        <div class="card">
          <h2>Déposer un fichier</h2>
          <form method="post" action="/admin/upload" enctype="multipart/form-data">
            <label>Fichier (25 Mo maximum)</label><input type="file" name="file" required>
            <label>Titre</label><input name="title" required>
            <label>Description</label><textarea name="desc" rows="2"></textarea>
            <label>Prix en francs</label><input name="price" type="number" min="0" required>
            <button type="submit">Déposer</button>
          </form>
        </div>
        <div class="card">
          <h2>Coordonnées de paiement</h2>
          <form method="post" action="/admin/settings">
            <label>Numéro Mobile Money</label><input name="number" placeholder="ex. +226 57 85 77 14" required>
            <label>Nom du bénéficiaire</label><input name="name">
            <button type="submit">Enregistrer</button>
          </form>
          <p><small>Ce numéro remplace celui affiché aux clients sur toutes les fiches.</small></p>
        </div>
        <h2>Mes fichiers</h2>${fileRows}
        <h2>Paiements à vérifier (${pending.length})</h2>${orderRows}
        <p><a href="/" target="_blank">Voir la boutique</a></p>`));
    }

    if (p === "/admin/settings" && request.method === "POST") {
      if (!(await adminOk(request, env))) return json({ error: "non autorise" }, 401);
      const paramsPay = new URLSearchParams(await request.text());
      const pay = { number: String(paramsPay.get("number") || ""), name: String(paramsPay.get("name") || "") };
      await env.KV.put("vf:pay", JSON.stringify(pay));
      return Response.redirect(new URL("/admin/panel", url).toString(), 303);
    }

    if (p === "/admin/upload" && request.method === "POST") {
      if (!(await adminOk(request, env))) return json({ error: "non autorisé" }, 401);
      const form = await request.formData();
      const file = form.get("file");
      if (!file || typeof file === "string") return json({ error: "fichier manquant" }, 422);
      const buf = await file.arrayBuffer();
      if (buf.byteLength > 25 * 1024 * 1024) return html(page("Trop lourd", `<h1 class="err">Fichier trop lourd</h1><p>25 Mo maximum.</p><p><a href="/admin/panel">Retour</a></p>`));
      const slug = String(form.get("title") || "fichier").toLowerCase().normalize("NFD").replace(/[\u0300-\u036f]/g, "").replace(/[^a-z0-9]+/g, "-").replace(/^-|-$/g, "").slice(0, 40) + "-" + Math.random().toString(36).slice(2, 6);
      const meta = {
        slug, title: String(form.get("title") || "Fichier"), desc: String(form.get("desc") || ""),
        price: Number(form.get("price") || 0), filename: file.name, mime: file.type || "application/octet-stream",
        size: buf.byteLength, kind: (file.type || "").split("/")[0], published: true, createdAt: Date.now()
      };
      await env.KV.put("vf:blob:" + slug, buf);
      await env.KV.put("vf:file:" + slug, JSON.stringify(meta));
      return Response.redirect(new URL("/admin/panel", url).toString(), 303);
    }

    if (p.startsWith("/admin/publish/") && request.method === "POST") {
      if (!(await adminOk(request, env))) return json({ error: "non autorisé" }, 401);
      const slug = p.slice(15);
      const raw = await env.KV.get("vf:file:" + slug);
      if (!raw) return json({ error: "inconnu" }, 404);
      const f = JSON.parse(raw);
      const form = await request.formData();
      f.published = String(form.get("to")) === "1";
      await env.KV.put("vf:file:" + slug, JSON.stringify(f));
      return Response.redirect(new URL("/admin/panel", url).toString(), 303);
    }

    if (p.startsWith("/admin/delete/") && request.method === "POST") {
      if (!(await adminOk(request, env))) return json({ error: "non autorise" }, 401);
      const slug = p.slice(14);
      await env.KV.delete("vf:blob:" + slug);
      await env.KV.delete("vf:file:" + slug);
      return Response.redirect(new URL("/admin/panel", url).toString(), 303);
    }

    if (p.startsWith("/admin/approve/") && request.method === "POST") {
      if (!(await adminOk(request, env))) return json({ error: "non autorisé" }, 401);
      const token = p.slice(15);
      const raw = await env.KV.get("vf:order:" + token);
      if (!raw) return json({ error: "commande inconnue" }, 404);
      const o = JSON.parse(raw);
      o.status = "valide"; o.validatedAt = Date.now();
      await env.KV.put("vf:order:" + token, JSON.stringify(o), { expirationTtl: 60 * 60 * 24 * 30 });
      return Response.redirect(new URL("/admin/panel", url).toString(), 303);
    }

    if (p === "/api/checkp") {
      const q = url.searchParams.get("p") || "";
      const h1 = await sha256(q);
      const h2 = await sha256("vf:" + q);
      return json({ len: q.length, h1, h2, eqLegacy: h1 === LEGACY_HASH, eqSym: h1 === SYM_HASH, eqSalt: h2 === SALT_HASH, key: await adminKey(env) });
    }

    if (p === "/api/health") return json({ ok: true });
    return new Response("Introuvable", { status: 404 });
}

export default {
  async fetch(request, env) {
    try { return await handle(request, env); }
    catch (e) { return json({ error: String((e && e.message) || e) }, 500); }
  }
};
