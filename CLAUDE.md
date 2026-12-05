@~/.claude/facon-de-travailler.md

# Shiori

Lecteur Windows ultra-rapide de bandes dessinées, mangas, dossiers d'images (PNG, JPEG, WebP, AVIF, GIFs animés) et archives, avec navigation par chapitres, favoris et gestion de dossiers.

## Ce projet

- **Tickets** : tableau Todoom « Shiori », cartes SHI-1, SHI-2…
- **Dépôt** : https://github.com/mehdiAberkane/shiori (GitHub, public), branche principale `main`.
- **PR/MR** : `gh pr create` vers `main`, en fusion automatique quand la CI est verte (CI obligatoire sur `main`, check `checks`).
- **Techno** : Tauri v2 (Rust, édition 2024) + React 19 + TypeScript 6 + Vite 8 + Tailwind CSS v4.

## Commandes

- Installer : `npm install`
- Tests : `npm test`, puis `cargo test` dans `src-tauri`
- Typage : `npm run typecheck`
- Build frontend : `npm run build`
- Lint / format : `npm run lint`, puis dans `src-tauri` : `cargo fmt --check` et `cargo clippy --all-targets -- -D warnings`
- Lancer en local (aperçu web sans bloquer le PC) : `npm run dev` (http://localhost:1420, avec backend simulé hors Tauri)
- Lancer l'application native : `npm run tauri dev`

## À savoir

- **Sécurité IPC (zéro chemin libre)** : l'interface ne transmet jamais de chemins arbitraires (`Path`, `PathBuf`) vers Rust. Les dossiers racines sont choisis via un dialogue natif côté Rust (ou glisser-déposer natif), et toutes les commandes manipulent des identifiants d'index vérifiés sous les racines autorisées.
- **Build avant Rust** : sur un clone neuf, lance `npm run build` avant `cargo clippy` ou `cargo test` pour que `dist/` existe pour `tauri::generate_context!()`.
- **Aperçu navigateur** : chaque nouvelle commande Rust doit disposer de son équivalent simulé côté frontend en mode dev navigateur afin de pouvoir vérifier l'interface sans prendre le contrôle de l'écran du PC.
