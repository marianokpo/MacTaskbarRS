# Contributing

Thanks for taking the time to improve Mac Taskbar RS.

## Git flow

We use a simple two-long-lived-branch Git flow:

| Branch | Purpose |
| --- | --- |
| `main` | Stable releases only. Every commit on `main` is a tested release state and is tagged `vX.Y.Z`. Never open feature PRs against `main`. |
| `development` | Integration branch for the next release. All features, fixes and documentation PRs target `development`. |
| `feature/<short-name>` | New feature branches created from `development` (for example `feature/explorer-tabs`). |
| `fix/<short-name>` | Bug fixes created from `development` (for example `fix/volume-device-change`). |
| `release/vX.Y.Z` | Optional stabilization branch when preparing a release; merge into `main` after QA. |
| `hotfix/vX.Y.Z` | Urgent production fixes branched from `main`; merge back into `development` after tagging. |

### Feature / fix pull request

```sh
git switch development
git pull --ff-only
git switch -c feature/my-change
# ... work ...
cargo test --release --manifest-path src-tauri/Cargo.toml
git push origin feature/my-change
```

Open the pull request against **`development`**, not `main`. Describe the user-visible change, the macOS version used for testing, and any new permissions, private APIs or TCC implications. UI changes should include a screenshot or short recording.

### Release

1. Create `release/vX.Y.Z` from `development`.
2. Update the version in:
   - `src-tauri/Cargo.toml` (`version`)
   - `src-tauri/tauri.conf.json` (`version`)
   - `README.md` / `README.es.md` badges and download references when needed
   - `docs/BUILDING.md` release examples when needed
3. Move the changelog entries in `CHANGELOG.md` under `## [X.Y.Z] — YYYY-MM-DD`.
4. Optional release notes file: `docs/releases/vX.Y.Z.md` (used by `scripts/release-notes.sh` / the release workflow).
5. Run QA:
   ```sh
   cargo test --release --manifest-path src-tauri/Cargo.toml
   ./scripts/package.sh
   MACTASKBAR_DMG_SKIP_BUILD=1 ./scripts/dmg.sh
   ./scripts/install.sh
   ```
   Smoke-test the taskbar, Start menu, volume mixer, Explorer (icons, preview, terminal, permissions) and the installed `.app` signature.
6. Merge `release/vX.Y.Z` into `main`, tag `vX.Y.Z`, and push `main` plus the tag:
   ```sh
   git switch main
   git merge --no-ff release/vX.Y.Z
   git tag -a vX.Y.Z -m "Mac Taskbar RS X.Y.Z"
   git push origin main
   git push origin vX.Y.Z
   ```
   Pushing the tag triggers `.github/workflows/release.yml`: it runs the tests, builds the ZIP, DMG and DMG checksum, extracts the changelog/release notes and creates a GitHub Release. GitHub automatically attaches the source archives (`Source code (zip)` / `tar.gz`).
7. Merge `main` back into `development`:
   ```sh
   git switch development
   git merge --no-ff main
   git push origin development
   ```

> Public release DMGs should be signed with a Developer ID Application certificate and notarized. See [docs/DMG.md](docs/DMG.md) for the hardened-runtime entitlements (`scripts/entitlements.plist`), notarization profile and verification commands. The default GitHub-hosted workflow builds an ad-hoc signed DMG suitable for testing/internal use; attach a notarized DMG when publishing publicly.

## Development setup

```sh
git clone https://github.com/marianokpo/MacTaskbarRS.git mac-taskbar-rs
cd mac-taskbar-rs
git switch development

cargo test --release --manifest-path src-tauri/Cargo.toml
./scripts/build.sh     # compiles Swift helpers, Rust binary and signs the app template
./scripts/install.sh   # copies to /Applications and restarts
```

The UI is plain HTML/CSS/JS in `ui/` and is embedded by Tauri at compile time, so **UI changes require a rebuild**. JavaScript syntax can be checked without Node.js using the system JavaScriptCore shell:

```sh
/System/Library/Frameworks/JavaScriptCore.framework/Versions/A/Helpers/jsc \
  -e "new Function(readFile('ui/explorer.js')); print('ok')"
```

## Code style

- **Code comments and identifiers in English.** UI copy stays in Spanish (or add a locale layer if you introduce one).
- Rust: `cargo fmt` and `cargo clippy` before sending a PR.
- JavaScript: 2-space indentation, `const`/`let`, no frameworks; keep rendering functions small and side-effect free where possible.
- CSS: section comments in English, custom properties for colours and sizes.
- Swift helpers: keep the CLI protocol JSON-lines based and document any private API usage.

## Commit messages

Use short imperative messages, for example:

- `fix(explorer): keep maximised window above the taskbar`
- `feat(volume): add per-app mute`
- `docs: add architecture and permissions`

## Pull requests checklist

- [ ] Branch is based on `development` and the PR targets `development`.
- [ ] `cargo test --release --manifest-path src-tauri/Cargo.toml` passes.
- [ ] UI change includes a screenshot/GIF (sanitized, no personal file names).
- [ ] New permissions, private APIs or TCC implications are documented in `SECURITY.md` / `docs/PERMISSIONS.md`.
- [ ] Changelog updated under the next version when applicable.
- [ ] No build artifacts, certificates, keychains or `dist/*.zip` / `.dmg` files are committed (see `.gitignore`).

## Areas that need help

- Finder-style Miller columns and further preview-pane improvements.
- `IOProcStreamUsage` restriction for Bluetooth headsets.
- Output-device hot swapping for active audio taps.
- Finder tag read/write via `xattr`.
- Developer ID notarization in GitHub Actions with maintainer secrets.
- Localisation (English/Spanish).

By contributing you agree that your contributions are licensed under the project's MIT license.
