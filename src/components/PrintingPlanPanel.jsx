import React, { useEffect, useMemo, useState } from 'react';
import { Loader2, Layers, RefreshCw, Image, ChevronRight } from 'lucide-react';
import Card from './Card';
import Button from './Button';
import { FactoryDate, FactoryDays } from './FactoryDate';
import DesignShotViewer from './DesignShotViewer';
import { MACHINES, MACHINE_LIST, SINGLE_PRESSES, singlePress, AWAITING_RUN } from '../domain/printing/printingMachines';
import { planMachines, chosenPresses, singleInks, waitingGroups, coverDays, LISTS_START } from '../domain/printing/machinePlan';
import { printingSheet, sheetRow, targetText } from '../domain/printing/printingSheet';
import { proofQuery, latestShotsBySubOrder } from '../domain/printing/finalisationProof';
import {
    factoryQueueQuery, subOrderFromRow, PENDING_LIST, batchFields, batchPlan, jobFields, outputFields,
    BATCHES_TABLE, JOBS_TABLE, OUTPUTS_TABLE
} from '../domain/printing/printingJobs';

const plural = (n, word) => `${n} ${word}${n === 1 ? '' : (word.endsWith('ch') ? 'es' : 's')}`;
const ymd = (d) => d.toLocaleDateString('en-CA', { timeZone: 'Asia/Kolkata' });
const daysAgo = (n) => ymd(new Date(Date.now() - n * 86400000));
const TYPE_TEXT = { 'ROLLS TO DCUT': 'D-cut', 'ROLLS TO SHEETS': 'Sheets', 'ROLLS TO PRESSING HANDLES': 'Pressing handles' };
const COVER_TEXT = { [MACHINES.PLASTIC]: 'Plastic covers', [MACHINES.STEREO]: 'Stereo covers', [MACHINES.SCREEN]: 'Dark bags' };
const PENDING_TEXT = { 'PLATE NOT AVAILABLE': 'Plate was not available', 'STOCK NOT AVAILABLE': 'Bags/sheets were not available' };
const dayText = (day) => new Date(`${day}T00:00:00Z`).toLocaleDateString('en-GB', { day: '2-digit', month: 'short', timeZone: 'UTC' });
// A Grist Date is midnight UTC of that day.
const dateToEpoch = (d) => Date.parse(`${d}T00:00:00Z`) / 1000;

// Making the day's printing lists, the way the production sheets are made:
// tick the production batches to print -- their orders are the batch's own
// printing list -- with whatever an earlier list set aside, say how many single
// colour presses run, untick what is not going today, move a shop or an order to another press if needed, then
// make the batches -- one per press. Opening a press shows its whole list here,
// and a tap on Design OK shows that order's screenshot; there is no second list
// screen to go through (user, 23 Dec 2026).
const PrintingPlanPanel = ({ runSql, apply, runSteps, onCreated, awaiting, getHeaders, getUrl }) => {
    const [ticked, setTicked] = useState(() => new Set()); // production batches
    const [coverTicks, setCoverTicks] = useState(() => new Set()); // press and factory date of covers
    const [waiting, setWaiting] = useState(null); // every order not in a list yet
    const [loading, setLoading] = useState(true);
    const [error, setError] = useState(null);
    const [presses, setPresses] = useState(2); // one for black and brown, one for red to violet
    const [skipped, setSkipped] = useState(() => new Set());
    const [overrides, setOverrides] = useState({ orders: {}, shops: {}, inks: {} });
    const [open, setOpen] = useState(null);
    const [chosen, setChosen] = useState(() => new Set()); // presses to make now
    const [shots, setShots] = useState(null); // sub-order id -> attachment ids; null until known
    const [viewing, setViewing] = useState(null);
    const [busy, setBusy] = useState(false);
    const [date, setDate] = useState(daysAgo(0));

    const load = async () => {
        setLoading(true);
        setError(null);
        try {
            const q = factoryQueueQuery(dateToEpoch(LISTS_START), dateToEpoch(daysAgo(0)));
            const found = (await runSql(q.sql, q.args)).map(subOrderFromRow);
            setWaiting(found);
            setSkipped(new Set());
            setChosen(new Set());
            setTicked(new Set());
            setCoverTicks(new Set());
            setShots(null);
            const proof = proofQuery(found.map((so) => so.id));
            if (proof) {
                // The list is usable without the pictures, so a failure here is
                // said beside them and does not stop the orders loading.
                try { setShots(latestShotsBySubOrder(await runSql(proof.sql, proof.args))); } catch { setShots('failed'); }
            }
        } catch (err) {
            setError(err.message);
        } finally {
            setLoading(false);
        }
    };

    useEffect(() => { load(); }, []); // eslint-disable-line react-hooks/exhaustive-deps

    const groupsWaiting = useMemo(() => waiting && waitingGroups(waiting, awaiting), [waiting, awaiting]);
    const coverPresses = useMemo(() => coverDays(groupsWaiting?.covers), [groupsWaiting]);
    const orders = useMemo(() => groupsWaiting && [
        ...groupsWaiting.pending,
        ...groupsWaiting.batches.filter((b) => ticked.has(b.id)).flatMap((b) => b.orders),
        ...coverPresses.flatMap((c) => c.days).filter((d) => coverTicks.has(d.key)).flatMap((d) => d.orders)
    ], [groupsWaiting, ticked, coverPresses, coverTicks]);
    const tickDays = (keys, on) => setCoverTicks((prev) => {
        const next = new Set(prev);
        for (const key of keys) { if (on) next.add(key); else next.delete(key); }
        return next;
    });
    const tickBatch = (id) => setTicked((prev) => {
        const next = new Set(prev);
        if (next.has(id)) next.delete(id); else next.add(id);
        return next;
    });

    const picked = useMemo(() => (orders || []).filter((so) => !skipped.has(so.id)), [orders, skipped]);
    const plan = useMemo(
        () => planMachines(picked, { singlePresses: presses, overrides, awaitingRun: awaiting, byProduction: true }),
        [picked, presses, overrides, awaiting]
    );
    const byId = useMemo(() => new Map((orders || []).map((so) => [so.id, so])), [orders]);
    const skippedList = (orders || []).filter((so) => skipped.has(so.id) && !so.pendingReason);

    const toggle = (id) => setSkipped((prev) => {
        const next = new Set(prev);
        if (next.has(id)) next.delete(id); else next.add(id);
        return next;
    });
    const move = (kind, id, machine) => setOverrides((prev) => {
        const next = { ...prev[kind] };
        if (machine) next[id] = machine; else delete next[id];
        return { ...prev, [kind]: next };
    });

    const create = async () => {
        setBusy(true);
        const steps = [];
        for (const g of groups) {
            const jobs = batchPlan(g.subOrders);
            let batchId = null;
            let jobIds = [];
            steps.push([`${g.machine}: make the batch`, async () => {
                [batchId] = await apply([['AddRecord', BATCHES_TABLE, null, batchFields({ date: dateToEpoch(date), machine: g.machine })]]);
            }]);
            steps.push([`${g.machine}: add ${plural(jobs.length, 'ink job')}`, async () => {
                jobIds = await apply(jobs.map((job) => ['AddRecord', JOBS_TABLE, null, jobFields(batchId, job)]));
            }]);
            steps.push([`${g.machine}: add the shops`, () => apply(jobs.flatMap((job, i) => job.outputs
                .map((out) => ['AddRecord', OUTPUTS_TABLE, null, outputFields(jobIds[i], out)])))]);
        }
        const ok = await runSteps(`Make ${plural(groups.length, 'printing batch')}`, steps);
        setBusy(false);
        if (ok) { onCreated(); return; }
        // Some batches may have been made before it stopped: read again, so their
        // orders are not offered a second time.
        await load();
    };

    const groups = chosenPresses(plan, chosen);
    const allChosen = plan.machines.length > 0 && groups.length === plan.machines.length;
    const choose = (machine) => setChosen((prev) => {
        const next = new Set(prev);
        if (next.has(machine)) next.delete(machine); else next.add(machine);
        return next;
    });
    const total = groups.reduce((n, g) => n + g.subOrders.length, 0);

    return (
        <div className="space-y-3">
            <Card className="p-3 space-y-3">
                <p className="text-xs text-slate-500">
                    Tick the production batches to print. Their shops are the same as Download printing list in Production Jobs, less any already in a list. Then tick the presses to make now.
                </p>
                <Button variant="secondary" className="w-full" onClick={load} disabled={loading} icon={loading ? Loader2 : RefreshCw}>
                    {loading ? 'Loading orders' : 'Load again'}
                </Button>
                {error && <p className="text-sm text-rose-600">{error}</p>}

                {groupsWaiting?.pending.length > 0 && (
                    <div>
                        <div className="text-sm font-bold text-slate-800">Pending from earlier lists · {groupsWaiting.pending.length}</div>
                        <p className="text-xs text-slate-500">Untick a shop if it is still not available.</p>
                        {PENDING_LIST.map((reason) => [reason, groupsWaiting.pending.filter((so) => so.pendingReason === reason)]).filter(([, list]) => list.length).map(([reason, list]) => (
                            <div key={reason} className="mt-2 rounded-lg border border-amber-200 bg-amber-50 px-3 py-2">
                                <div className="text-xs font-bold text-amber-900">{PENDING_TEXT[reason]} · {list.length}</div>
                                {list.map((so) => (
                                    <label key={so.id} className="mt-1.5 flex items-start gap-2">
                                        <input type="checkbox" checked={!skipped.has(so.id)} onChange={() => toggle(so.id)} className="w-5 h-5 mt-0.5 shrink-0 accent-fuchsia-600" />
                                        <span className="min-w-0 text-sm text-slate-800">{so.shop}
                                            <span className="ml-1.5 inline-block rounded-md bg-rose-600 px-1.5 py-0.5 text-[11px] font-bold text-white">{reason === 'PLATE NOT AVAILABLE' ? 'PLATE ISSUE' : 'NO STOCK'}</span>
                                            <span className="block text-xs text-slate-500"><FactoryDate value={so.factoryDate} /> {so.orderId} · {so.model} {so.bagW}x{so.bagH}</span>
                                        </span>
                                    </label>
                                ))}
                            </div>
                        ))}
                    </div>
                )}

                {groupsWaiting && (
                    <div>
                        <div className="flex items-center justify-between gap-2">
                            <div className="text-sm font-bold text-slate-800">Production batches</div>
                            {groupsWaiting.batches.length > 1 && (
                                <button type="button" className="py-1 text-sm font-semibold text-fuchsia-700 underline"
                                    onClick={() => setTicked(ticked.size === groupsWaiting.batches.length ? new Set() : new Set(groupsWaiting.batches.map((b) => b.id)))}>
                                    {ticked.size === groupsWaiting.batches.length ? 'Untick all' : 'Tick all'}
                                </button>
                            )}
                        </div>
                        {groupsWaiting.batches.length === 0 && <p className="text-sm text-slate-500">Every production batch is already in a list.</p>}
                        <div className="mt-1 space-y-2">
                            {groupsWaiting.batches.map((b) => (
                                <label key={b.id} className={`flex items-start gap-3 rounded-lg border px-3 py-2.5 ${ticked.has(b.id) ? 'border-fuchsia-500 bg-fuchsia-50' : 'border-slate-200 bg-white'}`}>
                                    <input type="checkbox" checked={ticked.has(b.id)} onChange={() => tickBatch(b.id)} className="w-6 h-6 shrink-0 accent-fuchsia-600" />
                                    <span className="min-w-0 flex-1 space-y-1">
                                        <span className="flex items-baseline justify-between gap-2">
                                            <span className="text-sm font-semibold text-slate-800">{TYPE_TEXT[b.type] || b.type} · batch {b.id}</span>
                                            <span className="shrink-0 text-xs font-semibold text-slate-700">{plural(b.orders.length, 'order')}</span>
                                        </span>
                                        <span className="block text-xs text-slate-500">Production batch of {dayText(b.day)}</span>
                                        <FactoryDays orders={b.orders} />
                                    </span>
                                </label>
                            ))}
                        </div>
                    </div>
                )}

                {coverPresses.map(({ machine, days }) => {
                    const all = days.every((d) => coverTicks.has(d.key));
                    return (
                        <div key={machine}>
                            <div className="flex items-center justify-between gap-2">
                                <div className="text-sm font-bold text-slate-800">{COVER_TEXT[machine] || machine} · by factory date</div>
                                <button type="button" className="shrink-0 py-1 text-sm font-semibold text-fuchsia-700 underline" onClick={() => tickDays(days.map((d) => d.key), !all)}>
                                    {all ? 'Untick all' : 'Tick all'}
                                </button>
                            </div>
                            <p className="text-xs text-slate-500">Tick the factory dates to print. A date you leave stays here.</p>
                            <div className="mt-1 grid grid-cols-2 gap-2">
                                {days.map(({ key, day, orders: list }) => (
                                    <label key={key} className={`flex items-center gap-2 rounded-lg border px-2 py-2.5 ${coverTicks.has(key) ? 'border-fuchsia-500 bg-fuchsia-50' : 'border-amber-200 bg-amber-50'}`}>
                                        <input type="checkbox" checked={coverTicks.has(key)} onChange={() => tickDays([key], !coverTicks.has(key))} className="w-5 h-5 shrink-0 accent-fuchsia-600" />
                                        <span className="text-sm font-bold text-amber-900 whitespace-nowrap">{dayText(day)}</span>
                                        <span className="ml-auto text-xs text-slate-600 whitespace-nowrap">{plural(list.length, 'order')}</span>
                                    </label>
                                ))}
                            </div>
                        </div>
                    );
                })}
                <div>
                    <div className="text-xs text-slate-500 mb-1">Single colour presses running</div>
                    <div className="flex gap-2">
                        {Array.from({ length: SINGLE_PRESSES }, (_, i) => i + 1).map((n) => (
                            <button key={n} onClick={() => setPresses(n)}
                                className={`flex-1 py-2 rounded-lg text-sm font-semibold ${presses === n ? 'bg-fuchsia-600 text-white' : 'bg-white text-slate-600 border border-slate-200'}`}>
                                {n}
                            </button>
                        ))}
                    </div>
                </div>
            </Card>

            {orders && orders.length === 0 && (
                <Card className="p-6 text-center text-sm text-slate-500">Tick a production batch or a factory date to see its presses.</Card>
            )}

            {singleInks(plan).length > 0 && (
                <Card className="p-3 space-y-2">
                    <div className="font-semibold text-slate-800">Machine for each colour</div>
                    <p className="text-xs text-slate-500">Automatic: black and brown on one single colour press, red, orange, magenta and violet on the other, blue and green on the double colour machine. Change a colour here only if it runs elsewhere today.</p>
                    <div className="divide-y divide-slate-100">
                        {singleInks(plan).map(({ ink, orders: n, machines }) => (
                            <label key={ink} className="py-2 flex items-center gap-2">
                                <span className="min-w-0 flex-1">
                                    <span className="block text-sm font-semibold text-slate-800">{ink}</span>
                                    <span className="block text-xs text-slate-500">{plural(n, 'order')} · {machines.join(', ')}</span>
                                </span>
                                <select value={overrides.inks[ink] || ''} onChange={(e) => move('inks', ink, e.target.value)}
                                    className="w-44 shrink-0 border border-slate-200 rounded-lg px-2 py-2 text-sm text-slate-800 bg-white">
                                    <option value="">Automatic</option>
                                    {Array.from({ length: presses }, (_, i) => singlePress(i + 1)).map((m) => <option key={m} value={m}>{m}</option>)}
                                    <option value={MACHINES.DOUBLE}>{MACHINES.DOUBLE}</option>
                                </select>
                            </label>
                        ))}
                    </div>
                </Card>
            )}

            {plan.machines.length > 0 && (
                <div className="flex items-center justify-between gap-2 px-1">
                    <p className="text-sm text-slate-700">Tick the presses to make now. The rest stay for later.</p>
                    <button type="button" onClick={() => setChosen(allChosen ? new Set() : new Set(plan.machines.map((g) => g.machine)))}
                        className="shrink-0 py-1 text-sm font-semibold text-fuchsia-700 underline">
                        {allChosen ? 'Untick all' : 'Tick all'}
                    </button>
                </div>
            )}

            {plan.machines.map((g) => {
                const sheet = printingSheet(g.machine, g.subOrders);
                const isOpen = open === g.machine;
                return (
                    <Card key={g.machine} className={`p-3 ${chosen.has(g.machine) ? 'ring-2 ring-fuchsia-500' : ''}`}>
                        <div className="flex items-center gap-3">
                        <input type="checkbox" aria-label={`Make ${g.machine} now`} checked={chosen.has(g.machine)} onChange={() => choose(g.machine)} className="w-6 h-6 shrink-0 accent-fuchsia-600" />
                        <button className="min-w-0 flex-1 flex items-center gap-3 text-left" onClick={() => setOpen(isOpen ? null : g.machine)}>
                            <div className="min-w-0 flex-1">
                                <div className="font-semibold text-slate-800">{g.machine}</div>
                                <div className="text-xs text-slate-500 truncate">
                                    {plural(g.subOrders.length, 'order')} · {g.jobs.map((j) => j.colours).join(' · ')}
                                </div>
                                <div className="text-[11px] text-slate-400">
                                    {sheet.totals.bags ? `${sheet.approxBags ? '~' : ''}${sheet.totals.bags.toLocaleString('en-IN')} bags` : ''}
                                    {sheet.totals.kgs ? ` · ${sheet.totals.kgs} kg` : ''}
                                    {sheet.totals.sheets ? ` · ${sheet.totals.sheets.toLocaleString('en-IN')} sheets` : ''}
                                    {g.moved ? ` · ${g.moved} moved here` : ''}
                                </div>
                            </div>
                            <ChevronRight size={18} className={`text-slate-400 transition-transform ${isOpen ? 'rotate-90' : ''}`} />
                        </button>
                        </div>
                        {isOpen && (
                            <div className="mt-3 space-y-2">
                                {sheet.approxBags && (
                                    <p className="text-[11px] text-slate-500">~ bags worked out from the cloth weight, not from the office pieces-per-kg chart.</p>
                                )}
                                {sheet.rows.map((row) => [row, byId.get(row.subOrderId)]).map(([row, so]) => (
                                    <OrderLine key={so.id} so={so} row={row} shots={shots} onView={setViewing} ticked={!skipped.has(so.id)} onToggle={() => toggle(so.id)}
                                        orderMove={overrides.orders[so.id] || ''} shopMove={overrides.shops[so.customer] || ''}
                                        onMoveOrder={(m) => move('orders', so.id, m)} onMoveShop={(m) => move('shops', so.customer, m)} />
                                ))}
                            </div>
                        )}
                    </Card>
                );
            })}

            {skippedList.length > 0 && (
                <Card className="p-3 space-y-2">
                    <div className="text-sm font-semibold text-slate-700">Not in today&apos;s lists ({skippedList.length})</div>
                    {skippedList.map((so) => (
                        <OrderLine key={so.id} so={so} row={sheetRow(so, 0)} shots={shots} onView={setViewing} ticked={false} onToggle={() => toggle(so.id)} />
                    ))}
                </Card>
            )}

            {plan.held.some((h) => h.state === AWAITING_RUN) && (
                <Card className="p-3 text-xs text-slate-600">
                    Waiting for their model design run: {plan.held.filter((h) => h.state === AWAITING_RUN).map((h) => h.so.shop).join(', ')}
                </Card>
            )}
            {groupsWaiting?.uncut.length > 0 && (
                <details className="rounded-xl border border-slate-200 bg-white p-3 text-xs text-slate-600">
                    <summary className="font-semibold text-slate-700">Not cut yet, so not listed · {groupsWaiting.uncut.length}</summary>
                    {groupsWaiting.uncut.map((so) => (
                        <div key={so.id} className="mt-1.5"><FactoryDate value={so.factoryDate} /> {so.orderId} ({so.id}) · {so.shop} · {so.model} {so.bagW}x{so.bagH}</div>
                    ))}
                </details>
            )}
            {plan.held.some((h) => h.state === 'PLAIN') && (
                <p className="text-xs text-slate-500 px-1">{plural(plan.held.filter((h) => h.state === 'PLAIN').length, 'plain bag order')} left out (no printing).</p>
            )}
            {plan.held.some((h) => h.state === 'MISPRINT') && (
                <p className="text-xs text-slate-500 px-1">{plural(plan.held.filter((h) => h.state === 'MISPRINT').length, 'misprint order')} left out (not printed).</p>
            )}

            {plan.machines.length > 0 && (
                <Card className="p-3 space-y-2">
                    <label className="text-xs text-slate-500 block">Batch date
                        <input type="date" value={date} onChange={(e) => setDate(e.target.value)} className="mt-1 w-full border border-slate-200 rounded-lg px-2 py-2 text-sm text-slate-800" />
                    </label>
                    <Button className="w-full !bg-fuchsia-600 hover:!bg-fuchsia-700" disabled={busy || total === 0} onClick={create} icon={busy ? Loader2 : Layers}>
                        {total ? `Make ${plural(groups.length, 'batch')} · ${plural(total, 'order')}` : 'Tick a press to make its batch'}
                    </Button>
                </Card>
            )}

            {viewing && (
                <DesignShotViewer title={viewing.shop} attIds={viewing.attIds} getHeaders={getHeaders} getUrl={getUrl} onClose={() => setViewing(null)} />
            )}
        </div>
    );
};

const PressSelect = ({ value, onChange, label }) => (
    <select value={value} onChange={(e) => onChange(e.target.value)}
        className="border border-slate-200 rounded-md px-1 py-1 text-[11px] text-slate-700 max-w-[46%]">
        <option value="">{label}</option>
        <option value={MACHINES.SINGLE}>Any single colour press</option>
        {MACHINE_LIST.map((m) => <option key={m} value={m}>{m}</option>)}
    </select>
);

// Every order is already on its press by the rules; the move menus are only
// for the odd exception, so they stay folded away until asked for (user,
// 22 Dec 2026: "cannot do manually for each shop").
const OrderLine = ({ so, row, shots, onView, ticked, onToggle, orderMove, shopMove, onMoveOrder, onMoveShop }) => {
    const [changing, setChanging] = useState(false);
    const moved = Boolean(orderMove || shopMove);
    const attIds = shots instanceof Map ? (shots.get(so.id) || []) : [];
    const noShot = shots === null ? 'Design OK…' : shots === 'failed' ? 'Pictures not loaded' : 'No Design OK picture';
    return (
        <div className={`rounded-lg border px-2 py-2 ${ticked ? 'border-slate-200' : 'border-dashed border-slate-300 opacity-60'}`}>
            <div className="flex items-start gap-2">
                <label className="flex items-start gap-2 min-w-0 flex-1">
                    <input type="checkbox" checked={ticked} onChange={onToggle} className="w-5 h-5 mt-0.5 shrink-0" />
                    <div className="min-w-0">
                        <div className="text-sm font-semibold text-slate-800 leading-snug">{row.shop}</div>
                        <div className="text-[11px] text-slate-500">{row.city}{row.urgent && <b className="ml-1 text-rose-600">URGENT</b>}</div>
                    </div>
                </label>
                {attIds.length ? (
                    <button type="button" onClick={() => onView({ shop: row.shop, attIds })}
                        className="shrink-0 flex items-center gap-1 px-2 py-1.5 rounded-md bg-emerald-50 text-emerald-800 border border-emerald-200 text-xs font-semibold">
                        <Image size={14} /> Design OK
                    </button>
                ) : <span className="shrink-0 text-[11px] text-slate-400 py-1.5">{noShot}</span>}
            </div>
            <div className="mt-1 pl-7 text-xs text-slate-600">
                <FactoryDate value={so.factoryDate} /> {row.orderId} ({row.subOrderId}) · {row.model} · {row.size} · {row.gsm} GSM{row.bagColour ? ` · ${row.bagColour}` : ''}
            </div>
            <div className="pl-7 flex flex-wrap items-baseline gap-x-2 text-xs">
                <span className="font-semibold text-fuchsia-800">{row.printing}</span>
                <span className="text-sm font-bold text-slate-900">{targetText(row)}</span>
            </div>
            <div className="pl-7 flex items-center justify-between gap-2 text-xs text-slate-500">
                <span>{row.plate}{row.plates ? ` · ${row.plates} plate${row.plates === 1 ? '' : 's'}` : ''}</span>
                {ticked && onMoveOrder && !changing && !moved && (
                    <button type="button" onClick={() => setChanging(true)} className="text-[11px] text-fuchsia-700 underline">Change press</button>
                )}
            </div>
            {ticked && onMoveOrder && (changing || moved) && (
                <div className="mt-1 flex gap-1 justify-end">
                    <PressSelect value={orderMove} onChange={onMoveOrder} label="Move this order…" />
                    {so.customer ? <PressSelect value={shopMove} onChange={onMoveShop} label="Move whole shop…" /> : null}
                </div>
            )}
        </div>
    );
};

export default PrintingPlanPanel;
