# Shiori (栞)

Fast Windows desktop reader for manga, comics, image folders, archives (`.cbz`/`.zip`, `.cb7`/`.7z`), and animated GIFs, built with **Tauri v2 (Rust)** and **React 19 + TypeScript + Tailwind CSS v4**.

## For Users (Windows)

- **Download**: Get the latest `Shiori_<version>_x64-setup.exe` (NSIS) or `Shiori_<version>_x64_en-US.msi` installer from [GitHub Releases](https://github.com/mehdiAberkane/shiori/releases/latest).
- **Windows SmartScreen**: Installers are not yet Authenticode-signed. If Windows SmartScreen shows a warning on first launch, click **More info -> Run anyway** after verifying the release signature below.
- **Supported formats**: PNG, JPG/JPEG, WebP, AVIF, animated GIF, and `.cbz` / `.zip` / `.cb7` / `.7z` archives (with `ComicInfo.xml` metadata).
- **In-app updates**: Check and install new releases directly from the sidebar or Settings. Every update verifies both the Minisign signature of `SHA256SUMS.txt.minisig` and the installer SHA-256 digest before launching.

## Verifying Releases (Minisign, Checksums & Provenance)

Every Windows release publishes:
- `SHA256SUMS.txt` covering the `.exe`, `.msi`, and CycloneDX SBOM (`Shiori_<version>_sbom.cdx.json`),
- `SHA256SUMS.txt.minisig` signed with Shiori's release signing key,
- Signed GitHub Actions SLSA build provenance attestations.

### 1. Verify the Minisign signature (`minisign 2.x`)

Official Shiori release public key:

```text
U0wmizR3SYD6so/piyrNioSx9+Uw+lROT1Ptz+eRK2ai3i6hd3BoYw6T
```

Download `SHA256SUMS.txt` and `SHA256SUMS.txt.minisig`, then run with **minisign 2.x**:

```bash
minisign -Vm SHA256SUMS.txt -P U0wmizR3SYD6so/piyrNioSx9+Uw+lROT1Ptz+eRK2ai3i6hd3BoYw6T
```

### 2. Verify SHA-256 checksums

On PowerShell:

```powershell
Get-FileHash .\Shiori_<version>_x64-setup.exe -Algorithm SHA256
```

Compare the output against the verified `SHA256SUMS.txt`.

### 3. Verify GitHub Actions SLSA provenance

```bash
gh attestation verify Shiori_<version>_x64-setup.exe --repo mehdiAberkane/shiori
gh attestation verify Shiori_<version>_x64_en-US.msi --repo mehdiAberkane/shiori
gh attestation verify Shiori_<version>_sbom.cdx.json --repo mehdiAberkane/shiori
```

## Development

### Requirements

- **Node.js** `24` (see `.nvmrc` / `package.json#engines`)
- **Rust** pinned via `src-tauri/rust-toolchain.toml` (`rustfmt`, `clippy`)
- Optional security tools: `cargo-deny`

### Getting Started

```bash
# Install dependencies (matches CI)
npm ci --ignore-scripts

# Start frontend preview in browser (with mock backend)
npm run dev

# Start native Windows desktop app in development
npm run tauri dev
```

### Checks & Tests

> **Note**: Always run `npm run build` before running `cargo clippy` or `cargo test` for the first time, because Tauri embeds `dist/` at compile time.

```bash
# Frontend checks
npm run typecheck
npm run lint
npm test
npm run build

# Rust checks (inside src-tauri/)
cd src-tauri
cargo fmt --check
cargo clippy --locked --all-targets -- -D warnings
cargo test --locked
cargo deny check
```
