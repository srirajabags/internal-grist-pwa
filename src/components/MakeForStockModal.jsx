import React, { useEffect, useMemo, useState } from 'react';
import { X, Plus, Trash2, Loader2, AlertTriangle, Warehouse } from 'lucide-react';
import Button from './Button';
import WriteFailureModal from './WriteFailureModal';
import { writableRecords } from '../grist/gristWrites';
import { newJournal } from '../grist/writeJournal';
import { planStockBatch, kgPerBundle, ROLLS_PER_PASS, HANDLE_MACHINE_INCHES } from '../domain/production/stockJobs';

// Readymade handles made for the bags godown, with no order behind them (user,
// 14 Dec 2026). One ROLLS TO HANDLES batch with ONE job holding every colour, so
// the 60" machine runs thirty 2" rolls side by side: the app runs a batch's jobs
// one at a time, and a job per colour would leave the machine nearly empty (user:
// "all 60 inch should be covered on machine"). The floor then runs it like any
// other job -- collect the rolls, cut, complete -- and the handles go to the bags
// godown, each colour under its own item.
const DOC_ID = '8vRFY3UUf4spJroktByH4u';
const BATCH_TYPE = 'ROLLS TO HANDLES';

const num = (v) => (typeof v === 'number' ? v : Number(v) || 0);
const kgText = (kg) => `${(Math.round(num(kg) * 10) / 10).toLocaleString('en-IN')} kg`;
const titleCase = (s) => String(s ?? '').toLowerCase().replace(/\b\w/g, (c) => c.toUpperCase());

// Every 2" handle roll on the rolls godown shelf, signed for and not on an open job.
const ROLLS_SQL = `
    WITH open_items AS (
        SELECT DISTINCT e.value AS item_id
        FROM Factory_Production_Jobs j, json_each(COALESCE(j.Inventory_Items, '[]')) e
        WHERE COALESCE(j.Production_Completed, 0) = 0
    )
    SELECT i.id AS id, i.Item_ID AS name, c.Colour AS colour, c.GSM AS gsm,
           ROUND(s.Available_Weight_Kg_, 2) AS kg,
           (SELECT MIN(t.Transaction_Time) FROM Inventory_Transactions t
             WHERE t.Item_ID = i.id AND t.Transaction_Type = 'NEW STOCK') AS intakeAt
    FROM Inventory_Transactions_summary_Incharge_Ack_Item_Code_Item_ID_Location s
    JOIN Inventory_Items i ON i.id = s.Item_ID
    JOIN Inventory_Item_Codes c ON c.id = i.Item_Code
    WHERE c.Type = 'ROLL' AND c.Material = 'NW REGULAR' AND CAST(c.Width_Inches_ AS REAL) = 2
      AND s.Location = 'ROLLS GODOWN' AND s.Incharge_Ack = 1 AND s.Available_Weight_Kg_ > 0.5
      AND i.id NOT IN (SELECT item_id FROM open_items)`;

// The handle articles the godown already keeps, so a line whose handle has no item
// yet is named before the job is made rather than when it is completed.
const HANDLE_CODES_SQL = `
    SELECT c.Colour AS colour, c.GSM AS gsm, COUNT(i.id) AS items
    FROM Inventory_Item_Codes c LEFT JOIN Inventory_Items i ON i.Item_Code = c.id
    WHERE c.Type = 'READYMADE HANDLE' AND c.Material = 'NW REGULAR'
    GROUP BY c.Colour, c.GSM`;

const blankLine = () => ({ key: Math.random().toString(36).slice(2), colour: '', gsm: '', bundles: '' });

const MakeForStockModal = ({ getHeaders, getUrl, onClose, onCreated }) => {
    const [rolls, setRolls] = useState(null);
    const [handleCodes, setHandleCodes] = useState(new Set());
    const [error, setError] = useState(null);
    const [lines, setLines] = useState([blankLine()]);
    const [saving, setSaving] = useState(false);
    // Add rolls of the listed colours until the machine is covered.
    const [fill, setFill] = useState(false);
    const [failure, setFailure] = useState(null);

    const sql = async (query) => {
        const headers = await getHeaders();
        const res = await fetch(getUrl(`/api/docs/${DOC_ID}/sql`), {
            method: 'POST',
            headers: { ...headers, 'Content-Type': 'application/json' },
            body: JSON.stringify({ sql: query, args: [] })
        });
        if (!res.ok) throw new Error(`Could not read the rolls (${res.status}).`);
        return ((await res.json()).records || []).map((r) => r.fields);
    };

    useEffect(() => {
        (async () => {
            try {
                const [r, codes] = await Promise.all([sql(ROLLS_SQL), sql(HANDLE_CODES_SQL)]);
                setRolls(r);
                setHandleCodes(new Set(codes.filter((c) => num(c.items) > 0)
                    .map((c) => `${String(c.colour).toUpperCase()}|${num(c.gsm)}`)));
            } catch (err) {
                setError(err.message || String(err));
            }
        })();
        // eslint-disable-next-line react-hooks/exhaustive-deps
    }, []);

    // Colours with a roll on the shelf, each with the weights it comes in and the kg.
    const shelf = useMemo(() => {
        const byColour = new Map();
        for (const r of rolls || []) {
            const c = String(r.colour || '').toUpperCase();
            if (!byColour.has(c)) byColour.set(c, new Map());
            const g = byColour.get(c);
            const gsm = String(num(r.gsm));
            g.set(gsm, (g.get(gsm) || 0) + num(r.kg));
        }
        return byColour;
    }, [rolls]);
    const colours = [...shelf.keys()].sort();

    const batch = useMemo(() => planStockBatch(
        lines.filter((l) => l.colour && l.gsm && num(l.bundles) > 0),
        rolls || [],
        { fill }
    ), [lines, rolls, fill]);
    const plan = batch.lines;
    const planFor = (key) => plan.find((p) => p.key === key);
    const ready = plan.filter((p) => p.canMake > 0);
    const totalBundles = ready.reduce((t, p) => t + p.canMake, 0);
    const rollsShort = Math.max(ROLLS_PER_PASS - batch.rollCount, 0);

    const setLine = (key, patch) => setLines((ls) => ls.map((l) => (l.key === key ? { ...l, ...patch } : l)));

    const create = async () => {
        setSaving(true);
        const journal = newJournal();
        try {
            const headers = await getHeaders();
            const post = async (table, records) => {
                const res = await fetch(getUrl(`/api/docs/${DOC_ID}/tables/${table}/records`), {
                    method: 'POST',
                    headers: { ...headers, 'Content-Type': 'application/json' },
                    body: JSON.stringify({ records: writableRecords(table, records) })
                });
                if (!res.ok) throw new Error(`Creating ${table} failed (${res.status}): ${await res.text().catch(() => '')}`);
                return (await res.json()).records || [];
            };
            const today = new Date(new Date().toLocaleDateString('en-CA')).getTime() / 1000;
            const [made] = await journal.run('Create the ROLLS TO HANDLES batch for stock',
                () => post('Factory_Production_Job_Batches', [{ fields: { Type: BATCH_TYPE, Date: today } }]));
            // One job for every colour, so all the rolls go on the machine together.
            await journal.run('Create the stock job', () => post('Factory_Production_Jobs', [{
                fields: {
                    Factory_Production_Job_Batch: made.id,
                    Inventory_Items: ['L', ...ready.flatMap((p) => p.rolls.map((r) => num(r.id)))],
                    // Exactly the targets: no order to allow misprints for.
                    Job_Overage: 0,
                    Stock_Lines: JSON.stringify(ready.map((p) => ({ colour: p.colour, gsm: num(p.gsm), bundles: p.canMake })))
                }
            }]));
            onCreated();
        } catch (err) {
            setFailure({ title: 'Making the stock batch did not finish', error: err.message || String(err), steps: journal.steps });
        } finally {
            setSaving(false);
        }
    };

    const input = 'border border-slate-200 rounded-lg px-2 py-2 text-sm bg-white min-w-0';

    return (
        <div className="fixed inset-0 bg-black/60 flex items-end sm:items-center justify-center z-50 sm:p-4" onClick={onClose}>
            <div className="bg-white w-full sm:max-w-xl rounded-t-2xl sm:rounded-2xl shadow-xl max-h-[92vh] flex flex-col" onClick={(e) => e.stopPropagation()}>
                <div className="px-4 pt-4 pb-3 border-b border-slate-100 flex items-start gap-3">
                    <div className="w-9 h-9 rounded-lg bg-amber-100 text-amber-700 flex items-center justify-center shrink-0"><Warehouse size={18} /></div>
                    <div className="min-w-0 flex-1">
                        <h2 className="font-bold text-slate-800">Make handles for stock</h2>
                        <p className="text-xs text-slate-500">Readymade handles (2″ × 13″) for the bags godown, without orders. All colours run together as one job.</p>
                    </div>
                    <button type="button" onClick={onClose} className="p-1 rounded hover:bg-slate-100" aria-label="Close"><X size={18} /></button>
                </div>

                <div className="p-4 space-y-3 overflow-y-auto">
                    {error && <p className="text-sm text-red-600">{error}</p>}
                    {rolls == null && !error && (
                        <p className="text-sm text-slate-500 flex items-center gap-2"><Loader2 size={16} className="animate-spin" /> Reading the 2″ rolls…</p>
                    )}
                    {rolls != null && lines.map((l) => {
                        const p = planFor(l.key);
                        const gsms = l.colour ? [...(shelf.get(l.colour)?.keys() || [])].sort() : [];
                        const noItem = p && !handleCodes.has(`${p.colour}|${num(p.gsm)}`);
                        return (
                            <div key={l.key} className="rounded-lg border border-slate-200 p-3 space-y-2">
                                <div className="grid grid-cols-[1fr_auto_auto_auto] gap-2 items-center">
                                    <select id={`stock-colour-${l.key}`} aria-label="Colour" value={l.colour} className={input}
                                        onChange={(e) => {
                                            const c = e.target.value;
                                            const only = [...(shelf.get(c)?.keys() || [])];
                                            setLine(l.key, { colour: c, gsm: only.length === 1 ? only[0] : '' });
                                        }}>
                                        <option value="">Colour</option>
                                        {colours.map((c) => <option key={c} value={c}>{titleCase(c)}</option>)}
                                    </select>
                                    <select id={`stock-gsm-${l.key}`} aria-label="GSM" value={l.gsm} className={`${input} w-24`}
                                        onChange={(e) => setLine(l.key, { gsm: e.target.value })} disabled={!l.colour}>
                                        <option value="">GSM</option>
                                        {gsms.map((g) => <option key={g} value={g}>{g} GSM</option>)}
                                    </select>
                                    <input id={`stock-bundles-${l.key}`} aria-label="Bundles" inputMode="numeric" placeholder="Bundles" value={l.bundles}
                                        onChange={(e) => setLine(l.key, { bundles: e.target.value.replace(/[^\d]/g, '') })}
                                        className={`${input} w-24 text-right tabular-nums`} />
                                    <button type="button" onClick={() => setLines((ls) => (ls.length > 1 ? ls.filter((x) => x.key !== l.key) : [blankLine()]))}
                                        className="p-2 text-slate-400 hover:text-red-600" aria-label="Remove this colour"><Trash2 size={16} /></button>
                                </div>
                                {l.colour && l.gsm && (
                                    <p className="text-xs text-slate-500 tabular-nums">
                                        On the shelf: {kgText(shelf.get(l.colour)?.get(l.gsm))} of {titleCase(l.colour)} {l.gsm} GSM 2″ roll
                                        · one bundle ≈ {kgPerBundle(l.gsm).toFixed(3)} kg
                                    </p>
                                )}
                                {p && (
                                    <div className="text-xs space-y-1">
                                        <p className="text-slate-600 tabular-nums">
                                            Needs about {kgText(p.needKg)} of roll · gets {p.rolls.length} roll{p.rolls.length === 1 ? '' : 's'} ({kgText(p.rollKg)})
                                            {p.rolls.length > 0 && <span className="text-slate-400"> · {p.rolls.map((r) => String(r.name).replace(/^ROLL_/, '')).join(', ')}</span>}
                                        </p>
                                        {p.added > 0 && (
                                            <p className="text-sky-700">Raised to {p.canMake} bundles to fill the machine (+{p.added}).</p>
                                        )}
                                        {p.short > 0 && (
                                            <p className="text-amber-700 flex items-start gap-1">
                                                <AlertTriangle size={13} className="mt-0.5 shrink-0" />
                                                {p.canMake > 0
                                                    ? `Not enough roll for ${p.bundles} bundles: the job will be made for ${p.canMake}.`
                                                    : 'No roll left for this colour and GSM: this line will be left out.'}
                                            </p>
                                        )}
                                        {noItem && p.canMake > 0 && (
                                            <p className="text-amber-700 flex items-start gap-1">
                                                <AlertTriangle size={13} className="mt-0.5 shrink-0" />
                                                There is no {titleCase(p.colour)} {num(p.gsm)} GSM readymade handle item yet. Ask the office to add it before this job is completed.
                                            </p>
                                        )}
                                    </div>
                                )}
                            </div>
                        );
                    })}
                    {rolls != null && ready.length > 0 && (
                        <div className={`rounded-lg border p-3 text-sm space-y-2 ${batch.covered ? 'border-emerald-200 bg-emerald-50' : 'border-amber-300 bg-amber-50'}`}>
                            <p className={`font-semibold tabular-nums ${batch.covered ? 'text-emerald-800' : 'text-amber-800'}`}>
                                Machine: {batch.rollCount} of {ROLLS_PER_PASS} rolls · {batch.inchesCovered}″ of {HANDLE_MACHINE_INCHES}″ covered
                            </p>
                            {!batch.covered && (
                                <>
                                    <p className="text-xs text-amber-800">
                                        {rollsShort} more 2″ roll{rollsShort === 1 ? '' : 's'} needed to cover the machine. Add colours, raise bundles, or let the app add rolls of the colours on the list.
                                    </p>
                                    <label className="flex items-center gap-2 text-xs font-semibold text-amber-900">
                                        <input id="stock-fill" type="checkbox" checked={fill} onChange={(e) => setFill(e.target.checked)} />
                                        Add rolls to fill the machine
                                    </label>
                                </>
                            )}
                            {batch.covered && fill && (
                                <label className="flex items-center gap-2 text-xs text-emerald-900">
                                    <input id="stock-fill-on" type="checkbox" checked={fill} onChange={(e) => setFill(e.target.checked)} />
                                    Rolls added to fill the machine
                                </label>
                            )}
                        </div>
                    )}
                    {rolls != null && (
                        <button type="button" onClick={() => setLines((ls) => [...ls, blankLine()])}
                            className="w-full py-2 rounded-lg border border-dashed border-slate-300 text-sm font-semibold text-slate-600 flex items-center justify-center gap-1.5">
                            <Plus size={16} /> Add a colour
                        </button>
                    )}
                </div>

                <div className="px-4 py-3 border-t border-slate-100 flex items-center gap-3">
                    <p className="text-xs text-slate-500 min-w-0 flex-1 tabular-nums">
                        {ready.length === 0
                            ? 'Pick a colour, its GSM and the bundles to make.'
                            : batch.covered
                                ? `${ready.length} colour${ready.length === 1 ? '' : 's'} · ${totalBundles.toLocaleString('en-IN')} bundles, all to the bags godown`
                                : `Cover the machine first: ${batch.rollCount} of ${ROLLS_PER_PASS} rolls`}
                    </p>
                    <Button variant="secondary" onClick={onClose}>Cancel</Button>
                    <Button variant="primary" onClick={create} disabled={saving || ready.length === 0 || !batch.covered} icon={saving ? Loader2 : Plus}
                        className="bg-amber-600 hover:bg-amber-700">Create batch</Button>
                </div>
            </div>
            {failure && <WriteFailureModal title={failure.title} error={failure.error} steps={failure.steps} onClose={() => setFailure(null)} />}
        </div>
    );
};

export default MakeForStockModal;
