#!/bin/zsh
# Build MacTaskbarRS.app and create dist/MacTaskbarRS-<version>.dmg.
#
# FREE LOCAL BUILD (current release state): no paid Apple Developer Program is
# needed. The default run uses the local self-signed "MacTaskbarRS Dev"
# identity (or ad-hoc fallback) and produces a DMG that works on this Mac and
# trusted Macs; Gatekeeper on other Macs may require right-click -> Open.
# To build locally: ./scripts/build.sh && ./scripts/dmg.sh
#
# Local/development builds use the stable "MacTaskbarRS Dev" identity (TCC
# grants survive rebuilds) and produce an unsigned-for-Gatekeeper DMG for this
# Mac / internal use. Public distribution needs a Developer ID Application
# certificate, hardened runtime + scripts/entitlements.plist and notarization:
#
#   MACTASKBAR_DMG_SIGN_IDENTITY="Developer ID Application: Name (TEAMID)" \
#   MACTASKBAR_NOTARY_PROFILE="AC_PASSWORD" ./scripts/dmg.sh
#
# Set MACTASKBAR_DMG_SKIP_BUILD=1 to reuse an already-built dist/MacTaskbarRS.app.
set -euo pipefail

ROOT="$(cd "$(dirname "$0")/.." && pwd)"
cd "$ROOT"

if [[ "${MACTASKBAR_DMG_SKIP_BUILD:-0}" != "1" ]]; then
  "$ROOT/scripts/build.sh"
fi

VERSION=$(awk -F'"' '/^version = /{print $2; exit}' "$ROOT/src-tauri/Cargo.toml")
APP="$ROOT/dist/MacTaskbarRS.app"
OUT="$ROOT/dist/MacTaskbarRS-$VERSION.dmg"

if [[ ! -d "$APP" ]]; then
  echo "No existe $APP; ejecutá ./scripts/build.sh primero." >&2
  exit 1
fi

STAGE="$(mktemp -d "${TMPDIR:-/tmp}/mactaskbar-dmg.XXXXXX")"
MOUNT="$(mktemp -d "${TMPDIR:-/tmp}/mactaskbar-dmg-mount.XXXXXX")"
MOUNTED=0
cleanup() {
  if [[ "$MOUNTED" == "1" ]]; then
    /usr/bin/hdiutil detach "$MOUNT" >/dev/null 2>&1 || true
  fi
  rm -rf "$STAGE" "$MOUNT"
}
trap cleanup EXIT

echo "==> Preparing DMG staging folder"
/usr/bin/ditto "$APP" "$STAGE/MacTaskbarRS.app"
ln -s /Applications "$STAGE/Applications"

cat > "$STAGE/LEEME - Permisos.txt" <<'EOF'
Mac Taskbar RS / Explorador
===========================

1) Instalación
--------------
Arrastrá MacTaskbarRS.app a la carpeta Applications (Aplicaciones).
Abrí la app desde /Applications (no desde el DMG) para que macOS guarde
correctamente los permisos. Si ya tenías una versión anterior, reemplazala.

Si macOS muestra una advertencia de desarrollador no verificado (build local
firmado con "MacTaskbarRS Dev"): clic derecho sobre MacTaskbarRS.app > Abrir,
o Ajustes del Sistema > Privacidad y seguridad > "Abrir igualmente".
Las compilaciones públicas firmadas con Developer ID y notarizadas no muestran
esa advertencia.

2) Permisos que usa la app
--------------------------
La barra de tareas y el Explorador funcionan sin ceder permisos que no uses.
Los permisos se piden una sola vez y, con una firma estable, sobreviven a
reinicios y actualizaciones firmadas con el mismo certificado.

• Accesibilidad (Recomendado)
  Ajustes del Sistema > Privacidad y seguridad > Accesibilidad.
  Se usa para levantar/ajustar ventanas de otras apps por encima de la barra
  en cada pantalla, leer títulos de ventanas y abrir el menú Wi-Fi nativo.
  Sin este permiso la barra muestra un triángulo de aviso que lleva a Ajustes;
  el Explorador sigue funcionando y se mantiene sobre la barra.

• Grabación de pantalla y audio del sistema (Recomendado)
  Ajustes del Sistema > Privacidad y seguridad > Grabación de pantalla y audio
  del sistema.
  Se usa para las miniaturas de las vistas previas al pasar el mouse por las
  apps de la barra (screencapture) y para el volumen por app / boost 150 %
  (Process Taps de Core Audio). El permiso de audio del sistema se pide recién
  cuando movés un volumen por app o superás el 100 %.

• Automatización (System Events)
  Se pide la primera vez que usás Cerrar sesión / Reiniciar / Apagar desde el
  menú Inicio o el menú Wi-Fi nativo. Aceptá "Permitir".

• Archivos y carpetas
  Se pide la primera vez que el Explorador abre Escritorio, Documentos,
  Descargas, volúmenes extraíbles o de red. Elegí "Permitir" una vez por
  carpeta. La búsqueda recursiva desde Inicio no entra en esas carpetas para
  evitar carteles en cadena; abrir/buscar dentro de ellas directamente sí
  funciona. Opcional: "Acceso total al disco" evita los carteles por carpeta.

3) Después de conceder permisos
-------------------------------
Si concediste Accesibilidad o Grabación de pantalla con la app abierta,
cerrala y volvé a abrirla desde /Applications. Si una entrada figura activada
pero no funciona, probablemente pertenezca a una firma anterior: quitala con
"−" y agregá de nuevo /Applications/MacTaskbarRS.app con "+".

4) Identidad "Explorador"
-------------------------
Mientras el Explorador está abierto la barra de menú muestra "Explorador"
(Archivo, Editar, Ver, Ir, Ventana, Ayuda) y el ícono del Dock es una carpeta
azul; al cerrarlo la app vuelve al modo barra de tareas sin Dock.

Más detalles: docs/PERMISSIONS.md y docs/DMG.md en el repositorio.
EOF

echo "==> Creating compressed DMG"
rm -f "$OUT"
/usr/bin/hdiutil create \
  -volname "MacTaskbarRS $VERSION" \
  -srcfolder "$STAGE" \
  -ov -format UDZO \
  "$OUT" >/dev/null

# Optional: sign the DMG itself (only useful for Developer ID / Gatekeeper).
DMG_SIGN_IDENTITY="${MACTASKBAR_DMG_SIGN_IDENTITY:-}"
if [[ -n "$DMG_SIGN_IDENTITY" && "$DMG_SIGN_IDENTITY" != "-" ]]; then
  echo "==> Signing DMG with: $DMG_SIGN_IDENTITY"
  /usr/bin/codesign --force --sign "$DMG_SIGN_IDENTITY" --timestamp "$OUT"
  /usr/bin/codesign --verify --verbose=2 "$OUT"
fi

# Optional: notarize + staple when a notarytool keychain profile is provided.
if [[ -n "${MACTASKBAR_NOTARY_PROFILE:-}" ]]; then
  echo "==> Submitting DMG to Apple notary service"
  /usr/bin/xcrun notarytool submit "$OUT" \
    --keychain-profile "$MACTASKBAR_NOTARY_PROFILE" --wait
  /usr/bin/xcrun stapler staple "$OUT"
  /usr/bin/xcrun stapler validate "$OUT"
  /usr/sbin/spctl -a -t open --context context:primary-signature -v "$OUT" || true
fi

echo "==> Verifying DMG contents"
/usr/bin/hdiutil verify "$OUT" >/dev/null
/usr/bin/hdiutil attach -readonly -nobrowse -mountpoint "$MOUNT" "$OUT" >/dev/null
MOUNTED=1
/usr/bin/codesign --verify --deep --strict "$MOUNT/MacTaskbarRS.app"
if [[ ! -L "$MOUNT/Applications" ]]; then
  echo "Falta el enlace Applications dentro del DMG" >&2
  exit 1
fi
if [[ ! -f "$MOUNT/LEEME - Permisos.txt" ]]; then
  echo "Falta LEEME - Permisos.txt dentro del DMG" >&2
  exit 1
fi
/usr/bin/hdiutil detach "$MOUNT" >/dev/null
MOUNTED=0

( cd "$(dirname "$OUT")" && /usr/bin/shasum -a 256 "$(basename "$OUT")" ) > "$OUT.sha256"

echo "DMG: $OUT"
echo "SHA-256: $(awk '{print $1}' "$OUT.sha256")"
/usr/bin/du -h "$OUT"
