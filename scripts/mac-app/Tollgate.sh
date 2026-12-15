#!/bin/bash
# Tollgate.app's launcher: double-click to open the Tollgate window.
# First time: installs Node.js into ~/.tollgate/node if no Node 20+ is found (checksum-verified,
# from nodejs.org), copies tollgate.mjs to ~/tollgate.mjs, and sets Tollgate to start at login.
# Later: updates ~/tollgate.mjs when this app is newer, and opens the window.
set -u
DATA="$HOME/.tollgate"
mkdir -p "$DATA"
exec >>"$DATA/app.log" 2>&1
echo "--- $(date) Tollgate.app"
HERE="$(cd "$(dirname "$0")/../Resources" && pwd)"

say() { /usr/bin/osascript -e "display notification \"$1\" with title \"Tollgate\"" >/dev/null 2>&1 || true; }
fail() {
  /usr/bin/osascript -e "display dialog \"$1\" with title \"Tollgate\" buttons {\"OK\"} default button 1 with icon stop" >/dev/null 2>&1
  exit 1
}

new_enough() { [ -x "$1" ] && "$1" -e 'process.exit(+process.versions.node.split(".")[0] >= 20 ? 0 : 1)' 2>/dev/null; }

find_node() {
  local c
  for c in "$DATA/node/bin/node" /opt/homebrew/bin/node /usr/local/bin/node "$(/bin/zsh -lc 'command -v node' 2>/dev/null)"; do
    if [ -n "$c" ] && new_enough "$c"; then echo "$c"; return 0; fi
  done
  return 1
}

install_node() {
  local arch base tmp file
  arch="$(uname -m)"; [ "$arch" = x86_64 ] && arch=x64
  base="https://nodejs.org/dist/latest-v24.x"
  tmp="$(mktemp -d)"
  say "First-time setup: downloading Node.js (about 50 MB). The window opens when it's done."
  curl -fsSL "$base/SHASUMS256.txt" -o "$tmp/SHASUMS256.txt" || fail "Couldn't download Node.js. Check your internet connection and open Tollgate again."
  file="$(grep -oE "node-v[0-9.]+-darwin-$arch\.tar\.gz" "$tmp/SHASUMS256.txt" | head -1)"
  [ -n "$file" ] || fail "Couldn't find a Node.js download for this Mac ($arch)."
  curl -fsSL "$base/$file" -o "$tmp/$file" || fail "Couldn't download Node.js. Check your internet connection and open Tollgate again."
  (cd "$tmp" && grep " $file\$" SHASUMS256.txt | /usr/bin/shasum -a 256 -c - >/dev/null) || fail "The Node.js download was damaged (checksum mismatch). Open Tollgate again to retry."
  rm -rf "$DATA/node.new" && mkdir -p "$DATA/node.new"
  tar -xzf "$tmp/$file" -C "$DATA/node.new" --strip-components 1 || fail "Couldn't unpack Node.js."
  rm -rf "$DATA/node" && mv "$DATA/node.new" "$DATA/node"
  rm -rf "$tmp"
}

NODE="$(find_node)" || { install_node; NODE="$DATA/node/bin/node"; }
new_enough "$NODE" || fail "Node.js was installed but doesn't run. See ~/.tollgate/app.log."
echo "node: $NODE ($("$NODE" -v))"

# ~/tollgate.mjs is the copy everything runs (login item, checks, Terminal commands); keep it current
if ! cmp -s "$HERE/tollgate.mjs" "$HOME/tollgate.mjs"; then
  cp "$HERE/tollgate.mjs" "$HOME/tollgate.mjs.new" && mv "$HOME/tollgate.mjs.new" "$HOME/tollgate.mjs" || fail "Couldn't copy tollgate.mjs to your home folder."
  echo "updated ~/tollgate.mjs"
fi

"$NODE" "$HOME/tollgate.mjs" app || fail "Tollgate didn't start. See ~/.tollgate/popup.log and ~/.tollgate/app.log."
