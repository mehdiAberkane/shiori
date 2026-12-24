# Security Policy

## Supported Versions

Security fixes are released for the latest minor version of Shiori on Windows (`main` branch and latest GitHub Release).

## Reporting a Vulnerability

Please **do not** open a public GitHub issue for security vulnerabilities.

Instead, use GitHub's **Private Vulnerability Reporting** feature on this repository:

- Navigate to the **Security** tab -> **Advisories** -> **Report a vulnerability** (`https://github.com/mehdiAberkane/shiori/security/advisories/new`).

Please include:
- A clear description of the vulnerability and its potential impact.
- Reproduction steps or a minimal proof-of-concept (e.g., crafted archive, image, or IPC call).
- The version of Shiori and Windows you tested on.

You will receive an initial acknowledgement within **7 days**, and we will coordinate a fix and disclosure timeline with you.

## Verifying Official Releases

All official Windows installers (`.exe` NSIS and `.msi`) and the CycloneDX SBOM (`Shiori_<version>_sbom.cdx.json`) published on GitHub Releases include:
- `SHA256SUMS.txt` checksums covering the `.exe`, `.msi`, and SBOM, signed as `SHA256SUMS.txt.minisig`.
- Minisign verification (requires **minisign 2.x**) against Shiori's official release public key:

```bash
minisign -Vm SHA256SUMS.txt -P U0wmizR3SYD6so/piyrNioSx9+Uw+lROT1Ptz+eRK2ai3i6hd3BoYw6T
```

- Signed GitHub Actions SLSA build provenance attestations verifiable via `gh attestation verify`.
