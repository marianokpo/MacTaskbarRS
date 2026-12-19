<div align="center">
  <img src="docs/banner.svg" alt="Mac Taskbar RS" width="100%" />
  <p>
    <img alt="macOS 14.2+" src="https://img.shields.io/badge/macOS-14.2%2B-111?logo=apple&logoColor=white" />
    <img alt="Rust" src="https://img.shields.io/badge/Rust-stable-b7410e?logo=rust&logoColor=white" />
    <img alt="Tauri 2" src="https://img.shields.io/badge/Tauri-2-24c8db?logo=tauri&logoColor=white" />
    <img alt="MIT" src="https://img.shields.io/badge/license-MIT-3da639" />
    <img alt="Versión 0.6.5" src="https://img.shields.io/badge/release-0.6.5-blue" />
  </p>
  <p>
    <a href="https://github.com/marianokpo/MacTaskbarRS/releases/latest"><b>Descargar último DMG</b></a>
    · <a href="README.md">Read in English</a>
    · <a href="CHANGELOG.md">Changelog</a>
    · <a href="docs/PERMISSIONS.md">Permisos</a>
  </p>
</div>

## Instalación rápida (DMG)

1. Descargá el último `MacTaskbarRS-<version>.dmg` y su `.sha256` desde **[Releases](https://github.com/marianokpo/MacTaskbarRS/releases/latest)**.
2. Abrí el DMG y arrastrá **MacTaskbarRS.app** a **Applications** (Aplicaciones).
3. Abrí la app desde `/Applications`. Si es una compilación local/autofirmada, macOS puede mostrar la advertencia de Gatekeeper: clic derecho sobre la app → **Abrir** (o Ajustes del Sistema → Privacidad y seguridad → **Abrir igualmente**). Las compilaciones públicas firmadas con Developer ID y notarizadas abren normalmente.
4. Concedé los permisos la primera vez que se pidan (detalle en [Permisos de macOS](#permisos-de-macos)): **Accesibilidad**, **Grabación de pantalla y audio del sistema**, **Automatización (System Events)** y **Archivos y carpetas** cuando el Explorador abre Documentos/Escritorio/Descargas/volúmenes. **Acceso total al disco** es opcional.
5. Si activaste Accesibilidad o Grabación de pantalla con la app abierta, cerrala y volvé a abrirla desde `/Applications`.

El DMG incluye `LEEME - Permisos.txt` (lista de verificación en español), el acceso directo `Applications` y la app firmada. Firma, notarización y matriz completa de permisos: [docs/DMG.md](docs/DMG.md) y [docs/PERMISSIONS.md](docs/PERMISSIONS.md).

> **Estado actual del build — build local gratis (no hace falta pagar Apple Developer).**
> El DMG publicado de `v0.6.5` está firmado localmente con el certificado autofirmado **`MacTaskbarRS Dev`**; **no** usa un Developer ID pago de Apple y **no** está notarizado. Funciona en esta Mac y en Macs de confianza; en otra Mac puede aparecer la advertencia de Gatekeeper (usá *clic derecho → Abrir* o *Ajustes del Sistema → Privacidad y seguridad → Abrir igualmente*). **No necesitás pagar la Apple Developer Program** para compilar, instalar ni usar la app: el build local gratuito solo requiere macOS 14.2+, Xcode Command Line Tools (`xcode-select --install`) y Rust stable (`rustup`); después ejecutá `./scripts/build.sh`, `./scripts/install.sh`, `./scripts/package.sh` y `./scripts/dmg.sh` (opcionalmente `./scripts/setup-signing-cert.sh` una vez para que los permisos TCC sobrevivan a recompilaciones locales). El Developer ID pago + notarización es **opcional** y solo elimina la advertencia de Gatekeeper al distribuir el DMG públicamente; los pasos exactos están en [docs/DMG.md](docs/DMG.md).

![Taskbar](docs/screenshots/taskbar.png)

## Resumen

Mac Taskbar RS reemplaza el flujo del Dock de macOS con una **taskbar inferior siempre visible** y herramientas de escritorio construidas con **Tauri 2**, **Rust** y pequeños helpers de **Swift/CoreAudio**:

- **Taskbar**: una barra inferior por pantalla, con apps fijadas e indicador de ejecución, todas las apps abiertas (como el Dock, aunque estén minimizadas o en otro Space), ventanas agrupadas por pantalla, iconos de bandeja y reloj en la barra principal.
- **Vistas previas y acciones**: pasá el mouse por una app para ver miniaturas de sus ventanas con **Minimizar/Restaurar**, **Maximizar/Restaurar tamaño** y **Cerrar**; clic derecho abre un menú estilo Windows con cabecera, iconos, lista de ventanas para apps agrupadas, Minimizar/Maximizar/Cerrar, **Anclar o Desanclar de la barra de tareas** y **Finalizar tarea**. Clic derecho en una zona vacía de la barra ofrece **Configuración de la barra de tareas…** (color de acento, opacidad, bloqueo, vistas previas, reloj, sesión del Explorador), Mostrar el escritorio, Administrador de actividades, Configuración del sistema, Bloquear la barra de tareas y Restablecer apps fijadas. Las apps fijadas se conservan entre reinicios y se pueden reordenar arrastrándolas; también se recuerdan los favoritos de Inicio (clic derecho en un acceso), las pestañas/zoom/favoritos/ventana del Explorador y el volumen por app más el interruptor de boost al 150 %.
- **Menú Inicio**: dos columnas, categorías, favoritos, búsqueda `⌘K`, perfil y acciones de energía solo con iconos.
- **Wi‑Fi**: abre el menú Wi‑Fi nativo de macOS (redes reales y red conectada) si está activo Accesibilidad; si no, muestra un panel alternativo con la red conectada marcada y las redes guardadas.
- **Volumen**: salida, micrófono, mute, lista real de apps con audio, volumen/mute por app y **boost hasta 150 %** con Process Taps y limitador suave.
- **Explorador**: pestañas, paneles divididos, breadcrumbs, búsqueda recursiva, filtros, **panel de vista previa** y menú nativo de macOS, **Abrir con…** (archivos o carpetas completas en cualquier app, por ejemplo Visual Studio Code como workspace), miniaturas de imágenes, Quick Look, arrastrar y soltar, comprimir/extraer ZIP, terminal `zsh` integrada y propiedades con SHA-256.

<table>
  <tr>
    <td align="center"><img src="docs/screenshots/start-menu.png" alt="Menú Inicio" width="420" /><br/><sub><b>Menú Inicio</b> — categorías, favoritos, búsqueda ⌘K y acciones de energía.</sub></td>
    <td align="center"><img src="docs/screenshots/volume-mixer.png" alt="Volumen" width="300" /><br/><sub><b>Mezclador</b> — salida, entrada, apps y boost al 150 %.</sub></td>
  </tr>
  <tr>
    <td align="center"><img src="docs/screenshots/wifi-panel.png" alt="Wi‑Fi" width="320" /><br/><sub><b>Wi‑Fi</b> — red conectada marcada; el menú nativo lista las redes cercanas.</sub></td>
    <td align="center"><img src="docs/screenshots/explorer-icons.png" alt="Explorador con íconos nativos y vista previa" width="640" /><br/><sub><b>Explorador</b> — íconos nativos de macOS, vistas de página Quick Look para PDF/Office, panel de vista previa e identidad propia <b>Explorador</b> en la barra de menú.</sub></td>
  </tr>
</table>

### Explorador en acción

![Explorador con íconos nativos, vistas previas de PDF y panel de vista previa](docs/screenshots/explorer-icons.png)

<p align="center"><sub><b>Vista de íconos</b> con íconos nativos de macOS, vistas de página de Quick Look para PDF/Office, miniaturas de imágenes, panel de vista previa e identidad separada <b>Explorador</b> (barra de menú, ícono de carpeta en el Dock y Cmd+Tab).</sub></p>

![Explorador con paneles divididos y terminal](docs/screenshots/explorer-split-terminal.png)

<p align="center"><sub><b>Vista dividida (F3)</b> con detalles + íconos y terminal integrada (F4) siguiendo la carpeta activa.</sub></p>

| Detalles | Vista rápida |
| --- | --- |
| ![Explorador detalles](docs/screenshots/explorer-details.png) | ![Quick Look](docs/screenshots/explorer-quicklook.png) |

## Características del explorador

- Pestañas (`⌘T`, `⌘W`, `⌘⇧T`), atrás/adelante, subir, recargar, Home.
- Breadcrumbs clicables, ruta editable (`⌘L`), copiar ruta (`⌘⌥C`), búsqueda instantánea y filtros por tipo/fecha/tamaño.
- Sidebar con accesos rápidos, volúmenes, favoritos y etiquetas de color.
- Vistas de detalles, íconos con **miniaturas reales** e **íconos nativos de macOS** (carpetas, DMG, ZIP, 3MF/STL, documentos, PDFs con vista de página de Quick Look), lista y columnas compactas; zoom.
- **Panel de vista previa** a la derecha del archivo seleccionado: imágenes, texto/código (hasta 160 KB), miniaturas de Quick Look para PDFs/video/Office/audio, resumen de carpetas/selección y botón **Vista rápida**; se activa/oculta con **Vista previa** o *Ver → Vista previa*.
- **Identidad propia del Explorador**: mientras está abierto, la barra de menú muestra **Explorador** (Archivo, Editar, Ver, Ir, Ventana y Ayuda), el ícono del Dock es la carpeta azul y aparece como *Explorador* en Cmd+Tab, separado de MacTaskbarRS; al cerrarlo vuelve el modo taskbar sin Dock.
- Crear carpeta/archivo, cortar, copiar, pegar, renombrar, mover a Papelera, mostrar en Finder, copiar ruta y propiedades.
- Arrastrar y soltar entre paneles; `⌥` para copiar en lugar de mover.
- `Espacio` o menú contextual → **Vista rápida** (Quick Look) para imágenes, PDFs y videos.
- **Vista dividida** `F3` con dos paneles independientes.
- **Búsqueda recursiva**: botón de lupa junto al buscador; recorre subcarpetas con límites de profundidad/resultados y sin seguir enlaces simbólicos.
- **ZIP**: *Comprimir (ZIP)* sobre la selección y *Extraer aquí* en archivos `.zip` (valida entradas contra traversal y rechaza enlaces simbólicos).
- **Navegación extra**: *Abrir en nueva pestaña*, *Abrir terminal aquí* y *Abrir con…* / *Abrir esta carpeta con…* en el menú contextual.
- **Abrir con…**: abrí archivos o carpetas completas con cualquier `.app` instalada o elegí otra aplicación con el selector nativo. Para carpetas sugiere editores/IDE (Visual Studio Code, Cursor, Zed, Xcode, terminales…), guarda las recientes y permite buscar con teclado; una carpeta se abre como proyecto/workspace en la aplicación elegida.
- **Terminal** `F4` con xterm.js + `portable-pty`, siguiendo el panel activo.
- Barra de estado con selección, tamaño, espacio libre, zoom y cambio de vista.

Atajos completos: [docs/SHORTCUTS.md](docs/SHORTCUTS.md).

### Permisos de archivos

macOS protege **Escritorio**, **Documentos**, **Descargas**, volúmenes extraíbles y de red mediante TCC. El Explorador pide cada carpeta la primera vez que la necesita, con la descripción declarada en `Info.plist`; al pulsar **Permitir** el permiso queda guardado entre reinicios y actualizaciones firmadas con la misma identidad `MacTaskbarRS Dev`. Si una carpeta fue denegada, el panel muestra **Abrir Ajustes de Archivos** y **Reintentar**. Las búsquedas recursivas iniciadas en Inicio no descienden a las carpetas protegidas o de contenido de primer nivel (`Desktop`, `Documents`, `Downloads`, `Library`, `Movies`, `Music`, `Pictures`) para no disparar varios diálogos de carpetas, Fotos o Apple Music a la vez (buscar dentro de ellas directamente sí funciona una vez permitido). Para navegar todo sin pedidos por carpeta, otorgá **Acceso total al disco** a MacTaskbarRS en Ajustes del Sistema → Privacidad y seguridad. Detalles y comandos de reinicio: [docs/PERMISSIONS.md](docs/PERMISSIONS.md).

## Requisitos

- macOS **14.2 o superior** (Process Taps; recomendado macOS 15/26/27).
- **Xcode Command Line Tools** (`swiftc`, `codesign`).
- **Rust stable**.
- **No hace falta Node.js**: la interfaz es HTML/CSS/JS y Tauri la empaqueta; xterm.js ya está en `ui/vendor/`.
- Sin acceso a internet en tiempo de ejecución. Compilar desde el código solo necesita red la primera vez para que Cargo descargue las dependencias.

## Compilar desde el código

```sh
git clone https://github.com/marianokpo/MacTaskbarRS.git mac-taskbar-rs
cd mac-taskbar-rs

# Pruebas Rust
cargo test --release --manifest-path src-tauri/Cargo.toml

# Compilar helpers Swift, binario Rust y MacTaskbarRS.app
./scripts/build.sh

# Instalar en /Applications y reiniciar
./scripts/install.sh
```

Arranque rápido al iniciar sesión (opcional):

```sh
./scripts/install-login-items.sh   # pide contraseña de administrador
```

Paquete para distribuir (ZIP o instalador DMG):

```sh
./scripts/package.sh
# -> dist/MacTaskbarRS-<version>.zip
./scripts/dmg.sh
# -> dist/MacTaskbarRS-<version>.dmg (+ .sha256)
```

El DMG incluye la app, el acceso directo `Applications` y una guía de permisos (`LEEME - Permisos.txt`). Firma con Developer ID, notarización y matriz de permisos: [docs/DMG.md](docs/DMG.md).

Instrucciones manuales, firma con Developer ID y notarización: [docs/BUILDING.md](docs/BUILDING.md).

## Permisos de macOS

| Permiso | Para qué | ¿Necesario? |
| --- | --- | --- |
| **Accesibilidad** | Que ninguna ventana quede tapada por la barra en ninguna pantalla y abrir el menú Wi‑Fi nativo | Recomendado (si falta, la bandeja muestra un triángulo de aviso que lleva a Ajustes) |
| **Automatización (System Events)** | Cerrar sesión/reiniciar/apagar y click en el menú Wi‑Fi | Primera acción de energía |
| **Grabación de pantalla** | Miniaturas en las vistas previas (capturadas con `screencapture`); los títulos vienen de Accesibilidad | Recomendado (sin esto las vistas previas muestran tarjetas genéricas y un botón "Abrir Ajustes") |
| **Grabación de audio del sistema** | Volumen/mute por app y boost 150 % | Solo para esas funciones |
| **Archivos y carpetas** | Acceso del explorador a Documentos, Escritorio, Descargas | Al acceder |
| **Acceso total al disco** | Navegación sin restricciones en el explorador | Opcional |

El explorador se mantiene arriba de la taskbar mediante Tauri, sin requerir Accesibilidad. Las ventanas secundarias (Inicio, popovers, Explorador, vistas previas, menús y configuración) se crean bajo demanda al mostrarse por primera vez; un helper `window-bridge` persistente y una caché compartida de 350 ms para la lista de ventanas mantienen el polling liviano. La taskbar se extiende a todas las pantallas activas: cada barra lista solo las ventanas de su pantalla y el menú Inicio se abre en la pantalla cuya barra clickeaste. Detalles y cómo refrescar permisos tras recompilar: [docs/PERMISSIONS.md](docs/PERMISSIONS.md) (tras recompilar con firma ad-hoc la entrada de Accesibilidad puede verse activada pero estar vencida: apagá y volvé a encender **MacTaskbarRS**).

## Arquitectura

```mermaid
flowchart LR
  UI[WebViews: taskbar, Inicio, Wi‑Fi, volumen, explorador] --> IPC[Comandos Tauri]
  IPC --> WIN[Accesibilidad / window lift]
  IPC --> WIFI[Puente Wi‑Fi nativo]
  IPC --> AUDIO[Puente audio]
  AUDIO --> MIX[audio-mixer<br/>Process Taps]
  AUDIO --> APPS[audio-apps<br/>procesos CoreAudio]
  IPC --> FS[Archivos + PTY]
  FS --> ZSH[zsh / portable-pty]
  FS --> DISK[APFS / Papelera / volúmenes]
```

Más detalle: [docs/ARCHITECTURE.md](docs/ARCHITECTURE.md).

## Limitaciones conocidas

- **Firma / Gatekeeper**: las compilaciones locales usan el certificado estable `MacTaskbarRS Dev` para conservar TCC entre recompilaciones en esta Mac; en otras Macs puede pedir clic derecho → Abrir. Para distribución pública usá Developer ID + notarización ([docs/DMG.md](docs/DMG.md)); al cambiar de certificado hay que conceder los permisos una vez más.
- **Etiquetas**: la leyenda de colores es visual; leer/escribir tags de Finder vía `xattr` está en el roadmap.
- **Columnas**: es un layout compacto, todavía no columnas Miller de Finder.
- **Quick Look**: usa `qlmanage -p`, que muestra el rótulo `[DEBUG]` de Apple.
- **HEIC/TIFF**: en la vista de íconos usan el ícono nativo del archivo; `Espacio` abre Quick Look o usá un formato con miniatura integrada.
- **Audio taps**: un aggregate privado por app modificada. Si cambiás de salida, poné esa app en 100 % y ajustala de nuevo; con Bluetooth puede abrirse el stream del micrófono porque `IOProcStreamUsage` aún no está restringido.
- **Wi‑Fi**: macOS no expone SSIDs cercanos sin permiso de Ubicación; el menú nativo es la vía principal y requiere Accesibilidad.
- **Miniaturas**: requieren Grabación de pantalla; los títulos vienen de Accesibilidad, así que sin ese permiso se muestran tarjetas genéricas.
- **Sin auto-ocultar** la taskbar todavía.

## Seguridad y privacidad

- Todo corre localmente: sin telemetría, analíticas ni código remoto.
- El explorador opera con los permisos del usuario; la terminal es un `zsh` real.
- El protocolo de assets de Tauri se usa para miniaturas locales.
- El motor de audio usa Process Taps y pide el permiso del sistema antes de crear un tap que silencie una app.
- Reportes de seguridad: ver [SECURITY.md](SECURITY.md).

## Roadmap

- Columnas estilo Finder y panel de vista previa integrado sin `[DEBUG]`.
- Búsqueda indexada opcional y tags de Finder vía `xattr`.
- `IOProcStreamUsage` y hot-swap de salida de audio.
- Asistente de permisos en Configuración al primer inicio.
- Auto-ocultar la taskbar.

## Releases y Git flow

- **`main`** — historial estable; cada commit es un estado de release probado.
- **`development`** — rama de integración para la próxima versión; las ramas `feature/*` y `fix/*` abren PR contra `development`.
- **Flujo de release** — actualizar la versión en `src-tauri/Cargo.toml` y `src-tauri/tauri.conf.json`, actualizar `CHANGELOG.md`, fusionar `development` en `main` y etiquetar `vX.Y.Z`.
- **GitHub Releases** — al pushear un tag `v*`, `.github/workflows/release.yml` corre los tests, genera `.zip`, `.dmg` y `.dmg.sha256`, extrae la sección correspondiente de `CHANGELOG.md` y crea el release. GitHub adjunta automáticamente el código fuente (`Source code (zip)` / `tar.gz`).
- El empaquetado local es idéntico: `./scripts/package.sh` y `./scripts/dmg.sh`.

## Contribuir

Leé [CONTRIBUTING.md](CONTRIBUTING.md) para el Git flow, convenciones y checklist de revisión. Los comentarios y nombres de código están en inglés; la interfaz está en español.

## Licencia

[MIT](LICENSE) © 2026 Mariano Damian Abadie.

## Agradecimientos

Tauri, Rust, xterm.js, portable-pty, trash, sha2 y la comunidad de Core Audio de macOS.
