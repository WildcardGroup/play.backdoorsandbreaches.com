# wildcard-play

The Wildcard Group edition of the online Backdoors & Breaches game, live at https://play.wildcardgroup.be.
A GPLv3 fork of BHIS's play.backdoorsandbreaches.com; the repository root is the website.

## Rules
- Never deploy to production, and never push to `origin`, without Tom's explicit go-ahead. A draft is PUBLIC too: Netlify gives every deploy its own address and keeps it, so a draft also waits for Tom's word.
- One way to deploy, `tools/deploy.sh` (Netlify is not linked to git): `check` builds the folder from the commit plus a fresh bundle and runs every check without uploading; `draft` does the same and uploads a draft (alias `scenarios-test`); `promote <id>` makes that checked draft the production site. Never run `netlify deploy` by hand and never deploy a folder you made yourself: what goes online is one commit plus one freshly built bundle, never what lies in the working folder. Test locally first: `tools/deploy.sh check --keep`.
- After a new team phrase, or when a scenario is withdrawn: remove the older deploys that hold a bundle in Netlify (drafts too). A new phrase does not lock old copies. Removing deploys cannot be undone: ask Tom first.
- The public repo must stay clean: no internal paths, no notes in Dutch about the company, no secrets.
- Keep the GPL intact: LICENSE, the "Modified by Wildcard Group" comments and `MODIFICATIONS.md` (add an item for every change).
- Brand: navy #0B2641, teal #005670, orange #E7853C. Never black (#000).

## Working
- Preview: `python3 tools/serve.py`, then http://127.0.0.1:8791/ (no browser cache). In the Claude app: preview `play-local`.
- Three decks: Core V3.1, Core + Wildcard (`App/decks/WildcardGroup/`) and MEGA + Wildcard (`App/decks/MegaWildcard/`, only in the deck selector and at `/mega-wildcard/`, not on the landing page). The MEGA list points at the other deck folders, so images are never duplicated.
- Our deck is `App/decks/WildcardGroup/` (cards 1449 x 2000, except where noted in `MODIFICATIONS.md`). `App/decks/WildCard/` is BHIS's own copy
  of the expansion and must stay identical to their branch `ICS-OT-V1.1`.
- Raise `DECK_DATA_VERSION` in `App/deck-script.js` whenever a `carddb.json` changes, and add `?v=` to a changed card image in `carddb.json`.
- Card text comes from the shared card sheet; compare a card image with it before it goes live.

## Scenarios (December 2026)
- The game can load ready-made scenarios (picker with a public tab and a Team tab, Incident Master panel): `App/scenario-core.js` (loader), `App/scenario-ui.js`, `App/scenario-validate.js`, `App/scenario.css`; schemas in `schema/`.
- Source of truth is the private scenario library, a sibling folder `../bnb-scenarios` (`--library` or `BNB_SCENARIOS_LIBRARY` say otherwise). `python3 tools/build_scenarios.py` publishes only `classification: public` + `status: approved`, and of those only picker data, briefing and card selection, into `App/scenarios/`. Never copy a master layer, a client scenario or a client name into this repository. The client-name denylist lives in the library (`denylist.txt`), not here.
- After the library changes: run the build, then `python3 tools/build_scenarios.py --check`; tests: `python3 tools/test_build_scenarios.py`.
- `tools/make_cover.py` draws covers (4:3, no text, brand colours). Card art of BHIS and partner decks is never used in covers or PDFs.
- Client data never goes on the website, not even encrypted (decision of Tom, 10 December 2026): the bundle is a public file that anyone can download and attack offline, and a copy can never be taken back. `tools/build_team_bundle.mjs` stops, and writes nothing, when one scenario has a classification other than `public` or `internal`, no `meta.provenance.derived_from_client: false`, a field that speaks of a client anywhere, or a term of the library's `denylist.txt` in its text, keys, id or file name. These checks read labels and a list of names; a client scenario with no label and no listed name passes them. So the rule that counts is the procedure: never put a client scenario in the library folder, not even to "try it", and never weaken or bypass the check. Client scenarios live in the client dossier and are played from a laptop.
- Team scenarios (every scenario of the library that is our own, with master layer) are ONE encrypted file, `App/team/bundle.json`, opened in the browser with the team phrase (`App/scenario-team.js`). It is never committed; `tools/deploy.sh` builds it straight into the folder it deploys. The phrase comes from 1Password with `op read` of the secret reference in `tools/build_team_bundle.mjs`, in memory only, never from a file, argument or log. Never run an `op` command that shows fields, never print, guess or type the phrase. The phrase must be six or more generated words (the build refuses anything else; `node tools/build_team_bundle.mjs --check-phrase` says yes or no). `--phrase-stdin` is for tests and cannot write into this repository. Never commit a bundle, a phrase or a decrypted scenario. Tests: `node --test tools/test_team_bundle.mjs`.
- No script of a third party on any page: the team phrase is typed on the game page. Statistics are sent by `assets/wg-analytics.js` itself. The Content-Security-Policy in `_headers` enforces it; a new external host needs a reason and a line there.
- Do not commit demo scenarios. `App/scenarios/` in a commit holds only what Tom approved for publication.
