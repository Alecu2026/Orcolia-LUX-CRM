import "server-only";
import { MongoClient, type Collection, type Db, type Document } from "mongodb";

/**
 * Acces DIRECT la MongoDB (driverul oficial), pentru colecțiile integrării (`integration_*`), care nu sunt în schema Prisma:
 * cutia de intrare, datele păstrate, evidența contoarelor / antenelor. Aceeași bază ca Prisma (DATABASE_URL), un singur client pe proces,
 * cu puține conexiuni (Prisma își păstrează pool-ul lui). Scrierile cu `j: true` așteaptă jurnalul (durabil la cădere de server).
 */
const g = globalThis as unknown as { __mongoRaw?: { client: MongoClient | null; db: Promise<Db> | null } };
const st = () => (g.__mongoRaw ??= { client: null, db: null });

export function getDb(): Promise<Db> {
  const s = st();
  if (s.db) return s.db;
  const url = process.env.DATABASE_URL ?? "";
  if (!url) return Promise.reject(new Error("Lipsește DATABASE_URL."));
  const client = new MongoClient(url, { maxPoolSize: 8, minPoolSize: 0, retryWrites: true, serverSelectionTimeoutMS: 10_000 });
  s.client = client;
  s.db = client
    .connect()
    .then((c) => c.db())
    .catch((e) => {
      s.db = null; // următoarea cerere încearcă din nou
      s.client = null;
      throw e;
    });
  return s.db;
}

export async function col<T extends Document = Document>(name: string): Promise<Collection<T>> {
  return (await getDb()).collection<T>(name);
}
