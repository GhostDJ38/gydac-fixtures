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
