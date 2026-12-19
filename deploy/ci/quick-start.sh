#!/usr/bin/env bash
# Runs the Docker commands of README.md as they are written there, in an empty folder. They clone the
# commit that CI is checking instead of the one on GitHub. The invite code they print goes to
# /tmp/first-invite.
set -euo pipefail

commands=$(deploy/ci/documented-commands.sh README.md quick-start)
git config --global "url.file://$PWD.insteadOf" https://github.com/NEXUS-HEILEX-LTD/sapsucks.git
mkdir /tmp/quick-start
cd /tmp/quick-start
echo "$commands"
bash -euo pipefail -c "$commands" | tee /tmp/quick-start.out
sed -n 's|^Invite link: *https://localhost/register#invite=||p' /tmp/quick-start.out > /tmp/first-invite
test -s /tmp/first-invite
