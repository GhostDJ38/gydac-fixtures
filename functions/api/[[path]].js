// GYDAC coaches' page back end, stored in Cloudflare KV.
//
// Cloudflare set-up (Workers & Pages > gydac-fixtures > Settings):
//   Bindings  > Add > KV namespace, variable name FOCUS
//   Variables and Secrets > Add > Secret, name COACH_PASSWORD
//
// GET  /api/ping         -> "pong" (health check)
// GET  /api/focus        -> { ok, coaches: [{ id, name, group, targets: [{ key, text }], updated }] }
//                           public: the members' page reads it for Coaches' Focus Competitions
// GET  /api/suggestions  -> { ok, suggestions: [{ id, url, note, coach, group, target, created }] }
//                           public, plain text: coaches' suggested links still waiting for the weekly check
// POST /api/focus        { password, action, ... } (coaches' page; needs the coaches' password)
//      action "check"                                   -> coaches and suggestions
//      action "save"     coach:{name,group}, targets:[{key,text}]
//      action "remove"   coach:{name}
//      action "suggest"  coach:{name,group}, url, note, target
//      action "withdraw" coach:{name}, id
//
// KV keys
//   index              JSON list of coach ids          coach:<id>   one coach's record
//   suggs              JSON list of suggestion ids     sugg:<id>    one suggestion
//   seeded             set once the admin portal's focuses (site/fixtures.json) were copied in
//   sugg-applied       the site/suggestions.json "generated" stamp last applied
//   fail:<ip>          recent wrong passwords (expires after 15 minutes)
//
// The weekly check reads /api/suggestions, adds each link to the admin portal's review queue and
// records the outcome there; the members' page build then writes site/suggestions.json. When a
// suggestion appears in that file, it is marked done here and, if the coach asked, the competition
// is added to their targets.

const GROUPS = { "": "", u12: "U10 & U12", sprints: "sprints", jumps: "jumps", hurdles: "hurdles", middle: "middle distance", road: "road & trail", throws: "throws" };
const MAX_TARGETS = 40;
const MAX_PENDING = 10; // per coach
const MAX_FAILS = 10; // wrong passwords allowed per address in 15 minutes

const headers = (type) => ({ "content-type": type, "cache-control": "no-store" });
const json = (body, status = 200) => new Response(JSON.stringify(body), { status, headers: headers("application/json; charset=utf-8") });
const text = (body, status = 200) => new Response(typeof body === "string" ? body : JSON.stringify(body, null, 1), { status, headers: headers("text/plain; charset=utf-8") });
const clean = (v, n) => String(v ?? "").replace(/[\u0000-\u001f\u007f<>]/g, " ").replace(/\s+/g, " ").trim().slice(0, n);
const slug = (s) => String(s).toLowerCase().normalize("NFKD").replace(/[^a-z0-9]+/g, "-").replace(/^-+|-+$/g, "").slice(0, 40);
const keyOk = (k) => typeof k === "string" && /^[a-z0-9-]{1,160}$/.test(k);
const now = () => new Date().toISOString();
const defaultText = (c) => `${c.name}, our ${GROUPS[c.group] ? GROUPS[c.group] + " " : ""}coach, is targeting this competition.`;
const httpsUrl = (u) => {
  try {
    const x = new URL(String(u || "").trim());
    return x.protocol === "https:" && x.hostname.includes(".") && x.href.length <= 600 ? x.href : "";
  } catch {
    return "";
  }
};

async function readList(kv, key) {
  try {
    const v = JSON.parse((await kv.get(key)) || "[]");
    return Array.isArray(v) ? v.filter((x) => typeof x === "string") : [];
  } catch {
    return [];
  }
}
async function addToList(kv, key, id) {
  const ids = await readList(kv, key);
  if (!ids.includes(id)) {
    ids.push(id);
    await kv.put(key, JSON.stringify(ids));
  }
}

async function allCoaches(kv) {
  const ids = await readList(kv, "index");
  const rows = await Promise.all(ids.map((id) => kv.get("coach:" + id, "json").catch(() => null)));
  return rows.filter((c) => c && c.id && c.name).sort((a, b) => a.name.localeCompare(b.name));
}
async function allSuggestions(kv) {
  const ids = await readList(kv, "suggs");
  const rows = await Promise.all(ids.map((id) => kv.get("sugg:" + id, "json").catch(() => null)));
  return rows.filter((s) => s && s.id).sort((a, b) => String(b.created).localeCompare(String(a.created)));
}

async function asset(env, request, path) {
  try {
    const r = await env.ASSETS.fetch(new URL(path, request.url));
    return r.ok ? await r.json() : null;
  } catch {
    return null;
  }
}

// One time only: copy in the focuses already set in the admin portal.
async function seed(env, request) {
  const kv = env.FOCUS;
  if (await kv.get("seeded")) return;
  const data = await asset(env, request, "/fixtures.json");
  if (!data) return; // try again on the next visit
  const coaches = new Map();
  for (const f of data.fixtures || []) {
    if (!keyOk(f.key) || !Array.isArray(f.focus)) continue;
    for (const x of f.focus) {
      const group = x.group in GROUPS ? x.group : "";
      for (const name of String(x.coach || "").split(/\s*(?:,|&|\/|\band\b)\s*/i).map((n) => clean(n, 40)).filter(Boolean)) {
        const id = slug(name);
        if (!id) continue;
        const c = coaches.get(id) || { id, name, group, targets: [], updated: now() };
        if (!c.targets.some((t) => t.key === f.key)) c.targets.push({ key: f.key, text: clean(x.text, 240) });
        coaches.set(id, c);
      }
    }
  }
  const ids = await readList(kv, "index");
  for (const [id, c] of coaches) {
    if (ids.includes(id)) continue;
    await kv.put("coach:" + id, JSON.stringify(c));
    ids.push(id);
  }
  await kv.put("index", JSON.stringify(ids));
  await kv.put("seeded", now());
}

// Mark suggestions the weekly check has dealt with, and add requested targets.
async function applySuggestions(env, request) {
  const kv = env.FOCUS;
  const data = await asset(env, request, "/suggestions.json");
  if (!data || !Array.isArray(data.suggestions)) return;
  const stamp = String(data.generated || "");
  if (stamp && (await kv.get("sugg-applied")) === stamp) return;
  const ids = await readList(kv, "suggs");
  for (const p of data.suggestions) {
    if (!p || !ids.includes(p.id)) continue;
    const s = await kv.get("sugg:" + p.id, "json");
    if (!s || s.done) continue;
    s.done = true;
    s.doneAt = now();
    if (s.target && keyOk(p.fixtureKey)) {
      const c = (await kv.get("coach:" + s.coachId, "json")) || { id: s.coachId, name: s.coachName, group: s.group || "", targets: [], updated: now() };
      if (!c.targets.some((t) => t.key === p.fixtureKey)) {
        c.targets.push({ key: p.fixtureKey, text: s.note || defaultText(c) });
        c.updated = now();
        await kv.put("coach:" + c.id, JSON.stringify(c));
        await addToList(kv, "index", c.id);
      }
      s.applied = true;
    }
    await kv.put("sugg:" + s.id, JSON.stringify(s));
  }
  if (stamp) await kv.put("sugg-applied", stamp);
}

async function housekeeping(env, request) {
  try {
    await seed(env, request);
  } catch {}
  try {
    await applySuggestions(env, request);
  } catch {}
}

async function sha(s) {
  return new Uint8Array(await crypto.subtle.digest("SHA-256", new TextEncoder().encode(String(s))));
}
async function passwordOk(given, real) {
  const [a, b] = await Promise.all([sha(given), sha(real)]);
  let d = 0;
  for (let i = 0; i < a.length; i++) d |= a[i] ^ b[i];
  return d === 0;
}

const route = (request) => new URL(request.url).pathname.replace(/\/+$/, "");
const publicSuggestion = (s) => ({ id: s.id, url: s.url, note: s.note, coach: s.coachName, group: s.group, target: !!s.target, created: s.created });
const coachSuggestion = (s) => ({ ...publicSuggestion(s), coachId: s.coachId, done: !!s.done });

export async function onRequestGet({ request, env }) {
  const path = route(request);
  if (path === "/api/ping") return text("pong");
  if (!env.FOCUS) return json({ ok: false, setup: "storage" }, 503);
  if (path === "/api/focus") {
    await housekeeping(env, request);
    return json({ ok: true, coaches: await allCoaches(env.FOCUS) });
  }
  if (path === "/api/suggestions") {
    await housekeeping(env, request);
    const pending = (await allSuggestions(env.FOCUS)).filter((s) => !s.done).map(publicSuggestion);
    return text({ ok: true, about: "GYDAC coaches' suggested competitions waiting for the weekly check", suggestions: pending });
  }
  return json({ ok: false, error: "Not found." }, 404);
}

// Some fetchers check with HEAD first: answer it like GET, without a body.
export async function onRequestHead(ctx) {
  const r = await onRequestGet(ctx);
  return new Response(null, { status: r.status, headers: r.headers });
}

export async function onRequestPost({ request, env }) {
  if (route(request) !== "/api/focus") return json({ ok: false, error: "Not found." }, 404);
  const kv = env.FOCUS;
  if (!kv) return json({ ok: false, setup: "storage", error: "The coaches' page isn't set up yet (storage)." }, 503);
  if (!env.COACH_PASSWORD) return json({ ok: false, setup: "password", error: "The coaches' page isn't set up yet (password)." }, 503);
  if (Number(request.headers.get("content-length") || 0) > 40000) return json({ ok: false, error: "Too much data." }, 413);
  let body;
  try {
    body = await request.json();
  } catch {
    return json({ ok: false, error: "Bad request." }, 400);
  }

  const ip = request.headers.get("cf-connecting-ip") || "unknown";
  const failKey = "fail:" + ip;
  const fails = Number((await kv.get(failKey)) || 0);
  if (fails >= MAX_FAILS) return json({ ok: false, error: "Too many wrong passwords. Try again in 15 minutes." }, 429);
  if (!(await passwordOk(body.password || "", env.COACH_PASSWORD))) {
    await kv.put(failKey, String(fails + 1), { expirationTtl: 900 });
    return json({ ok: false, error: "That password isn't right." }, 401);
  }

  await housekeeping(env, request);
  const reply = async (extra = {}) =>
    json({ ok: true, ...extra, coaches: await allCoaches(kv), suggestions: (await allSuggestions(kv)).map(coachSuggestion) });

  const action = body.action || "check";
  if (action === "check") return reply();

  const name = clean(body.coach && body.coach.name, 40);
  const id = slug(name);
  if (!id) return json({ ok: false, error: "Please give the coach's name." }, 400);
  const group = body.coach && body.coach.group in GROUPS ? body.coach.group : "";

  if (action === "remove") {
    await kv.delete("coach:" + id);
    await kv.put("index", JSON.stringify((await readList(kv, "index")).filter((x) => x !== id)));
    return reply();
  }

  if (action === "save") {
    const seen = new Set();
    const targets = (Array.isArray(body.targets) ? body.targets : [])
      .filter((t) => t && keyOk(t.key) && !seen.has(t.key) && seen.add(t.key))
      .slice(0, MAX_TARGETS)
      .map((t) => ({ key: t.key, text: clean(t.text, 240) }));
    const coach = { id, name, group, targets, updated: now() };
    await kv.put("coach:" + id, JSON.stringify(coach));
    await addToList(kv, "index", id);
    return reply({ coach });
  }

  if (action === "suggest") {
    const url = httpsUrl(body.url);
    if (!url) return json({ ok: false, error: "Please paste the full web address, starting https://" }, 400);
    const mine = (await allSuggestions(kv)).filter((s) => s.coachId === id && !s.done);
    if (mine.some((s) => s.url === url)) return json({ ok: false, error: "You've already suggested that link." }, 400);
    if (mine.length >= MAX_PENDING) return json({ ok: false, error: `You have ${MAX_PENDING} suggestions waiting already. Please wait for the next check.` }, 400);
    const sid = new Date().toISOString().slice(0, 10).replace(/-/g, "") + "-" + crypto.randomUUID().slice(0, 8);
    const s = { id: sid, url, note: clean(body.note, 240), coachId: id, coachName: name, group, target: body.target !== false, created: now(), done: false };
    await kv.put("sugg:" + sid, JSON.stringify(s));
    // keep the list tidy: drop suggestions finished more than 120 days ago
    const cutoff = Date.now() - 120 * 864e5;
    const all = await allSuggestions(kv);
    const keep = all.filter((x) => !x.done || !x.doneAt || Date.parse(x.doneAt) > cutoff).map((x) => x.id);
    for (const x of all) if (!keep.includes(x.id)) await kv.delete("sugg:" + x.id);
    await kv.put("suggs", JSON.stringify([...keep.filter((x) => x !== sid), sid].slice(-400)));
    if (!(await kv.get("coach:" + id))) {
      await kv.put("coach:" + id, JSON.stringify({ id, name, group, targets: [], updated: now() }));
      await addToList(kv, "index", id);
    }
    return reply({ suggestion: coachSuggestion(s) });
  }

  if (action === "withdraw") {
    const sid = clean(body.id, 40);
    const s = await kv.get("sugg:" + sid, "json");
    if (!s || s.coachId !== id) return json({ ok: false, error: "That suggestion wasn't found." }, 404);
    if (s.done) return json({ ok: false, error: "That suggestion has already been checked." }, 400);
    await kv.delete("sugg:" + sid);
    await kv.put("suggs", JSON.stringify((await readList(kv, "suggs")).filter((x) => x !== sid)));
    return reply();
  }

  return json({ ok: false, error: "Bad request." }, 400);
}
