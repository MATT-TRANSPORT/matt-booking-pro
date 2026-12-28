export type AddressSuggestion = { placeId?: string; text?: string };

// Match full addresses only: punctuation, optional street prefix and Polish
// country suffix may differ, but house number and locality must be present.
// Never pick the first or the only partial suggestion.
function norm(value: string) {
  return value.normalize("NFKC").toLowerCase().normalize("NFD")
    .replace(/\p{M}/gu, "").replace(/ł/g, "l")
    .replace(/(?:^|[\s,])(?:ulica\s+|ul\.\s*|ul\s+)/g, " ")
    .replace(/,/g, " ").replace(/\s+/g, " ").trim();
}

function withoutPoland(value: string) {
  return value.trim().replace(/(?:,\s*|\s+)(?:polska|poland)\s*$/i, "").trim();
}

function explicitlyNumberedStreet(street: string) {
  // A postal code, city name, business name or bare street isn't enough.
  return /\p{L}/u.test(street) && /\s\d{1,5}[a-z]?(?:[\/-]\d{1,5}[a-z]?)?$/i.test(street.trim());
}

export function exactAddressSuggestion(query: string, suggestions: AddressSuggestion[]): AddressSuggestion | null {
  const typed = norm(withoutPoland(query));
  if (!typed) return null;
  const matches = new Map<string, AddressSuggestion>();
  for (const suggestion of suggestions) {
    if (!suggestion.placeId || !suggestion.text) continue;
    const parts = withoutPoland(suggestion.text).split(",").map(s => s.trim()).filter(Boolean);
    if (parts.length !== 2 || !explicitlyNumberedStreet(parts[0]) || !/\p{L}/u.test(parts[1])) continue;
    const [street, locality] = parts;
    const alternatives = [norm(street + " " + locality), norm(locality + " " + street)];
    // Do not ignore a postcode if the customer explicitly supplied one.
    if (!/\b\d{2}-\d{3}\b/.test(query) && /^\d{2}-\d{3}\s+/.test(locality)) {
      const city = locality.replace(/^\d{2}-\d{3}\s+/, "");
      alternatives.push(norm(street + " " + city), norm(city + " " + street));
    }
    if (alternatives.includes(typed)) matches.set(suggestion.placeId, suggestion);
  }
  return matches.size === 1 ? matches.values().next().value ?? null : null;
}
