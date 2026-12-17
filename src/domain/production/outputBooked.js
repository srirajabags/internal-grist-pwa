// Has this job's output already been booked?
//
// Completing a job is several writes: the output first, then the flag that marks
// the job done. When the flag does not land -- the phone loses signal, the app is
// closed -- the job still looks open, and the operator fills in the output again.
// Job 167-1550 was booked twice that way, 20 minutes apart: double the sheets in
// the printing area and double the roll back, and a waste figure of -139 kg.
//
// So the job flag is not enough on its own: look for the output itself. Other
// writes also put an ADD on a job, and each comes as a pair with a LESS of the
// same item at the same moment -- a roll swapped out (back in, the other out) and
// finished stock collected from the shelf (out of the godown, into the printing
// area). An ADD with no such LESS beside it is output, or a roll handed back at
// the end of the run; either way, it means the job's completion was booked.
export const OUTPUT_BOOKED_SQL = `
    SELECT a.id AS id, a.Transaction_Time AS at
      FROM Inventory_Transactions a
     WHERE a.Production_Job = ?
       AND a.Transaction_Type = 'ADD'
       AND NOT EXISTS (
            SELECT 1 FROM Inventory_Transactions l
             WHERE l.Production_Job = a.Production_Job
               AND l.Transaction_Type = 'LESS'
               AND l.Item_ID = a.Item_ID
               AND abs(COALESCE(l.Transaction_Time, 0) - COALESCE(a.Transaction_Time, 0)) < 2)
     ORDER BY a.Transaction_Time
     LIMIT 1`;

// The first output row found, as { id, at } (at in epoch seconds), or null.
export const firstBooked = (records) => {
    const f = (records || [])[0]?.fields;
    return f && f.id ? { id: Number(f.id), at: Number(f.at) || null } : null;
};
