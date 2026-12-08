#!/usr/bin/env bash
# check-quality-mechanical.sh — mechanical code quality checks.
# Usage: check-quality-mechanical.sh [--staged | file ...]
#   (defaults to files changed vs main; --staged checks the git index, for pre-commit)
# A `.quality-ignore` at the repo root (where this runs) lists paths to skip whole:
# exact path, dir prefix (`fixtures/`), or * glob (`*.vendored.js`; * spans /), one
# per line, `#` comments. Same grammar as tools/lib/safe-write.ts compileKeepMatcher
# (.scaffold-keep, scaffold-internal.txt); use no glob syntax beyond `*`. For untrusted sample repos and test fixtures that carry
# deliberate violations — never for hand-maintained source.
# Exits non-zero if any violation is found. All violations include filename:line citations.
set -euo pipefail

MAX_LINES=500
VIOLATIONS=0

emit() { echo "$1"; VIOLATIONS=$((VIOLATIONS + 1)); }

QUALITY_IGNORE=()
if [ -f .quality-ignore ]; then
  while IFS= read -r pat || [ -n "$pat" ]; do
    pat="${pat%%#*}"; pat="${pat#"${pat%%[![:space:]]*}"}"; pat="${pat%"${pat##*[![:space:]]}"}"
    [ -n "$pat" ] && QUALITY_IGNORE+=("${pat%/}")
  done < .quality-ignore
fi

is_ignored() {
  local f="${1#./}" pat
  for pat in ${QUALITY_IGNORE[@]+"${QUALITY_IGNORE[@]}"}; do
    if [[ "$pat" == *'*'* ]]; then
      # shellcheck disable=SC2053 # the pattern is a deliberate glob
      [[ "$f" == $pat ]] && return 0
    else
      [[ "$f" == "$pat" || "$f" == "$pat"/* ]] && return 0
    fi
  done
  return 1
}

# Net count of opening minus closing brackets on a line, without a subshell.
BRACKET_DELTA=0
bracket_delta() {
  local opens="${1//[^\{\[\(]/}" closes="${1//[^\}\]\)]/}"
  BRACKET_DELTA=$(( ${#opens} - ${#closes} ))
}

check_file() {
  local file="$1"
  [ -f "$file" ] || return 0
  is_ignored "$file" && return 0
  local ext="${file##*.}"

  # Generated / machine-authored files are skipped whole — the same convention
  # ESLint and Prettier honor. A mechanical CODE-quality check has nothing to say
  # about machine-produced OUTPUT: e.g. a procedural geometry catalog is tens of
  # thousands of lines of raw vertex-coordinate arrays where every number is a
  # coordinate and "extract to a named constant" is meaningless. Mark such a file
  # with `@generated` in its first 5 lines. Use ONLY for genuinely generated/data
  # files — never to silence a lint on hand-maintained logic.
  if head -5 "$file" 2>/dev/null | grep -q '@generated'; then
    return 0
  fi

  # File length. A `quality-ok: file-length — <reason>` pragma anywhere in the file
  # (by convention on the first non-shebang line) blesses a genuinely cohesive file
  # that reads as one unit and would only be fragmented by a split. Like the
  # magic-number pragma, the keyword is the gate; the required reason is enforced at
  # review time, not parsed here. Commented-out-code has no such escape hatch.
  local count
  count=$(wc -l < "$file")
  if [ "$count" -gt "$MAX_LINES" ] \
     && ! grep -Eq '(#|//)[[:space:]]*quality-ok:[[:space:]]*file-length' "$file"; then
    emit "${file}:${MAX_LINES} [Readability/major] file is ${count} lines — exceeds ${MAX_LINES}-line limit; split it at a cohesive seam into modules. Do not strip comments or cram lines to fit. Only a file that is genuinely one unit with no seam takes 'quality-ok: file-length — <reason>'"
  fi

  # Magic numbers/strings: bare numeric literals not assigned to a named constant.
  #
  # The goal is to catch hidden thresholds — numbers whose significance requires
  # explanation ("why 1200?", "1200 what?"). The check is NOT trying to catch
  # every bare digit: return values, exit codes, and test assertions are excluded
  # because they're protocol-defined or specs, not hidden design decisions.
  #
  # Exclusions applied before the scan (in order):
  #   1. Test files — assertion literals are specs, not thresholds.
  #   2. `quality-ok: magic-number — <reason>` pragma on the preceding line.
  #   3. `return`/`exit` statements — values are protocol-defined (HTTP codes, etc.).
  #   4. Named constant definitions — `const NAME = N`, `UPPER_CASE = N`, etc.
  #   5. Numbers inside string literals — stripped before the scan.
  local base="${file##*/}"
  local is_test=0
  [[ "$base" == *test* || "$base" == *spec* || "$base" == test-* ]] && is_test=1

  local lineno=0 in_docstring=0 prev_quality_ok=0 const_depth=0
  local opens_block_re='[{[(][[:space:]]*$' close_only_re='^[[:space:]]*[]})]+[[:space:]]*[;,]?[[:space:]]*$'
  while IFS= read -r line; do
    lineno=$((lineno + 1))

    # Pragma detection — must precede the generic comment-skip below.
    # `quality-ok: magic-number` on the line immediately above suppresses the
    # check for the next code line. A reason after " — " is required by convention
    # (and enforced at review time) but not parsed here — the keyword is the gate.
    if [[ "$line" =~ ^[[:space:]]*(#|//)[[:space:]]*quality-ok:[[:space:]]*magic-number ]]; then
      prev_quality_ok=1
      continue
    fi

    # Python triple-quoted docstrings: count """ per line; odd count toggles in/out.
    # Lines inside a docstring are not code and must not be scanned for magic numbers.
    # Use bash string replacement — no subprocesses, safe under set -euo pipefail.
    if [ "$ext" = "py" ]; then
      local stripped="${line//\"\"\"/}"
      local tq=$(( (${#line} - ${#stripped}) / 3 ))
      [ $(( tq % 2 )) -eq 1 ] && in_docstring=$(( 1 - in_docstring ))
      [ "$in_docstring" -eq 1 ] && continue
    fi
    # Skip comment lines and empty lines
    [[ "$line" =~ ^[[:space:]]*(//|#|\*|/\*) ]] && continue
    [[ -z "${line// }" ]] && continue
    # Inside a multi-line UPPER_CASE const initializer: every line is a named
    # value until the brackets the definition opened close again.
    # The closing line is skipped only when it is nothing but the close
    # (`};`); code after the close on the same line is scanned as usual.
    if [ "$const_depth" -gt 0 ]; then
      bracket_delta "$line"; const_depth=$(( const_depth + BRACKET_DELTA ))
      [ "$const_depth" -gt 0 ] && continue
      const_depth=0
      [[ "$line" =~ $close_only_re ]] && continue
    fi
    # Skip JS/TS [export] const/let/var/readonly NAME = NUMBER (named constant
    # definition). A fully UPPER_CASE name whose line ENDS with an opener
    # (`export const LIMITS = {`) starts a multi-line initializer, tracked above.
    # Requiring the opener at end of line keeps a bracket inside a string or
    # regex (`const OPEN_RE = /\(/;`) from opening a phantom block.
    if [[ "$line" =~ ^[[:space:]]*(export[[:space:]]+)?(const|let|var|readonly)[[:space:]]+[A-Z_]+ ]]; then
      if [[ "$line" =~ ^[[:space:]]*(export[[:space:]]+)?(const|let|var|readonly)[[:space:]]+_*[A-Z][A-Z0-9_]*[[:space:]]*[:=] ]] \
         && [[ "$line" =~ $opens_block_re ]]; then
        bracket_delta "$line"; const_depth=$(( BRACKET_DELTA > 0 ? BRACKET_DELTA : 1 ))
      fi
      continue
    fi
    # Skip shell/Python UPPER_CASE = <literal> — constant definitions in both languages.
    # Leading underscores (Python private constants like _PT_PER_INCH) are included.
    # Tuple form (A, B = 1, 2) is also covered. Excludes command substitutions ($(...)).
    [[ "$line" =~ ^[[:space:]]*_*[A-Z][A-Z0-9_]*([[:space:]]*,[[:space:]]*_*[A-Z][A-Z0-9_]*)*[[:space:]]*=[[:space:]]*[0-9] ]] && continue

    # Test files, pragma, and return/exit are all checked together here so the
    # control flow is a single skip decision before the expensive sed+grep.
    if [ "$is_test" -eq 1 ] || [ "$prev_quality_ok" -eq 1 ]; then
      prev_quality_ok=0; continue
    fi
    # return/exit values are protocol-defined (HTTP status codes, shell exit codes).
    # `return 200` is self-documenting; naming it HTTP_OK would add noise, not clarity.
    [[ "$line" =~ ^[[:space:]]*(return|exit)[[:space:]] ]] && { prev_quality_ok=0; continue; }

    # Numbers inside string literals are data (e.g. a grep pattern "Score.*10"),
    # not magic numbers — strip quoted substrings before the scan. The sed only
    # spawns when the line actually contains a quote, so most lines skip it.
    local scan="$line"
    if [[ "$line" == *\'* || "$line" == *\"* ]]; then
      scan=$(printf '%s' "$line" | sed "s/'[^']*'//g; s/\"[^\"]*\"//g")
    fi
    # Strip parseInt/parseFloat radix and .toString() radix — explicit base
    # specs, not hidden thresholds. Guarded so the sed only spawns on the rare
    # line that uses one.
    if [[ "$scan" == *parseInt* || "$scan" == *.toString* ]]; then
      scan=$(printf '%s' "$scan" | sed 's/parseInt([^,]*,[^)]*)/parseInt(X)/g; s/\.toString([^)]*)/\.toString(X)/g')
    fi
    # Flag bare integers ≥2 digits that are not array indices or lone 0/1.
    # Bash ERE in [[ =~ ]] supports {2,}; the regex lives in a variable so it
    # is matched as a pattern (no subprocess vs the old echo|grep).
    local magic_re='[^a-zA-Z0-9_."'\''][0-9]{2,}[^a-zA-Z0-9_.]'
    if [[ "$scan" =~ $magic_re ]]; then
      emit "${file}:${lineno} [Readability/minor] magic number — extract it to a constant whose name says what the value means (or add 'quality-ok: magic-number — <meaning>' above a constant that needs more than its name)"
    fi
    prev_quality_ok=0
  done < "$file"

  # Commented-out code: two or more consecutive lines starting with // or #
  # that look like code (contain common code tokens).
  local prev_was_comment=0
  lineno=0
  while IFS= read -r line; do
    lineno=$((lineno + 1))
    if [[ "$line" =~ ^[[:space:]]*(//|#)[[:space:]]*(function|const|let|var|return|if|for|while|class|import|export|}) ]]; then
      if [ "$prev_was_comment" -eq 1 ]; then
        emit "${file}:${lineno} [Clarity/minor] commented-out code block — delete it; git history keeps the old version. If it is needed, restore it as live code with a test"
      fi
      prev_was_comment=1
    else
      prev_was_comment=0
    fi
  done < "$file"

  check_silent_catch "$file" "$ext"
}

# Silent catch: an error dropped with no stated reason ("errors should never pass
# silently, unless explicitly silenced"). Flags a JS/TS `catch` with no binding or a
# `_`-named one, a `.catch(...)` handler that takes no error or an `_`-named one, and
# a Python `except ...:` whose body is `pass` or `...`. The catch passes when a
# comment on the line before, the same line or the next line says why
# (`quality-ok: silent-catch — <reason>` is the explicit form), or when the same or
# next line rethrows. A bound error is left to the linter's unused-variable rule.
# Quoted text is ignored. Known limits: a `catch` split from its `{` across lines,
# multi-line strings and docstrings are not seen, and any comment on the line
# before counts as the reason.
check_silent_catch() {
  local file="$1" ext="$2" pattern comment rethrow
  case "$ext" in
    js|mjs|ts|tsx)
      local unbound='(\{|\([[:space:]]*_[[:alnum:]_]*[[:space:]]*\))'
      local bare_catch="(^|[^.[:alnum:]_])catch[[:space:]]*${unbound}"
      local no_arg='(\([[:space:]]*(_[[:alnum:]_]*)?[[:space:]]*\)|_[[:alnum:]_]*|function[[:space:]]*\([[:space:]]*\))'
      local promise_catch="\\.catch\\([[:space:]]*(async[[:space:]]*)?${no_arg}"
      pattern="${bare_catch}|${promise_catch}"
      comment='(^|[[:space:]])(//|/\*)'; rethrow='(^|[^[:alnum:]_])throw([^[:alnum:]_]|$)' ;;
    py)
      pattern='^[[:space:]]*except([[:space:]][^:]*)?:[[:space:]]*(pass|\.\.\.)?[[:space:]]*(#.*)?$'
      comment='(^|[[:space:]])#'; rethrow='(^|[^[:alnum:]_])raise([^[:alnum:]_]|$)' ;;
    *) return 0 ;;
  esac
  local lines=() line i
  while IFS= read -r line || [ -n "$line" ]; do lines+=("$line"); done < "$file"
  for ((i = 0; i < ${#lines[@]}; i++)); do
    # Cheap filter first: quote stripping spawns a process, so only candidate lines pay for it.
    case "${lines[$i]}" in *catch*|*except*) ;; *) continue ;; esac
    line=$(code_only "${lines[$i]}")
    [[ "$line" =~ ^[[:space:]]*(//|\*|/\*|#) ]] && continue
    [[ "$line" =~ $pattern ]] || continue
    local next="" prev=""
    [ $((i + 1)) -lt ${#lines[@]} ] && next=$(code_only "${lines[$((i + 1))]}")
    [ "$i" -gt 0 ] && prev=$(code_only "${lines[$((i - 1))]}")
    # Python: only an `except` whose body is `pass` or `...` is silent.
    if [ "$ext" = py ] && ! [[ "$line" =~ :[[:space:]]*(pass|\.\.\.) ]] \
       && ! [[ "$next" =~ ^[[:space:]]*(pass|\.\.\.)[[:space:]]*$ ]]; then continue; fi
    [[ "$line" =~ $comment || "$next" =~ $comment || "$prev" =~ $comment ]] && continue
    [[ "$line" =~ $rethrow || "$next" =~ $rethrow ]] && continue
    emit "${file}:$((i + 1)) [Quality/major] silent catch — the error is dropped without a reason; rethrow or report it, or say why it is expected in a comment (explicit form: 'quality-ok: silent-catch — <reason>' on the line above)"
  done
}

# A line with its single-line quoted text removed, so words inside strings are not
# read as code. The sed only spawns when the line has a quote.
code_only() {
  case "$1" in
    *\'*|*\"*|*\`*) printf '%s' "$1" | sed "s/'[^']*'//g; s/\"[^\"]*\"//g; s/\`[^\`]*\`//g" ;;
    *) printf '%s' "$1" ;;
  esac
}

# Resolve files: explicit args, staged files, or files changed vs main.
# A read loop rather than mapfile, so this runs on macOS's bash 3.2 (the hook
# ships to consumers' machines), and the loop guard keeps an empty set safe there.
SOURCE_RE='\.(js|mjs|ts|tsx|sh|py|rb|go)$'
FILES=()
collect() { while IFS= read -r f; do FILES+=("$f"); done < <(grep -E "$SOURCE_RE" || true); }
if [ "${1:-}" = "--staged" ]; then
  collect < <(git diff --cached --name-only --diff-filter=ACMR 2>/dev/null)
elif [ $# -gt 0 ]; then
  FILES=("$@")
else
  collect < <(git diff main...HEAD --name-only 2>/dev/null)
fi

if [ ${#FILES[@]} -gt 0 ]; then
  for f in "${FILES[@]}"; do
    check_file "$f"
  done
fi

if [ "$VIOLATIONS" -gt 0 ]; then
  echo ""
  echo "${VIOLATIONS} mechanical violation(s) found. Fix before creating a PR."
  exit 1
fi

echo "✓ mechanical checks passed."
