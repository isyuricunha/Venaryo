// Cache ordinary playback normally, but never let a past named descriptor
// substitute for the exact server decision required by a new handoff.
const reads = new WeakMap<object, number>();
let ordinal = 0;

export function recoveryQueryScope(
  handoff?: object,
  sourceId?: string
): number | undefined {
  if (!handoff || !sourceId) return;
  const previous = reads.get(handoff);
  if (previous !== undefined) return previous;
  const scope = ++ordinal;
  reads.set(handoff, scope);
  return scope;
}
