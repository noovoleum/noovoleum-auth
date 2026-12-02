#!/bin/bash
set -uo pipefail
export PATH="$HOME/.local/bin:$HOME/go/bin:$PATH"
cd "$HOME/ws/noov-auth-clients/clients/go" || exit $?
command -v go || exit 90
test -z "$(gofmt -l .)" || exit 91
timeout 120 go mod tidy || exit $?
timeout 120 go test -count=1 -v ./...
rc=$?
echo GO_EXIT=$rc
exit $rc
