@~/.claude/facon-de-travailler.md

# Shiori

Lecteur Windows ultra-rapide de bandes dessinées, mangas, dossiers d'images (PNG, JPEG, WebP, AVIF, GIFs animés) et archives, avec navigation par chapitres, favoris et gestion de dossiers.

## Ce projet

- **Tickets** : tableau Todoom « Shiori », cartes SHI-1, SHI-2…
- **Dépôt** : https://github.com/mehdiAberkane/shiori (GitHub, public), branche principale `main`.
- **PR/MR** : `gh pr create` vers `main`, en fusion automatique quand la CI est verte.
  Checks obligatoires sur `main` : `checks`, `gitleaks`, `workflows` (Zizmor), `dependency-review` et les trois analyses CodeQL (`analyze (javascript-typescript)`, `analyze (rust)`, `analyze (actions)`). Renommer un de ces jobs ou modifier la matrice CodeQL oblige à mettre à jour la protection de `main`. Les jobs `sbom` (CycloneDX) et `installer` (artefact `.msi`/`.exe` d'essai sur push vers `main`) ne bloquent pas les PR.
- **Techno** : Tauri v2 (Rust, édition 2024) + React 19 + TypeScript 6 + Vite 8 + Tailwind CSS v4.

## Commandes

- Installer : `npm install`
- Tests & couverture : `npm run test:coverage` (seuils dans `vitest.config.ts`), puis `cargo test --locked` dans `src-tauri`
- Typage : `npm run typecheck`
- Build frontend : `npm run build`
- Lint / format : `npm run lint`, puis dans `src-tauri` : `cargo fmt --check` et `cargo clippy --locked --all-targets -- -D warnings`
- Audit dépendances & licences : `npm audit --audit-level=high`, `npm run release:check`, puis dans `src-tauri` : `cargo deny --locked check` (`src-tauri/deny.toml`)
- Lancer en local (aperçu web sans bloquer le PC) : `npm run dev` (http://localhost:1420, avec backend simulé hors Tauri)
- Lancer l'application native : `npm run tauri dev`
- Préparer une version : `npm run release:bump <X.Y.Z>` (puis tag `vX.Y.Z` qui déclenche `release.yml` : installeurs `.exe`/`.msi`, `SHA256SUMS.txt` et SBOM CycloneDX).

## À savoir

- **Sécurité IPC (zéro chemin libre)** : l'interface ne transmet jamais de chemins arbitraires (`Path`, `PathBuf`) vers Rust. Les dossiers racines sont choisis via un dialogue natif côté Rust (ou glisser-déposer natif), et toutes les commandes manipulent des identifiants d'index vérifiés sous les racines autorisées.
- **Build avant Rust** : sur un clone neuf, lance `npm run build` avant `cargo clippy` ou `cargo test` pour que `dist/` existe pour `tauri::generate_context!()`.
- **Aperçu navigateur** : chaque nouvelle commande Rust doit disposer de son équivalent simulé côté frontend en mode dev navigateur afin de pouvoir vérifier l'interface sans prendre le contrôle de l'écran du PC.
- **Mesure des performances** : `[profile.dev.package."*"]` compile les dépendances Rust en `opt-level = 3` dès `npm run tauri dev` pour garder le décodage d'images fluide, mais le ressenti final de performance (LTO, `codegen-units = 1`, code applicatif optimisé) se juge toujours sur un build release (`npm run tauri build`) ou sur l'installeur produit par la CI.
