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
