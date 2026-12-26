"use client";

import { useEffect, useState } from "react";
import { loadProviderChoice, saveProviderChoice } from "../lib/providerChoice.js";

export default function ProviderPicker({ disabled = false }) {
  const [providers, setProviders] = useState([]);
  const [selected, setSelected] = useState("");
  const [error, setError] = useState("");

  useEffect(() => {
    let alive = true;
    (async () => {
      try {
        const res = await fetch("/api/providers");
        if (!res.ok) throw new Error(`Request failed: ${res.status}`);
        const data = await res.json();
        if (!alive) return;
        const usable = data.providers.filter((provider) => provider.available);
        const saved = loadProviderChoice();
        // The saved provider's key may have been removed since the last visit.
        const choice = usable.find((provider) => provider.id === saved) || usable[0];
        setProviders(data.providers);
        if (choice) {
          setSelected(choice.id);
          saveProviderChoice(choice.id);
        } else {
          setError("Add an API key to .env.local, then restart the server.");
        }
      } catch {
        if (alive) setError("Could not load the AI providers.");
      }
    })();
    return () => {
      alive = false;
    };
  }, []);

  function handleChange(event) {
    setSelected(event.target.value);
    saveProviderChoice(event.target.value);
  }

  return (
    <div className="grid min-w-0 max-w-full grid-cols-[minmax(0,1fr)] gap-1 text-sm">
      <label className="flex items-center gap-3 font-medium">
        <span className="whitespace-nowrap">AI provider</span>
        <select
          value={selected}
          onChange={handleChange}
          disabled={disabled || !selected}
          className="min-w-0 flex-1 rounded-xl border border-border bg-white/80 px-3 py-2 text-sm shadow-soft outline-none transition focus:border-accent disabled:cursor-not-allowed disabled:opacity-60"
        >
          {!selected ? <option value="">{error ? "None available" : "Loading..."}</option> : null}
          {providers.map((provider) => (
            <option key={provider.id} value={provider.id} disabled={!provider.available}>
              {provider.available
                ? `${provider.label} (${provider.model.split("/").pop()})`
                : `${provider.label} (needs ${provider.apiKeyEnv})`}
            </option>
          ))}
        </select>
      </label>
      {error ? <p className="text-xs text-muted">{error}</p> : null}
    </div>
  );
}
