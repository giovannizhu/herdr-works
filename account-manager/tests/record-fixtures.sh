#!/usr/bin/env bash
# Record real `herdr-accounts --json` outputs for the Account Manager mod's
# `node --test` suites.
#
# Builds `herdr-accounts` with `-tags herdraccounts_test`, drives isolated
# fake macOS and Linux Machines against fake `claude` / `security` binaries
# and a local mock usage HTTP server, writes normalized JSON fixtures into
# `account-manager/tests/fixtures/`, and asserts:
#   - every fixture is valid JSON
#   - zero sentinel OAuth access/refresh tokens appear in any fixture
#   - zero forbidden HTTP requests were sent (for stale tokens or refresh tokens)
#   - zero local `$HOME` or temp paths leak into any fixture
#
# Usage: bash account-manager/tests/record-fixtures.sh

set -euo pipefail

HERE="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
CLI="$HERE/../cli"
OUT="$HERE/fixtures"
TMP="$(mktemp -d)"
# Resolve symlinks on TMP (e.g. /var -> /private/var on macOS) for deterministic scrubbing.
TMP="$(python3 -c 'import os,sys; print(os.path.realpath(sys.argv[1]))' "$TMP")"

SERVER_PID=""
LIVE_PID=""
cleanup() {
  [[ -n "$LIVE_PID" ]] && kill "$LIVE_PID" 2>/dev/null || true
  [[ -n "$SERVER_PID" ]] && kill "$SERVER_PID" 2>/dev/null || true
  rm -rf "$TMP"
}
trap cleanup EXIT

# Sentinel OAuth tokens: MUST NEVER appear in any recorded fixture.
TOK_DEFAULT="sk-ant-SENTINEL-FIXTURE-DEFAULT-1001"
TOK_ACC2="sk-ant-SENTINEL-FIXTURE-ACC2-1002"
TOK_WORK="sk-ant-SENTINEL-FIXTURE-WORK-1003"
TOK_LOW="sk-ant-SENTINEL-FIXTURE-LOW-1004"
TOK_STALE="sk-ant-SENTINEL-FIXTURE-STALE-1005"
TOK_401="sk-ant-SENTINEL-FIXTURE-401-1006"
TOK_429="sk-ant-SENTINEL-FIXTURE-429-1007"
TOK_503="sk-ant-SENTINEL-FIXTURE-503-1008"
TOK_LINUX="sk-ant-SENTINEL-FIXTURE-LINUX-1009"
TOK_REFRESH="rt-SENTINEL-FIXTURE-REFRESH-NEVER-READ-9999"
TOK_GATEWAY="gw-SENTINEL-FIXTURE-MAGPIE-GATEWAY-7001"
TOK_AGY="agy-SENTINEL-FIXTURE-TOKEN-5001"

QUOTA_USER="person@example.invalid"
ALL_SENTINELS=(
  "$TOK_DEFAULT" "$TOK_ACC2" "$TOK_WORK" "$TOK_LOW" "$TOK_STALE"
  "$TOK_401" "$TOK_429" "$TOK_503" "$TOK_LINUX" "$TOK_REFRESH"
  "$TOK_GATEWAY" "$TOK_AGY" "$QUOTA_USER"
)

# 1. Build real herdr-accounts binary with test seams enabled.
(
  cd "$CLI"
  CGO_ENABLED=0 go build \
    -tags herdraccounts_test \
    -ldflags "-X main.version=0.1.0" \
    -o "$TMP/herdr-accounts" \
    ./cmd/herdr-accounts
)

# 2. Start local mock HTTP usage server on an ephemeral localhost port.
PORT_FILE="$TMP/mock-server.port"
FORBIDDEN_LOG="$TMP/mock-server.forbidden"
node - "$PORT_FILE" "$FORBIDDEN_LOG" \
  "$TOK_DEFAULT" "$TOK_ACC2" "$TOK_WORK" "$TOK_LOW" "$TOK_STALE" \
  "$TOK_401" "$TOK_429" "$TOK_503" "$TOK_LINUX" "$TOK_REFRESH" <<'NODE' &
const http = require("node:http");
const fs = require("node:fs");

const [
  portFile, forbiddenLog,
  tokDefault, tokAcc2, tokWork, tokLow, tokStale,
  tok401, tok429, tok503, tokLinux, tokRefresh,
] = process.argv.slice(2);

const server = http.createServer((req, res) => {
  const auth = req.headers.authorization || "";
  if (auth.includes(tokRefresh) || auth === `Bearer ${tokStale}`) {
    fs.appendFileSync(forbiddenLog, `FORBIDDEN:${auth}\n`);
    res.writeHead(418, { "Content-Type": "application/json" });
    res.end(JSON.stringify({ error: "forbidden_probe" }));
    return;
  }

  switch (auth) {
    case `Bearer ${tokDefault}`:
      res.writeHead(200, { "Content-Type": "application/json" });
      res.end(JSON.stringify({
        five_hour: { utilization: 91.2, resets_at: "2030-01-01T05:00:00Z" },
        seven_day: { utilization: 44.0, resets_at: "2030-01-08T00:00:00Z" },
      }));
      return;
    case `Bearer ${tokAcc2}`:
      res.writeHead(200, { "Content-Type": "application/json" });
      res.end(JSON.stringify({
        five_hour: { utilization: 12.4, resets_at: "2030-01-01T06:00:00Z" },
        seven_day: { utilization: 18.0, resets_at: "2030-01-08T02:00:00Z" },
      }));
      return;
    case `Bearer ${tokWork}`:
      res.writeHead(200, { "Content-Type": "application/json" });
      res.end(JSON.stringify({
        five_hour: { utilization: 5.0, resets_at: "2030-01-01T07:00:00Z" },
        seven_day: { utilization: 9.0, resets_at: "2030-01-08T04:00:00Z" },
      }));
      return;
    case `Bearer ${tokLow}`:
      res.writeHead(200, { "Content-Type": "application/json" });
      res.end(JSON.stringify({
        subscription_type: "claude_pro",
        limits: [
          { name: "session", window_minutes: 300, utilization: 24.0, resets_at: "2030-01-01T06:30:00Z" },
          { name: "weekly", limit_window_seconds: 604800, used_percent: 19.0, resets_at: "2030-01-08T03:00:00Z" },
        ],
      }));
      return;
    case `Bearer ${tokLinux}`:
      res.writeHead(200, { "Content-Type": "application/json" });
      res.end(JSON.stringify({
        five_hour: { utilization: 33.0, resets_at: "2030-01-01T05:30:00Z" },
        seven_day: { utilization: 27.0, resets_at: "2030-01-08T01:00:00Z" },
      }));
      return;
    case `Bearer ${tok401}`:
      // Intentionally echo token to verify CLI never leaks upstream error bodies.
      res.writeHead(401, { "Content-Type": "application/json" });
      res.end(JSON.stringify({ error: `invalid token ${tok401}` }));
      return;
    case `Bearer ${tok429}`:
      res.writeHead(429, { "Content-Type": "application/json", "Retry-After": "30" });
      res.end(JSON.stringify({ error: "rate_limited" }));
      return;
    case `Bearer ${tok503}`:
      res.writeHead(503, { "Content-Type": "application/json" });
      res.end(JSON.stringify({ error: `upstream unavailable ${tok503}` }));
      return;
    default:
      res.writeHead(400, { "Content-Type": "application/json" });
      res.end(JSON.stringify({ error: "unexpected_token" }));
  }
});

server.listen(0, "127.0.0.1", () => {
  const { port } = server.address();
  fs.writeFileSync(portFile, String(port));
});
NODE
SERVER_PID="$!"

for _ in $(seq 1 50); do
  [[ -s "$PORT_FILE" ]] && break
  sleep 0.05
done
[[ -s "$PORT_FILE" ]] || { echo "mock server failed to start" >&2; exit 1; }
USAGE_URL="http://127.0.0.1:$(cat "$PORT_FILE")/api/oauth/usage"

# Start one real background process for deterministic Live Session fixtures.
sleep 120 &
LIVE_PID="$!"

rm -rf "$OUT"
mkdir -p "$OUT"

# Helper: compute Claude macOS Keychain service name for a normalized profile home.
kc_service() {
  python3 - "$1" <<'PY'
import hashlib, sys
clean = sys.argv[1].rstrip("/")
print("Claude Code-credentials-" + hashlib.sha256(clean.encode()).hexdigest()[:8])
PY
}

# Helper: write a fake Keychain entry under <machine-root>/keychain.
kc_put() {
  local root="$1" svc="$2" payload="$3"
  mkdir -p "$root/keychain"
  local safe
  safe="$(printf '%s' "$svc" | tr ' /' '__')"
  printf '%s' "$payload" > "$root/keychain/$safe"
  chmod 600 "$root/keychain/$safe"
}

# Helper: install stand-in `security` CLI for a simulated macOS machine.
install_fake_security() {
  local root="$1"
  mkdir -p "$root/bin" "$root/keychain"
  cat > "$root/bin/security" <<EOF
#!/bin/sh
cmd="\$1"
shift
svc=""
val=""
while [ "\$#" -gt 0 ]; do
  case "\$1" in
    -s) svc="\$2"; shift 2 ;;
    -w)
      if [ "\$cmd" = "add-generic-password" ]; then
        val="\$2"; shift 2
      else
        shift
      fi
      ;;
    -a) shift 2 ;;
    *) shift ;;
  esac
done
file="$root/keychain/\$(printf '%s' "\$svc" | tr ' /' '__')"
case "\$cmd" in
  find-generic-password)
    if [ -f "\$file" ]; then
      cat "\$file"
      exit 0
    fi
    echo "security: SecKeychainSearchCopyNext: The specified item could not be found in the keychain." >&2
    exit 44
    ;;
  add-generic-password)
    printf '%s' "\$val" > "\$file"
    exit 0
    ;;
  delete-generic-password)
    if [ -f "\$file" ]; then
      rm -f "\$file"
      exit 0
    fi
    echo "security: SecKeychainSearchCopyNext: The specified item could not be found in the keychain." >&2
    exit 44
    ;;
esac
exit 1
EOF
  chmod +x "$root/bin/security"
}

# Helper: install stand-in `claude` binary that supports `auth login`.
install_fake_claude() {
  local target_dir="$1" sec_bin="$2" work_home="$3" work_svc="$4" work_payload="$5"
  mkdir -p "$target_dir"
  cat > "$target_dir/claude" <<EOF
#!/bin/sh
if [ "\$1" = "auth" ] && [ "\$2" = "login" ]; then
  if [ "\$CLAUDE_CONFIG_DIR" = "$work_home" ]; then
    "$sec_bin" add-generic-password -s "$work_svc" -w '$work_payload'
    printf '{"oauthAccount":{"emailAddress":"work@example.com","organizationName":"Acme"}}\n' > "\$CLAUDE_CONFIG_DIR/.claude.json"
    exit 0
  fi
fi
exit 0
EOF
  chmod +x "$target_dir/claude"
}

# Helper: install compatible stand-in `agy` binary supporting `login --status`
# and dual-pool `usage --json`. Includes required compatibility markers.
# Payload shape captured from agy 1.5.32 via `agy usage --json` and `agy login --status`
# (see cli/internal/antigravity/quota_test.go for the verbatim capture).
install_fake_agy() {
  local target_dir="$1"
  mkdir -p "$target_dir"
  cat > "$target_dir/agy" <<'EOF'
#!/bin/sh
# Stand-in agy CLI carrying isolation markers: AGY_CLI_FORCE_FILE_TOKEN_STORAGE app_data_dir
app_dir=""
while [ "$#" -gt 0 ]; do
  case "$1" in
    --app_data_dir=*) app_dir="${1#--app_data_dir=}"; shift ;;
    --app_data_dir) app_dir="$2"; shift 2 ;;
    *) break ;;
  esac
done

case "$1" in
  login)
    if [ "$2" = "--status" ]; then
      case "$app_dir" in
        "")
          printf 'Signed in as agy-primary@example.com (Google OAuth).\n'
          exit 0
          ;;
        *acc2)
          printf 'Signed in as agy-backup@example.com (Google OAuth).\n'
          exit 0
          ;;
        *dup)
          printf 'Signed in as agy-primary@example.com (Google OAuth).\n'
          exit 0
          ;;
        *)
          printf 'Not signed in.\n' >&2
          exit 1
          ;;
      esac
    fi
    exit 0
    ;;
  usage)
    case "$app_dir" in
      "")
        # Default is 95% used on Gemini Models 5h (triggers group-aware Switch Suggestion).
        cat <<'JSON'
{
  "conversation_id": "",
  "status": "SUCCESS",
  "duration_seconds": 0,
  "num_turns": 0,
  "command": {
    "name": "usage",
    "data": {
      "description": "Within each group, models share a weekly limit and a 5-hour limit.",
      "groups": [
        {
          "name": "Gemini Models",
          "buckets": [
            { "id": "gemini-5h", "name": "Five Hour Limit Remaining", "window": "5h", "remaining_fraction": 0.05, "reset_time": "2030-01-01T05:00:00Z" },
            { "id": "gemini-weekly", "name": "Weekly Limit Remaining", "window": "weekly", "remaining_fraction": 0.62, "reset_time": "2030-01-08T00:00:00Z" }
          ]
        },
        {
          "name": "Claude and GPT models",
          "buckets": [
            { "id": "3p-5h", "name": "Five Hour Limit Remaining", "window": "5h", "remaining_fraction": 0.80, "reset_time": "2030-01-01T05:00:00Z" },
            { "id": "3p-weekly", "name": "Weekly Limit Remaining", "window": "weekly", "remaining_fraction": 0.70, "reset_time": "2030-01-08T00:00:00Z" }
          ]
        }
      ]
    }
  }
}
JSON
        exit 0
        ;;
      *acc2)
        # acc2 has plenty of Gemini Models room (15% used) even though 3P pool is at 92%.
        cat <<'JSON'
{
  "conversation_id": "",
  "status": "SUCCESS",
  "duration_seconds": 0,
  "num_turns": 0,
  "command": {
    "name": "usage",
    "data": {
      "description": "Within each group, models share a weekly limit and a 5-hour limit.",
      "groups": [
        {
          "name": "Gemini Models",
          "buckets": [
            { "id": "gemini-5h", "name": "Five Hour Limit Remaining", "window": "5h", "remaining_fraction": 0.85, "reset_time": "2030-01-01T06:00:00Z" },
            { "id": "gemini-weekly", "name": "Weekly Limit Remaining", "window": "weekly", "remaining_fraction": 0.88, "reset_time": "2030-01-08T02:00:00Z" }
          ]
        },
        {
          "name": "Claude and GPT models",
          "buckets": [
            { "id": "3p-5h", "name": "Five Hour Limit Remaining", "window": "5h", "remaining_fraction": 0.08, "reset_time": "2030-01-01T06:00:00Z" },
            { "id": "3p-weekly", "name": "Weekly Limit Remaining", "window": "weekly", "remaining_fraction": 0.40, "reset_time": "2030-01-08T02:00:00Z" }
          ]
        }
      ]
    }
  }
}
JSON
        exit 0
        ;;
      *)
        printf 'Please sign in first.\n' >&2
        exit 1
        ;;
    esac
    ;;
esac
exit 0
EOF
  chmod +x "$target_dir/agy"
}

# Helper: install an incompatible `agy` stand-in omitting isolation markers.
install_incompatible_agy() {
  local target_dir="$1"
  mkdir -p "$target_dir"
  cat > "$target_dir/agy" <<'EOF'
#!/bin/sh
if [ "$1" = "login" ] && [ "$2" = "--status" ]; then
  printf 'Signed in as agy-primary@example.com (Google OAuth).\n'
  exit 0
fi
exit 0
EOF
  chmod +x "$target_dir/agy"
}

FUTURE_EXP="$(python3 -c 'import time; print(int((time.time() + 7200) * 1000))')"
PAST_EXP="$(python3 -c 'import time; print(int((time.time() - 3600) * 1000))')"

# Scrub temporary paths, live sleep PID, and fetchedAt for clean deterministic fixtures.
write_fixture() {
  local name="$1" raw="$2" mac_root="$3" linux_root="$4"
  python3 - "$raw" "$OUT/$name.json" "$mac_root" "$linux_root" "$TMP" "$LIVE_PID" <<'PY'
import json, sys

raw, out_path, mac_root, linux_root, tmp_root, live_pid = sys.argv[1:7]

def scrub(text):
    text = text.replace(mac_root + "/home", "/Users/dev")
    text = text.replace(mac_root + "/mise", "/Users/dev/.local/share/mise/installs/claude/latest")
    text = text.replace(mac_root + "/bin", "/Users/dev/.local/bin")
    text = text.replace(linux_root + "/home", "/home/dev")
    text = text.replace(linux_root + "/bin", "/home/dev/.local/bin")
    text = text.replace(tmp_root, "/tmp/herdr-accounts-fixtures")
    return text

doc = json.loads(scrub(raw))
if isinstance(doc, dict) and isinstance(doc.get("fetchedAt"), int):
    doc["fetchedAt"] = 1733800000000

live_pid_int = int(live_pid)
def fix_pids(node):
    if isinstance(node, dict):
        if node.get("pid") == live_pid_int:
            node["pid"] = 41820
        for v in node.values():
            fix_pids(v)
    elif isinstance(node, list):
        for item in node:
            fix_pids(item)

fix_pids(doc)
with open(out_path, "w", encoding="utf-8") as f:
    json.dump(doc, f, indent=2, ensure_ascii=False)
    f.write("\n")
PY
}

# Run herdr-accounts on a simulated machine and verify expected exit code.
CLI_BIN="$TMP/herdr-accounts"
run_cli() {
  local expect_code="$1" fixture_name="$2" home_dir="$3" path_env="$4" shell_env="$5" platform_env="$6" sec_bin="$7"
  shift 7
  local out rc=0
  out="$(env -i \
    HOME="$home_dir" \
    PATH="$path_env" \
    SHELL="$shell_env" \
    LANG="C" \
    HERDR_ACCOUNTS_TEST_PLATFORM="$platform_env" \
    HERDR_ACCOUNTS_TEST_SECURITY_BIN="$sec_bin" \
    HERDR_ACCOUNTS_TEST_USAGE_URL="$USAGE_URL" \
    "$CLI_BIN" "$@" <"${RUN_STDIN:-/dev/null}")" || rc=$?
  if [[ "$rc" -ne "$expect_code" ]]; then
    echo "FAIL: herdr-accounts $* exited $rc (expected $expect_code)" >&2
    echo "$out" >&2
    exit 1
  fi
  if [[ "$fixture_name" != "-" ]]; then
    write_fixture "$fixture_name" "$out" "$MAC_ROOT" "$LINUX_ROOT"
  fi
}

MAC_ROOT="$TMP/mac"
LINUX_ROOT="$TMP/linux"
mkdir -p "$MAC_ROOT/home/.claude/skills" "$MAC_ROOT/home/.claude/projects" \
  "$MAC_ROOT/home/.claude/mystery-dir" "$MAC_ROOT/bin" "$MAC_ROOT/mise" \
  "$LINUX_ROOT/home/.claude" "$LINUX_ROOT/bin"

install_fake_security "$MAC_ROOT"
MAC_SEC="$MAC_ROOT/bin/security"
WORK_HOME="$MAC_ROOT/home/.claude-profiles/work/home"
WORK_SVC="$(kc_service "$WORK_HOME")"
WORK_CRED="{\"claudeAiOauth\":{\"accessToken\":\"$TOK_WORK\",\"refreshToken\":\"$TOK_REFRESH\",\"expiresAt\":$FUTURE_EXP,\"subscriptionType\":\"team\"}}"
install_fake_claude "$MAC_ROOT/mise" "$MAC_SEC" "$WORK_HOME" "$WORK_SVC" "$WORK_CRED"
install_fake_claude "$LINUX_ROOT/bin" "" "" "" ""

MAC_PATH="$MAC_ROOT/mise:$MAC_ROOT/bin:/usr/bin:/bin"
LINUX_PATH="$LINUX_ROOT/bin:/usr/bin:/bin"
ZSH_BIN="$(command -v zsh || command -v bash)"
BASH_BIN="$(command -v bash)"

# Seed Default Account on macOS.
kc_put "$MAC_ROOT" "Claude Code-credentials" \
  "{\"claudeAiOauth\":{\"accessToken\":\"$TOK_DEFAULT\",\"refreshToken\":\"$TOK_REFRESH\",\"expiresAt\":$FUTURE_EXP,\"subscriptionType\":\"max\",\"rateLimitTier\":\"default_claude_max_20x\"}}"
cat > "$MAC_ROOT/home/.claude.json" <<'JSON'
{
  "oauthAccount": {
    "emailAddress": "primary@example.com",
    "organizationName": "Personal"
  },
  "mcpServers": {
    "github": { "command": "npx", "args": ["-y", "@modelcontextprotocol/server-github"] }
  },
  "theme": "dark"
}
JSON
cat > "$MAC_ROOT/home/.claude/settings.json" <<'JSON'
{
  "model": "claude-sonnet-4-6",
  "alwaysThinkingEnabled": true
}
JSON
printf '# Base instructions\n' > "$MAC_ROOT/home/.claude/CLAUDE.md"
printf 'keep private\n' > "$MAC_ROOT/home/.claude/mystery-dir/note.txt"

# 1. Single Default Account (explicit-only routing).
run_cli 0 status-single-default "$MAC_ROOT/home" "$MAC_PATH" "$BASH_BIN" macos "$MAC_SEC" status --json

# 2. Create Managed Profiles `acc2` and `work`, plus error fixtures.
run_cli 0 - "$MAC_ROOT/home" "$MAC_PATH" "$BASH_BIN" macos "$MAC_SEC" create acc2 --json
run_cli 0 create-work "$MAC_ROOT/home" "$MAC_PATH" "$BASH_BIN" macos "$MAC_SEC" create work --json
run_cli 2 error-invalid-name "$MAC_ROOT/home" "$MAC_PATH" "$BASH_BIN" macos "$MAC_SEC" create default --json

mkdir -p "$MAC_ROOT/home/.claude-profiles/rogue/home"
run_cli 2 error-ownership-mismatch "$MAC_ROOT/home" "$MAC_PATH" "$BASH_BIN" macos "$MAC_SEC" sync rogue --json
rm -rf "$MAC_ROOT/home/.claude-profiles/rogue"

# Sign in `acc2` via macOS Keychain + .claude.json.
ACC2_HOME="$MAC_ROOT/home/.claude-profiles/acc2/home"
kc_put "$MAC_ROOT" "$(kc_service "$ACC2_HOME")" \
  "{\"claudeAiOauth\":{\"accessToken\":\"$TOK_ACC2\",\"refreshToken\":\"$TOK_REFRESH\",\"expiresAt\":$FUTURE_EXP,\"subscriptionType\":\"pro\"}}"
cat > "$ACC2_HOME/.claude.json" <<'JSON'
{
  "oauthAccount": {
    "emailAddress": "backup@example.com",
    "organizationName": "Team"
  },
  "mcpServers": {
    "github": { "command": "npx", "args": ["-y", "@modelcontextprotocol/server-github"] }
  },
  "theme": "dark"
}
JSON

# Seed 1 live session on `default`.
mkdir -p "$MAC_ROOT/home/.claude/sessions"
cat > "$MAC_ROOT/home/.claude/sessions/$LIVE_PID.json" <<JSON
{"pid":$LIVE_PID,"sessionId":"0195b8c0-0000-7000-8000-000000000001","cwd":"$MAC_ROOT/home/work/app"}
JSON

# Configure Shell Hook in ~/.bashrc so routing is `shell-init` healthy.
cat > "$MAC_ROOT/home/.bashrc" <<'SH'
eval "$(herdr-accounts routing shell-init --harness claude)"
SH

# 3. Multi-Account healthy status + routing status + shell-init.
run_cli 0 status-multi-healthy "$MAC_ROOT/home" "$MAC_PATH" "$BASH_BIN" macos "$MAC_SEC" status --json
run_cli 0 routing-status-healthy "$MAC_ROOT/home" "$MAC_PATH" "$BASH_BIN" macos "$MAC_SEC" routing status --json
run_cli 0 routing-shell-init-zsh "$MAC_ROOT/home" "$MAC_PATH" "$ZSH_BIN" macos "$MAC_SEC" routing shell-init --shell zsh --json

# 4. Quota healthy + critical (>= 85% default, < 70% acc2, unsigned work).
run_cli 0 quota-healthy-critical "$MAC_ROOT/home" "$MAC_PATH" "$BASH_BIN" macos "$MAC_SEC" quota --all --json

# 5. Sync with unshared + overwritten conflict, then deferred on live session, then sync --all.
cat > "$MAC_ROOT/home/.claude/settings.json" <<'JSON'
{
  "outputStyle": "Explanatory",
  "alwaysThinkingEnabled": true
}
JSON
cat > "$ACC2_HOME/settings.json" <<'JSON'
{
  "outputStyle": "Concise",
  "alwaysThinkingEnabled": true
}
JSON
run_cli 0 sync-unshared-overwritten "$MAC_ROOT/home" "$MAC_PATH" "$BASH_BIN" macos "$MAC_SEC" sync acc2 --json

# Seed live session on `acc2` to record deferred live_session + remove refused (profile_in_use).
mkdir -p "$ACC2_HOME/sessions"
cat > "$ACC2_HOME/sessions/$LIVE_PID.json" <<JSON
{"pid":$LIVE_PID,"sessionId":"0195b8c0-0000-7000-8000-000000000002","cwd":"$MAC_ROOT/home/work/app"}
JSON
run_cli 0 sync-deferred-live "$MAC_ROOT/home" "$MAC_PATH" "$BASH_BIN" macos "$MAC_SEC" sync acc2 --json
run_cli 0 sync-all "$MAC_ROOT/home" "$MAC_PATH" "$BASH_BIN" macos "$MAC_SEC" sync --all --json
run_cli 2 remove-refused-in-use "$MAC_ROOT/home" "$MAC_PATH" "$BASH_BIN" macos "$MAC_SEC" remove acc2 --yes --json
rm -f "$ACC2_HOME/sessions/$LIVE_PID.json"

# 6. `use` switching (acc2 and default).
run_cli 0 use-acc2 "$MAC_ROOT/home" "$MAC_PATH" "$BASH_BIN" macos "$MAC_SEC" use acc2 --json
run_cli 0 use-default "$MAC_ROOT/home" "$MAC_PATH" "$BASH_BIN" macos "$MAC_SEC" use default --json

# 7. Sign-in flow on `work` (`run work -- auth login`) -> status-after-signin + quota-single-ok + remove-ok.
run_cli 0 - "$MAC_ROOT/home" "$MAC_PATH" "$BASH_BIN" macos "$MAC_SEC" run work -- auth login
run_cli 0 status-after-signin "$MAC_ROOT/home" "$MAC_PATH" "$BASH_BIN" macos "$MAC_SEC" status --json
run_cli 0 quota-single-ok "$MAC_ROOT/home" "$MAC_PATH" "$BASH_BIN" macos "$MAC_SEC" quota work --json
run_cli 0 remove-ok "$MAC_ROOT/home" "$MAC_PATH" "$BASH_BIN" macos "$MAC_SEC" remove work --yes --json

# 8. Routing shim scenarios: shim shadowed (mise wins) and shim healthy (shim dir first on PATH).
rm -f "$MAC_ROOT/home/.bashrc"
run_cli 0 routing-shim-install "$MAC_ROOT/home" "$MAC_PATH" "$BASH_BIN" macos "$MAC_SEC" routing shim install --json
run_cli 0 status-shim-shadowed "$MAC_ROOT/home" "$MAC_PATH" "$BASH_BIN" macos "$MAC_SEC" status --json
run_cli 5 routing-status-shadowed "$MAC_ROOT/home" "$MAC_PATH" "$BASH_BIN" macos "$MAC_SEC" routing status --json

SHIM_FIRST_PATH="$MAC_ROOT/home/.claude-profiles/bin:$MAC_PATH"
run_cli 0 status-shim-healthy "$MAC_ROOT/home" "$SHIM_FIRST_PATH" "$BASH_BIN" macos "$MAC_SEC" status --json
run_cli 0 routing-shim-uninstall "$MAC_ROOT/home" "$MAC_PATH" "$BASH_BIN" macos "$MAC_SEC" routing shim uninstall --json

# 9. Unresolved legacy pointer warning.
printf '/Users/dev/.claude-profiles/ghost/home\n' > "$MAC_ROOT/home/.claude-profiles/selected"
run_cli 0 status-pointer-unresolved "$MAC_ROOT/home" "$MAC_PATH" "$BASH_BIN" macos "$MAC_SEC" status --json
rm -f "$MAC_ROOT/home/.claude-profiles/selected"

# 10. Mixed quota states on a dedicated macOS profile set (ok/stale/401/429/503/unsupported/not_signed_in).
MIX_ROOT="$TMP/mix"
mkdir -p "$MIX_ROOT/home/.claude" "$MIX_ROOT/bin"
install_fake_security "$MIX_ROOT"
MIX_SEC="$MIX_ROOT/bin/security"
MIX_PATH="$MAC_ROOT/mise:$MIX_ROOT/bin:/usr/bin:/bin"

kc_put "$MIX_ROOT" "Claude Code-credentials" \
  "{\"claudeAiOauth\":{\"accessToken\":\"$TOK_DEFAULT\",\"refreshToken\":\"$TOK_REFRESH\",\"expiresAt\":$FUTURE_EXP,\"subscriptionType\":\"max\",\"rateLimitTier\":\"default_claude_max_20x\"}}"

for p in acc-401 acc-429 acc-503 acc-api acc-low acc-stale acc-unsigned; do
  run_cli 0 - "$MIX_ROOT/home" "$MIX_PATH" "$BASH_BIN" macos "$MIX_SEC" create "$p" --json
done

kc_put "$MIX_ROOT" "$(kc_service "$MIX_ROOT/home/.claude-profiles/acc-low/home")" \
  "{\"claudeAiOauth\":{\"accessToken\":\"$TOK_LOW\",\"refreshToken\":\"$TOK_REFRESH\",\"expiresAt\":$FUTURE_EXP,\"subscriptionType\":\"pro\"}}"
kc_put "$MIX_ROOT" "$(kc_service "$MIX_ROOT/home/.claude-profiles/acc-stale/home")" \
  "{\"claudeAiOauth\":{\"accessToken\":\"$TOK_STALE\",\"refreshToken\":\"$TOK_REFRESH\",\"expiresAt\":$PAST_EXP,\"subscriptionType\":\"pro\"}}"
kc_put "$MIX_ROOT" "$(kc_service "$MIX_ROOT/home/.claude-profiles/acc-401/home")" \
  "{\"claudeAiOauth\":{\"accessToken\":\"$TOK_401\",\"refreshToken\":\"$TOK_REFRESH\",\"expiresAt\":$FUTURE_EXP,\"subscriptionType\":\"pro\"}}"
kc_put "$MIX_ROOT" "$(kc_service "$MIX_ROOT/home/.claude-profiles/acc-429/home")" \
  "{\"claudeAiOauth\":{\"accessToken\":\"$TOK_429\",\"refreshToken\":\"$TOK_REFRESH\",\"expiresAt\":$FUTURE_EXP,\"subscriptionType\":\"pro\"}}"
kc_put "$MIX_ROOT" "$(kc_service "$MIX_ROOT/home/.claude-profiles/acc-503/home")" \
  "{\"claudeAiOauth\":{\"accessToken\":\"$TOK_503\",\"refreshToken\":\"$TOK_REFRESH\",\"expiresAt\":$FUTURE_EXP,\"subscriptionType\":\"pro\"}}"
cat > "$MIX_ROOT/home/.claude-profiles/acc-api/profile.json" <<'JSON'
{"version":1,"kind":"api-endpoint","accountId":"acc-api","runtime":"host","history":"shared"}
JSON

run_cli 0 status-mixed-states "$MIX_ROOT/home" "$MIX_PATH" "$BASH_BIN" macos "$MIX_SEC" status --json
run_cli 0 quota-mixed-states "$MIX_ROOT/home" "$MIX_PATH" "$BASH_BIN" macos "$MIX_SEC" quota --all --json
run_cli 3 quota-single-not-signed-in "$MIX_ROOT/home" "$MIX_PATH" "$BASH_BIN" macos "$MIX_SEC" quota acc-unsigned --json
run_cli 4 quota-single-429 "$MIX_ROOT/home" "$MIX_PATH" "$BASH_BIN" macos "$MIX_SEC" quota acc-429 --json

# 11. Simulated Linux remote machine (`credentialSource: "file"`).
cat > "$LINUX_ROOT/home/.claude/.credentials.json" <<JSON
{"claudeAiOauth":{"accessToken":"$TOK_LINUX","refreshToken":"$TOK_REFRESH","expiresAt":$FUTURE_EXP,"subscriptionType":"pro"}}
JSON
cat > "$LINUX_ROOT/home/.claude.json" <<'JSON'
{"oauthAccount":{"emailAddress":"remote@example.com","organizationName":"BuildBox"}}
JSON
run_cli 0 status-linux-remote "$LINUX_ROOT/home" "$LINUX_PATH" "$BASH_BIN" linux "" status --json

# 11b. Magpie Links: a simulated Magpie (Preset store + Claude launch settings)
# on a Linux Machine with one Managed Profile; one Link is the Active Pointer.
# The gateway address refuses connections (gateway not running), and Link
# "gamma" was used and then deleted in Magpie (an orphaned Link directory).
MAGPIE_ROOT="$TMP/magpie"
mkdir -p "$MAGPIE_ROOT/home/.claude" "$MAGPIE_ROOT/home/.config/magpie/claude-launch" "$MAGPIE_ROOT/bin"
cp "$LINUX_ROOT/bin/claude" "$MAGPIE_ROOT/bin/claude"
cat > "$MAGPIE_ROOT/home/.config/magpie/profiles.json" <<'JSON'
{
  "alpha": {"claude.model": "acme/model-a", "claude.opus": "acme/model-a", "claude.sonnet": "acme/model-b",
            "claude.haiku": "acme/model-c", "claude.fable": "", "claude.subagent": "acme/model-b", "claude.effort": "high",
            "claude.opus_effort": "max", "claude.sonnet_effort": "low"},
  "beta": {"claude.model": "other/model-x[1m]", "claude.opus": "", "claude.sonnet": "", "claude.haiku": "",
           "claude.fable": "", "claude.subagent": "", "claude.effort": ""},
  "native": {"claude.model": "sonnet"},
  "codex-only": {"codex.model": "acme/codex-a"}
}
JSON
cat > "$MAGPIE_ROOT/home/.config/magpie/claude-launch/settings.json" <<JSON
{"model": "acme/model-a", "env": {"ANTHROPIC_BASE_URL": "http://127.0.0.1:1", "ANTHROPIC_AUTH_TOKEN": "$TOK_GATEWAY",
 "CLAUDE_CODE_MODEL_CAPABILITIES": "acme/model-a=effort"}}
JSON
MAGPIE_PATH="$MAGPIE_ROOT/bin:/usr/bin:/bin"
run_cli 0 - "$MAGPIE_ROOT/home" "$MAGPIE_PATH" "$BASH_BIN" linux "" create work --json
run_cli 0 - "$MAGPIE_ROOT/home" "$MAGPIE_PATH" "$BASH_BIN" linux "" use magpie-alpha --json
# Link preferences: beta hidden, alpha's sonnet tier overridden.
run_cli 0 - "$MAGPIE_ROOT/home" "$MAGPIE_PATH" "$BASH_BIN" linux "" link hide magpie-beta --json
run_cli 0 link-override-sonnet "$MAGPIE_ROOT/home" "$MAGPIE_PATH" "$BASH_BIN" linux "" link override magpie-alpha --tier sonnet --model "other/model-x[1m]" --json
# No magpie command on PATH: the picker falls back to the capability table.
run_cli 0 link-models-capabilities "$MAGPIE_ROOT/home" "$MAGPIE_PATH" "$BASH_BIN" linux "" link models --json
python3 - "$MAGPIE_ROOT/home/.config/magpie/profiles.json" <<'PY'
import json, sys
p = sys.argv[1]
store = json.load(open(p))
store["gamma"] = dict(store["alpha"])
json.dump(store, open(p, "w"), indent=2)
PY
run_cli 0 - "$MAGPIE_ROOT/home" "$MAGPIE_PATH" "$BASH_BIN" linux "" sync magpie-gamma --json
python3 - "$MAGPIE_ROOT/home/.config/magpie/profiles.json" <<'PY'
import json, sys
p = sys.argv[1]
store = json.load(open(p))
del store["gamma"]
json.dump(store, open(p, "w"), indent=2)
PY
LINUX_ROOT_SAVED="$LINUX_ROOT"; LINUX_ROOT="$MAGPIE_ROOT"
run_cli 0 status-magpie-links "$MAGPIE_ROOT/home" "$MAGPIE_PATH" "$BASH_BIN" linux "" status --json

# 11c. Link quota: a stand-in `magpie` prints a Magpie quota document with a
# balance provider, a subscription provider, and one without balance data.
# Its `user` field is personal data and is checked as a sentinel below.
cat > "$MAGPIE_ROOT/bin/magpie" <<SH
#!/bin/sh
cat <<'JSON'
[
  {"provider": "acme", "name": "Acme Gateway", "kind": "balance", "user": "$QUOTA_USER",
   "windows": [], "balance": "\$12.50", "readAt": "2030-01-01T00:00:00Z", "last": true},
  {"provider": "other", "name": "Other Plan", "kind": "subscription", "user": "$QUOTA_USER",
   "windows": [{"name": "5 hours", "used": 92, "remaining": 8, "resetsAt": "2030-01-01T05:00:00Z"},
               {"name": "7 days", "used": 30, "remaining": 70}]}
]
JSON
SH
chmod +x "$MAGPIE_ROOT/bin/magpie"
run_cli 0 quota-magpie-links "$MAGPIE_ROOT/home" "$MAGPIE_PATH" "$BASH_BIN" linux "" quota --all --json
LINUX_ROOT="$LINUX_ROOT_SAVED"

# 11d. API Endpoint Accounts on a Linux Machine: one without its key, one
# whose key comes from an environment variable, and one with a stored key
# (the file store on Linux). The stored key is a sentinel checked below.
TOK_ENDPOINT="ep-SENTINEL-FIXTURE-ENDPOINT-KEY-8001"
ALL_SENTINELS+=("$TOK_ENDPOINT")
ENDPOINT_ROOT="$TMP/endpoint"
mkdir -p "$ENDPOINT_ROOT/home/.claude" "$ENDPOINT_ROOT/bin"
cp "$LINUX_ROOT/bin/claude" "$ENDPOINT_ROOT/bin/claude"
ENDPOINT_PATH="$ENDPOINT_ROOT/bin:/usr/bin:/bin"
LINUX_ROOT_SAVED="$LINUX_ROOT"; LINUX_ROOT="$ENDPOINT_ROOT"
run_cli 0 endpoint-create-pending "$ENDPOINT_ROOT/home" "$ENDPOINT_PATH" "$BASH_BIN" linux "" \
  endpoint create pending --base-url https://gateway.example.net --json
run_cli 0 - "$ENDPOINT_ROOT/home" "$ENDPOINT_PATH" "$BASH_BIN" linux "" \
  endpoint create relay --name "Relay Pro" --base-url https://relay.example.com/anthropic \
  --model relay/main-x --opus relay/opus-x --haiku relay/haiku-x --effort high --key-env RELAY_KEY --json
printf '%s\n' "$TOK_ENDPOINT" > "$TMP/endpoint-key"
RUN_STDIN="$TMP/endpoint-key" run_cli 0 - "$ENDPOINT_ROOT/home" "$ENDPOINT_PATH" "$BASH_BIN" linux "" \
  endpoint create stored --base-url https://gateway.example.net/v1 --auth x-api-key --key-stdin --json
run_cli 0 status-endpoints "$ENDPOINT_ROOT/home" "$ENDPOINT_PATH" "$BASH_BIN" linux "" status --json
LINUX_ROOT="$LINUX_ROOT_SAVED"

# 11e. Shell Hook lifecycle fixtures (absent / install / installed / uninstall / manual / legacy upgrade)
# Run herdr-accounts from $HOME/.local/bin/herdr-accounts so the block emits "$HOME/.local/bin/herdr-accounts".
HOOK_ROOT="$TMP/hook"
mkdir -p "$HOOK_ROOT/home/.claude" "$HOOK_ROOT/home/.gemini/antigravity-cli" "$HOOK_ROOT/home/.local/bin" "$HOOK_ROOT/bin"
cp "$TMP/herdr-accounts" "$HOOK_ROOT/home/.local/bin/herdr-accounts"
chmod +x "$HOOK_ROOT/home/.local/bin/herdr-accounts"
cp "$LINUX_ROOT/bin/claude" "$HOOK_ROOT/bin/claude"
install_fake_agy "$HOOK_ROOT/bin"
HOOK_PATH="$HOOK_ROOT/bin:$HOOK_ROOT/home/.local/bin:/usr/bin:/bin"
MAC_ROOT_SAVED="$MAC_ROOT"; MAC_ROOT="$HOOK_ROOT"
CLI_BIN="$HOOK_ROOT/home/.local/bin/herdr-accounts"

run_cli 0 hook-status-absent "$HOOK_ROOT/home" "$HOOK_PATH" "/bin/zsh" macos "" routing hook status --harness claude --shell zsh --json
printf '# existing zshrc\n' > "$HOOK_ROOT/home/.zshrc"
run_cli 0 hook-install "$HOOK_ROOT/home" "$HOOK_PATH" "/bin/zsh" macos "" routing hook install --harness claude --shell zsh --json
run_cli 0 hook-status-installed "$HOOK_ROOT/home" "$HOOK_PATH" "/bin/zsh" macos "" routing hook status --harness claude --shell zsh --json
run_cli 0 hook-uninstall "$HOOK_ROOT/home" "$HOOK_PATH" "/bin/zsh" macos "" routing hook uninstall --harness claude --shell zsh --json

# Manual hook in ~/.zprofile (outside managed markers).
printf 'eval "$(herdr-accounts routing shell-init --harness claude)"\n' > "$HOOK_ROOT/home/.zprofile"
run_cli 0 hook-status-manual "$HOOK_ROOT/home" "$HOOK_PATH" "/bin/zsh" macos "" routing hook status --harness claude --shell zsh --json
rm -f "$HOOK_ROOT/home/.zprofile"

# Legacy Claude-only managed block in ~/.zshrc -> Antigravity reports shell_hook_upgrade_needed + needsUpgrade: true.
cat > "$HOOK_ROOT/home/.zshrc" <<'SH'
# existing zshrc

# >>> herdr-accounts shell hook >>>
[ -x "$HOME/.local/bin/herdr-accounts" ] && eval "$("$HOME/.local/bin/herdr-accounts" routing shell-init --harness claude --shell zsh)"
# <<< herdr-accounts shell hook <<<
SH
run_cli 0 status-antigravity-legacy-hook "$HOOK_ROOT/home" "$HOOK_PATH" "/bin/zsh" macos "" status --json
run_cli 0 hook-status-needs-upgrade "$HOOK_ROOT/home" "$HOOK_PATH" "/bin/zsh" macos "" routing hook status --harness antigravity --shell zsh --json
run_cli 0 hook-upgrade-install "$HOOK_ROOT/home" "$HOOK_PATH" "/bin/zsh" macos "" routing hook install --harness antigravity --shell zsh --json

CLI_BIN="$TMP/herdr-accounts"
MAC_ROOT="$MAC_ROOT_SAVED"

# 11f. Multi-harness (claude + antigravity) on macOS: dual-pool quota, group-aware suggestion,
# profile CRUD, and unified Shell Hook.
MULTI_ROOT="$TMP/multi"
mkdir -p "$MULTI_ROOT/home/.claude/skills" "$MULTI_ROOT/home/.gemini/antigravity-cli/skills" \
  "$MULTI_ROOT/home/.gemini/antigravity-cli/conversations" "$MULTI_ROOT/bin" "$MULTI_ROOT/mise"
install_fake_security "$MULTI_ROOT"
MULTI_SEC="$MULTI_ROOT/bin/security"
install_fake_claude "$MULTI_ROOT/mise" "$MULTI_SEC" "" "" ""
install_fake_agy "$MULTI_ROOT/bin"
MULTI_PATH="$MULTI_ROOT/mise:$MULTI_ROOT/bin:/usr/bin:/bin"

kc_put "$MULTI_ROOT" "Claude Code-credentials" \
  "{\"claudeAiOauth\":{\"accessToken\":\"$TOK_DEFAULT\",\"refreshToken\":\"$TOK_REFRESH\",\"expiresAt\":$FUTURE_EXP,\"subscriptionType\":\"max\",\"rateLimitTier\":\"default_claude_max_20x\"}}"
cat > "$MULTI_ROOT/home/.claude.json" <<'JSON'
{"oauthAccount":{"emailAddress":"primary@example.com","organizationName":"Personal"}}
JSON
cat > "$MULTI_ROOT/home/.gemini/antigravity-cli/settings.json" <<'JSON'
{"theme":"dark","gcp":{"project":"default-proj"}}
JSON
printf '%s\n' "$TOK_AGY" > "$MULTI_ROOT/home/.gemini/antigravity-cli/antigravity-oauth-token"
cat > "$MULTI_ROOT/home/.gemini/antigravity-cli/cli.log" <<'LOG'
Using file-based token storage because AGY_CLI_FORCE_FILE_TOKEN_STORAGE is set
applyAuthResult: email=agy-primary@example.com, authMethod=consumer, quotaProject=
LOG
cat > "$MULTI_ROOT/home/.bashrc" <<'SH'
eval "$(herdr-accounts routing shell-init)"
SH

MAC_ROOT_SAVED="$MAC_ROOT"; MAC_ROOT="$MULTI_ROOT"
run_cli 0 - "$MULTI_ROOT/home" "$MULTI_PATH" "$BASH_BIN" macos "$MULTI_SEC" create --harness antigravity acc2 --json
run_cli 0 create-antigravity-work "$MULTI_ROOT/home" "$MULTI_PATH" "$BASH_BIN" macos "$MULTI_SEC" create --harness antigravity work --json

# Sign in antigravity `acc2` with isolated token file + log confirming file-based storage.
printf '%s\n' "$TOK_AGY" > "$MULTI_ROOT/home/.gemini/agy-profiles/acc2/antigravity-oauth-token"
cat > "$MULTI_ROOT/home/.gemini/agy-profiles/acc2/cli.log" <<'LOG'
Using file-based token storage because AGY_CLI_FORCE_FILE_TOKEN_STORAGE is set
applyAuthResult: email=agy-backup@example.com, authMethod=consumer, quotaProject=
LOG

run_cli 0 status-multi-harness "$MULTI_ROOT/home" "$MULTI_PATH" "$BASH_BIN" macos "$MULTI_SEC" status --json
run_cli 0 quota-multi-harness "$MULTI_ROOT/home" "$MULTI_PATH" "$BASH_BIN" macos "$MULTI_SEC" quota --all --json
run_cli 0 sync-antigravity-acc2 "$MULTI_ROOT/home" "$MULTI_PATH" "$BASH_BIN" macos "$MULTI_SEC" sync --harness antigravity acc2 --json
run_cli 0 use-antigravity-acc2 "$MULTI_ROOT/home" "$MULTI_PATH" "$BASH_BIN" macos "$MULTI_SEC" use --harness antigravity acc2 --json
run_cli 0 - "$MULTI_ROOT/home" "$MULTI_PATH" "$BASH_BIN" macos "$MULTI_SEC" use --harness antigravity default --json
run_cli 0 remove-antigravity-work "$MULTI_ROOT/home" "$MULTI_PATH" "$BASH_BIN" macos "$MULTI_SEC" remove --harness antigravity work --yes --json

# Duplicate email warning (non-blocking): create `dup` signed in with same email as `default`.
run_cli 0 - "$MULTI_ROOT/home" "$MULTI_PATH" "$BASH_BIN" macos "$MULTI_SEC" create --harness antigravity dup --json
printf '%s\n' "$TOK_AGY" > "$MULTI_ROOT/home/.gemini/agy-profiles/dup/antigravity-oauth-token"
cat > "$MULTI_ROOT/home/.gemini/agy-profiles/dup/cli.log" <<'LOG'
Using file-based token storage because AGY_CLI_FORCE_FILE_TOKEN_STORAGE is set
applyAuthResult: email=agy-primary@example.com, authMethod=consumer, quotaProject=
LOG
run_cli 0 status-antigravity-duplicate-email "$MULTI_ROOT/home" "$MULTI_PATH" "$BASH_BIN" macos "$MULTI_SEC" status --harness antigravity --json

# Antigravity PATH shim install / shadowed / uninstall.
rm -f "$MULTI_ROOT/home/.bashrc"
run_cli 0 routing-shim-install-antigravity "$MULTI_ROOT/home" "$MULTI_PATH" "$BASH_BIN" macos "$MULTI_SEC" routing shim install --harness antigravity --json
run_cli 0 status-antigravity-shim-shadowed "$MULTI_ROOT/home" "$MULTI_PATH" "$BASH_BIN" macos "$MULTI_SEC" status --harness antigravity --json
run_cli 5 routing-status-antigravity-shadowed "$MULTI_ROOT/home" "$MULTI_PATH" "$BASH_BIN" macos "$MULTI_SEC" routing status --harness antigravity --json
run_cli 0 routing-shim-uninstall-antigravity "$MULTI_ROOT/home" "$MULTI_PATH" "$BASH_BIN" macos "$MULTI_SEC" routing shim uninstall --harness antigravity --json
MAC_ROOT="$MAC_ROOT_SAVED"

# 11g. Antigravity-only Linux Machine (no claude binary or dirs -> only `antigravity` in harnesses).
AGY_ONLY_ROOT="$TMP/agy-only"
mkdir -p "$AGY_ONLY_ROOT/home/.gemini/antigravity-cli" "$AGY_ONLY_ROOT/bin"
install_fake_agy "$AGY_ONLY_ROOT/bin"
printf '%s\n' "$TOK_AGY" > "$AGY_ONLY_ROOT/home/.gemini/antigravity-cli/antigravity-oauth-token"
cat > "$AGY_ONLY_ROOT/home/.gemini/antigravity-cli/cli.log" <<'LOG'
Using file-based token storage because AGY_CLI_FORCE_FILE_TOKEN_STORAGE is set
applyAuthResult: email=agy-primary@example.com, authMethod=consumer, quotaProject=
LOG
AGY_ONLY_PATH="$AGY_ONLY_ROOT/bin:/usr/bin:/bin"
LINUX_ROOT_SAVED="$LINUX_ROOT"; LINUX_ROOT="$AGY_ONLY_ROOT"
run_cli 0 - "$AGY_ONLY_ROOT/home" "$AGY_ONLY_PATH" "$BASH_BIN" linux "" create --harness antigravity acc2 --json
run_cli 0 - "$AGY_ONLY_ROOT/home" "$AGY_ONLY_PATH" "$BASH_BIN" linux "" create --harness antigravity work --json
printf '%s\n' "$TOK_AGY" > "$AGY_ONLY_ROOT/home/.gemini/agy-profiles/acc2/antigravity-oauth-token"
cat > "$AGY_ONLY_ROOT/home/.gemini/agy-profiles/acc2/cli.log" <<'LOG'
Using file-based token storage because AGY_CLI_FORCE_FILE_TOKEN_STORAGE is set
applyAuthResult: email=agy-backup@example.com, authMethod=consumer, quotaProject=
LOG
run_cli 0 quota-antigravity-dual-pool "$AGY_ONLY_ROOT/home" "$AGY_ONLY_PATH" "$BASH_BIN" linux "" quota --all --json
run_cli 0 status-antigravity-only "$AGY_ONLY_ROOT/home" "$AGY_ONLY_PATH" "$BASH_BIN" linux "" status --json
LINUX_ROOT="$LINUX_ROOT_SAVED"

# 11h. Fail-Closed incompatible `agy` binary (default stays launchable, Managed Profiles fail closed).
AGY_INCOMPAT_ROOT="$TMP/agy-incompat"
mkdir -p "$AGY_INCOMPAT_ROOT/home/.gemini/antigravity-cli" "$AGY_INCOMPAT_ROOT/bin"
install_incompatible_agy "$AGY_INCOMPAT_ROOT/bin"
printf '%s\n' "$TOK_AGY" > "$AGY_INCOMPAT_ROOT/home/.gemini/antigravity-cli/antigravity-oauth-token"
cat > "$AGY_INCOMPAT_ROOT/home/.gemini/antigravity-cli/cli.log" <<'LOG'
applyAuthResult: email=agy-primary@example.com, authMethod=consumer, quotaProject=
LOG
AGY_INCOMPAT_PATH="$AGY_INCOMPAT_ROOT/bin:/usr/bin:/bin"
LINUX_ROOT_SAVED="$LINUX_ROOT"; LINUX_ROOT="$AGY_INCOMPAT_ROOT"
run_cli 0 - "$AGY_INCOMPAT_ROOT/home" "$AGY_INCOMPAT_PATH" "$BASH_BIN" linux "" create --harness antigravity acc2 --json
printf '%s\n' "$TOK_AGY" > "$AGY_INCOMPAT_ROOT/home/.gemini/agy-profiles/acc2/antigravity-oauth-token"
run_cli 0 status-antigravity-incompatible "$AGY_INCOMPAT_ROOT/home" "$AGY_INCOMPAT_PATH" "$BASH_BIN" linux "" status --json
LINUX_ROOT="$LINUX_ROOT_SAVED"

# 12. Security & hygiene assertions across all recorded fixtures.
if [[ -s "$FORBIDDEN_LOG" ]]; then
  echo "FAIL: mock usage server received forbidden requests (stale or refresh token):" >&2
  cat "$FORBIDDEN_LOG" >&2
  exit 1
fi

python3 - "$OUT" "$TMP" "${HOME:-}" "${ALL_SENTINELS[@]}" <<'PY'
import json, pathlib, sys

out_dir = pathlib.Path(sys.argv[1])
tmp_root = sys.argv[2]
real_home = sys.argv[3]
sentinels = sys.argv[4:]

files = sorted(out_dir.glob("*.json"))
assert files, "no fixtures recorded"

bad = 0
for p in files:
    raw = p.read_text(encoding="utf-8")
    try:
        json.loads(raw)
    except Exception as exc:
        print(f"FAIL: invalid JSON in {p.name}: {exc}", file=sys.stderr)
        bad += 1
        continue
    for tok in sentinels:
        if tok in raw:
            print(f"FAIL: sentinel OAuth token leaked into {p.name}!", file=sys.stderr)
            bad += 1
    if tmp_root in raw:
        print(f"FAIL: temp path leaked into {p.name}!", file=sys.stderr)
        bad += 1
    if real_home and real_home not in ("/", "/Users/dev", "/home/dev") and f"{real_home}/" in raw:
        print(f"FAIL: real HOME path '{real_home}/' leaked into {p.name}!", file=sys.stderr)
        bad += 1

if bad:
    sys.exit(1)
print(f"[OK] Recorded {len(files)} verified, zero-leakage fixtures in {out_dir}")
PY
