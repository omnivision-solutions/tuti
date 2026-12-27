/**
 * What a source reads whole (a list with no order or cursor an import can go on from), by a name of its own, kept for
 * the import's next pages, each of which connects again: for one run of it (imports.ts importStep: ten minutes, and its
 * last page) and gone with it, so nothing one project's key read outlives the run or reaches another's. A read that
 * fails isn't kept.
 *
 * What a kept list says of who may see something is a run old at most: something rejected or taken down in the source
 * meanwhile still comes as it was. It was public there till then; what's still waiting for approval says so on the list
 * itself (Nolt's), and stays out. Never keep a list where what's missing decides that (UserJot's approvals), nor one
 * that reads afresh for little more (Frill's ideas).
 */
export type Keep = <T>(name: string, read: () => Promise<T>) => Promise<T>;

export function keeper(): Keep {
  const kept = new Map<string, Promise<unknown>>();
  return <T>(name: string, read: () => Promise<T>) => {
    const known = kept.get(name) as Promise<T> | undefined;
    if (known) {
      return known;
    }
    const reading = read();
    kept.set(name, reading);
    reading.catch(() => kept.delete(name));
    return reading;
  };
}

/** A kept list needs more than one page's time to read: the run's next try goes on from where it got to (importPage). */
export class StillReading extends Error {}
