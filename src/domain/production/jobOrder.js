// Jobs in a batch run narrow roll to wide roll. The floor changes rolls on the
// machine in that order, so the list, the report and the job numbers all follow it.
//
// A job with no width (nothing assigned yet) goes last rather than first: it is
// the one the floor cannot start anyway.
export const rollWidthOf = (width) => {
    const w = parseFloat(String(width ?? '').replace(/["″]/g, ''));
    return Number.isFinite(w) && w > 0 ? w : Infinity;
};

const idOf = (v) => (Number.isFinite(Number(v)) ? Number(v) : 0);

// Narrowest roll first; same width keeps the order the jobs were made in.
export const byRollWidth = (a, b) => {
    const wa = rollWidthOf(a?.width);
    const wb = rollWidthOf(b?.width);
    if (wa !== wb) return wa === Infinity ? 1 : wb === Infinity ? -1 : wa - wb;
    return idOf(a?.id) - idOf(b?.id);
};
