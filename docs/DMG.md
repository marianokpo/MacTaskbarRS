# Instalador `.dmg` y permisos

`scripts/dmg.sh` genera un `.dmg` comprimido (`UDZO`) con:

- `MacTaskbarRS.app` (el bundle firmado por `scripts/build.sh`);
- un enlace `Applications` → `/Applications` para arrastrar la app;
- `LEEME - Permisos.txt` con las instrucciones de instalación y de permisos;
- verificación automática del DMG (`hdiutil verify`), de la firma de la app
  (`codesign --verify --deep --strict`) y de que el enlace `Applications` exista.

## Uso local

```sh
./scripts/dmg.sh
# -> dist/MacTaskbarRS-<version>.dmg y .sha256
```

`dmg.sh` ejecuta `build.sh` por defecto. Si ya compilaste la app:

```sh
MACTASKBAR_DMG_SKIP_BUILD=1 ./scripts/dmg.sh
```

El DMG local queda firmado indirectamente por la firma de la app
(`MacTaskbarRS Dev` si está instalada; si no, ad-hoc). Es válido para instalar
en esta Mac o en máquinas de confianza, pero **no supera Gatekeeper en otra
Mac** salvo que el usuario use *clic derecho → Abrir* o *Ajustes del Sistema →
Privacidad y seguridad → Abrir igualmente*. Además, TCC solo conserva los
permisos entre actualizaciones si la app mantiene la misma identidad de firma
(`MacTaskbarRS Dev` localmente, o el mismo Developer ID en distribución).

## Distribución pública: Developer ID + notarización

Para que el DMG se abra con doble clic en cualquier Mac sin advertencias:

1. **Firmar la app con Developer ID Application y Hardened Runtime**, incluyendo
   `scripts/entitlements.plist`:

   ```sh
   ID="Developer ID Application: Nombre (TEAMID)"
   APP=dist/MacTaskbarRS.app

   # Helpers internos (sin sandbox; solo runtime endurecido)
   for helper in audio-apps audio-mixer window-bridge; do
     codesign --force --options runtime --timestamp --sign "$ID" \
       "$APP/Contents/Resources/$helper"
   done

   # App principal con entitlements de audio y Apple Events
   codesign --force --options runtime --timestamp \
     --entitlements scripts/entitlements.plist --sign "$ID" "$APP"
   codesign --verify --deep --strict --verbose=2 "$APP"
   ```

   `scripts/entitlements.plist` contiene:
   - `com.apple.security.automation.apple-events`: `osascript`/System Events
     para Cerrar sesión/Reiniciar/Apagar y el menú Wi-Fi nativo.
   - `com.apple.security.device.audio-input`: CoreAudio / Process Taps para el
     volumen por app y el boost.

   No se usa App Sandbox: la app es de distribución directa y necesita acceso
   al sistema de archivos como el usuario. Las descripciones de uso
   (`NSAccessibilityUsageDescription`, `NSAppleEventsUsageDescription`,
   `NSAudioCaptureUsageDescription`, `NS*FolderUsageDescription`,
   `NSRemovableVolumesUsageDescription`, `NSNetworkVolumesUsageDescription`)
   siguen en `Info.plist`.

2. **Generar y firmar el DMG**:

   ```sh
   MACTASKBAR_DMG_SIGN_IDENTITY="$ID" \
   MACTASKBAR_NOTARY_PROFILE="AC_PASSWORD" \
   ./scripts/dmg.sh
   ```

   `MACTASKBAR_NOTARY_PROFILE` es el perfil guardado con
   `xcrun notarytool store-credentials`. El script firma el DMG, lo envía a
   `notarytool submit --wait`, ejecuta `stapler staple`/`validate` y hace la
   comprobación `spctl`; además valida el contenido montado en solo lectura.

3. **Verificar antes de publicar**:

   ```sh
   spctl -a -t open --context context:primary-signature -v dist/MacTaskbarRS-<version>.dmg
   hdiutil verify dist/MacTaskbarRS-<version>.dmg
   shasum -a 256 -c dist/MacTaskbarRS-<version>.dmg.sha256
   ```

   Publicá el `.dmg` y su `.sha256` adjuntos al release.

## Permisos que debe explicar el instalador

| Permiso (Ajustes del Sistema) | Cuándo se pide | Para qué | Nota |
| --- | --- | --- | --- |
| Accesibilidad | Al primer uso de `lift_windows`/menú Wi-Fi; el icono de advertencia de la barra lleva a Ajustes | Levantar/redimensionar ventanas sobre la barra, títulos, menú Wi-Fi nativo | Recomendado; sin él la barra avisa y el Explorador sigue por encima de la barra |
| Grabación de pantalla y audio del sistema | Al mostrar miniaturas de vistas previas o al usar audio por app | `screencapture` para miniaturas; Process Taps para volumen/boost | El audio del sistema se pide recién al tocar volumen por app o boost |
| Automatización (System Events) | Al usar Cerrar sesión/Reiniciar/Apagar o el menú Wi-Fi nativo | `osascript` sobre System Events | Se pide una vez; `NSAppleEventsUsageDescription` presente |
| Archivos y carpetas | Al abrir por primera vez Escritorio, Documentos, Descargas, volúmenes | Listar, buscar, previsualizar y gestionar archivos | Una vez por carpeta; la búsqueda desde Inicio omite esas carpetas para no encadenar carteles |
| Acceso total al disco | Opcional, decisión del usuario | Explorar cualquier ruta sin carteles por carpeta | No es necesario para el uso normal |

Recomendaciones de UX para el instalador:

- El `LEEME - Permisos.txt` incluido en el DMG resume todo esto en español.
- Tras conceder Accesibilidad o Grabación de pantalla, **cerrar y volver a abrir**
  la app desde `/Applications`.
- Si una entrada antigua figura activada pero no funciona tras cambiar de
  certificado, quitarla con **−** y agregar `/Applications/MacTaskbarRS.app`
  con **+**.
- Al pasar de la firma local `MacTaskbarRS Dev` a Developer ID, macOS trata la
  app como nueva y pide los permisos una vez; las actualizaciones posteriores
  firmadas con el mismo Developer ID los conservan.
- El bundle conserva `com.mariano.mactaskbar`; en Finder/permisos puede verse
  *Mac Taskbar RS* y, con el Explorador abierto, la barra de menú muestra
  *Explorador* y el Dock usa el ícono de carpeta azul.
