// The AI provider picked by the user, kept in localStorage so every request uses it.
const STORAGE_KEY = "builder:provider";

export function loadProviderChoice() {
  if (typeof window === "undefined") return null;
  return window.localStorage.getItem(STORAGE_KEY);
}

export function saveProviderChoice(providerId) {
  window.localStorage.setItem(STORAGE_KEY, providerId);
}
