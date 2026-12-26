// Finding a beach by typing: its name, its town, the bay it is on, its region or an Australian postcode. Everything is
// already in the page, so nothing typed here is sent anywhere. (A US ZIP code is looked up by the picker instead.)

import type { AustralianBeach } from "./australia";
import { STATIONS, type Station } from "./stations";

/** Lower-case words of letters and digits; an apostrophe joins its word, so "O'Hara" is found by "ohara". */
const words = (text: string): string[] =>
  text
    .normalize("NFD")
    .replace(/[̀-ͯ'’]/g, "")
    .toLowerCase()
    .split(/[^a-z0-9]+/)
    .filter(Boolean);

/** What a beach is known by, nearest to it first: its name, its town, its other names and towns, bay and postcode, its region. */
const ENTRIES = STATIONS.map((beach) => {
  const { town = "", postcode = "", bay = "", alsoKnownBy = [] } = beach as Partial<AustralianBeach>;
  return { beach, known: [beach.label, town, [...alsoKnownBy, bay, postcode].join(" "), beach.region].map(words) };
});

/**
 * How well a beach answers: 0 when its name starts with the query, then by how far out the search has to look for
 * every word of it. Null when one is not found at all.
 */
function rank(known: string[][], query: string[]): number | null {
  if (known[0]!.join(" ").startsWith(query.join(" "))) return 0;
  const reach = known.findIndex((_, i) => {
    const within = known.slice(0, i + 1).flat();
    return query.every((word) => within.some((candidate) => candidate.startsWith(word)));
  });
  return reach === -1 ? null : reach + 1;
}

/** The beaches a query names, best first, then in the list's own order along the coast. */
export function searchBeaches(query: string): Station[] {
  const wanted = words(query);
  if (wanted.length === 0) return [];
  return ENTRIES.map(({ beach, known }) => ({ beach, rank: rank(known, wanted) }))
    .filter((match) => match.rank !== null)
    .sort((a, b) => a.rank! - b.rank!)
    .map((match) => match.beach);
}
