/** Exact comparison for plain tick evidence (records, dense arrays and scalars).
 * Includes optional fields, -0 and NaN; JSON stringification loses those
 * distinctions. Maps and Sets must be compared separately by their owners. */
export function sameEvidenceValue(expected: unknown, observed: unknown): boolean {
  if (Object.is(expected, observed)) return true;
  if (Array.isArray(expected) || Array.isArray(observed)) {
    return Array.isArray(expected) && Array.isArray(observed) &&
      expected.length === observed.length &&
      expected.every((item, index) => sameEvidenceValue(item, observed[index]));
  }
  if (expected === null || observed === null ||
      typeof expected !== "object" || typeof observed !== "object") return false;
  const first = expected as Record<string, unknown>;
  const second = observed as Record<string, unknown>;
  const keys = Object.keys(first);
  return keys.length === Object.keys(second).length &&
    keys.every(key => Object.prototype.hasOwnProperty.call(second, key) &&
      sameEvidenceValue(first[key], second[key]));
}
