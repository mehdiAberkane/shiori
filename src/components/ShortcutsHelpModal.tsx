import { useEffect } from "react";
import { HelpCircle, X } from "lucide-react";
import {
  DEFAULT_SHORTCUTS,
  SHORTCUT_DEFINITIONS,
  type ShortcutMap,
  formatShortcutKey,
} from "../lib/customShortcuts";

interface ShortcutsHelpModalProps {
  open: boolean;
  onClose: () => void;
  customShortcuts?: Readonly<ShortcutMap>;
}

const STATIC_SHORTCUT_GROUPS: ReadonlyArray<{
  title: string;
  items: ReadonlyArray<{ keys: string; label: string }>;
}> = [
  {
    title: "Navigation & Recherche",
    items: [
      { keys: "Ctrl + K", label: "Ouvrir la palette de commandes / recherche globale" },
      { keys: "Ctrl + F", label: "Rechercher dans la bibliothèque active" },
      { keys: "Alt + ← / →", label: "Historique dossier précédent / suivant" },
      { keys: "Retour arrière", label: "Remonter au dossier parent" },
      { keys: "?", label: "Afficher l'aide des raccourcis clavier" },
    ],
  },
  {
    title: "Dossiers & Favoris",
    items: [
      { keys: "Ctrl + D", label: "Ajouter / retirer le dossier courant des favoris" },
      { keys: "Espace", label: "Aperçu rapide de l'image ou du dossier sélectionné" },
      { keys: "Ctrl + C / X / V", label: "Copier, couper et coller le dossier courant" },
      { keys: "Clic droit", label: "Menu contextuel du dossier (renommer, exporter, corbeille)" },
    ],
  },
];

export function ShortcutsHelpModal({
  open,
  onClose,
  customShortcuts = DEFAULT_SHORTCUTS,
}: ShortcutsHelpModalProps) {
  const viewerItems = [
    ...SHORTCUT_DEFINITIONS.map((def) => ({
      keys: formatShortcutKey(customShortcuts[def.action]),
      label: def.label,
    })),
    { keys: "1 / 2 / 3 / 4", label: "Ajuster : Écran, Largeur, Hauteur, 1:1" },
    { keys: "I", label: "Afficher / masquer les détails de l'image" },
    { keys: "Ctrl + Molette", label: "Zoom libre centré sur le pointeur" },
    { keys: "Échap", label: "Quitter le plein écran puis fermer la visionneuse" },
  ];
  const groups = [
    ...STATIC_SHORTCUT_GROUPS,
    { title: "Visionneuse", items: viewerItems },
  ];
  useEffect(() => {
    if (!open) return;
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.key === "Escape") {
        event.preventDefault();
        onClose();
      }
    };
    window.addEventListener("keydown", onKeyDown);
    return () => window.removeEventListener("keydown", onKeyDown);
  }, [open, onClose]);

  if (!open) return null;

  return (
    <div
      role="dialog"
      aria-modal="true"
      aria-label="Raccourcis clavier"
      className="fixed inset-0 z-50 flex items-center justify-center bg-black/70 p-4"
      onClick={(e) => {
        if (e.target === e.currentTarget) onClose();
      }}
    >
      <div className="w-full max-w-lg overflow-hidden rounded-2xl border border-zinc-800 bg-zinc-900 shadow-2xl">
        <div className="flex items-center justify-between border-b border-zinc-800 px-5 py-4">
          <div className="flex items-center gap-2">
            <HelpCircle className="h-5 w-5 text-rose-400" aria-hidden="true" />
            <h2 className="text-base font-semibold text-white">
              Raccourcis clavier
            </h2>
          </div>
          <button
            type="button"
            aria-label="Fermer l'aide des raccourcis"
            onClick={onClose}
            className="rounded-lg p-1.5 text-zinc-400 hover:bg-zinc-800 hover:text-zinc-100"
          >
            <X className="h-4 w-4" aria-hidden="true" />
          </button>
        </div>

        <div className="space-y-5 p-5">
          {groups.map((group) => (
            <section key={group.title} className="space-y-2">
              <h3 className="text-xs font-semibold tracking-wider text-zinc-400 uppercase">
                {group.title}
              </h3>
              <ul className="space-y-1.5">
                {group.items.map((item) => (
                  <li
                    key={`${group.title}-${item.label}`}
                    className="flex items-center justify-between gap-3 text-xs"
                  >
                    <span className="text-zinc-300">{item.label}</span>
                    <kbd className="shrink-0 rounded-md border border-zinc-700 bg-zinc-950 px-2 py-0.5 font-mono text-[11px] text-zinc-200">
                      {item.keys}
                    </kbd>
                  </li>
                ))}
              </ul>
            </section>
          ))}
        </div>
      </div>
    </div>
  );
}
