// AS-05 policy: tolerate bounded main advancement after a recorded CURRENT_WORK refresh.
// This does not relax AS-03/AS-04 ancestry checks or any release/security workflow.
export const AS05_MAX_BEHIND = 20;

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
