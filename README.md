# GYDAC Fixtures

Fixtures pages for **Great Yarmouth & District Athletic Club**, built and maintained by Jim Doran
(club secretary) while the club has no fixtures secretary.

| Page | Address | Who it's for |
|---|---|---|
| Members' page | https://gydac-fixtures.pages.dev | Athletes and parents |
| Coaches' page | https://gydac-fixtures.pages.dev/coaches/ | Coaches (shared password) |

The aim: give athletes and parents a clear view of upcoming competitions, the ones their coaches
want them to focus on, how to enter, and countdowns to entry closing dates.

## How it fits together

```mermaid
flowchart LR
  A["Race and fixture websites<br/>(Athletics Norfolk, England Athletics,<br/>SEAA, Sportshall, race organisers…)"] -->|weekly check, Mondays| B["Admin portal<br/>(private, in Jim's Claude account)"]
  J["Jim reviews and approves"] --> B
  B -->|build script| R["This GitHub repository"]
  R -->|auto deploy on push| P["Cloudflare Pages<br/>members' and coaches' pages"]
  C["Coaches' page"] <-->|targets and suggestions| K["Cloudflare KV<br/>via Pages Functions /api/*"]
  K -->|live, about a minute| M["Members' page<br/>Coaches' Focus cards"]
  K -->|suggested links| B
```

1. **Finding fixtures.** A scheduled Claude task runs every Monday morning. It reads the club's list
   of fixture websites and adds anything new to a review queue in the admin portal. It also notes
   changed dates and closing dates. A few sites that need a signed-in browser (Roster,
   Entry4Sports, OpenTrack) are checked by hand.
2. **Approving.** Jim approves each fixture for members, or marks it "Not for us", in the admin
   portal: a private Claude artifact with its own small database. Only approved fixtures are ever
   published, and admin notes never are.
3. **Publishing.** `tools/build_members.py` turns the approved fixtures into static files in
   `site/` and pushes them here. Cloudflare Pages deploys every push to `main` automatically.
4. **Coaches.** Coaches sign in on `/coaches/` with a shared password. They pick the competitions
   their groups should target and can suggest new ones by pasting a link. These picks are stored in
   Cloudflare KV and read live by the members' page, with no rebuild needed. Suggested links go into
   Jim's review queue at the next weekly check.

## What's in this repository

| Path | What it is |
|---|---|
| `site/index.html` | Members' page: static HTML, CSS and vanilla JS, data embedded. Generated, don't edit by hand. |
| `site/coaches/index.html` | Coaches' page. Generated from `tools/coaches_template.html`. |
| `site/fixtures.json` | Approved upcoming fixtures as JSON. Public, and usable by other sites. |
| `site/suggestions.json` | Outcomes of coaches' suggested links (written by the build). |
| `site/logo.png` | Club badge. |
| `functions/api/[[path]].js` | Cloudflare Pages Function: `/api/focus` (coaches' targets, password-checked writes), `/api/suggestions`, `/api/ping`. |
| `tools/members_template.html`, `tools/coaches_template.html` | Page designs. |
| `tools/build_members.py` | Build script (Python 3, standard library only). |
| `wrangler.jsonc` | Only used by an older Cloudflare Workers copy at workers.dev, which is due to be removed. |

No frameworks, no npm packages, no build step on Cloudflare: plain HTML, CSS and JavaScript, plus
one small Pages Function. Fonts come from Google Fonts.

### Data

Each fixture has: title, category (Track & Field, Indoor, Cross Country, Road, Trail, Sportshall,
Funetics / FMC, Masters, Other), level, date(s), time, venue, age groups, events or distances, fees,
entry and info links, closing date, how athletes get in (open entry, qualifying standard, club
entry, or selection by school, county or championship results), training groups and any coaches'
focus. See `site/fixtures.json`.

## Hosting and accounts

- **GitHub:** this repository (Jim's account).
- **Cloudflare Pages:** project `gydac-fixtures` (Jim's account), free plan. It has a KV binding
  `FOCUS` (namespace `gydac-coach-focus`) and a secret `COACH_PASSWORD`. Changing either needs a
  redeploy.
- **Claude:** the admin portal and the weekly check (Jim's account).

Running costs: nil at present. Everything is within free tiers.

### Privacy and security

- No athletes' personal data is stored or published: only public fixture information and coaches'
  first names and messages.
- Coaches' writes need the shared password. It's checked server-side, with 10 attempts per 15 minutes per IP.
  The password itself is a Cloudflare secret and isn't in this repository.
- The coaches' page is marked `noindex` so search engines skip it. The members' page is public by design.

## Putting it on the club website

Options, simplest first:

1. **Link to it** from the club website menu.
2. **Club sub-address**, e.g. `fixtures.gydac.co.uk`: add it as a custom domain in the Cloudflare
   Pages project first, then a `CNAME fixtures → gydac-fixtures.pages.dev` at the club's DNS
   provider. Email and the main website are unaffected.
3. **Embed** the members' page in an iframe on a club web page.
4. **Use the data:** `https://gydac-fixtures.pages.dev/fixtures.json` (approved fixtures) and
   `/api/focus` (coaches' targets) are public JSON that the club site could display in its own style.

## Rebuilding by hand

```
python3 tools/build_members.py data/fixtures.jsonl
```

`data/fixtures.jsonl` (and optionally `data/suggestions.jsonl`) are exports of the admin portal's
database. They're git-ignored. The build writes everything under `site/`. Commit and push to publish.

## Handing over in future

The public side is standard and portable: the repository can move to a club GitHub account, and the
Cloudflare Pages project can be recreated in a club Cloudflare account. That means re-adding the KV
binding and secret, and copying the KV data across. The admin portal and the weekly check run in
Jim's Claude account. The fixtures data can be exported as JSON at any time, so a future fixtures
secretary could take over the reviewing in the same way, or the club could move to another system
that reads `fixtures.json`.
