/**
 * Random choices that repeat exactly for the same seed (mulberry32), so a failing randomized test
 * can be run again from the seed it reports.
 */
export function seededRandom(seed: number) {
  let state = seed >>> 0;
  /** At least 0 and less than 1. */
  const fraction = () => {
    state = (state + 0x6d2b79f5) >>> 0;
    let mixed = state;
    mixed = Math.imul(mixed ^ (mixed >>> 15), mixed | 1);
    mixed ^= mixed + Math.imul(mixed ^ (mixed >>> 7), mixed | 61);
    return ((mixed ^ (mixed >>> 14)) >>> 0) / 4_294_967_296;
  };
  /** A whole number from min to max, both included. */
  const integer = (min: number, max: number) => min + Math.floor(fraction() * (max - min + 1));
  const chance = (probability: number) => fraction() < probability;
  const pick = <T>(items: readonly T[]): T => items[integer(0, items.length - 1)];
  return { integer, chance, pick };
}

export type SeededRandom = ReturnType<typeof seededRandom>;
