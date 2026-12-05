import { useEffect, useState } from "react";
import { BookMarked } from "lucide-react";
import { type AppInfo, getAppInfo } from "./services/backend";

export function App() {
  const [info, setInfo] = useState<AppInfo | null>(null);

  useEffect(() => {
    let active = true;
    void getAppInfo().then((data) => {
      if (active) {
        setInfo(data);
      }
    });
    return () => {
      active = false;
    };
  }, []);

  return (
    <main className="flex min-h-screen flex-col items-center justify-center bg-zinc-950 px-6 text-zinc-100">
      <div className="max-w-lg rounded-2xl border border-zinc-800/80 bg-zinc-900/60 p-8 text-center shadow-2xl">
        <div className="mx-auto mb-4 flex h-14 w-14 items-center justify-center rounded-xl bg-rose-500/15 text-rose-400">
          <BookMarked className="h-7 w-7" aria-hidden="true" />
        </div>
        <h1 className="text-3xl font-semibold tracking-tight text-white">
          Shiori <span className="text-zinc-500">栞</span>
        </h1>
        <p className="mt-2 text-sm text-zinc-400">
          Lecteur rapide de mangas, bandes dessinées, dossiers d&apos;images et GIFs animés.
        </p>
        {info && (
          <div className="mt-6 flex flex-wrap items-center justify-center gap-2 text-xs text-zinc-400">
            <span className="rounded-full border border-zinc-700 bg-zinc-800/80 px-2.5 py-1 font-medium text-zinc-200">
              v{info.version}
            </span>
            {info.supportedFormats.map((ext) => (
              <span
                key={ext}
                className="rounded-md border border-zinc-800 bg-zinc-950/70 px-2 py-0.5 uppercase tracking-wider text-zinc-400"
              >
                {ext}
              </span>
            ))}
          </div>
        )}
      </div>
    </main>
  );
}

export default App;
