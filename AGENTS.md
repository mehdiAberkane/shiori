# Shiori — Guide pour les agents

Ce projet suit les règles communes définies dans `~/.claude/facon-de-travailler.md` et détaillées dans [CLAUDE.md](./CLAUDE.md).

## Résumé rapide

- **Tableau Todoom** : `Shiori` (clé `SHI`). Ne traiter que les cartes de la colonne **« À faire »** (jamais « Backlog »), utiliser `todoom` ou le MCP `todoom`, et livrer en **« A verifier »** avec un commentaire `## Fait` / `## Testé` / `## À vérifier`.
- **Git & CI** : une branche par ticket (`todoom branch <REF> --save`), une PR vers `main` avec fusion automatique (`gh pr merge --auto --squash --delete-branch`), CI verte obligatoire avant clôture.
- **Langue** : échanges, tickets et interface utilisateur en **français** ; code, commentaires de code, commits et titres de PR en **anglais**.
- **Sécurité** : dépôt GitHub public — aucun chemin personnel commité, aucun chemin brut envoyé par le frontend vers les commandes Tauri Rust (utiliser des identifiants d'index), CSP stricte et permissions explicites dans `src-tauri/build.rs` et `src-tauri/capabilities/default.json`.
