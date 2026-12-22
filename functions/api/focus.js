// GYDAC coaches' focus competitions, stored in Cloudflare KV.
//
// Cloudflare set-up (Workers & Pages > gydac-fixtures > Settings):
//   Bindings  > Add > KV namespace, variable name FOCUS
//   Variables and Secrets > Add > Secret, name COACH_PASSWORD
//
// GET  /api/focus  -> { ok, coaches: [{ id, name, group, targets: [{ key, text }], updated }] }
//      (public: the members' page reads it to show the Coaches' Focus Competitions)
// POST /api/focus  { password, action: "check" | "save" | "remove", coach: { name, group }, targets: [{ key, text }] }
//      (coaches' page; needs the coaches' password)
//
// KV keys: index = JSON list of coach ids; coach:<id> = one coach's record; seeded = set once the
// focuses kept in the admin portal (fixtures.json) have been copied in; fail:<ip> = recent wrong passwords.

const GROUPS = new Set(["", "u12", "sprints", "jumps", "hurdles", "middle", "road", "throws"]);
const MAX_TARGETS = 40;
const MAX_FAILS = 10; // wrong passwords allowed per address in 15 minutes

const json = (body, status = 200) =>
  new Response(JSON.stringify(body), {
    status,
    headers: { "content-type": "application/json; charset=utf-8", "cache-control": "no-store", "x-content-type-options": "nosniff" },
  });
const clean = (v, n) => String(v ?? "").replace(/[\u0000-\u001f\u007f<>]/g, " ").replace(/\s+/g, " ").trim().slice(0, n);
const slug = (s) => String(s).toLowerCase().normalize("NFKD").replace(/[^a-z0-9]+/g, "-").replace(/^-+|-+$/g, "").slice(0, 40);
const keyOk = (k) => typeof k === "string" && /^[a-z0-9-]{1,160}$/.test(k);

async function readIndex(kv) {
  try {
    const v = JSON.parse((await kv.get("index")) || "[]");
    return Array.isArray(v) ? v.filter((x) => typeof x === "string") : [];
  } catch {
    return [];
  }
}

async function allCoaches(kv) {
  const ids = await readIndex(kv);
  const rows = await Promise.all(ids.map((id) => kv.get("coach:" + id, "json").catch(() => null)));
  return rows.filter((c) => c && c.id && c.name).sort((a, b) => a.name.localeCompare(b.name));
}

// One time only: copy in the focuses already set in the admin portal.
async function seed(env, request) {
  const kv = env.FOCUS;
  if (await kv.get("seeded")) return;
  let fixtures = [];
  try {
    const r = await env.ASSETS.fetch(new URL("/fixtures.json", request.url));
    if (r.ok) fixtures = (await r.json()).fixtures || [];
  } catch {
    return; // try again on the next visit
  }
  const coaches = new Map();
  for (const f of fixtures) {
    if (!keyOk(f.key) || !Array.isArray(f.focus)) continue;
    for (const x of f.focus) {
      const group = GROUPS.has(x.group) ? x.group : "";
      for (const name of String(x.coach || "").split(/\s*(?:,|&|\/|\band\b)\s*/i).map((n) => clean(n, 40)).filter(Boolean)) {
        const id = slug(name);
        if (!id) continue;
        const c = coaches.get(id) || { id, name, group, targets: [], updated: new Date().toISOString() };
        if (!c.targets.some((t) => t.key === f.key)) c.targets.push({ key: f.key, text: clean(x.text, 240) });
        coaches.set(id, c);
      }
    }
  }
  const ids = await readIndex(kv);
  for (const [id, c] of coaches) {
    if (ids.includes(id)) continue;
    await kv.put("coach:" + id, JSON.stringify(c));
    ids.push(id);
  }
  await kv.put("index", JSON.stringify(ids));
  await kv.put("seeded", new Date().toISOString());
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

export async function onRequestGet({ request, env }) {
  if (!env.FOCUS) return json({ ok: false, setup: "storage" }, 503);
  try {
    await seed(env, request);
  } catch {}
  return json({ ok: true, coaches: await allCoaches(env.FOCUS) });
}

// Some fetchers check with HEAD first: answer it like GET, without a body.
export async function onRequestHead(ctx) {
  const r = await onRequestGet(ctx);
  return new Response(null, { status: r.status, headers: r.headers });
}

export async function onRequestPost({ request, env }) {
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

  await seed(env, request).catch(() => {});
  const action = body.action || "check";
  if (action === "check") return json({ ok: true, coaches: await allCoaches(kv) });

  const name = clean(body.coach && body.coach.name, 40);
  const id = slug(name);
  if (!id) return json({ ok: false, error: "Please give the coach's name." }, 400);
  const ids = await readIndex(kv);

  if (action === "remove") {
    await kv.delete("coach:" + id);
    await kv.put("index", JSON.stringify(ids.filter((x) => x !== id)));
    return json({ ok: true, coaches: await allCoaches(kv) });
  }
  if (action !== "save") return json({ ok: false, error: "Bad request." }, 400);

  const group = GROUPS.has(body.coach && body.coach.group) ? body.coach.group : "";
  const seen = new Set();
  const targets = (Array.isArray(body.targets) ? body.targets : [])
    .filter((t) => t && keyOk(t.key) && !seen.has(t.key) && seen.add(t.key))
    .slice(0, MAX_TARGETS)
    .map((t) => ({ key: t.key, text: clean(t.text, 240) }));
  const coach = { id, name, group, targets, updated: new Date().toISOString() };
  await kv.put("coach:" + id, JSON.stringify(coach));
  if (!ids.includes(id)) {
    ids.push(id);
    await kv.put("index", JSON.stringify(ids));
  }
  return json({ ok: true, coach, coaches: await allCoaches(kv) });
}
