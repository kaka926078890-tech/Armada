#!/usr/bin/env bash
# Print a stable Apple codesigning identity. Ad-hoc (`-`) keys TCC to CDHash,
# so every overlay looks like a new app and re-prompts Desktop/Documents.
#
# This machine has no passphrase for the Apple-issued "zhenzhe Xu" key.
# Never raise a keychain dialog. Unlock only the local Armada keychain from
# ~/.armada/codesign-local.pass, and keep the locked keychain out of the search list.
set -euo pipefail

LOCAL_NAME="Apple Development: Armada Local"
LOCAL_KC="${HOME}/Library/Keychains/armada-codesign.keychain-db"
PASSFILE="${HOME}/.armada/codesign-local.pass"
LOGIN_KC="${HOME}/Library/Keychains/login.keychain-db"

if [[ -f "$LOCAL_KC" && -f "$PASSFILE" ]]; then
  # The passphrase stays in the file. Do not print it. A failure here means
  # the keychain is already unlocked, or the file is wrong; do not prompt.
  security unlock-keychain -p "$(cat "$PASSFILE")" "$LOCAL_KC" >/dev/null 2>&1 || true
  security set-keychain-settings -u "$LOCAL_KC" >/dev/null 2>&1 || true
  security set-key-partition-list -S apple-tool:,apple:,codesign: -s -k "$(cat "$PASSFILE")" "$LOCAL_KC" >/dev/null 2>&1 || true
fi

# Drop armada-zhenzhe.keychain-db. codesign would otherwise ask for a password
# the operator does not have.
if [[ -f "$LOCAL_KC" ]]; then
  security list-keychains -d user -s \
    "$LOCAL_KC" \
    "$LOGIN_KC" \
    "/Library/Keychains/System.keychain" >/dev/null 2>&1 || true
fi

ids=$(security find-identity -v -p codesigning | sed -n 's/^[[:space:]]*[0-9]*) [A-F0-9]* "\(.*\)"$/\1/p')
pick=$(printf '%s\n' "$ids" | grep -Fx "$LOCAL_NAME" | head -1 || true)
if [[ -z "$pick" ]]; then
  pick=$(printf '%s\n' "$ids" | grep -E '^Developer ID Application:' | head -1 || true)
fi
if [[ -z "$pick" ]]; then
  pick=$(printf '%s\n' "$ids" | grep -E '^Apple Development:' | grep -v 'zhenzhe Xu' | head -1 || true)
fi
if [[ -z "$pick" || "$pick" == "-" ]]; then
  echo "error: no usable Apple Development / Developer ID Application identity." >&2
  echo "Do not ask the operator for a password and do not use signingIdentity=-." >&2
  echo "Expected ${LOCAL_NAME} in ${LOCAL_KC}, unlocked via ${PASSFILE}." >&2
  exit 1
fi
printf '%s\n' "$pick"
