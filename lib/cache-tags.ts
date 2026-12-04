import "server-only";
import { revalidateTag as nextRevalidateTag, unstable_cache, updateTag as nextUpdateTag } from "next/cache";
import { announce, stampOf } from "./cluster";

/**
 * Cache-ul de date al Next (`unstable_cache` + taguri) ține invalidările în memoria procesului care le face: în cluster, celelalte procese ar servi datele vechi până la `revalidate`.
 * De aceea cache-urile trec pe aici: marcajul comun al tagurilor intră în cheie, deci după o invalidare din ORICE proces toate recalculează. Fără pm2 marcajul e gol.
 * Folosește `sharedCache` / `updateTag` / `revalidateTag` de aici, nu direct din "next/cache".
 */
const topic = (tag: string) => `tag-${tag}`;

export function sharedCache<A extends unknown[], R>(fn: (...args: A) => Promise<R>, keyParts: string[], options: { tags: string[]; revalidate: number }): (...args: A) => Promise<R> {
  const cached = unstable_cache((_stamp: string, ...args: A) => fn(...args), keyParts, options);
  return (...args: A) => cached(options.tags.map((t) => stampOf(topic(t))).join("|"), ...args);
}

export function updateTag(tag: string): void {
  nextUpdateTag(tag);
  announce(topic(tag));
}

export function revalidateTag(tag: string, profile: Parameters<typeof nextRevalidateTag>[1]): void {
  nextRevalidateTag(tag, profile);
  announce(topic(tag));
}
