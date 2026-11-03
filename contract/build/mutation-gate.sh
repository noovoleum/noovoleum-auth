#!/bin/bash
set -euo pipefail
export PATH="$HOME/.local/bin:$HOME/.bun/bin:$HOME/go/bin:$PATH"
cd "$HOME/ws/noov-auth-clients"
timeout 240 python3 contract/build/mutations.py
