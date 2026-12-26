import { formatItalianAddressLabel, italianAddressTypeScore, normalizeGeoText } from './italian-geo';

export async function searchItalianPlaces(query: string, signal: AbortSignal): Promise<string[]> {
  const params = new URLSearchParams({ q: query, format: 'jsonv2', limit: '7', countrycodes: 'it', addressdetails: '1' });
  const res = await fetch(`https://nominatim.openstreetmap.org/search?${params}`, { headers: { 'Accept-Language': 'it' }, signal });
  if (!res.ok) throw new Error('Ricerca località non disponibile');
  const ranked = new Map<string, { label: string; score: number }>();
  const term = normalizeGeoText(query);
  for (const row of await res.json()) {
    let label = formatItalianAddressLabel(row, normalizeGeoText);
    const name = String(row.name || '').trim();
    const type = String(row.addresstype || row.type || '').toLowerCase();
    // La risposta può indicare il Comune nell'indirizzo e la frazione solo nel nome.
    if (name && ['village', 'town', 'hamlet', 'locality', 'suburb', 'quarter', 'neighbourhood'].includes(type)
        && !label.split(',').some(part => normalizeGeoText(part) === normalizeGeoText(name))) {
      label = `${name}, ${label}`;
    }
    const key = normalizeGeoText(label);
    if (!key || ranked.has(key)) continue;
    const score = italianAddressTypeScore(type) + Math.max(0, Math.min(30, Number(row.importance || 0) * 30))
      + (key.startsWith(term) ? 40 : key.includes(term) ? 20 : 0);
    ranked.set(key, { label, score });
  }
  return [...ranked.values()].sort((a, b) => b.score - a.score).map(item => item.label);
}
