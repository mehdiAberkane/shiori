# Shiori (栞)

Fast Windows desktop reader for manga, comics, image folders, and animated GIFs, built with **Tauri v2 (Rust)** and **React 19 + TypeScript + Tailwind CSS v4**.

## Requirements

- **Node.js** 22+
- **Rust** stable (`rustfmt`, `clippy`)

## Getting Started

```bash
# Install dependencies
npm install

# Start frontend preview in browser (with mock backend)
npm run dev

# Start native Windows desktop app in development
npm run tauri dev
```

## Checks & Tests

```bash
# Frontend checks
npm run typecheck
npm run lint
npm test
npm run build

# Rust checks (inside src-tauri/)
cd src-tauri
cargo fmt --check
cargo clippy --all-targets -- -D warnings
cargo test
```

## Verifying Releases (Provenance & Checksums)

Every Windows release (`v0.6.0` and later) publishes signed SLSA build provenance attestations via GitHub Actions for the NSIS `.exe` installer, the `.msi` installer, and the CycloneDX SBOM.

Verify any downloaded release artifact with the [GitHub CLI](https://cli.github.com/):

```bash
gh attestation verify Shiori_<version>_x64-setup.exe --repo mehdiAberkane/shiori
gh attestation verify Shiori_<version>_x64_en-US.msi --repo mehdiAberkane/shiori
gh attestation verify Shiori_<version>_sbom.cdx.json --repo mehdiAberkane/shiori
```

You can also verify the SHA-256 digest against `SHA256SUMS.txt` on PowerShell:

```powershell
Get-FileHash .\Shiori_<version>_x64-setup.exe -Algorithm SHA256
```
