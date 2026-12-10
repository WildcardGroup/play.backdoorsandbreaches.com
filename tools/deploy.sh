#!/bin/bash
# Wildcard Group, 10 December 2026. The ONE way to put the game on Netlify. It replaces tools/publish_dir.sh.
#
#   tools/deploy.sh check            builds the folder and runs every check; deploys nothing
#   tools/deploy.sh draft            the same, then a draft deploy (alias scenarios-test) and a check of what is served
#   tools/deploy.sh promote <id>     makes the draft that was just checked the production site
#
# Why a script: what goes online is exactly one commit plus one freshly built bundle, never what happens to lie in the
# working folder (an old bundle, a test file, a scenario somebody was trying out). Every step stops the run when it fails.
#
#   1. both repositories are clean; the library is pushed (its history is the record of who approved what)
#   2. the commit is unpacked into a new temporary folder (git archive HEAD), without the repository's own files
#   3. both test suites
#   4. the public scenarios in the commit are exactly what the library gives today (build_scenarios.py --check)
#   5. the team bundle is built straight into that folder: client data refused, phrase from 1Password, never from a file
#   6. the folder holds the files of the commit plus the bundle, nothing more, nothing less, no links
#   7. no clear text of a team scenario anywhere in the folder (verify_team_bundle.mjs --site)
#   8. draft only: upload, then the served bundle is opened and checked (verify_team_bundle.mjs --url)
#
# A draft is PUBLIC from the moment it is uploaded: Netlify gives every deploy its own address and keeps it.
# Production only on Tom's word. `promote` takes only the id that the last `draft` wrote down.
#
# Options for `check`:  --keep            keep the folder and print its path (to look at it or serve it locally)
#                       --test-phrase     read a throwaway phrase from stdin instead of 1Password (never with draft)
set -Eeuo pipefail
trap 'echo "STOPPED: step failed (line $LINENO). Nothing was deployed by this step." >&2' ERR

REPO="$(cd "$(dirname "$0")/.." && pwd)"
LIB="${BNB_SCENARIOS_LIBRARY:-$REPO/../bnb-scenarios}"
SITE_ID="b31e0d05-0149-43bc-b51b-c8d7a79d3308"
APP="play.backdoorsandbreaches.com-Engine-V1/App"
STATE="$REPO/.deploy"
PROD_BASE="https://play.wildcardgroup.be/$APP"
# the repository's own files: in the commit, never on the site
OWN=(tools CLAUDE.md .gitignore .claude .github)

MODE="${1:-}"; shift || true
KEEP=0; TESTPHRASE=0; ID=""
for a in "$@"; do
  case "$a" in
    --keep) KEEP=1 ;;
    --test-phrase) TESTPHRASE=1 ;;
    --*) echo "unknown option $a" >&2; exit 2 ;;
    *) ID="$a" ;;
  esac
done
say() { printf '\n== %s\n' "$*"; }
die() { echo "STOPPED: $*" >&2; exit 1; }

case "$MODE" in check|draft|promote) ;; *) sed -n '2,8p' "$0"; exit 2 ;; esac
[ "$MODE" = draft ] && [ "$TESTPHRASE" = 1 ] && die "--test-phrase is for check only: a bundle with a test phrase is never uploaded"
[ "$MODE" = draft ] && [ "$KEEP" = 1 ] && die "--keep is for check only"
[ -d "$LIB/scenarios" ] || die "the scenario library is not at $LIB"

if [ "$MODE" = promote ]; then
  [ -n "$ID" ] || die "give the deploy id that 'draft' printed"
  [ -f "$STATE/last-draft.json" ] || die "no draft on record: run 'tools/deploy.sh draft' first"
  REC_ID="$(node -e 'console.log(JSON.parse(require("fs").readFileSync(process.argv[1],"utf8")).id)' "$STATE/last-draft.json")"
  REC_COMMIT="$(node -e 'console.log(JSON.parse(require("fs").readFileSync(process.argv[1],"utf8")).commit)' "$STATE/last-draft.json")"
  [ "$ID" = "$REC_ID" ] || die "that is not the draft that was last checked ($REC_ID)"
  [ "$(git -C "$REPO" rev-parse HEAD)" = "$REC_COMMIT" ] || die "the repository moved on since that draft: make a new draft"
  say "production <- draft $ID"
  netlify api restoreSiteDeploy --data "{\"site_id\":\"$SITE_ID\",\"deploy_id\":\"$ID\"}" > /dev/null
  say "check of what production serves"
  node "$REPO/tools/verify_team_bundle.mjs" --url "$PROD_BASE" --library "$LIB"
  echo; echo "Production is deploy $ID. Older deploys that hold a bundle are still online: remove them in Netlify after a rotation."
  exit 0
fi

say "1. clean repositories"
[ -z "$(git -C "$REPO" status --porcelain)" ] || die "wildcard-play has changes that are not committed"
[ -z "$(git -C "$LIB" status --porcelain)" ] || die "the scenario library has changes that are not committed"
AHEAD="$(git -C "$LIB" rev-list --count '@{u}..HEAD' 2>/dev/null || echo unknown)"
if [ "$AHEAD" != 0 ]; then
  [ "$MODE" = draft ] && die "the scenario library is not pushed ($AHEAD commit(s) ahead): push it first, it is the record of the approvals"
  echo "NOTE: the scenario library is not pushed ($AHEAD commit(s) ahead). 'draft' will stop on this."
fi
COMMIT="$(git -C "$REPO" rev-parse HEAD)"; LIBCOMMIT="$(git -C "$LIB" rev-parse HEAD)"
echo "wildcard-play ${COMMIT:0:7}, library ${LIBCOMMIT:0:7}"

say "2. the commit, unpacked into a new folder"
TMP="$(mktemp -d)"; SITE="$TMP/site"; mkdir "$SITE"
cleanup() { if [ "$KEEP" = 0 ] && [ -n "${TMP:-}" ] && [ -d "$TMP" ]; then rm -rf -- "$TMP"; fi; }
trap cleanup EXIT
git -C "$REPO" archive HEAD | tar -x -C "$SITE"
for f in "${OWN[@]}"; do rm -rf -- "${SITE:?}/$f"; done
[ -e "$SITE/$APP/team" ] && die "the commit holds something under App/team/: a bundle is never committed"
echo "$(find "$SITE" -type f | wc -l | tr -d ' ') files"

say "3. tests"
( cd "$REPO" && python3 -m unittest -q tools.test_build_scenarios )
node --test --test-reporter=dot "$REPO/tools/test_team_bundle.mjs"

say "4. public scenarios are what the library gives today"
python3 "$REPO/tools/build_scenarios.py" --check --library "$LIB" --out "$SITE/$APP/scenarios" --schema-dir "$SITE/schema" | grep -v '^SKIP' || die "the public scenarios in the commit are out of date"

say "5. team bundle (client data is refused; the phrase is not shown)"
if [ "$TESTPHRASE" = 1 ]; then
  node "$REPO/tools/build_team_bundle.mjs" --library "$LIB" --out "$SITE/$APP/team/bundle.json" --phrase-stdin
else
  node "$REPO/tools/build_team_bundle.mjs" --library "$LIB" --out "$SITE/$APP/team/bundle.json"
fi

say "6. the folder is the commit plus the bundle"
[ -z "$(find "$SITE" -type l)" ] || die "a link in the folder"
WANT="$TMP/want.txt"; HAVE="$TMP/have.txt"
{ git -C "$REPO" ls-tree -r --name-only HEAD | while IFS= read -r p; do
    skip=0; for f in "${OWN[@]}"; do case "$p" in "$f"|"$f"/*) skip=1 ;; esac; done
    [ "$skip" = 0 ] && printf '%s\n' "$p"
  done; printf '%s\n' "$APP/team/bundle.json"; } | LC_ALL=C sort > "$WANT"
( cd "$SITE" && find . -type f | sed 's|^\./||' | LC_ALL=C sort ) > "$HAVE"
if ! diff -q "$WANT" "$HAVE" > /dev/null; then
  echo "not in the commit, but in the folder:"; LC_ALL=C comm -13 "$WANT" "$HAVE" | sed 's/^/  /'
  echo "in the commit, but not in the folder:"; LC_ALL=C comm -23 "$WANT" "$HAVE" | sed 's/^/  /'
  die "the folder is not the commit plus the bundle"
fi
echo "$(wc -l < "$HAVE" | tr -d ' ') files, as expected"

say "7. no clear text of a team scenario in the folder"
node "$REPO/tools/verify_team_bundle.mjs" --site "$SITE" --library "$LIB"

if [ "$MODE" = check ]; then
  echo; echo "CHECK OK. Nothing was deployed."
  [ "$KEEP" = 1 ] && echo "The folder is kept: $SITE"
  exit 0
fi

say "8. draft deploy (public from now on) and a check of what is served"
OUT="$TMP/deploy.json"
netlify deploy --no-build --dir "$SITE" --site "$SITE_ID" --alias scenarios-test \
  --message "wildcard-play ${COMMIT:0:7}, library ${LIBCOMMIT:0:7}" --json > "$OUT"
DEPLOY_ID="$(node -e 'console.log(JSON.parse(require("fs").readFileSync(process.argv[1],"utf8")).deploy_id)' "$OUT")"
DEPLOY_URL="$(node -e 'console.log(JSON.parse(require("fs").readFileSync(process.argv[1],"utf8")).deploy_url)' "$OUT")"
[ -n "$DEPLOY_ID" ] && [ "$DEPLOY_ID" != undefined ] || die "Netlify gave no deploy id"
node "$REPO/tools/verify_team_bundle.mjs" --url "$DEPLOY_URL/$APP" --library "$LIB"
mkdir -p "$STATE"
SHA="$(shasum -a 256 "$SITE/$APP/team/bundle.json" | cut -d' ' -f1)"
printf '{"id":"%s","url":"%s","commit":"%s","library":"%s","bundle_sha256":"%s","at":"%s"}\n' \
  "$DEPLOY_ID" "$DEPLOY_URL" "$COMMIT" "$LIBCOMMIT" "$SHA" "$(date -u +%Y-%m-%dT%H:%M:%SZ)" > "$STATE/last-draft.json"
echo; echo "DRAFT OK: $DEPLOY_URL  (deploy $DEPLOY_ID)"
echo "Production, only on Tom's word:  tools/deploy.sh promote $DEPLOY_ID"
