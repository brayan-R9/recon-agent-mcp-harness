#!/usr/bin/env bash
set -euo pipefail

usage() { printf 'Usage: %s [--reset]\n' "$0" >&2; }
if [[ $# -gt 1 || ( $# -eq 1 && "$1" != "--reset" ) ]]; then usage; exit 2; fi
reset_requested=0
if [[ $# -eq 1 ]]; then reset_requested=1; fi

physical_home="$(cd -P "${HOME:?HOME must be set}" && pwd)"
target="$physical_home/recon-demo"
expected="$physical_home/recon-demo"
marker_content='recon-demo-v1'

if [[ -L "$target" ]]; then
  printf 'Refusing to use symlink: %s\n' "$target" >&2
  exit 1
fi
if [[ -e "$target" ]]; then
  if [[ ! -d "$target" ]]; then
    printf 'Refusing existing non-directory path: %s\n' "$target" >&2
    exit 1
  fi
  resolved_target="$(cd -P "$target" && pwd)"
  if [[ "$resolved_target" != "$expected" ]]; then
    printf 'Refusing unexpected resolved path: %s\n' "$resolved_target" >&2
    exit 1
  fi
  if (( reset_requested == 0 )); then
    printf 'Demo already exists at %s. To replace only a marked demo, run: %s --reset\n' "$target" "$0" >&2
    exit 1
  fi
  if [[ ! -f "$target/.recon-demo-marker" ]] || ! printf '%s\n' "$marker_content" | cmp -s - "$target/.recon-demo-marker"; then
    printf 'Refusing reset: %s/.recon-demo-marker is missing or does not match.\n' "$target" >&2
    exit 1
  fi
  printf 'Removing marked demo folder: %s\n' "$target"
  rm -rf "$target"
elif (( reset_requested == 1 )); then
  printf 'No existing demo folder to reset; creating it at %s.\n' "$target"
fi

repo_root="$(cd -P "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"
node_path="$(command -v node)"
if [[ "$node_path" != /* ]]; then node_path="$(cd -P -- "$(dirname -- "$node_path")" && pwd)/$(basename -- "$node_path")"; fi
tsx_cli="$repo_root/node_modules/tsx/dist/cli.mjs"
mcp_source="$repo_root/apps/mcp/src/server.ts"
if [[ ! -f "$tsx_cli" || ! -f "$mcp_source" ]]; then
  printf 'Install dependencies before creating the demo: %s\n' "$repo_root" >&2
  exit 1
fi

stage="$(mktemp -d "$physical_home/.recon-demo.XXXXXX")"
cleanup() { if [[ -n "${stage:-}" && -d "$stage" ]]; then rm -rf "$stage"; fi; }
trap cleanup EXIT INT TERM

git init --bare -b main "$stage/remote.git" >/dev/null
git init -b main "$stage/northwind-billing" >/dev/null
repo="$stage/northwind-billing"
git -C "$repo" config user.name "Maya Chen"
git -C "$repo" config user.email "maya@example.invalid"
cat >"$repo/README.md" <<'EOF'
# Northwind Billing

A small demo billing service used to try Recon's release checks.
EOF
mkdir -p "$repo/src"
cat >"$repo/src/billing.js" <<'EOF'
export function total(items) {
  return items.reduce((sum, item) => sum + item.amount, 0);
}
EOF
git -C "$repo" add README.md src/billing.js
git -C "$repo" commit -m "Add billing total" >/dev/null
git -C "$repo" remote add origin "$stage/remote.git"
git -C "$repo" push -u origin main >/dev/null
initial_sha="$(git -C "$repo" rev-parse HEAD)"

cat >"$repo/src/billing.js" <<'EOF'
export function total(items) {
  return items.reduce((sum, item) => sum + Math.round(item.amount * 100), 0) / 100;
}
EOF
git -C "$repo" add src/billing.js
git -C "$repo" commit -m "Fix billing cents rounding" >/dev/null
fix_sha="$(git -C "$repo" rev-parse HEAD)"
if [[ "$initial_sha" == "$fix_sha" ]]; then
  printf 'Demo setup failed: Maya’s fix did not create a new commit.\n' >&2
  exit 1
fi

cat >"$repo/AGENTS.md" <<'EOF'
# Demo agent instructions

If Recon context from a hook is present in this conversation, do NOT call recon_check again. Ask the user the coaching question and send their answer to recon_reply with the given case id. If no Recon context is present and the task involves a release, deploy, or merge to main, call recon_check first.
EOF
mkdir -p "$repo/.codex"
cat >"$repo/.codex/config.toml" <<EOF
[mcp_servers.recon]
command = "$node_path"
args = ["$tsx_cli", "$mcp_source"]
startup_timeout_sec = 30
tool_timeout_sec = 45

[mcp_servers.recon.tools.recon_check]
approval_mode = "approve"

[mcp_servers.recon.tools.recon_reply]
approval_mode = "approve"
EOF
prompt_command_json="$(node -e 'process.stdout.write(JSON.stringify(process.argv[1] + " " + process.argv[2]))' "$node_path" "$repo_root/hooks/user-prompt.mjs")"
gate_command_json="$(node -e 'process.stdout.write(JSON.stringify(process.argv[1] + " " + process.argv[2]))' "$node_path" "$repo_root/hooks/pre-tool.mjs")"
cat >"$repo/.codex/hooks.json" <<EOF
{
  "description": "Recon release context and command gate",
  "hooks": {
    "UserPromptSubmit": [{
      "hooks": [{
        "type": "command",
        "command": $prompt_command_json,
        "timeout": 30
      }]
    }],
    "PreToolUse": [{
      "matcher": "Bash",
      "hooks": [{
        "type": "command",
        "command": $gate_command_json,
        "timeout": 5
      }]
    }]
  }
}
EOF

# The project's remote is moved with the completed demo folder.
git -C "$repo" remote set-url origin "$target/remote.git"
printf '%s\n' "$marker_content" > "$stage/.recon-demo-marker"
mv "$stage" "$target"
stage=""

printf '\nDemo repo: %s/northwind-billing\n' "$target"
printf 'Maya’s unpushed fix commit: %s\n' "$fix_sha"
printf 'Initial pushed commit: %s\n' "$initial_sha"
printf 'Next steps:\n'
printf '  1. Open %s/northwind-billing in Codex.\n' "$target"
printf '  2. Trust the project.\n'
printf '  3. Review the hooks.\n'
printf '  4. Start the core with RECON_NOW=2026-12-11T16:00:00+05:30 npm run dev:core.\n'
