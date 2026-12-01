// Guards against booking a roll below zero.
//
// Stock only counts acknowledged transactions, so a roll someone has just reduced
// still shows its full weight until the incharge signs the entry off. On 15 Oct
// nine rolls were reduced, still looked untouched two hours later, and were
// reduced again; others were reduced by hand after a production job had already
// taken them. Each one ended at minus its own weight. These helpers let the
// Reduce screen and the acknowledgement queue see what is already on its way out.

const num = (v) => (typeof v === 'number' ? v : Number(v) || 0);

// Below this a balance is rounding, not a shortfall: 0.0000001 kg is not stock.
export const ROLL_EPS = 0.001;

export const isRollType = (itype) => /ROLL/i.test(String(itype || ''));

// What a Reduce of `weight` kg would leave, counting the entries still waiting
// for acknowledgement. `pending` is every unacknowledged transaction of this roll
// at this godown, as { wkg } with the signed weight change.
export const reduceCheck = ({ ackedKg, pending = [], weight }) => {
    const pendingKg = pending.reduce((s, p) => s + num(p.wkg), 0);
    const onHand = num(ackedKg) + pendingKg;
    const left = onHand - num(weight);
    return {
        pendingKg,
        // What is really left once everything already booked goes through.
        onHand,
        left,
        // A roll cannot go below zero; anything past that is a second booking of
        // fabric that has already gone.
        over: num(weight) > 0 && left < -ROLL_EPS,
        maxKg: Math.max(onHand, 0)
    };
};

// For the acknowledgement queue: what each pending roll entry would leave the
// roll at once it, and every pending entry of that roll booked before it, is
// acknowledged -- the order the incharge works through them. Returns a Map of
// transaction id -> resulting kg, for the entries that would take a roll below
// zero only. A duplicate of an entry still in the queue is caught too: the
// first one brings the roll to zero, the second shows as the one going under.
//
// `txns` rows: { id, ts, itemRef, location, itype, ackedKg, wkg }. Entries in
// `skipIds` (rejected on screen) are left out, as if they had never been booked.
export const pendingRollShortfalls = (txns, skipIds = []) => {
    const skip = new Set(skipIds);
    const byRoll = new Map();
    for (const t of txns) {
        if (skip.has(t.id) || !isRollType(t.itype) || !num(t.itemRef)) continue;
        const key = `${num(t.itemRef)}|${t.location || ''}`;
        if (!byRoll.has(key)) byRoll.set(key, []);
        byRoll.get(key).push(t);
    }
    const out = new Map();
    for (const list of byRoll.values()) {
        list.sort((a, b) => (num(a.ts) - num(b.ts)) || (num(a.id) - num(b.id)));
        let bal = num(list[0].ackedKg);
        for (const t of list) {
            bal += num(t.wkg);
            if (num(t.wkg) < 0 && bal < -ROLL_EPS) out.set(t.id, Math.round(bal * 1000) / 1000);
        }
    }
    return out;
};

// Every movement of one roll at one godown, newest last, for the Reduce screen.
// Read fresh when the screen opens and again just before saving: the page's own
// figures are only as current as its last refresh.
export const ROLL_ACTIVITY_SQL = `
    SELECT t.id AS id, t.Transaction_Time AS ts, t.Transaction_Type AS type,
           t.Weight_Change_Kg_ AS wkg, t.Incharge_Ack AS ack,
           t.Production_Job AS jobId, j.Job_ID AS jobName, tm.Name AS who
    FROM Inventory_Transactions t
    LEFT JOIN Factory_Production_Jobs j ON j.id = t.Production_Job
    LEFT JOIN Team tm ON tm.id = t.Created_by
    WHERE t.Item_ID = ? AND t.Location = ?
    ORDER BY t.Transaction_Time, t.id`;

const acked = (v) => v === true || v === 1 || v === '1' || v === 'true';

// Splits a roll's movements into what counts (acknowledged), what is still in
// the queue, and the production jobs that have taken it out.
export const summariseRollActivity = (rows) => {
    const ackedKg = rows.filter((r) => acked(r.ack)).reduce((s, r) => s + num(r.wkg), 0);
    const pending = rows.filter((r) => !acked(r.ack));
    const jobIssues = rows.filter((r) => num(r.jobId) > 0 && num(r.wkg) < 0);
    return { ackedKg, pending, jobIssues };
};

// "15 Oct, 9:51 am" in India time, for naming an earlier entry.
export const whenText = (ts) => {
    const d = new Date(num(ts) * 1000);
    if (!num(ts) || isNaN(d.getTime())) return '';
    return d.toLocaleString('en-IN', {
        timeZone: 'Asia/Kolkata', day: 'numeric', month: 'short', hour: 'numeric', minute: '2-digit', hour12: true
    });
};

// Rolls whose acknowledged balance is below zero, from the Rolls Inventory rows
// ({ avail, itype }). Their total is what the stock figures quietly drop.
export const rollsBelowZero = (rows) => rows.filter((r) => isRollType(r.itype) && num(r.avail) < -ROLL_EPS);
