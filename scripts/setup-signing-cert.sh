#!/bin/zsh
# Create a stable self-signed code-signing certificate in a dedicated keychain
# with a known password so macOS TCC grants survive rebuilds and codesign never
# asks for the login keychain password.
# Usage: ./scripts/setup-signing-cert.sh [identity-name]
set -euo pipefail

NAME="${1:-MacTaskbarRS Dev}"
KEYCHAIN="$HOME/Library/Keychains/mactaskbar-signing.keychain-db"
PASS="${MACTASKBAR_KEYCHAIN_PASSWORD:-mactaskbar-signing}"

if [[ -f "$KEYCHAIN" ]] && /usr/bin/security find-identity -p codesigning "$KEYCHAIN" 2>/dev/null | grep -q "\"$NAME\""; then
  echo "Identity already present in $KEYCHAIN: $NAME"
  exit 0
fi

TMP="$(mktemp -d)"
trap 'rm -rf "$TMP"' EXIT

/usr/bin/openssl req -x509 -newkey rsa:2048 -nodes \
  -keyout "$TMP/key.pem" -out "$TMP/cert.pem" -days 3650 \
  -subj "/CN=$NAME/O=MacTaskbarRS" \
  -addext "keyUsage=critical,digitalSignature" \
  -addext "extendedKeyUsage=critical,codeSigning" \
  -addext "basicConstraints=critical,CA:false" >/dev/null 2>&1

/usr/bin/openssl pkcs12 -export -out "$TMP/cert.p12" \
  -inkey "$TMP/key.pem" -in "$TMP/cert.pem" -passout "pass:$PASS" \
  -name "$NAME" >/dev/null 2>&1

/usr/bin/security delete-keychain "$KEYCHAIN" 2>/dev/null || true
/usr/bin/security create-keychain -p "$PASS" "$KEYCHAIN"
/usr/bin/security set-keychain-settings -t 21600 "$KEYCHAIN"
/usr/bin/security unlock-keychain -p "$PASS" "$KEYCHAIN"
/usr/bin/security import "$TMP/cert.p12" -k "$KEYCHAIN" -P "$PASS" \
  -T /usr/bin/codesign -T /usr/bin/security -A >/dev/null
/usr/bin/security set-key-partition-list -S apple-tool:,apple:,codesign: -s -k "$PASS" "$KEYCHAIN" >/dev/null 2>&1 || true

# Trust the certificate for code signing in the user domain (no admin needed).
/usr/bin/security add-trusted-cert -r trustRoot -p codeSign "$TMP/cert.pem" >/dev/null 2>&1 || true

echo "Created signing identity: $NAME"
/usr/bin/security find-identity -p codesigning "$KEYCHAIN" | grep "$NAME" || true
echo "Run ./scripts/install.sh; if this is a brand-new certificate, refresh Accessibility and Screen Recording once (see docs/PERMISSIONS.md)."
