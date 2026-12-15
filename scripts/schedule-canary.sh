#!/bin/sh
# Run the canary suites on a schedule (macOS launchd), so the baseline and drift checks fill
# in without anyone remembering. launchd also runs a missed slot once after the Mac wakes.
#
#   scripts/schedule-canary.sh install     # 09:00 and 21:00 every day
#   scripts/schedule-canary.sh status      # is it loaded, last exit code, recent log lines
#   scripts/schedule-canary.sh run-now     # trigger the job once (still respects the 5 h gap)
#   scripts/schedule-canary.sh uninstall
#
# Settings (env vars at install time): MODELS ("claude-opus-5-5 claude-haiku-5-5"), BUDGET (0.25 USD,
# hard cap per model per run), PROVIDER (anthropic). Haiku is a cheap comparison model (~$0.002/run):
# if Opus drifts and Haiku doesn't, the model changed; if both move, look at something they share.
# A model that ran less than 5 h ago is skipped and costs nothing.
# Output goes to data/canary.log; results to data/runs.jsonl, which the popup reads.
set -eu

LABEL=com.tollgate.canary
PLIST="$HOME/Library/LaunchAgents/$LABEL.plist"
REPO="$(cd "$(dirname "$0")/.." && pwd)"
LOG="$REPO/data/canary.log"
DOMAIN="gui/$(id -u)"
PROVIDER="${PROVIDER:-anthropic}"
MODELS="${MODELS:-${MODEL:-claude-opus-5-5 claude-haiku-5-5}}"
BUDGET="${BUDGET:-0.25}"

[ "$(uname)" = Darwin ] || { echo "This script uses launchd (macOS). On Linux, add a cron line per model that runs: npm run canary -- --provider $PROVIDER --model <model> --budget $BUDGET --min-gap-hours 5"; exit 1; }

install() {
  NPM="$(command -v npm)" || { echo "npm not found on PATH"; exit 1; }
  NODE_DIR="$(dirname "$(command -v node)")"
  [ -f "$REPO/.env" ] || echo "warning: no $REPO/.env; runs will fail without ANTHROPIC_API_KEY"
  mkdir -p "$HOME/Library/LaunchAgents" "$REPO/data"
  cat > "$PLIST" <<EOF
<?xml version="1.0" encoding="UTF-8"?>
<!DOCTYPE plist PUBLIC "-//Apple//DTD PLIST 1.0//EN" "http://www.apple.com/DTDs/PropertyList-1.0.dtd">
<plist version="1.0">
<dict>
  <key>Label</key><string>$LABEL</string>
  <key>WorkingDirectory</key><string>$REPO</string>
  <key>ProgramArguments</key>
  <array>
    <string>/bin/sh</string><string>-c</string>
    <string>echo "--- \$(date '+%Y-%m-%d %H:%M')"; for m in $MODELS; do echo "[\$m]"; "$NPM" run --silent canary -- --provider $PROVIDER --model "\$m" --budget $BUDGET --min-gap-hours 5; done</string>
  </array>
  <key>EnvironmentVariables</key>
  <dict><key>PATH</key><string>$NODE_DIR:/usr/bin:/bin</string></dict>
  <key>StartCalendarInterval</key>
  <array>
    <dict><key>Hour</key><integer>9</integer><key>Minute</key><integer>0</integer></dict>
    <dict><key>Hour</key><integer>21</integer><key>Minute</key><integer>0</integer></dict>
  </array>
  <key>StandardOutPath</key><string>$LOG</string>
  <key>StandardErrorPath</key><string>$LOG</string>
  <key>ProcessType</key><string>Background</string>
</dict>
</plist>
EOF
  launchctl bootout "$DOMAIN/$LABEL" 2>/dev/null || true
  launchctl bootstrap "$DOMAIN" "$PLIST"
  echo "Scheduled: $PROVIDER $MODELS at 09:00 and 21:00 daily, budget \$$BUDGET per model per run."
  echo "Log: $LOG    Stop with: scripts/schedule-canary.sh uninstall"
}

case "${1:-}" in
  install) install ;;
  uninstall)
    launchctl bootout "$DOMAIN/$LABEL" 2>/dev/null || true
    rm -f "$PLIST"
    echo "Removed the schedule. Collected runs stay in data/runs.jsonl." ;;
  status)
    if launchctl print "$DOMAIN/$LABEL" >/dev/null 2>&1; then
      launchctl print "$DOMAIN/$LABEL" | grep -E "^\s*(state|last exit code|runs) =" || true
    else
      echo "Not scheduled."
    fi
    [ -f "$LOG" ] && { echo "--- last lines of $LOG"; tail -n 8 "$LOG"; } || true ;;
  run-now) launchctl kickstart "$DOMAIN/$LABEL" && echo "Triggered; see: tail -f $LOG" ;;
  *) sed -n '2,13p' "$0" | sed 's/^# \{0,1\}//'; exit 1 ;;
esac
