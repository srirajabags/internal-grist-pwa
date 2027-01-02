import { describe, it, expect } from 'vitest';
import {
    queueSql, outputsQuery, factoryQueueQuery, subOrderFromRow, batchesFromRows, batchStage, batchProblem, batchFields, batchPlan, jobFields, outputFields,
    newDesignRecord, newSideRecords, registrationSides, collectionProblems, collectionBundle, withOrders, leaveForNextList, stockMissingActions, notPrintedActions, PENDING, canStart,
    completionProblems, completionActions, canReturnPlates, returnPlan, returnPlanProblems, returnBundle,
    PRINTING_RELEASED_AT
} from './printingJobs';
import { STATUS } from './printingPlates';

const so = (fields) => ({
    id: 1, material: 'NON-WOVEN', plate: 'PLATE', print: 'SINGLE COLOUR', printingColour: '["RED"]',
    customer: 7, shop: 'Zara Textiles', ...fields
});

describe('queueSql — only work cut since release (user, 1 Nov 2026)', () => {
    it('ignores production finished before printing went live', () => {
        expect(queueSql()).toContain(`Production_Completed_At >= ${PRINTING_RELEASED_AT}`);
    });

    it('leaves out orders a printing job already has, looking inside each job\'s list', () => {
        expect(queueSql()).toMatch(/json_each\(CASE WHEN json_valid\(j\.Sub_Orders\)/);
        expect(queueSql()).toMatch(/taken\.so_id IS NULL/);
    });
});

describe('factoryQueueQuery — by production batch (user, 26 Dec 2026)', () => {
    const { sql, args } = factoryQueueQuery(10, 20);

    it('picks by the batch date, and by factory date only when there is no batch', () => {
        expect(sql).toContain('COALESCE(cut.batch_date, so.Factory_Updated_Date) >= ?');
        expect(sql).toContain('COALESCE(cut.batch_date, so.Factory_Updated_Date) <= ?');
        expect(args).toEqual([10, 20]);
    });

    it('takes the batch that first cut the order, not its sidepatty or handle batch', () => {
        expect(sql).toContain('MIN(b.id)');
        expect(sql).toContain("IN ('ROLLS TO DCUT', 'ROLLS TO SHEETS', 'ROLLS TO PRESSING HANDLES')");
    });

    it('carries the batch date onto the order', () => {
        expect(subOrderFromRow({ id: 1, production_date: 15 }).productionDate).toBe(15);
        expect(subOrderFromRow({ id: 1 }).productionDate).toBeNull();
    });
});

describe('outputsQuery — the shops of a batch, as Grist returns them', () => {
    it('gives no column a name the table already has: SQL would rename it "shop:1" (26 Dec 2026)', () => {
        // Printing_Job_Outputs' columns on 26 Dec 2026.
        const columns = ['id', 'manualSort', 'Printing_Job', 'Customer', 'Sub_Orders', 'Printed_Count', 'Printed_Weight_Kg_',
            'Misprint_Weight_Kg_', 'Shop', 'Order_IDs', 'Output_ID', 'Notes', 'Wastage_Weight_Kg_', 'Sheets_Printed',
            'Misprint_Bags', 'Rolls_Used', 'Return_Rolls', 'Billing_Weight_Kg_'].map((c) => c.toLowerCase());
        const { sql } = outputsQuery([3]);
        expect(sql).toContain('op.*');
        const aliases = [...sql.matchAll(/ AS (\w+)/g)].map((m) => m[1].toLowerCase());
        expect(aliases.length).toBeGreaterThan(0);
        expect(aliases.filter((a) => columns.includes(a))).toEqual([]);
    });
});

describe('batchPlan — jobs by ink set, an output per order (user, 22 Dec 2026)', () => {
    const plan = batchPlan([
        so({ id: 1, customer: 7, shop: 'Zara Textiles', sourceJob: 300 }),
        so({ id: 2, customer: 8, shop: 'Anand Mens Wear', sourceJob: 301 }),
        so({ id: 3, customer: 7, shop: 'Zara Textiles', sourceJob: 300 }),
        so({ id: 4, printingColour: '["BLUE","RED"]', customer: 7, shop: 'Zara Textiles' })
    ]);

    it('makes one job per ink set', () => {
        expect(plan.map((j) => j.colours)).toEqual(['RED', 'BLUE + RED']);
    });

    it('gives every order its own row, as the paper lists record each size', () => {
        // Was one output per shop (Nov); the operator now enters figures per row.
        const red = plan.find((j) => j.colours === 'RED');
        expect(red.outputs.map((o) => [o.shop, o.subOrders.map((x) => x.id)]))
            .toEqual([['Zara Textiles', [1]], ['Anand Mens Wear', [2]], ['Zara Textiles', [3]]]);
    });

    it('writes the job with all its orders and the production jobs they came from, once each', () => {
        const red = plan.find((j) => j.colours === 'RED');
        expect(jobFields(9, red)).toEqual({
            Printing_Job_Batch: 9, Printing_Colours: 'RED', Sub_Orders: ['L', 1, 2, 3], Source_Jobs: ['L', 300, 301]
        });
        expect(outputFields(40, red.outputs[2])).toEqual({ Printing_Job: 40, Customer: 7, Sub_Orders: ['L', 3] });
    });

    it('needs a machine and at least one order; the batch row holds just day and machine', () => {
        expect(batchProblem('', [so({})])).toMatch(/machine/);
        expect(batchProblem('SINGLE COLOUR', [])).toMatch(/at least one/);
        expect(batchProblem('SINGLE COLOUR', [so({}), so({ id: 2, printingColour: '["BLUE"]' })])).toBeNull();
        expect(batchFields({ date: 5, machine: 'SINGLE COLOUR' })).toEqual({ Date: 5, Machine: 'SINGLE COLOUR' });
    });
});

describe('batchesFromRows — batch, jobs, outputs and the orders behind them', () => {
    const rows = [
        { batch_id: 3, machine: 'SINGLE COLOUR', plates_collected: 1, job_id: 8, colours: 'RED', sub_orders: '[40,41]', plates: '[5,6]', damaged_plates: '[6]' },
        { batch_id: 3, machine: 'SINGLE COLOUR', plates_collected: 1, job_id: 9, colours: 'BLACK', sub_orders: '[42]', plates: null },
        { batch_id: 4, machine: 'TWO COLOUR', job_id: null }
    ];
    const outputs = [{ id: 70, job_id: 8, Customer: 7, Shop: 'Zara Textiles', customer_shop: 'Zara Textiles', Sub_Orders: '[40,41]', Printed_Count: 500 }];
    const subOrders = [so({ id: 40 }), so({ id: 41 }), so({ id: 42 })];
    const [b3, b4] = batchesFromRows(rows, outputs, subOrders);

    it('nests jobs under their batch in printing sequence and keeps an empty batch', () => {
        expect(b3.jobs.map((j) => [j.id, j.colours])).toEqual([[9, 'BLACK'], [8, 'RED']]);
        expect(b4.jobs).toEqual([]);
    });

    it('hangs each shop output and its orders on its job', () => {
        const [out] = b3.jobs[1].outputs;
        expect(out).toMatchObject({ id: 70, shop: 'Zara Textiles', subOrderIds: [40, 41], printedCount: 500 });
        expect(out.subOrders.map((x) => x.id)).toEqual([40, 41]);
        expect(b3.jobs[0].outputs).toEqual([]);
    });

    it('reads reference lists from SQL JSON', () => {
        expect(b3.jobs[1]).toMatchObject({ plates: [5, 6], damagedPlates: [6], subOrderIds: [40, 41] });
        expect(b3.jobs[0].plates).toEqual([]);
    });
});

describe('batchStage — where a batch is on the floor', () => {
    const job = (f) => ({ started: false, completed: false, ...f });

    it('waits for plates before anything else', () => {
        expect(batchStage({ platesCollected: false, jobs: [job()] })).toBe('PLATES TO COLLECT');
    });

    it('asks for the plates back once every job is done', () => {
        expect(batchStage({ platesCollected: true, jobs: [job({ started: true, completed: true })] })).toBe('PLATES TO RETURN');
        expect(batchStage({ platesCollected: true, jobs: [job({ started: true, completed: true }), job()] })).toBe('PRINTING');
    });

    it('is closed only when the plates are back', () => {
        expect(batchStage({ platesCollected: true, platesReturned: true, jobs: [] })).toBe('CLOSED');
    });
});

describe('a new design\'s plates enter the register when picked', () => {
    const order = so({ id: 40, plateCount: 2, customer: 5, city: 'Kurnool', bagW: 12, bagH: 16, shop: 'New Shop TYPE-3 AFT', orderDate: 500 });

    // 15 Nov 2026: one design row, one Plate_Sides row per physical plate, each
    // checked, damaged and replaced on its own.
    it('registers the design once, as the plate sheet has it', () => {
        expect(newDesignRecord(order)).toMatchObject({
            Customer: 5, Source_Sub_Order: 40, Plate_Type: 'PLATE', Plate_Count: 2,
            Rack: 'K', Slot: null, Reusable: true, Orders: ['L', 40], Made_On: 500, Last_Used_On: 500
        });
        // Its status is its sides' (plateSets.designStatus), never written.
        expect(newDesignRecord(order)).not.toHaveProperty('Status');
    });

    it('gives it a side per plate, each its place, already out with the job', () => {
        expect(newSideRecords({ id: 12 }, order, 900)).toEqual([
            { Design: 900, Side_No: 1, Status: STATUS.ISSUED, Issued_To_Job: 12, Verified: true, Made_On: 500 },
            { Design: 900, Side_No: 2, Status: STATUS.ISSUED, Issued_To_Job: 12, Verified: true, Made_On: 500 }
        ]);
        expect(newSideRecords({ id: 12 }, so({ plateCount: null }), 901)).toHaveLength(1);
    });

    it('builds every new design\'s sides from the ids that came back, remembering whose each is', () => {
        const { actions, owners } = registrationSides([{ job: { id: 12 }, so: order }, { job: { id: 13 }, so: null }], [900, 901]);
        expect(actions.map((a) => [a[1], a[3].Design, a[3].Side_No])).toEqual([['Plate_Sides', 900, 1], ['Plate_Sides', 900, 2], ['Plate_Sides', 901, 1]]);
        expect(owners).toEqual([{ jobId: 12, designId: 900 }, { jobId: 12, designId: 900 }, { jobId: 13, designId: 901 }]);
        expect(() => registrationSides([{ job: { id: 12 }, so: order }], [])).toThrow(/No design id/);
    });

    it('takes the slot the office already wrote into the shop name, of its own kind', () => {
        const stereo = so({ plate: 'STEREO', shop: 'Shop TYPE-3 AFT K-12 KS 4', city: 'Kurnool' });
        expect(newDesignRecord(stereo)).toMatchObject({ Plate_Type: 'STEREO', Rack: 'K', Slot: 4 });
    });

    it('marks a plastic-cover plate single-use from the start', () => {
        expect(newDesignRecord(so({ material: 'PLASTIC' })).Reusable).toBe(false);
    });
});

describe('plate collection', () => {
    const job = { id: 12 };
    const inRack = { id: 5, plateNo: 'PL-00005', rackCode: 'K-2', status: STATUS.IN_RACK, rack: 'K', slot: 2 };

    it('will not take a plate another job has out', () => {
        const busy = { ...inRack, status: STATUS.ISSUED, issuedToJob: 99 };
        expect(collectionProblems([{ job, plate: busy }])).toEqual(['K-2 is out with job 99.']);
    });

    it('lets a retried collection through for a plate already out with this job', () => {
        expect(collectionProblems([{ job, plate: { ...inRack, status: STATUS.ISSUED, issuedToJob: 12 } }])).toEqual([]);
    });

    it('issues each plate, tells the job, and marks the batch collected in one bundle', () => {
        const bundle = collectionBundle({ id: 3 }, [{ job, plate: inRack }], [{ jobId: 12, plateId: 77, designId: 70 }]);
        expect(bundle[0]).toEqual(['UpdateRecord', 'Plate_Sides', 5, { Status: STATUS.ISSUED, Issued_To_Job: 12 }]);
        expect(bundle).toContainEqual(['UpdateRecord', 'Printing_Jobs', 12, { Plates: ['L', 5, 77] }]);
        expect(bundle.at(-1)).toEqual(['UpdateRecord', 'Printing_Job_Batches', 3, { Plates_Collected: true }]);
    });

    // "Plate movements will always be at plate level" (user, 15 Nov 2026).
    it('takes a two-plate design out whole: both sides with the job, one movement for the plate', () => {
        const s1 = { ...inRack, id: 501, designId: 6124 };
        const s2 = { ...s1, id: 502, plateInSet: 2 };
        const bundle = collectionBundle({ id: 3 }, [{ job, plate: s1 }, { job, plate: s2 }],
            [{ jobId: 12, plateId: 601, designId: 900 }, { jobId: 12, plateId: 602, designId: 900 }]);
        const moves = bundle.filter((a) => a[1] === 'Printing_Plate_Movements').map((a) => a[3].Plate);
        expect(moves).toEqual([6124, 900]);
        expect(bundle).toContainEqual(['UpdateRecord', 'Printing_Jobs', 12, { Plates: ['L', 501, 502, 601, 602] }]);
    });

    it('does not issue a plate twice when a collection is retried', () => {
        const already = { ...inRack, status: STATUS.ISSUED, issuedToJob: 12 };
        const bundle = collectionBundle({ id: 3 }, [{ job, plate: already }]);
        expect(bundle.filter((a) => a[1] === 'Printing_Plate_Movements')).toHaveLength(0);
    });

    it('counts picking an unchecked plate as checking it', () => {
        const [[, , , fields]] = collectionBundle({ id: 3 }, [{ job, plate: { ...inRack, status: STATUS.UNVERIFIED } }]);
        expect(fields.Verified).toBe(true);
    });
});

describe('plates not available — the order goes to the next list (user, 26 Dec 2026)', () => {
    const jobs = [
        { id: 8, subOrders: [so({ id: 40 }), so({ id: 41 })] },
        { id: 9, subOrders: [so({ id: 42 })] },
        { id: 10, subOrders: [so({ id: 43 })] }
    ];
    const kept = new Set([40, 43]);

    it('takes the unticked orders out of their jobs, and touches no other job', () => {
        expect(leaveForNextList(jobs, kept)).toEqual([
            ['UpdateRecord', 'Printing_Jobs', 8, { Sub_Orders: ['L', 40] }],
            ['UpdateRecord', 'Printing_Jobs', 9, { Sub_Orders: ['L'] }]
        ]);
        expect(leaveForNextList(jobs, new Set([40, 41, 42, 43]))).toEqual([]);
    });

    it('collects plates for the ticked orders only', () => {
        expect(withOrders(jobs, kept).map((j) => [j.id, j.subOrders.map((x) => x.id)])).toEqual([[8, [40]], [10, [43]]]);
    });

    it('shows the batch without them, though their rows stay in Grist', () => {
        const rows = [
            { batch_id: 3, machine: 'SINGLE COLOUR OFFSET 2', job_id: 8, colours: 'RED', sub_orders: '[40]' },
            { batch_id: 3, machine: 'SINGLE COLOUR OFFSET 2', job_id: 9, colours: 'BLUE', sub_orders: null }
        ];
        const outputs = [[70, 8, 40], [71, 8, 41], [72, 9, 42]].map(([id, job_id, order]) => ({ id, job_id, Sub_Orders: `[${order}]` }));
        const [batch] = batchesFromRows(rows, outputs, [so({ id: 40 }), so({ id: 41 }), so({ id: 42 })]);
        expect(batch.jobs.map((j) => [j.id, j.outputs.map((o) => o.id)])).toEqual([[8, [70]]]);
    });
});

describe('canStart — no printing without plates', () => {
    it('waits for the batch\'s plates and needs one on the job', () => {
        expect(canStart({ platesCollected: false }, { plates: [1] })).toBe(false);
        expect(canStart({ platesCollected: true }, { plates: [] })).toBe(false);
        expect(canStart({ platesCollected: true }, { plates: [1] })).toBe(true);
        expect(canStart({ platesCollected: true }, { plates: [1], started: true })).toBe(false);
    });
});

describe('completion — every shop\'s output, and the job\'s wastage once (user, 1 Nov 2026)', () => {
    const job = { id: 8, plates: [5, 6], outputs: [{ id: 70, shop: 'Zara Textiles' }, { id: 71, shop: 'Anand Mens Wear' }] };
    const good = {
        outputs: {
            70: { printedCount: '500', printedKg: '12.5', misprintKg: '0' },
            71: { printedCount: '200', printedKg: '5', misprintKg: '0.3' }
        },
        wastageKg: '0.4',
        damaged: [6]
    };

    it('accepts a full report, zeros included', () => {
        expect(completionProblems(job, good)).toEqual([]);
    });

    it('names the shop whose figure is missing', () => {
        const form = { ...good, outputs: { ...good.outputs, 71: { ...good.outputs[71], misprintKg: '' } } };
        expect(completionProblems(job, form)).toEqual(['Anand Mens Wear: enter the misprint weight in kg (0 if none).']);
    });

    it('refuses a fractional or missing count, and a printed weight of zero', () => {
        const form = { ...good, outputs: { ...good.outputs, 70: { printedCount: '12.5', printedKg: '0', misprintKg: '0' } } };
        expect(completionProblems(job, form)).toHaveLength(2);
    });

    it('wants the job\'s wastage, once', () => {
        expect(completionProblems(job, { ...good, wastageKg: '' })).toEqual(['Enter the wastage for the job in kg (0 if none).']);
    });

    it('writes each shop\'s numbers, then the job, in one bundle', () => {
        expect(completionActions(job, good)).toEqual([
            ['UpdateRecord', 'Printing_Job_Outputs', 70, { Printed_Count: 500, Printed_Weight_Kg_: 12.5, Misprint_Weight_Kg_: 0 }],
            ['UpdateRecord', 'Printing_Job_Outputs', 71, { Printed_Count: 200, Printed_Weight_Kg_: 5, Misprint_Weight_Kg_: 0.3 }],
            ['UpdateRecord', 'Printing_Jobs', 8, { Printing_Completed: true, Wastage_Weight_Kg_: 0.4, Damaged_Plates: ['L', 6] }]
        ]);
    });

    it('only marks damaged a plate the job actually ran with', () => {
        const [, , jobUpdate] = completionActions(job, { ...good, damaged: [6, 99] });
        expect(jobUpdate[3].Damaged_Plates).toEqual(['L', 6]);
    });
});

describe('plates back', () => {
    const kept = { id: 5, plateNo: 'PL-00005', sourceSubOrder: 40, status: STATUS.ISSUED, material: 'NON-WOVEN', plateType: 'PLATE', rack: 'K', slot: 2, orders: [10] };
    const single = { id: 6, sourceSubOrder: 41, status: STATUS.ISSUED, material: 'PLASTIC', plateType: 'PLATE', rack: 'K', slot: null };
    const batch = (jobs) => ({ id: 3, platesCollected: true, jobs });
    const job = (f) => ({ id: 1, completed: true, plates: [5], damagedPlates: [], subOrders: [{ id: 40 }, { id: 41 }], ...f });

    it('waits until every job is done', () => {
        expect(canReturnPlates(batch([job(), job({ completed: false })]))).toBe(false);
        expect(canReturnPlates(batch([job()]))).toBe(true);
    });

    it('sends each plate where the operator said: back, retired, or binned when single-use', () => {
        const plan = returnPlan(batch([job({ plates: [5, 6] })]), [kept, single]);
        expect(plan.map((p) => [p.plate.id, p.action])).toEqual([[5, 'RETURNED'], [6, 'DISCARDED']]);
        const worn = returnPlan(batch([job({ damagedPlates: [5] })]), [kept]);
        expect(worn[0].action).toBe('DAMAGED');
    });

    it('puts a plate back without asking for a slot, even one that never had a number', () => {
        const plan = returnPlan(batch([job()]), [{ ...kept, slot: null }]);
        expect(returnPlanProblems(plan)).toEqual([]);
        expect(returnBundle({ id: 3 }, plan, 1000)[0]).toEqual(['UpdateRecord', 'Plate_Sides', 5,
            { Status: STATUS.IN_RACK, Issued_To_Job: null }]);
    });

    it('puts a two-plate design back whole, but retires the one side the operator marked damaged on its own', () => {
        const s1 = { ...kept, id: 501, designId: 6124 };
        const s2 = { ...s1, id: 502, plateInSet: 2 };
        const s3 = { ...s1, id: 503, plateInSet: 3 };
        const plan = returnPlan(batch([job({ plates: [501, 502, 503], damagedPlates: [503] })]), [s1, s2, s3]);
        const moves = returnBundle({ id: 3 }, plan, 1000).filter((a) => a[1] === 'Printing_Plate_Movements').map((a) => a[3]);
        expect(moves.map((m) => [m.Action, m.Side ?? null])).toEqual([['RETURNED', null], ['DAMAGED', 503]]);
        expect(moves.every((m) => m.Plate === 6124 && m.Printing_Job === 1)).toBe(true);
    });

    it('records on the plate only the job\'s orders it printed, and today as its last use', () => {
        const plan = returnPlan(batch([job()]), [kept]);
        expect(returnBundle({ id: 3 }, plan, 1000)).toContainEqual(['UpdateRecord', 'Printing_Plates', 5,
            { Last_Used_On: 1000, Orders: ['L', 10, 40] }]);
    });

    it('leaves a plate already put back alone on a retry', () => {
        expect(returnPlan(batch([job()]), [{ ...kept, status: STATUS.IN_RACK }])).toEqual([]);
    });
});

describe('stockMissingActions — bags did not come, so the shop waits for the next list (user, 28 Dec 2026)', () => {
    const plate = (id, order) => ({ id, designId: id, sourceSubOrder: order, status: STATUS.ISSUED, issuedToJob: 8, rack: 'K', slot: 5 });
    const job = { id: 8, plates: [5, 6], subOrders: [so({ id: 40 }), so({ id: 41 })] };
    const out = { id: 71, subOrderIds: [41], subOrders: [so({ id: 41 })] };

    it('takes the order off the job, says why, and puts its plate back', () => {
        const actions = stockMissingActions(job, out, [plate(5, 40), plate(6, 41)]);
        expect(actions.slice(0, 2)).toEqual([
            ['UpdateRecord', 'Printing_Jobs', 8, { Sub_Orders: ['L', 40], Plates: ['L', 5] }],
            ['UpdateRecord', 'Printing_Job_Outputs', 71, { Pending_Reason: PENDING.STOCK }]
        ]);
        expect(actions[2]).toEqual(['UpdateRecord', 'Plate_Sides', 6, { Status: STATUS.IN_RACK, Issued_To_Job: null }]);
        expect(actions[3][3]).toMatchObject({ Plate: 6, Action: 'RETURNED', Printing_Job: 8 });
    });

    it('keeps a plate another order of the job is printed with', () => {
        const shared = { ...job, plates: [5], subOrders: [so({ id: 40, reusedPlates: [5] }), so({ id: 41, reusedPlates: [5] })] };
        const actions = stockMissingActions(shared, { ...out, subOrders: [so({ id: 41, reusedPlates: [5] })] }, [plate(5, 0)]);
        expect(actions).toHaveLength(2);
        expect(actions[0][3].Plates).toEqual(['L', 5]);
    });
});

describe('notPrintedActions — a plate problem at the press (user, 2 Jan 2027)', () => {
    const out = { id: 71, subOrderIds: [41] };
    it('sends the shop to the next list and keeps its plate, marked damaged, with the job', () => {
        const job = { id: 8, plates: [5, 6], subOrders: [so({ id: 40 }), so({ id: 41 })] };
        expect(notPrintedActions(job, out, [6, 99])).toEqual([
            ['UpdateRecord', 'Printing_Jobs', 8, { Sub_Orders: ['L', 40], Damaged_Plates: ['L', 6] }],
            ['UpdateRecord', 'Printing_Job_Outputs', 71, { Pending_Reason: PENDING.PLATE }]
        ]);
    });
    it('finishes the ink when that was its last shop, and the job stays to give the plate back', () => {
        const [job] = notPrintedActions({ id: 8, plates: [6], subOrders: [so({ id: 41 })] }, out, []);
        expect(job[3].Printing_Completed).toBe(true);
        const row = { batch_id: 1, job_id: 8, sub_orders: '[]', completed: 1 };
        expect(batchesFromRows([{ ...row, plates: '[6]' }])[0].jobs.map((j) => j.plates)).toEqual([[6]]);
        expect(batchesFromRows([row])[0].jobs).toEqual([]);
    });
});
