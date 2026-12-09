/**
 * utils/concurrency.ts
 *
 * Small helpers for bounding how many async tasks run at once.
 */

/**
 * Runs `tasks` with at most `concurrency` in flight at a time and returns their
 * results in input order. Rejects as soon as any task throws, like Promise.all.
 */
export async function runConcurrent<T>(tasks: (() => Promise<T>)[], concurrency: number): Promise<T[]> {
  const results: T[] = [];
  let index = 0;
  async function worker(): Promise<void> {
    while (index < tasks.length) {
      const i = index++;
      results[i] = await tasks[i]();
    }
  }
  await Promise.all(Array.from({ length: Math.max(1, Math.min(concurrency, tasks.length)) }, worker));
  return results;
}
