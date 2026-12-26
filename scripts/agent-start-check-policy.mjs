// AS-05 policy: CURRENT_WORK must stay within two commits of main.
// Refresh the recorded SHA; never widen this gate to accommodate stale documentation.
export const AS05_MAX_BEHIND = 2;

export function evaluateAs05Behind(behind, maxBehind = AS05_MAX_BEHIND) {
  const valid = Number.isSafeInteger(behind) && behind >= 0 &&
    Number.isSafeInteger(maxBehind) && maxBehind >= 0;
  return {
    ok: valid && behind <= maxBehind,
    valid,
    behind,
    maxBehind,
  };
}
