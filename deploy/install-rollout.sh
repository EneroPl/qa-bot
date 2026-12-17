#!/bin/sh
# One-time manual bootstrap from a reviewed directory on the VPS.
set -eu
test "$(id -u)" = 0
test -L /opt/qa-bot/current
test -x /opt/qa-bot/node/bin/node
test -f /etc/qa-bot/production.env
test "$(wc -l < "$1")" = 1
grep -Eq '^ssh-ed25519 [a-zA-Z0-9+/=]+$' "$1"
ssh-keygen -lf "$1" >/dev/null
home=/var/lib/qabotdeploy
if ! id qabotdeploy >/dev/null 2>&1; then
    useradd --system --user-group --home-dir "$home" --shell /bin/sh qabotdeploy
fi
test "$(getent passwd qabotdeploy | cut -d: -f6)" = "$home"
install -d -o root -g root -m755 "$home" "$home/.ssh"
install -o root -g root -m755 rollout.py /usr/local/sbin/qa-bot-rollout
install -o root -g root -m755 trigger.sh /usr/local/sbin/qa-bot-trigger
tmp=$(mktemp)
trap 'rm -f "$tmp"' EXIT
printf '%s\n' 'qabotdeploy ALL=(root) NOPASSWD: /usr/local/sbin/qa-bot-rollout ""' > "$tmp"
visudo -cf "$tmp"
install -o root -g root -m440 "$tmp" /etc/sudoers.d/qa-bot-rollout
printf 'restrict,command="/usr/local/sbin/qa-bot-trigger" %s\n' "$(cat "$1")" > "$tmp"
install -o root -g root -m644 "$tmp" "$home/.ssh/authorized_keys"
echo "QA Bot deployment trigger installed"
