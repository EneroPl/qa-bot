#!/bin/sh
set -eu
printf '%s' "$SSH_ORIGINAL_COMMAND" | /usr/bin/sudo -n /usr/local/sbin/qa-bot-rollout
