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

All official Windows installers (`.exe` NSIS and `.msi`) and the CycloneDX SBOM published on GitHub Releases include:
- `SHA256SUMS.txt` checksums (and Minisign signature verification for in-app updates).
- Signed GitHub Actions SLSA build provenance attestations verifiable via `gh attestation verify`.
