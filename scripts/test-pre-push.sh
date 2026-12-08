#!/usr/bin/env bash
# Tests .githooks/pre-push against a throwaway bare remote: main pushes and force-pushes are refused.
set -uo pipefail
PASS=0; FAIL=0
ok()  { echo "  ✓ $1"; PASS=$((PASS + 1)); }
fail(){ echo "  ✗ $1"; FAIL=$((FAIL + 1)); }

HOOK="$(cd "$(dirname "$0")/.." && pwd)/.githooks/pre-push"
TMP=$(mktemp -d); trap 'rm -rf "$TMP"' EXIT
git init -q --bare "$TMP/remote.git"
git init -q -b main "$TMP/work" && cd "$TMP/work" || exit 1
git config user.email t@example.com; git config user.name t; git config commit.gpgsign false
git remote add origin "$TMP/remote.git"
git commit -q --allow-empty -m base && git push -q origin main 2>/dev/null   # seed before the hook is on
mkdir -p hooks && cp "$HOOK" hooks/pre-push && git config core.hooksPath hooks

expect() { # expect <ok|refused> <description> <git args…>
  local want=$1 what=$2; shift 2
  if git "$@" >/dev/null 2>"$TMP/err"; then got=ok; else got=refused; fi
  [ "$got" = "$want" ] && ok "$what" || fail "$what (wanted $want, got $got: $(cat "$TMP/err"))"
}

git switch -q -c feat && git commit -q --allow-empty -m one
expect ok      "a new branch pushes"                    push -q origin feat
git commit -q --allow-empty -m two
expect ok      "a fast-forward pushes"                  push -q origin feat
git reset -q --hard HEAD~1 && git commit -q --allow-empty -m rewritten
expect refused "a non-fast-forward force-push is refused" push -q --force origin feat
expect refused "pushing to main is refused"             push -q origin feat:main
expect refused "deleting main is refused"               push -q origin :main
SCAFFOLD_ALLOW_ONE_WAY=1 expect ok "a person can bypass one push" push -q --force origin feat
expect ok      "deleting a feature branch is allowed"   push -q origin :feat

echo; echo "$PASS passed, $FAIL failed."
[ "$FAIL" -eq 0 ]
