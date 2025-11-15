#!/bin/sh
# Simple fly deploy helper - expects flyctl to be installed and FLY_API_TOKEN set
if [ ! -f fly.toml ]; then
  echo "No fly.toml found. Run 'flyctl launch' locally to create one, or add fly.toml to the repo."
  exit 1
fi
flyctl deploy
