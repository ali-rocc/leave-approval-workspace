// Supavisor's shared transaction pooler cannot handle postgres.js pipelining.
// Keep these read batches sequential there, including inside write transactions.
// Persistent Docker/session connections can safely overlap independent reads.
type BatchResults<T extends readonly unknown[]> = {
  -readonly [K in keyof T]: Awaited<T[K]>;
};
export async function readBatch<T extends readonly unknown[]>(reads: {
  [K in keyof T]: () => T[K];
}): Promise<BatchResults<T>> {
  const value = process.env.SUPABASE_DATABASE_URL;
  let transactionPooler = false;
  if (value) {
    const url = new URL(value);
    transactionPooler =
      url.hostname.endsWith(".pooler.supabase.com") && url.port === "6543";
  }
  if (!transactionPooler)
    return Promise.all(reads.map((read) => read())) as Promise<BatchResults<T>>;
  const results: unknown[] = [];
  for (const read of reads) results.push(await read());
  return results as BatchResults<T>;
}
