# Eudaimonia web app: handoff

Paste this into a new session, with the repo `Chrisjayhenningsen/Eudaimonia` attached (the Claude GitHub App is installed and can push).

## Rules that still apply
- Work on branch `web-app`. Never commit or push to `main`. Merging PR #1 is Chris's decision: it triggers a production deploy (15 Netlify credits). Pushes to `web-app` only rebuild the free Deploy Preview.
- Fewer, bigger pushes. Test offline first (node tests, headless Chrome with mocked network).
- No framework, build step, external scripts, fonts or CDNs. Commonwealth spelling. The app speaks as "I" to "you".
- Privacy: only the requests listed at the top of `app/js/api.js`. The email is sent once, with the first pick only, to `spend`, which stores a one-way hash (as the extension does); no other request carries it.
- Don't change the landing page (`index.html` at the root), Firestore rules, or anything in the Firebase, Stripe or Netlify dashboards. Don't move, rename or delete existing files.
- Shared globals use `var`. Await writes before any navigation. Run `node --check` on every JS file before calling anything done.
- Scan for secrets before each commit.
- Chris prefers short sessions, mechanism explained, falsification-first debugging, and short reports.

## Where things are
- PR (draft, do not merge): https://github.com/Chrisjayhenningsen/Eudaimonia/pull/1
- Preview: https://deploy-preview-1--eudaimonia-project.netlify.app/app/
- Production site: https://eudaimonia-project.netlify.app (Firebase project `eudaimonia-350ce`)

## State (2026-11-16)
Phase 1 (the loop) is live on the preview. Adding a pick from the web (`#/add`) is built and pushed. Not started, waiting for Chris's word:
1. Weekly reminder with no backend: an "add to calendar" recurring event linking to `/app/#/checkin`. Test on iOS Safari and Android Chrome; say so if unreliable.
2. Topping up tokens / a pick's budget on the web (`spend` already has `addBudget`).
3. Owner-invite email after a pick (extension has it; web has no invite-code redemption yet, so it was left out).

## What is on the branch
- `app/index.html` one page, four views by URL hash: `#/start`, `#/picks`, `#/checkin`, `#/profile`
- `app/css/app.css` palette from the extension's `ui.css`, light and dark, designed at 380px
- `app/js/store.js` localStorage wrapper, same key names as chrome.storage
- `app/js/api.js` every network request
- `app/js/match.js` `matchPromotions` + `applyExposureRotation` copied from `content.js`, plus `rankPicks` (score, then smoothed glad rate `(yes+2)/(yes+no+4)`, then rotation)
- `app/js/glad.js` "Glad you tried it?", written to back-port to the extension check-in
- `app/js/promote.js` adding a pick: validation, URL cleaning, keyword parsing, blocklist rule, error messages (pure, node-tested)
- `app/js/app.js` views and wiring
- `app/tests/logic.test.js`, `app/tests/promote.test.js` run each with node
- `netlify/functions/record-glad.js` new: atomic +1 on `promotions/{id}.gladYes|gladNo`
- `netlify/functions/` updated from Chris's disk: rate limiting in `_admin.js`, `record-click`, `aggregate-keywords`, `report-ad-signature`; new `check-url.js`
- `extension/` the v0.9 Chrome extension source from Chris's disk (source of truth from now on). The stale v0.7.7 files in the repo root are untouched; removing them is a later decision for Chris.

## Decisions made with Chris
- One text box for goals and habits, stored in `moveToward`. Check-in uses `dailyHabits` lines if the profile has them, otherwise each line of `moveToward`.
- Sharing goal phrases (`aggregate-keywords`) is opt-out, key `shareKeywords`.
- Glad votes: no auth, IP rate limit only. Yes/No is sent once and never asked again; "Haven't tried it yet" carries over up to three check-ins.
- Optional email on the start screen and the profile (`promoterEmail`, device only). It is the hook for builders: not needed to see picks, needed to add your own. It reveals the promoter panel on the profile.
- Web tokens are a separate anonymous account from the extension's.
- New storage keys beyond the extension's: `shareKeywords`, `promoterEmail`, `openedPicks`, `gladAnswered`. `myPromotions` (shared name) holds `{id, url, title, timestamp}`.
- Adding a pick mirrors the extension: flat 1 token = 1 click of budget, client blocklist + Safe Browsing (fails open), then one `spend` call; email required for the first pick only. Same link twice needs a second tap. If the balance is 0 the add view re-asks `claim-onboarding` (once per uid server-side), in case the setup bonus was blocked.
- Start screen order (Chris's layout): goals, share box, "Show my picks", then the builder panel with its own "Add an ad" button. "Add an ad" needs an email, works before setup (`#/add` is the one view reachable without setup), and completes setup too if goals were typed.
- Picks page ends with a "Have something to share?" panel holding the email field (Chris asked for the field to be there, not a link). It saves the email and opens `#/add` prefilled.
- Lost replies: `spend` gets a 25 s timeout (cold starts passed the usual 9 s; Chris's first real add failed with NETWORK, the retry worked, only one promotion was created). Opening `#/add` sends OPTIONS to `spend` and `check-url` to warm them. If a reply is still lost, the app looks for a promotion with this uid and URL before saying nothing was spent, so a retry can't double up.
- Your own picks are left out of your picks feed (opening one spends your budget) and listed with opens/budget/glad counts in the profile's promoter panel.

## Verified
- `node --check` on every JS file; logic tests pass.
- Headless Chrome at 380px, light and dark, mocked network: full loop plus the all-requests-blocked path. No console errors, no overflow.
- On the preview in a real browser: page loads, 72 live promotions fetched and ranked, anonymous sign-up works with the existing API key, `record-glad` returns 400 for a bad answer and 404 for an unknown promotion.

## Verified: adding a pick
- Headless Chrome, 380px, light and dark, mocked network: validation, blocklist stop, unsafe link stop, first pick sends email + `isFirstPromotion`, second pick sends neither, duplicate warning, refused spend stores nothing, all-blocked path says nothing was spent. No console errors, no overflow.

## Not verified
- A real `spend` from the web (spends a real token; Chris's test).
- A real glad vote, check-in reward and click from the web (Chris's own test covers these).
- Real phones.
- The updated functions under production load; they only run on the preview until the PR is merged.

## Open items for Chris
- `check-url` needs a `SAFE_BROWSING_KEY` environment variable in Netlify; without it the function answers "not checked" and lets the URL through.
- `config/featureFlags` is publicly readable and contains `safeBrowsingKey`. Move it to that env var and delete the field.
- The rate limiter writes to a `rateLimits` collection with an `expiresAt` field. Without a Firestore TTL policy on that field the documents accumulate.
- Matching is case-sensitive on promotion keywords (inherited from the extension): a keyword stored as "Running" never matches.
- `backend/` on Chris's disk (runbooks, older function copies, a backfill script) was not added to the repo.

## Blog embed (branch `embed`, 2026-12-09)
- Snippet: `<div data-eudaimonia-site="ID"></div>` + `embed/widget.js`, which mounts a sandboxed iframe of `embed/frame/` and resizes it by postMessage.
- Frame: first visit shows the mission and the goal question; then the top 3 picks, ranked by `EudMatch.rankPicks`. Its storage is partitioned per hosting site by the browser.
- Owner page `embed/` (same origin as `/app`, same anonymous account): register a domain (email hashed), get the snippet, preview (saves nothing and records no clicks), see earnings, move whole tokens to the balance.
- Credit: `record-click` with `{ siteId, host }` credits the site 300 milli-tokens (30%) per charged click, in the same transaction, plus a `siteCredits` ledger row. No credit for: wrong host, an empty budget, over 3 credits per IP per site per day, or over 500 per site per day. Rules in `netlify/functions/_embed.js`.
- Ledger on `sites/{id}`: `earnedMilli`, `claimedMilli`, `paidOutMilli` (always 0; kept for future cash payouts). New function `embed-site` (register, list, status, claim).
- `netlify.toml`: `frame-ancestors *` on `/embed/frame/*` overrides the site-wide `X-Frame-Options: DENY` there only.
- Tests: `node app/tests/embed.test.js` (in-memory Firestore stand-in). Checked in headless Chrome with a cross-site test blog: light and dark at 380px, click carries siteId and host, preview saves nothing.
- One set of goals (2026-12-09): opt-in "Use these goals on other sites" on the profile (`syncGoals`) keeps a private copy at `users/{uid}.syncedProfile` via the new `sync-profile` function (put/delete); saving the profile, a check-in that changes goals, and the link page all push it, and erasing the device deletes it. Widgets read it straight from Firestore (owner-only read rule, no rule change). "Use my Eudaimonia goals" in a widget opens `embed/link/` as a first-party pop-up, which turns sync on and posts the account's userId + refresh token back to the widget (targetOrigin = own origin, plus a nonce). The widget then reads the synced goals on each load; if the account has none (sync off), it drops the link and falls back to goals typed into that widget.
- Test caveat: Playwright's Chromium here doesn't partition third-party storage, so the link test writes the web app's data after the widget renders to imitate it. Check on real Chrome and Safari.
- Compact by default (2026-12-10): one pick about 150px tall with one line under it: "This ad is generic. Match it to your goals" (opens the question), "Matched to your goals · Change", or the linked equivalent. The mission text sits behind ⓘ. `data-size="full"` on the snippet's div brings back the three-card layout that leads with the mission.
- Page context (2026-12-10): for a reader with no goals, or none that match, the pick is matched to up to 20 frequent words from the host page (title, description, headings, paragraphs; stopwords dropped). widget.js extracts them and hands them to its own frame by postMessage (`eudaimonia:ready` -> `eudaimonia:context`). They never leave the browser. Then the line reads "This ad matches this page. Match it to your goals". The frame waits at most 600ms for the words. `data-context="off"` turns it off.
- The site owner's own ads on their own site earn credit like any other (dropped 2026-12-14: no gain in gaming it, since a click costs 1 token and returns 0.3). Self-clicking other people's ads is what the per-IP limit is for.
- Promotions cache (2026-12-15): the web app, widget and owner page read the list from `promotions-feed`, a function whose response Netlify's CDN caches for 15 minutes (`Netlify-CDN-Cache-Control: public, durable, s-maxage=900, stale-while-revalidate=3600`). So Firestore is read about once per 15 minutes however many people visit. It returns the Firestore REST shape, so the parsing code is shared. The direct Firestore read is still the fallback (feed fails or takes over 5s) and is used right after adding a pick and when checking whether a lost spend went through. The extension still reads Firestore directly. To check it after a deploy, look for `Cache-Status: ... hit` on repeat requests to `/.netlify/functions/promotions-feed`. Tests: `node app/tests/feed.test.js`.
- Gift links (2026-12-15): `/admin/gifts/` (noindex) makes one-time links worth N tokens (default 20, max 500). Each has a private label and an optional note shown to the recipient. The link is `/app/#/gift/<22-char code>`. The `gifts` function checks the `ADMIN_SECRET` env var (16+ chars; admin actions are refused if it's unset) on create, list and revoke. Only a SHA-256 of each code is stored (`gifts/{hash}`), and the admin list shows only the last 4 characters, so a lost link can't be shown again: revoke it and make a new one. Claiming needs only the anonymous account, works before setup, is atomic with the credit, and is idempotent for the same account. Links never expire; revoke instead. Tests: `node app/tests/gifts.test.js`.

## Read-only routine access (branch `admin-read`, 2026-12-17)
- New function `admin-read` (GET only). Needs the header `Authorization: Bearer <READ_SECRET>`; `READ_SECRET` is a new Netlify env var, 32+ characters, separate from `ADMIN_SECRET` (it can't create or revoke gift links). Unset or short: every request is refused. Wrong secret: 403, and after 20 tries an hour per IP, 429.
- `?action=status`: each gift link (label, hint, tokens, created, claimed, revoked) plus the promotions its claimer has posted. No codes or account ids in the reply.
- `?action=collections` and `?action=dump&collection=X[&after=id]` (300 docs a page, ordered by id): a full JSON copy for the quarterly backup. Timestamps, geopoints, references and bytes keep their type as `{ __type: ... }`. `rateLimits` is left out of the list.
- Responses are `Cache-Control: no-store`. The function writes nothing except the rate-limit counter.
- Tests: `node app/tests/admin-read.test.js`. Not yet checked against the real Admin SDK or Firestore; first check after deploy: `status` and `collections` with the secret, and a 403 without it.
