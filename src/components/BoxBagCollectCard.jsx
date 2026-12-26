import React, { useEffect, useMemo, useState } from 'react';
import { Package, Loader2, CheckCircle2, Clock, AlertCircle } from 'lucide-react';
import Card from './Card';
import Button from './Button';
import {
    isBoxBag, boxBagLines, stockByColour, collectionPlan, collectionRecords, collectionsQuery, collectionState,
    BOX_BAG_STOCK_SQL, BOX_BAG_GODOWN
} from '../domain/printing/boxBagCollection';

const fmt = (n) => Number(n || 0).toLocaleString('en-IN');

// Box bags are ready bags in BAGS GODOWN. Whoever collects them near the printing
// list presses "Collected": that books a LESS against the job, unacknowledged,
// and the godown incharge acknowledges it -- only then does the stock go down
// (user, 24 Dec 2026). The rules are in domain/printing/boxBagCollection.js.
const BoxBagCollectCard = ({ batch, runSql, apply, runSteps, canCollect }) => {
    const jobs = useMemo(() => batch.jobs.filter((j) => j.subOrders.some(isBoxBag)), [batch]);
    const [stock, setStock] = useState(null);
    const [entries, setEntries] = useState([]);
    const [error, setError] = useState(null);
    const [busy, setBusy] = useState(null);

    const load = async () => {
        try {
            const stockRows = await runSql(BOX_BAG_STOCK_SQL);
            const q = collectionsQuery(jobs.map((j) => j.id));
            const booked = q ? await runSql(q.sql, q.args) : [];
            setStock(stockByColour(stockRows));
            setEntries(booked);
            setError(null);
        } catch (err) {
            setError(err.message || String(err));
        }
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
    useEffect(() => { if (jobs.length) load(); }, [batch]);

    if (!jobs.length) return null;

    const book = async (job, records) => {
        setBusy(job.id);
        await runSteps(`Box bags for job ${job.id}`, [
            [`Book ${records.length} box-bag ${records.length === 1 ? 'colour' : 'colours'} out of ${BOX_BAG_GODOWN}`,
                () => apply(records.map((fields) => ['AddRecord', 'Inventory_Transactions', null, fields]))]
        ]);
        await load();
        setBusy(null);
    };

    return (
        <Card className="p-3 space-y-3">
            <div className="flex items-center gap-2 font-semibold text-slate-800"><Package size={16} /> Box bags to collect from {BOX_BAG_GODOWN}</div>
            {error && <p className="text-sm text-rose-600">{error}</p>}
            {!stock && !error && <p className="text-sm text-slate-500 flex items-center gap-1"><Loader2 size={14} className="animate-spin" /> Reading the godown</p>}
            {stock && jobs.map((job) => {
                const { lines, problems } = boxBagLines(job.subOrders);
                const plan = collectionPlan(lines, stock);
                const mine = entries.filter((e) => Number(e.job_id) === job.id);
                const state = collectionState(mine);
                const records = collectionRecords(plan, job.id);
                const ready = state.stage === 'TO COLLECT' && !problems.length && plan.length && plan.every((l) => l.ok);
                return (
                    <div key={job.id} className="rounded-xl border border-slate-200 overflow-hidden">
                        <div className="px-3 py-1.5 bg-slate-50 text-xs text-slate-600">Job {job.id}{job.colours ? ` · ink ${job.colours}` : ''}</div>
                        <div className="divide-y divide-slate-100">
                            {(state.stage === 'TO COLLECT' ? plan : mine).map((l) => (
                                <div key={l.colour + (l.id || '')} className="px-3 py-2 flex items-center gap-3 text-sm">
                                    <div className="flex-1 min-w-0">
                                        <div className="font-semibold text-slate-800">{l.colour}</div>
                                        {state.stage === 'TO COLLECT'
                                            ? <div className={`text-xs ${l.ok ? 'text-slate-500' : 'text-rose-600'}`}>{l.ok ? `${fmt(l.item.free)} free in the godown` : l.reason}</div>
                                            : <div className="text-xs text-slate-500">Entry #{l.id}</div>}
                                    </div>
                                    <div className="text-right tabular-nums">
                                        <div className="font-bold">{fmt(l.bags)} bags</div>
                                        {l.kg != null && <div className="text-xs text-slate-500">{Number(l.kg).toFixed(2)} kg</div>}
                                    </div>
                                </div>
                            ))}
                        </div>
                        {problems.map((p) => (
                            <p key={p.subOrderId} className="px-3 py-1 text-xs text-rose-600 flex items-center gap-1"><AlertCircle size={12} /> Sub-order {p.subOrderId}: {p.reason}. Fix it in Grist.</p>
                        ))}
                        <div className="px-3 py-2 border-t border-slate-100">
                            {state.stage === 'TO COLLECT' && (
                                <Button className="w-full" icon={Package} disabled={!ready || !canCollect || busy === job.id} onClick={() => book(job, records)}>
                                    {busy === job.id ? 'Booking…' : 'Collected — book out of the godown'}
                                </Button>
                            )}
                            {state.stage === 'WAITING FOR ACK' && (
                                <p className="text-sm text-amber-700 flex items-center gap-1.5"><Clock size={15} /> Waiting for the godown incharge to acknowledge {state.waiting.map((e) => `#${e.id}`).join(', ')}. The stock goes down when they do.</p>
                            )}
                            {state.stage === 'STOCK REDUCED' && (
                                <p className="text-sm text-emerald-700 flex items-center gap-1.5"><CheckCircle2 size={15} /> Acknowledged — stock reduced.</p>
                            )}
                        </div>
                    </div>
                );
            })}
        </Card>
    );
};

export default BoxBagCollectCard;
