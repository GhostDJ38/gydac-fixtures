# GYDAC Fixtures – Members' Page

The public fixtures page for Great Yarmouth & District Athletic Club athletes and parents.

- `site/` is the website Cloudflare serves (`index.html` and the club badge).
- `tools/members_template.html` is the page design; `tools/build_members.py` fills it with fixtures.
- Fixtures are reviewed in the club's private admin portal in Claude. Only fixtures marked
  **For members** (including “standard needed” and the “by selection” options) or **Club entry** appear here, and never the admin's notes.

## Rebuilding

```
python3 tools/build_members.py data/fixtures.jsonl
```

`data/fixtures.jsonl` is an export of the admin portal's fixtures. It stays out of this
repository (see `.gitignore`).

## Hosting

Live at https://gydac-fixtures.pages.dev (Cloudflare Pages).

Cloudflare builds from this repository with no build command, serving the `site` folder
(`wrangler.jsonc` sets this for Cloudflare Workers; for Cloudflare Pages set the build
output directory to `site`).

## Coaches' page

`site/coaches/` lets coaches pick the competitions their athletes should target (shared coaches'
password). Picks are stored in Cloudflare KV by `functions/api/focus.js` and read live by the
members' page, so they show within about a minute.

One-off Cloudflare set-up (Workers & Pages > gydac-fixtures):

1. Storage & Databases > KV > Create a namespace, e.g. `gydac-coach-focus`.
2. Settings > Bindings > Add > KV namespace: variable name `FOCUS`, the namespace above.
3. Settings > Variables and Secrets > Add: type Secret, name `COACH_PASSWORD`, the coaches' password.
4. Redeploy (Deployments > latest > Retry deployment) so the binding and secret take effect.

Until then the members' page uses the focuses kept in the admin portal. On first use, those are
copied into KV once (from `site/fixtures.json`).

### Coaches' suggestions

Coaches can paste a link on the coaches' page ("Can't find a competition?"). Links wait in KV and are
listed (plain text) at `/api/suggestions`. The weekly check reads that list, adds each competition to
the admin portal's review queue marked "Suggested by …", and records the outcome in the admin
`suggestions` collection. The build turns that into `site/suggestions.json` (needs the export at
`data/suggestions.jsonl`), which the coaches' page shows and the API uses to mark suggestions done and,
if the coach asked, add the competition to their targets.
