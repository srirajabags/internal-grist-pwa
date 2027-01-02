import React, { useState, useEffect, useMemo } from 'react';
import {
    ArrowLeft, AlertCircle, Loader2, RefreshCw, Printer, FileText, Layers, ChevronRight, ChevronLeft,
    CheckCircle2, Circle, PlayCircle, X, Inbox, PackageCheck, Undo2, Tag, Store
} from 'lucide-react';
import Card from '../components/Card';
import Button from '../components/Button';
import WriteFailureModal from '../components/WriteFailureModal';
import { newJournal } from '../grist/writeJournal';
import { choiceText } from '../grist/gristValues';
import { machinesFor, operatorRoleFor, seesMachine, SUPERVISOR_ROLES, canMakeLists, canCorrectFigures, canKeepMaterials, canCheckPrinting } from '../domain/printing/printingMachines';
import PrintingPlanPanel from '../components/PrintingPlanPanel';
import PrintingListSheet from '../components/PrintingListSheet';
import PrintingEntrySheet from '../components/PrintingEntrySheet';
import PlatesToCollect from '../components/PlatesToCollect';
import MaterialsToKeep from '../components/MaterialsToKeep';
import PrintingCheckSheet from '../components/PrintingCheckSheet';
import { FactoryDays } from '../components/FactoryDate';
import PrintingDutyBar from '../components/PrintingDutyBar';
import BoxBagCollectCard from '../components/BoxBagCollectCard';
import { rowActions, plateStatusActions, finishActions, isRowSaved, unsavedRows, enteredFigures, dutyProgress, keepMaterialActions, checkActions, waitingCheck, shopsInWorkOrder, jobsInWorkOrder, batchesInWorkOrder } from '../domain/printing/printingEntry';
import { pickList, PLATES_INCHARGE } from '../domain/printing/printingPlates';
import {
    companyPlateRecord, companySideFields,
    runCompletionProblems, runCompletionActions, runSplit, MODEL_RUN_MACHINE
} from '../domain/printing/modelRuns';
import { designText } from '../domain/printing/plateTable';
import { plateLabel, positionText } from '../domain/printing/plateSets';
import {
    treeSql, outputsQuery, subOrdersQuery, platesQuery, plateFromRow, subOrderFromRow, batchesFromRows,
    batchStage, newDesignRecord, registrationSides, collectionProblems,
    collectionBundle, withOrders, leaveForNextList, pendingActions, stockMissingActions, notPrintedActions, PENDING, canStart, canReturnPlates, returnPlan,
    returnPlanProblems, returnBundle, BATCHES_TABLE, JOBS_TABLE, OUTPUTS_TABLE
} from '../domain/printing/printingJobs';

const DOC_ID = '8vRFY3UUf4spJroktByH4u';

const num = (v) => (typeof v === 'number' ? v : Number(v) || 0);
const todayStr = () => new Date().toLocaleDateString('en-CA');
// A Grist Date is midnight UTC of that day.
const dateToEpoch = (d) => Date.parse(`${d}T00:00:00Z`) / 1000;
const dateText = (v) => {
    if (!v || typeof v === 'object') return '—';
    const d = new Date(num(v) * 1000);
    return isNaN(d.getTime()) ? '—' : d.toLocaleDateString('en-GB', { day: '2-digit', month: 'short' });
};
const sizeText = (so) => {
    if (so.sheetSize) return so.sheetSize;
    return so.bagW && so.bagH ? `${so.bagW}x${so.bagH}` : '';
};
const qtyText = (so) => (so.qty ? `${so.qty} ${String(so.qtyType || '').toUpperCase() === 'PIECES' ? 'pcs' : 'kg'}` : '');
const plural = (n, word) => `${n} ${word}${n === 1 ? '' : 's'}`;

const STAGE_STYLE = {
    'PLATES TO COLLECT': 'text-amber-700 bg-amber-50 ring-amber-200',
    READY: 'text-sky-700 bg-sky-50 ring-sky-200',
    PRINTING: 'text-fuchsia-700 bg-fuchsia-50 ring-fuchsia-200',
    'PLATES TO RETURN': 'text-amber-700 bg-amber-50 ring-amber-200',
    CLOSED: 'text-emerald-700 bg-emerald-50 ring-emerald-200'
};

const Pill = ({ children, className }) => (
    <span className={`inline-flex items-center gap-1 px-2 py-0.5 rounded-md text-[11px] font-semibold ring-1 whitespace-nowrap ${className}`}>{children}</span>
);

const JobStatus = ({ job }) => {
    if (job.completed) return <Pill className="text-emerald-700 bg-emerald-50 ring-emerald-200"><CheckCircle2 size={11} /> Done</Pill>;
    if (job.started) return <Pill className="text-fuchsia-700 bg-fuchsia-50 ring-fuchsia-200"><PlayCircle size={11} /> Printing</Pill>;
    return <Pill className="text-slate-500 bg-slate-100 ring-slate-200"><Circle size={11} /> Not started</Pill>;
};

// One order, in the terms the floor uses.
const orderText = (so) => [so.orderId, so.model, sizeText(so), choiceText(so.bagColour), qtyText(so)].filter(Boolean).join(' · ');

// A shop's orders within a job: the shop, then one line per order.
const ShopOutput = ({ shop, city, subOrders, right }) => (
    <div className="flex items-start gap-2">
        <Store size={14} className="mt-0.5 text-slate-400 shrink-0" />
        <div className="min-w-0 flex-1">
            <div className="text-sm font-medium text-slate-800 leading-snug">{shop || 'Unknown shop'}</div>
            {city && <div className="text-[11px] text-slate-400">{city}</div>}
            {(subOrders || []).map((so) => (
                <div key={so.id} className="text-xs text-slate-500 truncate">{orderText(so)}</div>
            ))}
        </div>
        {right}
    </div>
);

// Printing, in three levels (user, 5 Nov 2026): a batch per machine type, a job
// per ink set on it, and within each job an output per shop -- from the queue of
// what production has cut, through plates out, printing, and plates back. The
// rules live in domain/printing; this page reads, shows and writes.
const PrintingJobsView = ({ onBack, getHeaders, getUrl, userRoles = [] }) => {
    const [tab, setTab] = useState('batches');
    const [batches, setBatches] = useState([]);
    const [loading, setLoading] = useState(true);
    const [error, setError] = useState(null);
    const [selectedId, setSelectedId] = useState(null);
    const [writeFailure, setWriteFailure] = useState(null);

    const machines = useMemo(() => machinesFor(userRoles), [userRoles]);
    const isSupervisor = userRoles.some((r) => SUPERVISOR_ROLES.includes(r));
    const makesLists = canMakeLists(userRoles);
    const isPlatesIncharge = isSupervisor || userRoles.includes(PLATES_INCHARGE);
    const keepsMaterials = canKeepMaterials(userRoles);
    const checksPrinting = canCheckPrinting(userRoles);
    const seesAll = makesLists || isPlatesIncharge || keepsMaterials || checksPrinting;
    const runsMachine = (machine) => isSupervisor || userRoles.includes(operatorRoleFor(machine)) || machines.includes(machine);

    const runSql = async (sql, args = []) => {
        const headers = await getHeaders();
        const res = await fetch(getUrl(`/api/docs/${DOC_ID}/sql`), {
            method: 'POST',
            headers: { ...headers, 'Content-Type': 'application/json' },
            body: JSON.stringify({ sql, args })
        });
        if (!res.ok) {
            const text = await res.text().catch(() => '');
            throw new Error(`Query failed: ${res.statusText}${text ? ` - ${text}` : ''}`);
        }
        return ((await res.json()).records || []).map((r) => r.fields);
    };

    // One Grist bundle: applied whole or not at all.
    const apply = async (actions) => {
        const headers = await getHeaders();
        const res = await fetch(getUrl(`/api/docs/${DOC_ID}/apply`), {
            method: 'POST',
            headers: { ...headers, 'Content-Type': 'application/json' },
            body: JSON.stringify(actions)
        });
        if (!res.ok) {
            const text = await res.text().catch(() => '');
            throw new Error(`Saving failed: ${res.statusText}${text ? ` - ${text}` : ''}`);
        }
        return (await res.json())?.retValues || [];
    };

    const fetchData = async (silent = false) => {
        if (!silent) setLoading(true);
        setError(null);
        try {
            const tree = await runSql(treeSql());
            // The jobs' shops and the orders behind them, by id.
            const jobIds = tree.map((r) => r.job_id).filter(Boolean);
            const outQ = outputsQuery(jobIds);
            const outputs = outQ ? await runSql(outQ.sql, outQ.args) : [];
            const soIds = tree.flatMap((r) => { try { return JSON.parse(r.sub_orders || '[]'); } catch { return []; } });
            const soQ = subOrdersQuery(soIds);
            const subOrders = soQ ? (await runSql(soQ.sql, soQ.args)).map(subOrderFromRow) : [];
            setBatches(batchesFromRows(tree, outputs, subOrders));
        } catch (err) {
            setError(err.message);
        } finally {
            setLoading(false);
        }
    };

    useEffect(() => { fetchData(); }, []); // eslint-disable-line react-hooks/exhaustive-deps

    // A multi-step write, run through a journal so a stop part way says exactly
    // what landed.
    const runSteps = async (title, steps) => {
        const journal = newJournal();
        try {
            for (const [label, fn] of steps) await journal.run(label, fn);
            await fetchData(true);
            return true;
        } catch (err) {
            setWriteFailure({ title, error: err.message, steps: journal.steps });
            await fetchData(true);
            return false;
        }
    };

    const visible = batches.filter((b) => seesMachine(userRoles, b.machine));
    const selected = batches.find((b) => b.id === selectedId) || null;

    return (
        <div className="min-h-screen bg-slate-50">
            <header className="bg-white border-b border-slate-200 sticky top-0 z-10 px-3 py-2.5">
                <div className="max-w-3xl mx-auto flex items-center gap-2">
                    <Button variant="ghost" onClick={selected ? () => setSelectedId(null) : onBack} className="!px-2 shrink-0">
                        {selected ? <ChevronLeft size={20} /> : <ArrowLeft size={20} />}
                    </Button>
                    <div className="w-8 h-8 bg-fuchsia-600 rounded-lg flex items-center justify-center text-white shrink-0">
                        <Printer size={18} />
                    </div>
                    <div className="min-w-0 flex-1">
                        <h1 className="font-bold text-slate-800 leading-tight truncate">{selected ? selected.machine : 'Printing Jobs'}</h1>
                        <p className="text-xs text-slate-500 truncate">
                            {selected ? `${dateText(selected.date)} · batch ${selected.id}` : 'One batch per press · one job per ink · one row per order'}
                        </p>
                    </div>
                    <Button variant="secondary" onClick={() => fetchData()} disabled={loading} className="!px-2.5 shrink-0">
                        <RefreshCw size={18} className={loading ? 'animate-spin' : ''} />
                    </Button>
                </div>
            </header>

            <main className="max-w-3xl mx-auto p-4 space-y-4">
                {error && (
                    <div className="flex items-start gap-2 p-3 rounded-lg bg-rose-50 text-rose-700 text-sm">
                        <AlertCircle size={16} className="mt-0.5 shrink-0" /> <span>{error}</span>
                    </div>
                )}

                {!seesAll && machines.length === 0 && (
                    <div className="p-3 rounded-lg bg-amber-50 text-amber-800 text-sm">
                        Your roles do not name a printing machine. Ask for the operator role of the machine you run.
                    </div>
                )}

                {loading && batches.length === 0 ? (
                    <div className="flex justify-center py-16 text-slate-400"><Loader2 className="animate-spin" /></div>
                ) : selected ? (
                    <BatchDetail
                        batch={selected}
                        runSql={runSql}
                        apply={apply}
                        runSteps={runSteps}
                        canHandlePlates={isPlatesIncharge}
                        canRun={runsMachine(selected.machine)}
                        canCorrect={canCorrectFigures(userRoles)}
                        canKeep={keepsMaterials}
                        canCheck={checksPrinting}
                        getHeaders={getHeaders}
                        getUrl={getUrl}
                    />
                ) : (
                    <>
                        {makesLists && (
                            <div className="flex gap-2">
                                {[['batches', `Batches (${visible.length})`], ['queue', 'Make lists']].map(([key, label]) => (
                                    <button
                                        key={key}
                                        onClick={() => setTab(key)}
                                        className={`flex-1 py-2 rounded-lg text-sm font-semibold ${tab === key ? 'bg-fuchsia-600 text-white' : 'bg-white text-slate-600 border border-slate-200'}`}
                                    >
                                        {label}
                                    </button>
                                ))}
                            </div>
                        )}
                        {tab === 'queue' && makesLists ? (
                            <div className="space-y-3">
                                <PrintingPlanPanel
                                    runSql={runSql} apply={apply} runSteps={runSteps}
                                    getHeaders={getHeaders} getUrl={getUrl}
                                    onCreated={() => setTab('batches')}
                                />
                            </div>
                        ) : (
                            <BatchList batches={seesAll ? batches : visible} checks={checksPrinting} onOpen={setSelectedId} />
                        )}
                    </>
                )}
            </main>

            {writeFailure && (
                <WriteFailureModal
                    title={writeFailure.title}
                    error={writeFailure.error}
                    steps={writeFailure.steps}
                    onClose={() => setWriteFailure(null)}
                />
            )}
        </div>
    );
};

const BatchList = ({ batches, checks, onOpen }) => {
    if (batches.length === 0) {
        return (
            <Card className="p-8 text-center text-slate-500">
                <Layers className="mx-auto mb-2 text-slate-300" size={32} />
                No printing batches yet.
            </Card>
        );
    }
    return (
        <div className="space-y-2">
            {batchesInWorkOrder(batches).map((b) => {
                const stage = batchStage(b);
                const done = b.jobs.filter((j) => j.completed).length;
                const toCheck = checks ? b.jobs.reduce((n, j) => n + waitingCheck(b, j).length, 0) : 0;
                const shops = b.jobs.reduce((n, j) => n + j.outputs.length, 0);
                return (
                    <Card key={b.id} className="p-3 cursor-pointer hover:border-fuchsia-300" onClick={() => onOpen(b.id)}>
                        <div className="flex items-center gap-3">
                            <div className="min-w-0 flex-1">
                                <div className="font-semibold text-slate-800 truncate">{b.machine}</div>
                                <div className="text-xs text-slate-500">
                                    {dateText(b.date)} · {plural(b.jobs.length, 'colour job')} ({done} done) · {plural(shops, 'shop')}
                                </div>
                                <div className="text-[11px] text-slate-400 truncate">{b.jobs.map((j) => j.colours).join(' · ')}</div>
                                <div className="mt-1"><FactoryDays orders={b.jobs.flatMap((j) => j.subOrders)} /></div>
                            </div>
                            {toCheck > 0 && <Pill className="text-indigo-700 bg-indigo-50 ring-indigo-200">{toCheck} TO CHECK</Pill>}
                            <Pill className={STAGE_STYLE[stage]}>{stage}</Pill>
                            <ChevronRight size={18} className="text-slate-400" />
                        </div>
                    </Card>
                );
            })}
        </div>
    );
};

// ---- queue -----------------------------------------------------------------

// ---- one batch -------------------------------------------------------------

const BatchDetail = ({ batch, runSql, apply, runSteps, canHandlePlates, canRun, canCorrect, canKeep, canCheck, getHeaders, getUrl }) => {
    const [plates, setPlates] = useState([]);
    const [showList, setShowList] = useState(false);
    const [platesError, setPlatesError] = useState(null);
    const [busy, setBusy] = useState(null);
    // By id, so the open screen shows each shop as saved once it is read back.
    const [completingId, setCompletingId] = useState(null);
    const completing = batch.jobs.find((j) => j.id === completingId) || null;
    const [savingRow, setSavingRow] = useState(null);
    const [checkingId, setCheckingId] = useState(null);
    const checking = batch.jobs.find((j) => j.id === checkingId) || null;
    const stage = batchStage(batch);
    const progress = dutyProgress(batch.machine, batch);
    const inkJobs = batch.jobs.filter((j) => !j.modelDesign);

    // The batch's plates: made for its orders, confirmed for its repeat orders,
    // whatever its jobs already hold, and its shops' others to fall back on.
    const loadPlates = async () => {
        setPlatesError(null);
        const subOrders = batch.jobs.flatMap((j) => j.subOrders);
        const q = platesQuery(
            subOrders.map((so) => so.id),
            subOrders.flatMap((so) => so.reusedPlates),
            subOrders.map((so) => so.customer),
            batch.jobs.map((j) => j.modelDesign),
            batch.jobs.flatMap((j) => j.plates)
        );
        if (!q) { setPlates([]); return; }
        try {
            setPlates((await runSql(q.sql, q.args)).map(plateFromRow));
        } catch (err) {
            setPlatesError(err.message);
        }
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
    useEffect(() => { loadPlates(); }, [batch]);

    const plan = useMemo(() => returnPlan(batch, plates), [batch, plates]);
    const planProblems = returnPlanProblems(plan);
    const plateById = new Map(plates.map((p) => [p.id, p]));

    const pickOf = (keptIds) => pickList(withOrders(batch.jobs, keptIds), plates);
    const shortOf = (keptIds) => pickOf(keptIds).short.map(({ set }) => `${set.lead.rackCode || set.lead.plateNo} · ${set.lead.shop || 'this design'}: ${set.gaps.map((g) => `${positionText(g.plate) || 'its plate'} is ${String(g.plate.status).toLowerCase()}`).join(', ')}, with no new plate made yet. Record the new plate on Printing Plates before running this design.`);

    const outputsFor = (orderIds) => batch.jobs.flatMap((j) => j.outputs).filter((o) => o.subOrderIds.some((id) => orderIds.has(id))).map((o) => o.id);
    const collect = async (keptIds, bagIds = new Set()) => {
        const pick = pickOf(keptIds);
        setBusy('collect');
        const newPlates = [];
        const leftIds = new Set(batch.jobs.filter((j) => !j.modelDesign).flatMap((j) => j.subOrders).map((so) => so.id).filter((id) => !keptIds.has(id)));
        const steps = [];
        if (pick.missing.length) {
            steps.push([`Register new plates for ${plural(pick.missing.length, 'order')}`, async () => {
                // One design row each -- a model run's plate is the company's,
                // registered by its design -- then a side per physical plate.
                const designIds = await apply(pick.missing.map(({ job, so }) =>
                    ['AddRecord', 'Printing_Plates', null, so ? newDesignRecord(so) : companyPlateRecord(job)]));
                const { actions, owners } = registrationSides(pick.missing, designIds, companySideFields);
                const sideIds = await apply(actions);
                sideIds.forEach((plateId, i) => newPlates.push({ ...owners[i], plateId }));
            }]);
        }
        steps.push(['Take the plates out and mark the batch collected', () => apply([...leaveForNextList(batch.jobs, keptIds), ...pendingActions(outputsFor(leftIds), PENDING.PLATE), ...collectionBundle(batch, pick.lines, newPlates), ...keepMaterialActions(outputsFor(bagIds))])]);
        const ok = await runSteps(`Collect plates for ${batch.name}`, steps);
        setBusy(null);
        return ok;
    };

    const keepMaterials = async (outputIds) => {
        setBusy('keep');
        const ok = await runSteps(`Bags and sheets for ${batch.name}`, [
            [`Mark ${plural(outputIds.length, 'shop')} kept at the printing area`, () => apply(keepMaterialActions(outputIds))]
        ]);
        setBusy(null);
        return ok;
    };

    const stockMissing = async (job, out) => {
        setBusy('keep');
        await runSteps(`${out.shop || 'The shop'} to Pending`, [
            ['Take it off this list and put its plate back', () => apply(stockMissingActions(job, out, plates))]
        ]);
        setBusy(null);
    };

    // One shop's misprint and wastage, from the checking area.
    const saveCheck = async (job, out, row) => {
        setSavingRow(out.id);
        const ok = await runSteps(`Check ${out.shop || 'the shop'}`, [
            ['Save misprint and wastage', () => apply(checkActions(batch.machine, job, out, row))]
        ]);
        setSavingRow(null);
        return ok;
    };

    const start = async (job) => {
        setBusy(`start-${job.id}`);
        await runSteps(`Start ${job.colours}`, [
            ['Start printing', () => apply([['UpdateRecord', JOBS_TABLE, job.id, { Printing_Started: true }]])]
        ]);
        setBusy(null);
    };

    const complete = async (job, form) => {
        setBusy(`complete-${job.id}`);
        const ok = await runSteps(`Complete ${job.colours}`, [
            job.modelDesign
                ? ['Record the run, book its sheets and close the job', () => apply(runCompletionActions(job, form, Date.now() / 1000))]
                : ['Close the job', () => apply(finishActions(job, form.damaged))]
        ]);
        setBusy(null);
        if (ok) setCompletingId(null);
        return ok;
    };

    // One shop's figures, saved as soon as that shop is printed.
    const saveRow = async (job, out, row, damaged) => {
        setSavingRow(out.id);
        const ok = await runSteps(`Save ${out.shop || 'the shop'}`, [
            ['Save the figures', () => apply([...rowActions(batch.machine, out, row), ...plateStatusActions(job, damaged)])]
        ]);
        setSavingRow(null);
        return ok;
    };

    // A shop its plate stopped: to the next list.
    const notPrinted = async (job, out, damaged) => {
        setSavingRow(out.id);
        const ok = await runSteps(`${out.shop || 'The shop'} to Pending`, [
            ['Take it off this list and keep the reason', () => apply(notPrintedActions(job, out, damaged))]
        ]);
        setSavingRow(null);
        if (ok && job.outputs.length === 1) setCompletingId(null);
        return ok;
    };

    const giveBack = async () => {
        setBusy('return');
        await runSteps(`Return plates for ${batch.name}`, [
            [`Put back or retire ${plural(plan.length, 'plate')} and close the batch`, () => apply(returnBundle(batch, plan, dateToEpoch(todayStr())))]
        ]);
        setBusy(null);
    };

    return (
        <div className="space-y-4">
            <Card className="p-3 flex items-center justify-between gap-2">
                <div className="text-sm text-slate-600">
                    {plural(batch.jobs.length, 'colour job')} · {plural(batch.jobs.reduce((n, j) => n + j.outputs.length, 0), 'shop')}
                </div>
                <Pill className={STAGE_STYLE[stage]}>{stage}</Pill>
            </Card>
            <FactoryDays orders={batch.jobs.flatMap((j) => j.subOrders)} most={6} />

            {inkJobs.some((j) => j.started) && (
                <div className="sticky top-14 z-[5]"><PrintingDutyBar progress={progress} /></div>
            )}

            {inkJobs.length > 0 && (
                <Button variant="secondary" className="w-full" icon={FileText} onClick={() => setShowList(true)}>
                    See the list
                </Button>
            )}
            {showList && (
                <PrintingListSheet
                    machine={batch.machine}
                    title={`Batch ${batch.id}${batch.name ? ` · ${batch.name}` : ''}`}
                    subOrders={batch.jobs.filter((j) => !j.modelDesign).flatMap((j) => j.subOrders)}
                    runSql={runSql} getHeaders={getHeaders} getUrl={getUrl}
                    onClose={() => setShowList(false)}
                />
            )}

            {/* box bags come ready from the godown: collected near the list, booked for the incharge to acknowledge */}
            <BoxBagCollectCard batch={batch} runSql={runSql} apply={apply} runSteps={runSteps} canCollect={canKeep} />

            {platesError && <p className="text-sm text-rose-600">{platesError}</p>}

            {/* 1. plates out */}
            {!batch.platesCollected && (
                <PlatesToCollect key={batch.id} batch={batch} plates={plates} canHandle={canHandlePlates} busy={busy}
                    canKeep={canKeep}
                    problemsFor={(keptIds) => collectionProblems(pickOf(keptIds).lines)} shortFor={shortOf} onCollect={collect}
                    runSql={runSql} getHeaders={getHeaders} getUrl={getUrl} />
            )}

            {batch.platesCollected && !batch.platesReturned && (
                <MaterialsToKeep key={`m${batch.id}`} batch={batch} canKeep={canKeep} busy={busy || (platesError ? 'plates' : null)} onKeep={keepMaterials} onMissing={stockMissing} />
            )}

            {/* 2. jobs: one per ink colour, each with its shops */}
            <div className="space-y-3">
                {jobsInWorkOrder(batch.jobs).map((job) => (
                    <Card key={job.id} className="overflow-hidden">
                        <div className="px-3 py-2 bg-slate-50 border-b border-slate-200 flex items-center gap-2">
                            <div className="min-w-0 flex-1">
                                <div className="font-semibold text-slate-800">{job.colours}</div>
                                {job.modelDesign && (
                                    <div className="text-xs text-violet-700">
                                        {job.sheetSize} · print {job.runSheets.toLocaleString('en-IN')} sheets
                                        {job.cutInto > 1 && `, each cut in ${job.cutInto}`} —{' '}
                                        {job.orderSheets.toLocaleString('en-IN')} for the orders
                                        {job.runSheets * job.cutInto > job.orderSheets && `, ${(job.runSheets * job.cutInto - job.orderSheets).toLocaleString('en-IN')} to the bags godown`}
                                    </div>
                                )}
                                <div className="text-[11px] text-slate-500">
                                    Job {job.id} · {plural(job.outputs.length, 'shop')}
                                    {job.plates.length > 0 && ` · plates ${job.plates.map((id) => (plateById.get(id) ? plateLabel(plateById.get(id)) : id)).join(', ')}`}
                                </div>
                            </div>
                            <JobStatus job={job} />
                        </div>
                        <div className="divide-y divide-slate-100">
                            {(job.modelDesign ? job.outputs : shopsInWorkOrder(batch.machine, job.outputs)).map((out) => (
                                <div key={out.id} className={`px-3 py-2 ${!job.modelDesign && isRowSaved(batch.machine, out) ? 'bg-slate-100 opacity-50 grayscale' : ''}`}>
                                    <ShopOutput
                                        shop={out.shop || (job.modelDesign ? `${job.modelDesign} design, for ${plural(out.subOrders.length, 'order')}` : '')}
                                        city={out.city}
                                        subOrders={out.subOrders}
                                        right={job.completed || (job.started && !job.modelDesign && isRowSaved(batch.machine, out)) ? (
                                            <div className="text-right text-xs text-slate-600 tabular-nums shrink-0">
                                                {(job.modelDesign
                                                    ? [{ label: 'printed', value: out.printedCount }, { label: 'kg', value: num(out.printedKg).toFixed(2) }]
                                                    : enteredFigures(batch.machine, out)
                                                ).map((f) => <div key={f.label}>{f.label} <b>{f.value}</b></div>)}
                                            </div>
                                        ) : null}
                                    />
                                </div>
                            ))}
                        </div>
                        {job.completed && (
                            <div className="px-3 py-1.5 border-t border-slate-100 text-xs text-slate-500">
                                Wastage {num(job.wastageKg).toFixed(2)} kg
                                {job.damagedPlates.length > 0 && ` · damaged ${job.damagedPlates.map((id) => (plateById.get(id) ? plateLabel(plateById.get(id)) : id)).join(', ')}`}
                            </div>
                        )}
                        {canCheck && !job.modelDesign && (waitingCheck(batch, job).length > 0 || job.outputs.some((o) => o.checked)) && (
                            <div className="p-3 border-t border-slate-100">
                                <Button className="w-full !bg-indigo-600 hover:!bg-indigo-700" disabled={Boolean(busy)} onClick={() => setCheckingId(job.id)} icon={CheckCircle2}>
                                    Checking · {waitingCheck(batch, job).length} waiting, {job.outputs.filter((o) => o.checked).length} done
                                </Button>
                            </div>
                        )}
                        {canCheck && !canRun && !job.modelDesign && !job.completed && (
                            <p className="px-3 py-2 border-t border-slate-100 text-xs text-slate-500">Checking opens when all shops of {job.colours} are printed and it is finished.</p>
                        )}
                        {canRun && !job.completed && (
                            <div className="p-3 border-t border-slate-100">
                                {job.started ? (
                                    <Button className="w-full !bg-fuchsia-600 hover:!bg-fuchsia-700" disabled={Boolean(busy)} onClick={() => setCompletingId(job.id)} icon={CheckCircle2}>
                                        {job.modelDesign ? `Enter figures · complete ${job.colours}` : `Enter figures · ${job.outputs.length - unsavedRows(batch.machine, job).length} of ${job.outputs.length} saved`}
                                    </Button>
                                ) : (
                                    <Button variant="outline" className="w-full" disabled={Boolean(busy) || !canStart(batch, job)} onClick={() => start(job)} icon={busy === `start-${job.id}` ? Loader2 : PlayCircle}>
                                        {batch.platesCollected ? `Start ${job.colours}` : 'Start (plates not collected yet)'}
                                    </Button>
                                )}
                            </div>
                        )}
                    </Card>
                ))}
            </div>

            {/* 3. plates back */}
            {canReturnPlates(batch) && (
                <Card className="p-3 space-y-2">
                    <div className="flex items-center gap-2 font-semibold text-slate-800"><Undo2 size={16} /> Plates back</div>
                    <div className="divide-y divide-slate-100">
                        {plan.map((p) => (
                            <div key={p.plate.id} className="py-2 flex items-center gap-2">
                                <div className="min-w-0 flex-1">
                                    <div className="text-sm font-semibold text-slate-800">{p.plate.rackCode || p.plate.plateNo}</div>
                                    <div className="text-xs text-slate-500 truncate">{designText(p.plate)} · {p.job.colours}</div>
                                </div>
                                {p.action === 'RETURNED' ? (
                                    <span className="text-xs text-slate-500">back to {p.plate.rackCode || 'its rack'}</span>
                                ) : (
                                    <Pill className="text-rose-700 bg-rose-50 ring-rose-200">{p.action}</Pill>
                                )}
                            </div>
                        ))}
                    </div>
                    {planProblems.map((m) => <p key={m} className="text-xs text-rose-600">{m}</p>)}
                    {canHandlePlates ? (
                        <Button className="w-full" disabled={Boolean(busy) || planProblems.length > 0} onClick={giveBack} icon={busy === 'return' ? Loader2 : Undo2}>
                            Plates returned
                        </Button>
                    ) : (
                        <p className="text-xs text-slate-500">The plates incharge puts these back.</p>
                    )}
                </Card>
            )}

            {checking && (
                <PrintingCheckSheet
                    machine={batch.machine} job={checking} canCorrect={canCorrect} savingRow={savingRow}
                    onClose={() => setCheckingId(null)} onSave={(out, row) => saveCheck(checking, out, row)}
                />
            )}
            {completing && completing.modelDesign && (
                <RunCompleteModal
                    job={completing}
                    plates={completing.plates.map((id) => plateById.get(id)).filter(Boolean)}
                    busy={busy === `complete-${completing.id}`}
                    onClose={() => setCompletingId(null)}
                    onSubmit={(form) => complete(completing, form)}
                />
            )}
            {completing && !completing.modelDesign && (
                <PrintingEntrySheet
                    machine={batch.machine}
                    job={completing}
                    progress={progress}
                    canCorrect={canCorrect}
                    plates={completing.plates.map((id) => plateById.get(id)).filter(Boolean)}
                    busy={busy === `complete-${completing.id}`}
                    onClose={() => setCompletingId(null)}
                    savingRow={savingRow}
                    onSaveRow={(out, row, damaged) => saveRow(completing, out, row, damaged)}
                    onNotPrinted={(out, damaged) => notPrinted(completing, out, damaged)}
                    onFinish={(damaged) => complete(completing, { damaged })}
                    runSql={runSql} getHeaders={getHeaders} getUrl={getUrl}
                />
            )}
        </div>
    );
};

// Completing a model-design run: plain sheets in, good printed sheets out, and
// where those go -- shown before saving, because saving books them.
const RunCompleteModal = ({ job, plates, busy, onClose, onSubmit }) => {
    const [form, setForm] = useState({ sheetsUsed: String(job.runSheets || ''), printedCount: '', printedKg: '', misprintKg: '', wastageKg: '' });
    const [damaged, setDamaged] = useState(() => new Set());
    const [tried, setTried] = useState(false);
    const full = { ...form, damaged: [...damaged] };
    const problems = runCompletionProblems(job, full);
    const split = runSplit(job, form.printedCount);
    const set = (key) => (e) => setForm((prev) => ({ ...prev, [key]: e.target.value }));
    const toggleDamaged = (id) => setDamaged((prev) => {
        const next = new Set(prev);
        if (next.has(id)) next.delete(id); else next.add(id);
        return next;
    });
    const input = 'mt-1 w-full border border-slate-200 rounded-lg px-2 py-2 text-base text-slate-800';
    const fmt = (n) => num(n).toLocaleString('en-IN');

    return (
        <div className="fixed inset-0 bg-black/60 flex items-end sm:items-center justify-center z-50 sm:p-4" onClick={onClose}>
            <div className="bg-white w-full sm:max-w-md rounded-t-2xl sm:rounded-2xl shadow-xl p-4 space-y-3 max-h-[90vh] overflow-y-auto" onClick={(e) => e.stopPropagation()}>
                <div className="flex items-center justify-between">
                    <h2 className="font-semibold text-slate-800">Complete {job.colours} · {job.sheetSize}</h2>
                    <button onClick={onClose} className="p-1 rounded hover:bg-slate-100"><X size={18} /></button>
                </div>
                <div className="grid grid-cols-2 gap-2">
                    <label className="text-[11px] text-slate-500">Plain sheets used
                        <input inputMode="numeric" value={form.sheetsUsed} onChange={set('sheetsUsed')} className={input} />
                    </label>
                    <label className="text-[11px] text-slate-500">Good sheets printed{job.cutInto > 1 ? ' (before cutting)' : ''}
                        <input inputMode="numeric" value={form.printedCount} onChange={set('printedCount')} className={input} />
                    </label>
                    <label className="text-[11px] text-slate-500">Printed kg
                        <input inputMode="decimal" value={form.printedKg} onChange={set('printedKg')} className={input} />
                    </label>
                    <label className="text-[11px] text-slate-500">Misprint kg
                        <input inputMode="decimal" value={form.misprintKg} onChange={set('misprintKg')} className={input} />
                    </label>
                </div>
                <label className="block text-xs text-slate-500">Wastage for the run (kg)
                    <input inputMode="decimal" value={form.wastageKg} onChange={set('wastageKg')} className={input} />
                </label>
                {num(form.printedCount) > 0 && (
                    <div className="rounded-lg bg-violet-50 border border-violet-200 p-2.5 text-xs text-violet-900 space-y-0.5">
                        <div>{fmt(form.sheetsUsed)} plain sheets out of the printing area</div>
                        <div>{fmt(split.toOrders)} {job.modelDesign} sheets stay in the printing area for the customer print</div>
                        {split.toStock > 0 && <div>{fmt(split.toStock)} {job.modelDesign} sheets to the bags godown</div>}
                        {split.short > 0 && <div className="text-rose-700">{fmt(split.short)} short of what the orders need</div>}
                    </div>
                )}
                {plates.length > 0 && (
                    <div>
                        <div className="text-xs text-slate-500 mb-1">Tap the plate if it cannot be used again</div>
                        <div className="flex flex-wrap gap-1.5">
                            {plates.map((p) => (
                                <button key={p.id} type="button" onClick={() => toggleDamaged(p.id)}
                                    className={`px-2.5 py-1 rounded-full text-xs font-semibold border ${damaged.has(p.id) ? 'bg-rose-600 text-white border-rose-600' : 'bg-white text-slate-600 border-slate-200'}`}>
                                    {plateLabel(p)}{damaged.has(p.id) ? ' · damaged' : ''}
                                </button>
                            ))}
                        </div>
                    </div>
                )}
                {tried && problems.map((p) => <p key={p} className="text-xs text-rose-600">{p}</p>)}
                <Button className="w-full !bg-violet-600 hover:!bg-violet-700" disabled={busy}
                    onClick={() => { setTried(true); if (problems.length === 0) onSubmit(full); }}
                    icon={busy ? Loader2 : CheckCircle2}>
                    Complete and book the sheets
                </Button>
            </div>
        </div>
    );
};

export default PrintingJobsView;
