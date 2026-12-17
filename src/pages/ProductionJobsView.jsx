import React, { useState, useEffect, useRef } from 'react';
import { useSearchParams, useNavigate } from 'react-router-dom';
import {
    ArrowLeft, Boxes, AlertCircle, Loader2, RefreshCw, Package,
    PlayCircle, CheckCircle2, Circle, Clock, ChevronRight, Layers, FileText, ArrowRight, Plus, X, Warehouse,
    AlertTriangle, Trash2, Lock, History, Printer, Zap, ChevronDown, CalendarRange, Copy, Download, XCircle, Filter
} from 'lucide-react';
import {
    findOutputCode, outputCodeSpecForJob, outputBookingGaps, bookingGapMessage, batchBookingGaps, batchGapMessage,
    bookingImportFiles, bookingTargets
} from '../domain/production/outputCode';
import { codesQuery, itemsQuery } from '../grist/outputCatalogue';
import {
    jobsClosedByFinishedCollection, canMarkFinishedCollected, finishedStockAlreadyMoved, finishedCollectionActions
} from '../domain/production/finishedCollection';
import { fetchIsDocOwner } from '../grist/docAccess';
import { collectionLines as rawCollectionLines, uncollectedLines } from '../domain/production/rawCollection';
import { batchPills, batchMatchesPills, pillFilterOptions } from '../domain/production/batchStage';
import { isStockOnlyBatch, canCloseStockOnlyBatch, closeStockOnlyBatchFields } from '../domain/production/stockOnlyBatch';

// What a pill's meaning looks like: something still owed is a red cross, something
// settled a green tick, and work on the machine right now its own blue. The icon
// carries the same distinction as the colour, for anyone who cannot tell the two
// colours apart.
const PILL_TONE = {
    action: { icon: XCircle, cls: 'text-red-700 bg-red-50 ring-1 ring-red-200' },
    done: { icon: CheckCircle2, cls: 'text-green-700 bg-green-50 ring-1 ring-green-200' },
    live: { icon: PlayCircle, cls: 'text-blue-700 bg-blue-50 ring-1 ring-blue-200' }
};
import Card from '../components/Card';
import Button from '../components/Button';
import CreateBatchModal from '../components/CreateBatchModal';
import WaitingForRollBox from '../components/WaitingForRollBox';
import MakeForStockModal from '../components/MakeForStockModal';
import { isStockJob, stockSubOrders, parseStockLines } from '../domain/production/stockJobs';
import CollectionChecklistModal from '../components/CollectionChecklistModal';
import ReturnChecklistModal from '../components/ReturnChecklistModal';
import DeleteBatchModal from '../components/DeleteBatchModal';
import WriteFailureModal from '../components/WriteFailureModal';
import ImagePreviewModal from '../components/ImagePreviewModal';
import { ItemVisual, Dim } from '../components/itemVisuals';
import { itemForm, FORM_LABEL, splitJobType } from '../domain/inventory/itemForms';
import {
    outputTypeFor, ROLL_WIDTH_TYPES, effectiveQty, outputSizeLabel,
    groupOutputCount, outputCount, pattyDims, bottomSheetDims, outputDims,
    OUTPUT_COUNT_UNIT, outputColour, isFastMovingArticle, rollsPerRun, planShape, rollWeightFactor,
    modelSheetRuns, readyKeyForSubOrder
} from '../domain/production/productionBatch';
import { choiceText } from '../grist/gristValues';
import { parseAttachmentId } from '../grist/attachments';
import {
    attrText, PIECES_PER_BUNDLE, countToKg, primaryUnitFor, SHEET_FORMS, countUnitFor, truthy
} from '../domain/inventory/txnDisplay';
import { readyDraw, takeUpTo } from '../domain/production/readyStock';
import { printingPlan, outputSplit, quantityFields, roundCount, countDivisor } from '../domain/production/outputSplit';
import { writableRecords } from '../grist/gristWrites';
import { newJournal } from '../grist/writeJournal';
import { jobLedger, batchLedger, outputBreakdown, drawnKg } from '../domain/production/jobLedger';
import { byRollWidth } from '../domain/production/jobOrder';
import { OUTPUT_BOOKED_SQL, firstBooked } from '../domain/production/outputBooked';
import { downloadCsv } from '../utils/csvFile';
import { wrapRows, wrapOverflows } from '../utils/gridRows';
import useDeviceType from '../hooks/useDeviceType';
import {
    isPrintingListType, printingListHeaders, printingListRows, printingListName
} from '../domain/production/printingList';
import { godownOf, godownForJob, splitStock, splitJobs, isLatentJob, PRINTING_AREA, BAGS_GODOWN } from '../domain/inventory/godown';

// Grist document holding the factory production tables
const DOC_ID = '8vRFY3UUf4spJroktByH4u';
const JOBS_TABLE = 'Factory_Production_Jobs';
const BATCHES_TABLE = 'Factory_Production_Job_Batches';
const TXN_TABLE = 'Inventory_Transactions';
// Acknowledged stock per physical item, for the "what is still on the shelf"
// figure the collection list shows against each roll.
const SUMMARY_BY_ID_TABLE = 'Inventory_Transactions_summary_Incharge_Ack_Item_Code_Item_ID_Location';
// Counts live only on the by-code summary.
const SUMMARY_BY_CODE_TABLE = 'Inventory_Transactions_summary_Incharge_Ack_Item_Code_Location';
const ITEMS_TABLE = 'Inventory_Items';

const num = (v) => (typeof v === 'number' ? v : Number(v) || 0);
const roundWeight = (v) => Math.round(num(v) * 1000) / 1000;

// Which output dimension a job type is ticked by when marking it complete, plus
// the heading shown for that dimension's summary table.
const SIZE_DIM = {
    'ROLLS TO SHEETS': 'sheet',
    'ROLLS TO MODEL SHEETS': 'sheet',
    'ROLLS TO DCUT': 'bag',
    'ROLLS TO UCUT': 'bag',
    'ROLLS TO WCUT': 'bag',
    'ROLLS TO SIDEPATTY': 'patty',
    'ROLLS TO BOTTOMPATTY SHEETS': 'patty',
    // A handle is the same strip whatever bag it ends up on, so grouping by bag
    // size would give the operator a list of sizes that make no difference to the
    // work. Handle jobs are ticked off one sub-order at a time instead.
    'ROLLS TO HANDLES': 'suborder',
    'ROLLS TO PRESSING HANDLES': 'suborder'
};
const SIZE_TITLE = {
    sheet: 'Sheet Sizes', bag: 'Bag Sizes', patty: 'Patty Sizes', suborder: 'Sub-Orders'
};

// Parse a Grist reference-list (stored as JSON like "[1,2]") into integer ids.
// A json_group_array column, as an array. A malformed value is nothing rather
// than a crash: a breakdown that cannot be read should cost the operator a
// section, not the page.
const parseJson = (v) => {
    if (Array.isArray(v)) return v;
    if (typeof v !== 'string' || !v.trim()) return [];
    try {
        const parsed = JSON.parse(v);
        return Array.isArray(parsed) ? parsed : [];
    } catch { return []; }
};

const parseRefList = (v) => {
    if (!v) return [];
    let a = v;
    if (typeof v === 'string') { try { a = JSON.parse(v); } catch { return []; } }
    if (!Array.isArray(a)) return [];
    return a.filter((x) => x !== 'L').map(Number).filter(Number.isInteger);
};

// The alternates come back as a nested JSON array from the item subquery.
const parseSwaps = (v) => {
    let parsed = v;
    if (typeof v === 'string') { try { parsed = JSON.parse(v); } catch { return []; } }
    return Array.isArray(parsed)
        ? parsed.map((x) => ({ id: num(x?.id), itemId: x?.itemId || `Item #${num(x?.id)}`, kg: num(x?.kg) }))
            .filter((x) => Number.isInteger(x.id) && x.id > 0)
        : [];
};

const parseInventoryItemOptions = (v, fallbackIds = []) => {
    let parsed = v;
    if (typeof v === 'string') { try { parsed = JSON.parse(v); } catch { parsed = []; } }
    const options = Array.isArray(parsed)
        ? parsed
            .map((item) => {
                // A counted form books its movements by bundle and leaves the
                // weight at 0, so a collection of it reads as 0.00 kg unless the
                // count is converted the same way the shelf figure is. Only when
                // the books really carry no weight: a weighed form that moved 0 kg
                // moved nothing, and must not be talked up out of a stray count.
                const movedKg = (kg, count) => {
                    if (num(kg) > 0 || !(num(count) > 0)) return kg;
                    return countToKg({ w: item?.w, h: item?.h, gsm: item?.gsm, type: item?.type, name: item?.code, count: num(count) })
                        || kg;
                };
                return ({
                    id: num(item?.id),
                    itemId: item?.itemId || `Item #${num(item?.id)}`,
                    code: item?.code || null,
                    codeId: num(item?.codeId),
                    type: item?.type || null,
                    material: item?.material || null,
                    colour: item?.colour || null,
                    gsm: item?.gsm || null,
                    w: item?.w || null,
                    h: item?.h || null,
                    // Weight leads; a count-only line converts from its geometry, or
                    // the godown's ready stock would look empty.
                    kg: num(item?.kg) > 0
                        ? num(item.kg)
                        : countToKg({ w: item?.w, h: item?.h, gsm: item?.gsm, type: item?.type, name: item?.code, count: num(item?.count) }),
                    count: num(item?.count),
                    collectedKg: item?.collectedKg == null ? null : movedKg(num(item.collectedKg), item?.collectedCount),
                    collectedCount: item?.collectedCount == null ? null : num(item.collectedCount),
                    returnedKg: item?.returnedKg == null ? null : movedKg(num(item.returnedKg), item?.returnedCount),
                    returnedCount: item?.returnedCount == null ? null : num(item.returnedCount),
                    swaps: parseSwaps(item?.swaps),
                    returnPending: num(item?.returnedAcked) > 0,
                    location: item?.location || null
                });
            })
            .filter((item) => Number.isInteger(item.id) && item.id > 0)
        : [];
    if (options.length > 0) return options;
    return fallbackIds.map((id) => ({
        id, itemId: `Item #${id}`, kg: null, collectedKg: null, returnedKg: null,
        returnPending: false, location: null
    }));
};

// How much of the history comes down at a time. The whole of it is unbounded --
// every batch the factory has ever run -- so it is read a page at a time and the
// screen asks for the next one, rather than a fixed cap that quietly hides the
// rest once the factory has run past it.
export const HISTORY_PAGE = 12;

// Completing the last job is not the end of the batch: the rolls are still on the
// floor until somebody walks them back. A batch stays open until they have, and
// only then moves into the history.
const OPEN_BATCHES = `(b.Production_Completed_At IS NULL
       OR COALESCE(b.Remaining_Inventory_Returned, 0) = 0)`;
const IS_CLOSED = `Production_Completed_At IS NOT NULL
                      AND COALESCE(Remaining_Inventory_Returned, 0) = 1`;

// A page of the history, taken from below a cursor rather than by counting rows
// in: a batch closing while somebody reads back through the pages would shift an
// offset under them and skip whatever it pushed down.
const closedPage = (cursor) => {
    const date = Number(cursor?.date) || 0;
    const id = Number(cursor?.id) || 0;
    return `(b.${IS_CLOSED}
       AND b.id IN (SELECT id FROM ${BATCHES_TABLE}
                    WHERE ${IS_CLOSED}
                      ${cursor ? `AND (COALESCE(Date, 0) < ${date}
                           OR (COALESCE(Date, 0) = ${date} AND id < ${id}))` : ''}
                    ORDER BY COALESCE(Date, 0) DESC, id DESC LIMIT ${HISTORY_PAGE}))`;
};

// How many closed batches there are in all, so the screen can say what is left to
// read rather than offering a button that may turn out to fetch nothing.
const closedCountSql = () => `
    SELECT COUNT(*) AS total FROM ${BATCHES_TABLE} WHERE ${IS_CLOSED}
`;

// Which batches a query covers: all the open work, or one page of the history --
// and when the history is being refreshed rather than extended, exactly the
// batches already on screen, so a refresh never costs more than what it redraws.
const scopeFilter = (scope, page) => {
    if (scope !== 'closed') return OPEN_BATCHES;
    const ids = (page?.ids || []).map(Number).filter((n) => Number.isInteger(n) && n > 0);
    if (page?.ids) return `(b.id IN (${ids.join(',') || '0'}))`;
    return closedPage(page?.after);
};

// The tree -- batches -> jobs -> sub-orders -- is read as two queries, not one
// flat join, and they are grouped back together on arrival.
//
// The join is one row per sub-order, but everything expensive on it belongs to
// the job: what it drew, what it handed back, what it made. Asked for on the flat
// join, each of those was worked out again for every sub-order the job carries --
// a batch of jobs with fifty orders between them paid for the same arithmetic
// fifty times. On the history, where every batch ever run is in scope, that ran
// past the SQL timeout and the page came back empty-handed.
//
// So the job figures are asked for once per job, the sub-order columns are asked
// for on their own, and neither query pays for the other's rows.
const jobScopeCtes = (scope, page) => `
    batch AS (
        SELECT b.id, b.Type, b.Date, b.Job_Batch_ID, b.Jobs,
               b.Production_Started_At, b.Production_Completed_At,
               b.Required_Inventory_Collected, b.Inventory_Collected_At,
               b.Finished_Stock_Collected, b.Finished_Stock_Collected_At,
               b.Remaining_Inventory_Returned, b.Inventory_Returned_At
        FROM ${BATCHES_TABLE} b
        WHERE ${scopeFilter(scope, page)}
    ),
    -- The jobs each batch names. Walking the batch's own list and looking each
    -- job up by its row id keeps the reading proportional to the batch, where
    -- asking which jobs claim to be in it re-reads every job ever run, once per
    -- batch on the page.
    batch_job AS (
        SELECT b.id AS batch_id, jj.value AS job_id
        FROM batch b
        JOIN json_each(CASE WHEN json_valid(b.Jobs) THEN b.Jobs ELSE '[]' END) jj
        WHERE jj.value != 'L'
    ),
    -- One row per job. LEFT JOINs so a batch with nothing in it yet still shows
    -- up: an empty batch is a batch somebody still has to fill.
    bj AS (
        SELECT b.id AS batch_id, j.id AS job_id, j.Job_ID AS job_name,
               j.Job_Overage, j.Inventory_Items, j.Stock_Lines,
               j.Production_Started, j.Production_Started_At,
               j.Production_Completed, j.Production_Completed_At,
               j.From_Date, j.To_Date
        FROM batch b
        LEFT JOIN batch_job bjb ON bjb.batch_id = b.id
        LEFT JOIN ${JOBS_TABLE} j ON j.id = bjb.job_id
    ),
    -- The stock each job was assigned, one row per item, so the collection sheet
    -- can say what is still on the shelf and which godown to walk to for it.
    job_item AS (
        SELECT DISTINCT bj.job_id, ji.value AS item_id
        FROM bj
        JOIN json_each(CASE WHEN json_valid(bj.Inventory_Items) THEN bj.Inventory_Items ELSE '[]' END) ji
        WHERE ji.value != 'L'
    ),
    -- Every movement the jobs in scope have written, read once. The transactions
    -- carry no index on the job they belong to, so a figure worked out from them
    -- per job row costs a pass over the whole table; this is that pass, and the
    -- sums below are grouped out of it.
    tx AS (
        SELECT t.Production_Job AS job_id, t.Item_ID AS item_id,
               t.Transaction_Type AS type, t.Weight_Kg_ AS kg,
               t.Count_Bundles_ AS cnt, t.Location AS loc,
               COALESCE(t.Incharge_Ack, 0) AS ack,
               UPPER(COALESCE(ic.Type, '')) AS kind,
               it.Item_ID AS item_name, ic.Item_Code AS code_name, ic.Type AS code_type,
               ic.Width_Inches_ AS w, ic.Height_Inches_ AS h, ic.GSM AS gsm
        FROM ${TXN_TABLE} t
        LEFT JOIN ${ITEMS_TABLE} it ON it.id = t.Item_ID
        LEFT JOIN Inventory_Item_Codes ic ON ic.id = it.Item_Code
        WHERE t.Production_Job IN (SELECT job_id FROM bj WHERE job_id IS NOT NULL)
    ),
    -- What each job did with each of its items: took out, handed back, and
    -- whether the godown has signed for either.
    item_tx AS (
        SELECT job_id, item_id,
               -- Once collection is booked the item's available weight is 0, so
               -- the shelf figure is no longer what the operator is holding --
               -- this is.
               ROUND(SUM(CASE WHEN type = 'LESS' THEN ABS(kg) END), 2) AS collected_kg,
               ROUND(SUM(CASE WHEN type = 'ADD' THEN ABS(kg) END), 2) AS returned_kg,
               -- And in counts, because that is the only unit a counted form is
               -- booked in: quantityFields writes patty and sheets by bundle and
               -- leaves the weight at 0, so a weight-only read of the collection
               -- says a job that carried 25 bundles took nothing.
               SUM(CASE WHEN type = 'LESS' THEN ABS(cnt) END) AS collected_cnt,
               SUM(CASE WHEN type = 'ADD' THEN ABS(cnt) END) AS returned_cnt,
               SUM(CASE WHEN type = 'ADD' AND ack = 0 THEN 1 ELSE 0 END) AS returned_unacked,
               -- Booked but unsigned and never booked at all both stop the
               -- machine, but they are fixed by different people, so the two are
               -- counted apart and the card says which it is.
               SUM(CASE WHEN type = 'LESS' THEN 1 ELSE 0 END) AS less_rows,
               MAX(CASE WHEN type = 'LESS' AND ack = 1 THEN 1 ELSE 0 END) AS less_acked
        FROM tx GROUP BY job_id, item_id
    ),
    -- What the job moved in total, cross-referenced from the transactions that
    -- carry its reference rather than mirrored into columns on the job.
    --
    -- What a movement MEANS is read off the form of the item and the direction,
    -- never off whether the item is one the job was assigned. Roll goes out of
    -- the rolls godown and comes back to it; everything else is an article, and
    -- an article moving is either one the job made or one it drew ready-made off
    -- the bags-godown shelf:
    --
    --   ROLL     LESS                 the roll this job cut
    --   ROLL     ADD                  that roll going back on the shelf
    --   article  ADD  BAGS GODOWN     made, surplus to the shelf
    --   article  ADD  PRINTING AREA   made for the run -- OR ready stock walked over
    --   article  LESS BAGS GODOWN     ready stock taken off the shelf
    --
    -- The fourth line is the only ambiguous one, and it does not need resolving:
    -- a stock trip writes both its legs at once (collectFinishedStock), so the
    -- LESS cancels the ADD it came in with and only what was really made is left.
    -- Hence production is netted, not summed.
    --
    -- Identity cannot do this job. Finished goods keep one item row per output
    -- code, so a job part-answered from ready stock produces into the very row
    -- that stock sits on: 2026-09-04 - ROLLS TO SHEETS - 21 - 170 cut 15,140
    -- sheets and reported nothing, because both output rows named an item on its
    -- own assigned list and were read as roll going back.
    job_tx AS (
        SELECT job_id,
               ROUND(SUM(CASE WHEN type = 'LESS' AND kind = 'ROLL' THEN ABS(kg) END), 2) AS collected_kg,
               ROUND(SUM(CASE WHEN type = 'ADD' AND kind = 'ROLL' THEN ABS(kg) END), 2) AS returned_kg,
               ROUND(SUM(CASE WHEN kind != 'ROLL'
                              THEN CASE WHEN type = 'ADD' THEN ABS(kg) ELSE -ABS(kg) END
                         END), 2) AS produced_kg,
               -- Counted from the rows themselves, not from what the job was
               -- assigned: before anything is collected there is nothing to sign,
               -- and a batch that has not started should not be flagged as
               -- waiting.
               SUM(CASE WHEN ack = 0 THEN 1 ELSE 0 END) AS unacked,
               -- Of what it took out, how much was ready-made stock rather than
               -- raw roll, so the planned figure on the job row can be checked
               -- against what was actually drawn. Weight only, so it is 0 for the
               -- counted forms; the caller re-derives it from the lines below.
               ROUND(SUM(CASE WHEN type = 'LESS' AND kind != 'ROLL' THEN ABS(kg) END), 2) AS finished_taken_kg
        FROM tx GROUP BY job_id
    ),
    -- Every article line, one object per transaction, carrying a direction: +1
    -- for one the job put down, -1 for ready stock it drew. Both are here
    -- because the drawn ones are what the added ones have to be netted against,
    -- and because the counted forms book 0 kg -- their weight only exists once
    -- the line's own geometry is applied to its count, which the caller does.
    -- Not summed here: the rows are few enough that adding them up on arrival is
    -- simpler, and the article's size rides on its item code, so this is the
    -- breakdown for whatever the job type happens to divide by, with no per-type
    -- rule.
    job_out AS (
        SELECT job_id, json_group_array(json_object(
                   'item', item_name, 'code', code_name, 'type', code_type,
                   'w', w, 'h', h, 'gsm', gsm,
                   'kg', ABS(kg), 'cnt', ABS(cnt), 'loc', loc,
                   'dir', CASE WHEN type = 'ADD' THEN 1 ELSE -1 END)) AS lines
        FROM tx WHERE kind != 'ROLL' GROUP BY job_id
    ),
    -- What the godown still shows against the assigned stock, and which godown to
    -- walk to for it. Narrowed to the items actually in scope: aggregating the
    -- whole stock summary and then picking rows out of it costs more than the
    -- figures are worth.
    --
    -- Godowns only, never the printing area. Stock already carried to the floor
    -- is not on the shelf to be fetched, and counting it lets the sheet ask for
    -- more than the shelf holds: 2026-11-23 - ROLLS TO DCUT - 132 - 1196 asked
    -- for 49.5 kg of D-cut 12x18 ivory against 13.96 kg in the bags godown,
    -- because 610 kg of it sat in the printing area. Same filter as the planner
    -- (batchPlanQueries).
    item_stock AS (
        SELECT Item_ID AS item_id, ROUND(SUM(Available_Weight_Kg_), 2) AS kg
        FROM ${SUMMARY_BY_ID_TABLE}
        WHERE Incharge_Ack = 1 AND Location IN ('ROLLS GODOWN', 'BAGS GODOWN')
          AND Item_ID IN (SELECT item_id FROM job_item)
        GROUP BY Item_ID
    ),
    -- Where an item has stock in more than one godown, the heaviest holding is
    -- the one worth sending them to.
    item_loc AS (
        SELECT Item_ID AS item_id, Location AS loc, MAX(Available_Weight_Kg_) AS heaviest
        FROM ${SUMMARY_BY_ID_TABLE}
        WHERE Incharge_Ack = 1 AND Location IN ('ROLLS GODOWN', 'BAGS GODOWN')
          AND Item_ID IN (SELECT item_id FROM job_item)
        GROUP BY Item_ID
    ),
    -- Sheets and patty in the bags godown are booked by COUNT and carry 0 kg, so
    -- the weight alone reads as "nothing there". Only the by-code summary holds
    -- counts; each non-roll code has one physical item, so it maps one to one.
    -- One code can be counted in more than one godown; MIN(id) pins the answer
    -- to the first of them rather than whichever row the scan happened to reach.
    code_count AS (
        SELECT Item_Code AS code_id, Available_Count_Bundles_ AS cnt, MIN(id) AS first_row
        FROM ${SUMMARY_BY_CODE_TABLE}
        WHERE Incharge_Ack = 1 AND Location IN ('ROLLS GODOWN', 'BAGS GODOWN')
          AND Item_Code IN (SELECT it.Item_Code FROM job_item ji
                            JOIN ${ITEMS_TABLE} it ON it.id = ji.item_id)
        GROUP BY Item_Code
    )`;

const jobTreeSql = (scope, page) => `
    WITH ${jobScopeCtes(scope, page)}
    SELECT
        bj.batch_id AS batch_id, b.Type AS batch_type, b.Date AS batch_date,
        b.Job_Batch_ID AS batch_name,
        b.Production_Started_At AS batch_started_at,
        b.Production_Completed_At AS batch_completed_at,
        b.Required_Inventory_Collected AS batch_inv_collected,
        b.Inventory_Collected_At AS batch_inv_collected_at,
        b.Finished_Stock_Collected AS batch_fin_collected,
        b.Finished_Stock_Collected_At AS batch_fin_collected_at,
        b.Remaining_Inventory_Returned AS batch_inv_returned,
        b.Inventory_Returned_At AS batch_inv_returned_at,

        bj.job_id AS job_id, bj.job_name AS job_name,
        -- The overage this job was planned with, so a later config change cannot
        -- silently re-price work that has already been run.
        bj.Job_Overage AS job_overage,
        -- A stock job's own target, standing in for the orders it has none of.
        bj.Stock_Lines AS job_stock_lines,
        bj.Inventory_Items AS job_inv_items,
        -- The collection list, in the order the job carries its items: what is on
        -- the shelf, where to look for it, and what this job has already done
        -- with it. The alternatives an item could be swapped for are not here --
        -- they are only ever read inside the collection sheet, see loadSwaps.
        (
            SELECT json_group_array(json_object(
                'id', it.id, 'itemId', it.Item_ID,
                -- The item's OWN code, not the job's: a job can be assigned stock
                -- before its Inventory_Item_Code is resolved, and the collection
                -- list still has to name and draw what is on the shelf.
                'code', ic.Item_Code, 'type', ic.Type, 'material', ic.Material,
                'colour', ic.Colour, 'gsm', ic.GSM,
                'w', ic.Width_Inches_, 'h', ic.Height_Inches_,
                'kg', st.kg,
                'count', COALESCE(cc.cnt, 0),
                'codeId', it.Item_Code,
                'location', lo.loc,
                'collectedKg', itx.collected_kg,
                'collectedCount', itx.collected_cnt,
                'returnedKg', itx.returned_kg,
                'returnedCount', itx.returned_cnt,
                'returnedAcked', COALESCE(itx.returned_unacked, 0)))
            FROM json_each(CASE WHEN json_valid(bj.Inventory_Items) THEN bj.Inventory_Items ELSE '[]' END) ji
            LEFT JOIN ${ITEMS_TABLE} it ON it.id = ji.value
            LEFT JOIN Inventory_Item_Codes ic ON ic.id = it.Item_Code
            LEFT JOIN item_stock st ON st.item_id = ji.value
            LEFT JOIN item_loc lo ON lo.item_id = ji.value
            LEFT JOIN code_count cc ON cc.code_id = it.Item_Code
            LEFT JOIN item_tx itx ON itx.job_id = bj.job_id AND itx.item_id = ji.value
            WHERE ji.value != 'L'
        ) AS job_inv_item_options,
        jt.collected_kg AS job_collected_kg,
        -- The roll the machine will cut, and whether it is signed out yet.
        -- Counting the items rather than the transactions catches both halves of
        -- it: one booked but not signed for, and one never booked at all. Until
        -- the incharge signs, the books show the stock still on the shelf
        -- whatever the floor has in its hands.
        --
        -- Roll only. Ready-made stock never goes on the machine -- it is fetched
        -- and walked to the printing area -- so whether it has been signed out
        -- has no bearing on whether the operator can start cutting.
        (SELECT COUNT(*)
         FROM json_each(CASE WHEN json_valid(bj.Inventory_Items) THEN bj.Inventory_Items ELSE '[]' END) ji
         LEFT JOIN ${ITEMS_TABLE} ri ON ri.id = ji.value
         LEFT JOIN Inventory_Item_Codes rc ON rc.id = ri.Item_Code
         LEFT JOIN item_tx itx ON itx.job_id = bj.job_id AND itx.item_id = ji.value
         WHERE ji.value != 'L' AND UPPER(COALESCE(rc.Type, '')) = 'ROLL'
           AND COALESCE(itx.less_acked, 0) = 0) AS job_raw_unacked,
        -- Of those, the ones with no collection entry at all.
        (SELECT COUNT(*)
         FROM json_each(CASE WHEN json_valid(bj.Inventory_Items) THEN bj.Inventory_Items ELSE '[]' END) ji
         LEFT JOIN ${ITEMS_TABLE} ui ON ui.id = ji.value
         LEFT JOIN Inventory_Item_Codes uc ON uc.id = ui.Item_Code
         LEFT JOIN item_tx itx ON itx.job_id = bj.job_id AND itx.item_id = ji.value
         WHERE ji.value != 'L' AND UPPER(COALESCE(uc.Type, '')) = 'ROLL'
           AND COALESCE(itx.less_rows, 0) = 0) AS job_raw_uncollected,
        -- The same test for ready-made stock. It does not hold the machine up,
        -- but the operator is told, since the job is not finished without it.
        (SELECT COUNT(*)
         FROM json_each(CASE WHEN json_valid(bj.Inventory_Items) THEN bj.Inventory_Items ELSE '[]' END) ji
         LEFT JOIN ${ITEMS_TABLE} fi ON fi.id = ji.value
         LEFT JOIN Inventory_Item_Codes fc ON fc.id = fi.Item_Code
         LEFT JOIN item_tx itx ON itx.job_id = bj.job_id AND itx.item_id = ji.value
         WHERE ji.value != 'L' AND UPPER(COALESCE(fc.Type, '')) != 'ROLL'
           AND COALESCE(itx.less_acked, 0) = 0) AS job_finished_unacked,
        jt.returned_kg AS job_returned_kg,
        jt.produced_kg AS job_produced_kg,
        COALESCE(jo.lines, '[]') AS job_output_lines,
        COALESCE(jt.unacked, 0) AS job_unacked_txns,
        jt.finished_taken_kg AS job_finished_taken_kg,

        bj.Production_Started AS job_started, bj.Production_Started_At AS job_started_at,
        bj.Production_Completed AS job_completed, bj.Production_Completed_At AS job_completed_at,
        bj.From_Date AS job_from_date, bj.To_Date AS job_to_date
    FROM bj
    JOIN batch b ON b.id = bj.batch_id
    LEFT JOIN job_tx jt ON jt.job_id = bj.job_id
    LEFT JOIN job_out jo ON jo.job_id = bj.job_id
    ORDER BY b.Date DESC, b.id DESC, bj.job_id
`;

// The other half: one row per sub-order, carrying only what is read off the order
// itself. Walking the job's own list of sub-orders and looking each one up by id
// beats scanning every sub-order ever taken for the ones this job names.
const subOrderSql = (scope, page) => `
    SELECT
        b.id AS batch_id,
        j.id AS job_id,
        so.id AS so_id,
        so.Quantity AS so_qty, so.Quantity_Type AS so_qty_type,
        so.Order_Form_Date AS so_order_form_date,
        so.Factory_Updated_Date AS so_factory_updated_date,
        so.Model AS so_model, so.Material AS so_material,
        so.Roll_Material AS so_roll_material,
        so.Bag_Colour AS so_bag_colour, so.Bag_GSM AS so_bag_gsm,
        so.Sidepatty_Colour AS so_sidepatty_colour, so.Sidepatty_GSM AS so_sidepatty_gsm,
        so.Sheet_Size AS so_sheet_size,
        so.Bag_Width AS so_bag_w, so.Bag_Height AS so_bag_h,
        so.Sidepatty_Width AS so_sidepatty_width,
        so.Handle_Colour AS so_handle_colour, so.Print AS so_print,
        -- The print setup, for the printing list. Neither of these is implied by
        -- Print: a double-colour job can still be one plate, and the ink colour is
        -- named separately again.
        so.Plate_Count AS so_plate_count, so.Printing_Colour AS so_printing_colour,
        o.Order_ID AS so_order_id, o.Order_Form AS so_order_form,
        c.Shop_Name AS so_shop, c.City AS so_city, ag.Area_Group AS so_area_group
    FROM ${BATCHES_TABLE} b
    JOIN json_each(CASE WHEN json_valid(b.Jobs) THEN b.Jobs ELSE '[]' END) bj
    JOIN ${JOBS_TABLE} j ON j.id = bj.value
    JOIN json_each(CASE WHEN json_valid(j.Sub_Orders) THEN j.Sub_Orders ELSE '[]' END) sj
    JOIN Sub_Orders so ON so.id = sj.value
    LEFT JOIN Orders o ON o.id = so."Order"
    LEFT JOIN Customers c ON c.id = so.Customer
    LEFT JOIN Area_Groups ag ON ag.id = so.Area_Group
    WHERE ${scopeFilter(scope, page)}
    ORDER BY b.Date DESC, b.id DESC, j.id, so.id
`;

// Format an epoch-seconds value as a date (YYYY-MM-DD).
const formatDate = (val) => {
    if (val === null || val === undefined || val === '' || val === 0 || typeof val === 'object') return '—';
    const date = new Date(Number(val) * 1000);
    if (isNaN(date.getTime())) return '—';
    return date.toLocaleDateString('en-CA');
};

// Format an epoch-seconds value as a date + time, or null if absent.
// Just the clock, for the second half of a span that starts the same day.
const formatTime = (val) => {
    if (val === null || val === undefined || val === '' || val === 0 || typeof val === 'object') return null;
    const date = new Date(Number(val) * 1000);
    if (isNaN(date.getTime())) return null;
    return date.toLocaleString('en-IN', { hour: '2-digit', minute: '2-digit' });
};

const sameDay = (a, b) => {
    const x = new Date(Number(a) * 1000);
    const y = new Date(Number(b) * 1000);
    return !isNaN(x) && !isNaN(y) && x.toDateString() === y.toDateString();
};

const formatDateTime = (val) => {
    if (val === null || val === undefined || val === '' || val === 0 || typeof val === 'object') return null;
    const date = new Date(Number(val) * 1000);
    if (isNaN(date.getTime())) return null;
    return date.toLocaleString('en-IN', {
        day: '2-digit', month: 'short', hour: '2-digit', minute: '2-digit'
    });
};

// The order's own quantity, said the way a person would: "50 kg", "500 pcs" —
// not the raw Quantity_Type choice, which reads as "50 WEIGHT (KG)".
const orderedText = (so) => {
    const qty = so?.qty;
    if (qty === null || qty === undefined || qty === '') return null;
    const unit = String(so.qtyType ?? '').trim().toUpperCase() === 'PIECES' ? 'pcs' : 'kg';
    return `${qty} ${unit}`;
};

// A day said short -- "31 Aug" -- for the two ends of a span, which are read as a
// pair: spelling the year out on both spends the line on what they share.
const formatDay = (val, withYear = false) => {
    if (val === null || val === undefined || val === '' || val === 0 || typeof val === 'object') return null;
    const date = new Date(Number(val) * 1000);
    if (isNaN(date.getTime())) return null;
    return date.toLocaleDateString('en-IN', {
        day: 'numeric', month: 'short', ...(withYear ? { year: 'numeric' } : {})
    });
};

// The stretch of order paperwork a batch covers. Grist works each job's From_Date
// and To_Date out from the Factory_Updated dates of the sub-orders under it, so
// the batch's stretch is the earliest of one and the latest of the other. It is
// the first thing the office asks of a batch -- which days' orders is this? --
// and until now the only way to answer was to open every job in it.
//
// Jobs answered from stock count too: they carry orders like any other, and the
// question is about the paperwork, not about what runs on a machine.
const batchOrderSpan = (jobs = []) => {
    let from = null;
    let to = null;
    for (const job of jobs) {
        const f = num(job?.fromDate);
        const t = num(job?.toDate);
        if (f > 0 && (from === null || f < from)) from = f;
        if (t > 0 && (to === null || t > to)) to = t;
    }
    if (from === null && to === null) return null;
    // A batch with a date at only one end still has something to say.
    return { from: from ?? to, to: to ?? from };
};

// That stretch as one line: collapsed to a single date when it is all one day,
// and with the year given once when both ends share it.
const orderSpanText = (span) => {
    if (!span) return null;
    const { from, to } = span;
    if (sameDay(from, to)) return formatDay(from, true);
    const fromYear = new Date(from * 1000).getFullYear();
    const toYear = new Date(to * 1000).getFullYear();
    return fromYear === toYear
        ? `${formatDay(from)} – ${formatDay(to)} ${toYear}`
        : `${formatDay(from, true)} – ${formatDay(to, true)}`;
};

// Grist's Job_Batch_ID, which is what the batch is called on paper. Only falls
// back to a constructed label when the column has not computed yet.
const batchLabel = (batch) => batch?.name || `${formatDate(batch?.date)} · ${batch?.type || 'Batch'}`;

// The batch's own number -- the "24" in "2026-09-09 - ROLLS TO SHEETS - 24" --
// which is how a batch is asked for out loud once the date and the type are
// already on the card. Only the trailing number, and only when Job_Batch_ID has
// actually computed: nothing else on the row is a number the floor would know.
const batchNumber = (batch) => {
    const last = String(batch?.name ?? '').split(' - ').map((p) => p.trim()).filter(Boolean).pop();
    return /^\d+$/.test(last || '') ? last : null;
};

// Likewise for a job: its Job_ID, never a row number dressed up as a name.
const jobLabel = (job) => job?.name || `${job?.type || 'Job'} #${job?.id}`;

// The batch and job numbers alone -- "8 - 25" -- which is how the floor says it
// out loud. The full Job_ID opens with a date and a batch type that every row in a
// batch already shares, so in a list of one batch's jobs it spends the whole line
// on what they have in common and truncates what tells them apart.
const jobShortRef = (job) => {
    const parts = String(job?.name ?? '').split(' - ').map((p) => p.trim()).filter(Boolean);
    return parts.length >= 2 ? parts.slice(-2).join(' - ') : `#${job?.id ?? '?'}`;
};

// What a job is made of. The same wording the godown and the batch review use, so
// a roll recognised on one screen is recognised on the others.
const jobSpecText = (job) => attrText({
    mat: job?.material, col: job?.colour, gsm: job?.gsm, w: job?.width, h: job?.height
});

// Group the flat joined rows into batches -> jobs -> sub-orders.
const groupRows = (rows) => {
    const batches = new Map();

    for (const row of rows) {
        const f = row.fields;

        let batch = batches.get(f.batch_id);
        if (!batch) {
            batch = {
                id: f.batch_id,
                type: f.batch_type,
                date: f.batch_date,
                // Grist's own Job_Batch_ID -- the name printed on the paperwork.
                name: f.batch_name,
                startedAt: f.batch_started_at,
                completedAt: f.batch_completed_at,
                invCollected: !!f.batch_inv_collected,
                invCollectedAt: f.batch_inv_collected_at,
                finCollected: !!f.batch_fin_collected,
                finCollectedAt: f.batch_fin_collected_at,
                invReturned: !!f.batch_inv_returned,
                invReturnedAt: f.batch_inv_returned_at,
                _jobs: new Map()
            };
            batches.set(f.batch_id, batch);
        }

        if (f.job_id != null) {
            let job = batch._jobs.get(f.job_id);
            if (!job) {
                const invItems = parseRefList(f.job_inv_items);
                const invItemOptions = parseInventoryItemOptions(f.job_inv_item_options, invItems);
                // What a job is made of is the roll it cuts, not whichever item
                // happens to be first in its list. A sheet job that also draws on
                // ready-made stock would otherwise describe itself by a sheet off
                // the shelf: the finished size instead of the roll width, and a
                // model number where the colour goes. A job with no roll at all
                // still has to say something, so it falls back to what it has.
                const assigned = splitStock(invItemOptions).raw[0] || invItemOptions[0] || {};
                const outputLines = parseJson(f.job_output_lines);
                job = {
                    id: f.job_id,
                    // Grist's Job_ID formula. Everything the floor and the office
                    // say to each other uses this, so the app has to as well
                    // rather than inventing "TYPE #rowid".
                    name: f.job_name,
                    type: batch.type,   // inferred from the parent batch
                    // Everything about the material now comes from the stock the
                    // job was actually assigned; there is no item-code column on
                    // the job to mirror it.
                    itemName: assigned.code,
                    itemType: assigned.type,
                    overage: f.job_overage,
                    stockLines: parseStockLines(f.job_stock_lines),
                    invItems, // physical Inventory_Items refs
                    invItemOptions,
                    material: assigned.material,
                    colour: assigned.colour,
                    gsm: assigned.gsm,
                    width: assigned.w,
                    height: assigned.h,
                    started: !!f.job_started,
                    startedAt: f.job_started_at,
                    completed: !!f.job_completed,
                    completedAt: f.job_completed_at,
                    // Movement figures come from the transactions, not the job row:
                    // the row would only ever be a stale copy of them.
                    collectedKg: num(f.job_collected_kg),
                    rawUnacked: num(f.job_raw_unacked),
                    rawUncollected: num(f.job_raw_uncollected),
                    finishedUnacked: num(f.job_finished_unacked),
                    returnedKg: num(f.job_returned_kg),
                    producedKg: num(f.job_produced_kg),
                    // One entry per article this job moved -- what it put down and
                    // the ready stock it drew, told apart by `dir`. Summed per
                    // article where the breakdown is shown.
                    outputLines,
                    unackedTxns: num(f.job_unacked_txns),
                    // Off the lines' own geometry, because the column behind it
                    // sums a weight field that sheets, patty and handles book as
                    // zero -- so on the jobs that actually draw ready stock it
                    // reports none. The column is the fallback for a job whose
                    // lines did not come through.
                    finishedTakenKg: outputLines.length > 0
                        ? drawnKg({ outputLines })
                        : num(f.job_finished_taken_kg),
                    fromDate: f.job_from_date,
                    toDate: f.job_to_date,
                    _subs: new Map()
                };
                batch._jobs.set(f.job_id, job);
            }

            if (f.so_id != null && !job._subs.has(f.so_id)) {
                job._subs.set(f.so_id, {
                    id: f.so_id,
                    shop: f.so_shop,
                    city: f.so_city,
                    qty: f.so_qty,
                    qtyType: f.so_qty_type,
                    areaGroup: f.so_area_group,
                    orderFormDate: f.so_order_form_date,
                    factoryUpdatedDate: f.so_factory_updated_date,
                    model: f.so_model,
                    material: f.so_material,
                    rollMaterial: f.so_roll_material,
                    bagColour: f.so_bag_colour,
                    bagGsm: f.so_bag_gsm,
                    sidepattyColour: f.so_sidepatty_colour,
                    sidepattyGsm: f.so_sidepatty_gsm,
                    sheetSize: f.so_sheet_size,
                    bagW: f.so_bag_w,
                    bagH: f.so_bag_h,
                    sidepattyWidth: f.so_sidepatty_width,
                    handleColour: f.so_handle_colour,
                    print: f.so_print,
                    plateCount: f.so_plate_count,
                    printingColour: f.so_printing_colour,
                    orderId: f.so_order_id,
                    orderForm: f.so_order_form
                });
            }
        }
    }

    return [...batches.values()].map((b) => ({
        ...b,
        // A stock job has no orders; its target stands in as the one line it makes.
        jobs: [...b._jobs.values()].map((j) => ({ ...j, subOrders: isStockJob(j) ? stockSubOrders(j) : [...j._subs.values()] }))
    }));
};

// The order a list of jobs is worked in: whatever is on the machine right now
// first, then everything still to do, then what is finished. An operator opening a
// batch is looking for the next thing to run, and on a long batch that was buried
// under a screenful of jobs already done. Within each, narrow roll to wide roll --
// the order the floor runs them.
const jobRank = (job) => (job.completed ? 2 : job.started ? 0 : 1);
const byWorkOrder = (a, b) => jobRank(a) - jobRank(b) || byRollWidth(a, b);

// How far through a batch the floor is.
//
// Latent jobs are left out of every figure here. A batch of four jobs where three
// are answered from stock is one job's work, and calling it "0 / 4 done" tells the
// floor it is three quarters behind on work that does not exist.
const jobProgress = (jobs = []) => {
    const { real, latent } = splitJobs(jobs);
    const done = real.filter((j) => j.completed).length;
    const running = real.filter((j) => j.started && !j.completed).length;
    return { total: real.length, done, running, todo: real.length - done - running, latent: latent.length };
};

// Movements written but not signed for. Small and quiet: it is a nudge to the
// incharge, not an error, and it sits beside a name rather than interrupting it.
const AckDot = ({ count, className = '' }) => (num(count) > 0 ? (
    <span
        className={`inline-flex items-center gap-1 shrink-0 ${className}`}
        title={`${count} movement${count === 1 ? '' : 's'} waiting on the incharge`}
    >
        <span className="relative flex w-2 h-2">
            <span className="absolute inline-flex w-full h-full rounded-full bg-amber-400 opacity-70 animate-ping" />
            <span className="relative inline-flex w-2 h-2 rounded-full bg-amber-500" />
        </span>
    </span>
) : null);

const unackedOf = (batch) => (batch?.jobs || []).reduce((t, j) => t + num(j.unackedTxns), 0);

// Headings and figures share one grid so a column heading sits over its own
// column. Laying them out as two separate flex rows let the numbers drift out
// from under their labels as soon as one of them grew a digit.
//
// On a phone the name gets its own line instead of a column. Five figure columns
// beside it left roughly a hundred pixels, which truncated "NW VIRGIN · WHITE ·
// 110 GSM · 16"" to "N.." -- the one thing on the row worth reading. Spanning the
// full width costs a line and gives the figures a fifth of the card each, which
// is more than they need. From `sm` up there is room for one row and it stays one
// row.
const LEDGER_GRID = 'grid grid-cols-5 sm:grid-cols-[1fr_3.4rem_3.4rem_3.4rem_3.4rem_3.4rem] gap-1 items-baseline';
// The label cell: a line of its own on a phone, a column from `sm` up.
const LEDGER_LEAD = 'col-span-5 sm:col-span-1 min-w-0';

// What one job moved, and what it turned that into. Collapsed to four figures,
// because that is the question asked at the end of a run; opened, the same output
// split the way the job type divides it, against what was asked for.
const JobLedgerRow = ({ job, open, onToggle }) => {
    const l = jobLedger(job);
    // The plan is what makes the breakdown worth opening: a run can hit its total
    // and still miss a size.
    const plan = jobWorkPlan(job);
    const rows = outputBreakdown(job, plan);
    // What the job was asked to CUT, with the overage it was planned with -- the
    // orders less the part of them answered off the shelf. Beside what it made,
    // the pair is the whole question a finished job raises, and it is only a fair
    // pair if both sides mean the machine: quoting the whole order here reported a
    // job that cut exactly what it was given as having missed by whatever it never
    // had to cut. The sizes this row opens into have always been netted that way;
    // the total above them had not.
    const required = plan.totals.cutKg;
    const shortRows = rows.filter((r) => r.short > 0);
    const ran = elapsedText(job.startedAt, job.completedAt);
    const from = formatDateTime(job.startedAt);
    // A run that starts and ends on one day does not need the date twice. On a
    // phone the repeat pushed the span onto three lines and split "pm" from the
    // time it belonged to.
    const to = job.completedAt && sameDay(job.startedAt, job.completedAt)
        ? formatTime(job.completedAt)
        : formatDateTime(job.completedAt);
    return (
        <div className="border-t border-slate-100">
            <button
                type="button"
                onClick={onToggle}
                disabled={rows.length === 0}
                className="w-full py-1.5 text-left disabled:cursor-default"
            >
                <span className={LEDGER_GRID}>
                    <span className={`${LEDGER_LEAD} flex items-center gap-1.5`}>
                        <ChevronRight
                            size={13}
                            className={`shrink-0 text-slate-300 transition-transform ${open ? 'rotate-90' : ''} ${rows.length === 0 ? 'opacity-0' : ''}`}
                        />
                        {/* The specification leads: in a list of one batch's jobs
                            that is the only thing that differs between rows. The
                            job number goes on the line below, where there is room
                            for it -- six figure columns leave this one about a
                            hundred pixels on a phone. */}
                        <span className="text-[11px] font-semibold text-slate-700 truncate">
                            {jobSpecText(job) === '—' ? jobLabel(job) : jobSpecText(job)}
                        </span>
                        <AckDot count={job.unackedTxns} />
                        {shortRows.length > 0 && (
                            <span
                                className="inline-flex items-center gap-0.5 px-1 py-px rounded bg-amber-50 text-amber-800 text-[10px] font-semibold shrink-0"
                                title={shortRows.map((r) => `${r.size} short by ${r.short} ${r.unit}`).join('; ')}
                            >
                                <AlertTriangle size={9} />
                                {shortRows.length} short
                            </span>
                        )}
                    </span>
                <span className="text-right text-[11px] tabular-nums text-slate-500">{fmtKg(required)}</span>
                {l.empty ? (
                    <span className="col-span-4 text-right text-[11px] text-slate-300">nothing booked</span>
                ) : (
                    <>
                        <span className="text-right text-[11px] tabular-nums text-slate-600">{fmtKg(l.collected)}</span>
                        <span className="text-right text-[11px] tabular-nums font-semibold text-emerald-700">{fmtKg(l.produced)}</span>
                        <span className="text-right text-[11px] tabular-nums text-sky-700">{fmtKg(l.returned)}</span>
                        <span className={`text-right text-[11px] tabular-nums ${l.wastage < 0 ? 'text-red-600 font-semibold' : 'text-slate-500'}`}>
                            {fmtKg(l.wastage)}
                            {/* The rate matters more than the figure: 11 kg off a
                                209 kg roll and 11 kg off a 30 kg one are not the
                                same run. */}
                            {wastePct(l.collected - l.returned, l.wastage) != null && (
                                <span className="block text-[9px] font-normal text-slate-400">
                                    {wastePct(l.collected - l.returned, l.wastage)}%
                                </span>
                            )}
                        </span>
                    </>
                )}
                </span>
                {/* When the machine was on it, not just for how long: two jobs of the
                    same duration on different shifts are different facts.
                    Full width and below the figures, because squeezed into the name
                    column on a phone it wrapped and split "pm" off its own time. */}
                <span className="block text-[10px] text-slate-400 pl-[1.15rem]">
                    <span className="font-mono text-slate-500" title={jobLabel(job)}>{jobShortRef(job)}</span>
                    <span className="text-slate-300"> · </span>
                    {job.completed ? (
                        <>
                            <span className="whitespace-nowrap">{from || '—'}</span>
                            <span className="text-slate-300"> → </span>
                            <span className="whitespace-nowrap">{to || '—'}</span>
                            {ran ? <span className="text-slate-500 whitespace-nowrap"> · ran {ran}</span> : null}
                        </>
                    ) : job.started ? (
                        <>
                            <span className="whitespace-nowrap">{from || '—'}</span>
                            <span className="text-blue-600 font-medium whitespace-nowrap"> · running</span>
                        </>
                    ) : 'not started'}
                </span>
            </button>
            {open && rows.length > 0 && (
                <div className="pb-2 pl-5 space-y-1">
                    {rows.map((r) => (
                        <div key={r.key} className="flex items-baseline justify-between gap-2 text-[11px]">
                            <span className="min-w-0 text-slate-500 truncate">
                                {r.size || r.type || r.item}
                                {r.size && r.type ? <span className="text-slate-400"> · {r.type}</span> : null}
                            </span>
                            <span className="shrink-0 tabular-nums font-medium">
                                {/* Made against asked, because the gap is the point.
                                    A job short on one size while over on another
                                    looks perfectly healthy on its totals alone. */}
                                <span className={r.short > 0 ? 'text-amber-800 font-bold' : 'text-slate-700'}>
                                    {r.made.toLocaleString('en-IN')}
                                </span>
                                {r.asked != null && (
                                    <span className="text-slate-400"> / {r.asked.toLocaleString('en-IN')}</span>
                                )}
                                <span className="text-slate-400"> {r.unit}</span>
                                {r.short > 0 && (
                                    <span className="text-amber-800 font-semibold">
                                        {' '}· −{r.short.toLocaleString('en-IN')} {r.unit}
                                    </span>
                                )}
                                {/* Counted articles also carry the weight they came
                                    to, because the roll is issued in kilos and the
                                    reconciliation above is in kilos. */}
                                {r.unit !== 'kg' && (
                                    <span className="text-slate-400"> · {fmtKg(r.kg)} kg</span>
                                )}
                            </span>
                        </div>
                    ))}
                    {shortRows.length > 0 && (
                        <p className="text-[10px] text-amber-800 bg-amber-50 rounded px-1.5 py-1">
                            These sizes come off the same roll, and the plan covers the output
                            without a separate allowance for cutting loss — so any loss has to
                            come out of one of them. Which one is a floor decision; the ledger
                            does not record the cutting order.
                        </p>
                    )}
                    <p className="text-[10px] text-slate-400 pt-0.5">
                        {Object.entries(rows.reduce((acc, r) => {
                            for (const [loc, kg] of Object.entries(r.byLocation)) acc[loc] = (acc[loc] || 0) + kg;
                            return acc;
                        }, {})).map(([loc, kg]) => `${fmtKg(kg)} kg → ${loc}`).join('  ·  ')}
                    </p>
                </div>
            )}
        </div>
    );
};

const BatchProgress = ({ batch }) => {
    const jobs = batch?.jobs || [];
    const { total, done, running, todo } = jobProgress(jobs);
    const [open, setOpen] = useState(false);
    const [openJob, setOpenJob] = useState({});
    if (total === 0) return null;
    const pct = Math.round((done / total) * 100);
    // Grist stamps these off the first job starting and the last one finishing, so
    // they are the batch's real span on the floor rather than anything typed.
    const startedAt = formatDateTime(batch.startedAt);
    const endedAt = formatDateTime(batch.completedAt);
    // Only once it has ended: a live figure would have to tick, and a duration
    // frozen at whenever the component last rendered is worse than none.
    const ran = batch.completedAt ? elapsedText(batch.startedAt, batch.completedAt) : '';
    // Only jobs that have actually moved something have a ledger to show, and only
    // jobs that cut a roll can.
    const moved = splitJobs(jobs).real.filter((j) => j.started || j.completed).sort(byRollWidth);
    // What the batch set out to make, so the total line answers the same question
    // as the rows above it.
    const plannedTotal = moved.reduce((sum, j) => sum + num(jobWorkPlan(j).totals.cutKg), 0);
    const t = batchLedger(moved);

    return (
        <Card className="p-3 mb-3">
            <button
                type="button"
                onClick={() => setOpen((o) => !o)}
                disabled={moved.length === 0}
                className="w-full flex items-baseline justify-between gap-2 mb-2 text-left disabled:cursor-default"
            >
                <span className="flex items-center gap-1.5">
                    <span className="text-xs font-semibold text-slate-500 uppercase tracking-wider">Jobs</span>
                    <AckDot count={unackedOf(batch)} />
                </span>
                <span className="flex items-baseline gap-1.5">
                    <span className="text-sm">
                        <span className="font-bold text-slate-800 tabular-nums">{done}</span>
                        <span className="text-slate-400"> / {total} done</span>
                    </span>
                    {moved.length > 0 && (
                        <ChevronRight
                            size={14}
                            className={`self-center shrink-0 text-slate-300 transition-transform ${open ? 'rotate-90' : ''}`}
                        />
                    )}
                </span>
            </button>

            <div className="h-1.5 rounded-full bg-slate-100 overflow-hidden">
                <div
                    className={`h-full rounded-full transition-all ${done === total ? 'bg-green-500' : 'bg-blue-500'}`}
                    style={{ width: `${pct}%` }}
                />
            </div>
            <div className="flex flex-wrap items-center gap-x-3 gap-y-1 mt-2 text-[11px]">
                {running > 0 && (
                    <span className="inline-flex items-center gap-1 font-semibold text-blue-700">
                        <PlayCircle size={12} /> {running} running
                    </span>
                )}
                {todo > 0 && <span className="text-slate-500">{todo} to do</span>}
                {done > 0 && (
                    <span className="inline-flex items-center gap-1 text-green-700">
                        <CheckCircle2 size={12} /> {done} completed
                    </span>
                )}
                {done > 0 && done < total && (
                    <span className="text-slate-400 ml-auto">Completed jobs move to the bottom</span>
                )}
            </div>

            {/* When the batch actually ran. Absent until the first job starts --
                a batch that has not begun has no start time to show, and inventing
                one from the batch date would be a different fact. */}
            {(startedAt || endedAt) && (
                <div className="flex flex-wrap items-center gap-x-4 gap-y-1 mt-2 pt-2 border-t border-slate-100 text-[11px] text-slate-500">
                    {startedAt && (
                        <span className="inline-flex items-center gap-1">
                            <PlayCircle size={12} className="text-slate-400" />
                            Started <span className="font-medium text-slate-700">{startedAt}</span>
                        </span>
                    )}
                    {endedAt ? (
                        <span className="inline-flex items-center gap-1">
                            <CheckCircle2 size={12} className="text-green-600" />
                            Ended <span className="font-medium text-slate-700">{endedAt}</span>
                        </span>
                    ) : startedAt ? (
                        <span className="text-slate-400">still running</span>
                    ) : null}
                    {ran && (
                        <span className="inline-flex items-center gap-1 ml-auto">
                            <Clock size={12} className="text-slate-400" />
                            {ran}
                        </span>
                    )}
                </div>
            )}

            {open && moved.length > 0 && (
                <div className="mt-2 pt-2 border-t border-slate-200">
                    <div className={`${LEDGER_GRID} pb-1 border-b border-slate-200 text-[9px] uppercase tracking-wide text-slate-400`}>
                        <span className={LEDGER_LEAD}>What each job moved</span>
                        <span className="text-right">plan kg</span>
                        <span className="text-right">roll kg</span>
                        <span className="text-right text-emerald-700">made kg</span>
                        <span className="text-right text-sky-700">back kg</span>
                        <span className="text-right">waste kg</span>
                    </div>
                    {moved.map((job) => (
                        <JobLedgerRow
                            key={job.id}
                            job={job}
                            open={Boolean(openJob[job.id])}
                            onToggle={() => setOpenJob((o) => ({ ...o, [job.id]: !o[job.id] }))}
                        />
                    ))}
                    <div className={`${LEDGER_GRID} pt-2 mt-1 border-t border-slate-200 text-[11px] font-bold`}>
                        <span className={`${LEDGER_LEAD} text-slate-600 font-semibold`}>Batch total</span>
                        <span className="text-right tabular-nums text-slate-500">{fmtKg(plannedTotal)}</span>
                        <span className="text-right tabular-nums text-slate-700">{fmtKg(t.collected)}</span>
                        <span className="text-right tabular-nums text-emerald-700">{fmtKg(t.produced)}</span>
                        <span className="text-right tabular-nums text-sky-700">{fmtKg(t.returned)}</span>
                        <span className={`text-right tabular-nums ${t.wastage < 0 ? 'text-red-600' : 'text-slate-700'}`}>
                            {fmtKg(t.wastage)}
                            {wastePct(t.collected - t.returned, t.wastage) != null && (
                                <span className="block text-[9px] font-normal text-slate-400">
                                    {wastePct(t.collected - t.returned, t.wastage)}%
                                </span>
                            )}
                        </span>
                    </div>
                </div>
            )}
        </Card>
    );
};


// The jobs a batch created for the record rather than for the floor: their whole
// requirement was already on the shelf, so there is nothing to start and nothing
// to cut. Folded away by default -- an operator looking for the next machine job
// should not have to read past them -- but never hidden outright, because they
// are what answers those sub-orders and somebody will eventually ask where an
// order went.
const LatentJobs = ({ jobs, onOpen }) => {
    const [open, setOpen] = useState(false);
    const kg = jobs.reduce((t, j) => t + num(j.finishedTakenKg), 0);
    return (
        <div className="mt-4 pt-3 border-t border-slate-200">
            <button
                type="button"
                onClick={() => setOpen((o) => !o)}
                className="w-full flex items-center gap-1.5 text-left"
                aria-expanded={open}
            >
                <ChevronRight size={14} className={`shrink-0 text-slate-300 transition-transform ${open ? 'rotate-90' : ''}`} />
                <span className="text-xs font-semibold text-slate-500">
                    {jobs.length} order{jobs.length === 1 ? '' : 's'} answered from stock
                </span>
                {kg > 0 && <span className="text-[11px] text-slate-400">· {fmtKg(kg)} kg off the shelf</span>}
            </button>
            {open && (
                <div className="mt-2 space-y-2">
                    <p className="text-[11px] text-slate-500 bg-slate-50 border border-slate-200 rounded-lg px-2.5 py-1.5">
                        Nothing is cut for these. The bags already exist, so the job is a record of the
                        trip from the bags godown — collecting that stock above is all they need.
                    </p>
                    {jobs.map((job) => (
                        <button
                            key={job.id}
                            onClick={() => onOpen(job.id)}
                            className="w-full text-left rounded-lg border border-slate-200 bg-white px-3 py-2 hover:border-amber-300 active:bg-amber-50 transition-colors"
                        >
                            <span className="flex items-center gap-2 min-w-0">
                                <Boxes size={14} className="shrink-0 text-slate-400" />
                                <span className="text-[13px] font-semibold text-slate-700 truncate">{jobLabel(job)}</span>
                                <ChevronRight size={14} className="ml-auto shrink-0 text-slate-300" />
                            </span>
                            <span className="block text-[11px] text-slate-500 mt-0.5 pl-[1.375rem]">
                                {(job.subOrders || []).length} sub-order{(job.subOrders || []).length === 1 ? '' : 's'}
                                {num(job.finishedTakenKg) > 0 && ` · ${fmtKg(job.finishedTakenKg)} kg drawn`}
                            </span>
                        </button>
                    ))}
                </div>
            )}
        </div>
    );
};

const StatusBadge = ({ started, completed }) => {
    if (completed) {
        return (
            <span className="inline-flex items-center gap-1 text-xs font-medium text-green-700 bg-green-50 px-2 py-0.5 rounded-full">
                <CheckCircle2 size={12} /> Completed
            </span>
        );
    }
    if (started) {
        return (
            <span className="inline-flex items-center gap-1 text-xs font-medium text-blue-700 bg-blue-50 px-2 py-0.5 rounded-full">
                <PlayCircle size={12} /> Started
            </span>
        );
    }
    return (
        <span className="inline-flex items-center gap-1 text-xs font-medium text-slate-500 bg-slate-100 px-2 py-0.5 rounded-full">
            <Circle size={12} /> Not started
        </span>
    );
};

// Waste as a share of the fabric the run actually consumed -- what it took out
// less what it handed back. Against the roll it collected instead, a job that
// returned most of its roll would read as barely wasting anything.
//
// Null where there is nothing to divide by: a job that consumed nothing has no
// waste rate, and 0/0 printed as a percentage reads as a real measurement.
const wastePct = (consumedKg, wasteKg) => {
    const used = num(consumedKg);
    if (!(used > 0.005)) return null;
    return Math.round((num(wasteKg) / used) * 1000) / 10;
};

// Compact kg label: whole numbers as-is, fractions to 1 dp.
const fmtKg = (v) => num(v).toFixed(2);
// Piece-counted batch types are tracked in bundles, not kg — no kg split to show.

// Stacked bar splitting a quantity into production output (to make) and finished
// stock pulled from the godown. Returns null when there's nothing to show.
const QtyBar = ({ output, finished, required }) => {
    const o = num(output), f = num(finished);
    const total = o + f > 0 ? o + f : num(required);
    if (total <= 0) return null;
    const op = (o / total) * 100, fp = (f / total) * 100;
    return (
        <div className="mt-2">
            <div className="flex h-2 rounded-full overflow-hidden bg-slate-100">
                {o > 0 && <div style={{ width: `${op}%` }} className="bg-emerald-500" title={`${fmtKg(o)} kg to produce`} />}
                {f > 0 && <div style={{ width: `${fp}%` }} className="bg-sky-400" title={`${fmtKg(f)} kg from stock`} />}
            </div>
            <div className="flex flex-wrap gap-x-3 gap-y-0.5 mt-1 text-[11px]">
                <span className="text-slate-500">Required <span className="font-semibold text-slate-700">{fmtKg(total)} kg</span></span>
                <span className="text-emerald-700">● {fmtKg(o)} kg to produce</span>
                {f > 0 && <span className="text-sky-700">● {fmtKg(f)} kg from stock</span>}
            </div>
        </div>
    );
};

// Small badge flagging that some quantity is met from finished godown stock.
// In the unit that stock is handled in where there is one -- patty and sheets
// leave the shelf by the bundle and the sheet, and a figure in kilos is one more
// conversion between the reader and what is on the trolley.
const StockPill = ({ kg, count, unit }) => num(kg) > 0 ? (
    <span className="inline-flex items-center gap-1 px-2 py-0.5 rounded-full text-[11px] font-medium text-sky-700 bg-sky-50 ring-1 ring-sky-200">
        <Warehouse size={12} /> {num(count) > 0 && unit ? `${num(count).toLocaleString('en-IN')} ${unit}` : `${fmtKg(kg)} kg`} from stock
    </span>
) : null;

// Narrowing the batch list by what its batches still owe. Multi-select: tick
// "rolls to be returned" and "finished stock to be collected" together to see
// everything waiting on the godown. Nothing ticked shows everything.
const BatchFilterMenu = ({ options, selected, onChange }) => {
    const [open, setOpen] = useState(false);
    const box = useRef(null);
    useEffect(() => {
        if (!open) return undefined;
        const away = (e) => { if (!box.current?.contains(e.target)) setOpen(false); };
        const esc = (e) => { if (e.key === 'Escape') setOpen(false); };
        document.addEventListener('pointerdown', away);
        document.addEventListener('keydown', esc);
        return () => {
            document.removeEventListener('pointerdown', away);
            document.removeEventListener('keydown', esc);
        };
    }, [open]);
    if (options.length === 0) return null;

    const toggle = (key) => onChange(selected.includes(key)
        ? selected.filter((k) => k !== key)
        : [...selected, key]);

    return (
        <div className="relative shrink-0" ref={box}>
            <button
                type="button"
                onClick={() => setOpen((v) => !v)}
                aria-expanded={open}
                aria-haspopup="true"
                className={`inline-flex items-center gap-1.5 px-2.5 py-1.5 rounded-lg text-xs font-semibold border transition-colors ${selected.length > 0
                    ? 'bg-amber-100 text-amber-800 border-amber-300'
                    : 'bg-white text-slate-600 border-slate-200 hover:bg-slate-50'}`}
            >
                <Filter size={14} />
                <span className="hidden sm:inline">Status</span>
                {selected.length > 0 && <span className="tabular-nums">({selected.length})</span>}
                <ChevronDown size={14} className={open ? 'rotate-180 transition-transform' : 'transition-transform'} />
            </button>
            {open && (
                <div className="absolute right-0 mt-1 w-64 max-w-[80vw] bg-white border border-slate-200 rounded-lg shadow-lg z-20 p-1.5">
                    <p className="px-2 py-1 text-[10px] font-semibold uppercase tracking-wider text-slate-400">
                        What the batch still owes
                    </p>
                    {options.map((o) => (
                        <label
                            key={o.key}
                            className="flex items-center gap-2 px-2 py-1.5 rounded-md hover:bg-slate-50 cursor-pointer text-sm"
                        >
                            <input
                                type="checkbox"
                                id={`batch-filter-${o.key}`}
                                checked={selected.includes(o.key)}
                                onChange={() => toggle(o.key)}
                                className="accent-amber-600"
                            />
                            <span className="flex-1 min-w-0 truncate text-slate-700">{o.label}</span>
                            <span className="text-xs text-slate-400 tabular-nums">{o.count}</span>
                        </label>
                    ))}
                    {selected.length > 0 && (
                        <button
                            type="button"
                            onClick={() => onChange([])}
                            className="w-full text-left px-2 py-1.5 mt-1 border-t border-slate-100 text-xs font-medium text-slate-500 hover:text-slate-700"
                        >
                            Clear all
                        </button>
                    )}
                </div>
            )}
        </div>
    );
};

const ProductionJobsView = ({ onBack, getHeaders, getUrl, userRoles = [] }) => {
    const [batches, setBatches] = useState([]);
    const [loading, setLoading] = useState(true);
    const [error, setError] = useState(null);

    const [selectedType, setSelectedType] = useState('');
    // Which of the card's own pills the list is narrowed to. Empty shows everything.
    const [pillFilter, setPillFilter] = useState([]);
    // Where you are inside this page lives in the URL, not in component state.
    //
    // It used to be three useStates, so drilling batch -> job changed nothing the
    // browser could see: no history entries existed for those steps, and Back
    // popped the only entry there was -- the one that opened /production -- landing
    // you on the home screen from two levels in. Reloading lost your place for the
    // same reason, and there was no way to send anyone a link to a job.
    //
    // Scope rides along because it decides which batches are fetched at all: a
    // link to a closed batch is a link to nothing unless it says so.
    const [params, setParams] = useSearchParams();
    const navigate = useNavigate();
    const scope = params.get('scope') === 'closed' ? 'closed' : 'open';
    // How deep into this page the history has been pushed, so the in-app back can
    // be a real history step -- one stack, not two disagreeing ones -- and still
    // know when there is nothing of ours left to go back to, as when somebody
    // opened a link to a job directly.
    const depth = useRef(0);
    const go = (next, { replace = false } = {}) => {
        const q = new URLSearchParams();
        if (next.scope === 'closed') q.set('scope', 'closed');
        if (next.batch) q.set('batch', String(next.batch));
        if (next.job) q.set('job', String(next.job));
        if (replace) depth.current = Math.max(depth.current - 1, 0);
        else depth.current += 1;
        setParams(q, { replace });
    };
    // How many closed batches there are in all, against the pages read so far, so
    // the history can say how much of itself is still unread.
    const [closedTotal, setClosedTotal] = useState(null);
    const [loadingMore, setLoadingMore] = useState(false);
    // The batches each scope last showed, and which scope is on screen now, so a
    // reply that lands after the operator has flipped is dropped rather than
    // painted over what they are looking at.
    const cache = useRef({});
    const showing = useRef(scope);
    const selectedBatchId = num(params.get('batch')) || null;
    const selectedJobId = num(params.get('job')) || null;
    // Kept under the old names so the rest of the page reads the same. Opening a
    // batch or a job pushes, which is the whole point: those are the steps Back
    // has to be able to undo.
    const setSelectedBatchId = (id) =>
        go({ scope, batch: id, job: id === selectedBatchId ? selectedJobId : null });
    const setSelectedJobId = (id) => go({ scope, batch: selectedBatchId, job: id });
    const [updatingJobId, setUpdatingJobId] = useState(null);
    const [updatingBatchId, setUpdatingBatchId] = useState(null);
    const [showCreate, setShowCreate] = useState(false);
    const [showStock, setShowStock] = useState(false);
    const [completingJob, setCompletingJob] = useState(null);
    // The batch whose collection checklist is open. Collecting is a walk round the
    // godown, so it is confirmed item by item before the flag is set.
    const [collectingBatch, setCollectingBatch] = useState(null);
    const [returningBatch, setReturningBatch] = useState(null);
    const [collectingFinished, setCollectingFinished] = useState(null);
    // Whether this person may mark finished stock collected. Grist decides in the
    // end; asking first means nobody is sent to the shelf for a write that will be
    // refused. Impersonating someone answers for them.
    const [isDocOwner, setIsDocOwner] = useState(false);
    useEffect(() => {
        fetchIsDocOwner(DOC_ID, getHeaders, getUrl).then(setIsDocOwner);
        // eslint-disable-next-line react-hooks/exhaustive-deps
    }, [userRoles]);
    const mayCollectFinished = canMarkFinishedCollected(userRoles, isDocOwner);
    // The batch whose delete confirmation is open, with the safety check's result.
    const [deleting, setDeleting] = useState(null);
    // A part-finished write, shown as a modal rather than a line of red text: the
    // operator has to be able to tell their manager exactly what needs reversing.
    const [writeFailure, setWriteFailure] = useState(null);
    // Order-form attachment preview, so the floor can check the original paper.
    const [previewImage, setPreviewImage] = useState(null);
    const [loadingPreview, setLoadingPreview] = useState(false);
    // Fetch the whole tree in a single joined query. `silent` skips the full-page
    // spinner (used after an update to refresh data without flashing the tree).
    const viewOrderForm = async (attachmentValue) => {
        const attId = parseAttachmentId(attachmentValue);
        if (!attId) return;
        setLoadingPreview(true);
        setPreviewImage(null);
        try {
            const headers = await getHeaders();
            const res = await fetch(getUrl(`/api/docs/${DOC_ID}/attachments/${attId}/download`), { headers });
            if (!res.ok) throw new Error(`Failed to download (${res.status})`);
            const blob = await res.blob();
            if (blob.size === 0) throw new Error('The order form came back empty');
            setPreviewImage(URL.createObjectURL(blob));
        } catch (err) {
            setWriteFailure({
                title: 'Could not open the order form',
                error: err.message || String(err),
                steps: [{ label: 'Download the order-form attachment', status: 'failed', detail: err.message }]
            });
        } finally {
            setLoadingPreview(false);
        }
    };

    const closePreview = () => {
        if (previewImage) URL.revokeObjectURL(previewImage);
        setPreviewImage(null);
        setLoadingPreview(false);
    };

    // Swap one planned roll for another of the same item code. The pick is made
    // days before anyone walks the shelf, and by then a roll can be buried,
    // damaged or already gone -- so the floor can substitute rather than abandon
    // the job. Restricted to the same code, so the job still gets its material.
    // The rolls a batch's own rolls could be swapped for: same item code, still
    // has weight on the shelf. Fetched when the collection sheet is opened rather
    // than with the job tree -- one aggregate over a handful of codes, instead of
    // the whole summary re-aggregated for every item on the page.
    const loadSwaps = async (batch) => {
        const rolls = (batch.jobs || []).flatMap((j) => splitStock(j.invItemOptions).raw);
        const codeIds = [...new Set(rolls.map((r) => num(r.codeId)).filter(Boolean))];
        if (codeIds.length === 0) return batch;
        try {
            const headers = await getHeaders();
            const res = await fetch(getUrl(`/api/docs/${DOC_ID}/sql`), {
                method: 'POST',
                headers: { ...headers, 'Content-Type': 'application/json' },
                body: JSON.stringify({
                    sql: `SELECT a.id AS id, a.Item_ID AS itemId, a.Item_Code AS codeId,
                                 ROUND(SUM(s.Available_Weight_Kg_), 2) AS kg
                          FROM Inventory_Items a
                          JOIN ${SUMMARY_BY_ID_TABLE} s ON s.Item_ID = a.id
                          WHERE a.Item_Code IN (${codeIds.map(() => '?').join(',')})
                            AND s.Incharge_Ack = 1 AND s.Location = 'ROLLS GODOWN'
                          GROUP BY a.id
                          HAVING SUM(s.Available_Weight_Kg_) > 0
                          ORDER BY a.Item_ID`,
                    args: codeIds
                })
            });
            if (!res.ok) return batch;
            const alts = ((await res.json()).records || []).map((r) => r.fields);
            const byCode = new Map();
            for (const a of alts) {
                const k = num(a.codeId);
                if (!byCode.has(k)) byCode.set(k, []);
                byCode.get(k).push({ id: num(a.id), itemId: a.itemId, kg: num(a.kg) });
            }
            return {
                ...batch,
                jobs: batch.jobs.map((j) => ({
                    ...j,
                    invItemOptions: (j.invItemOptions || []).map((it) => ({
                        ...it,
                        swaps: (byCode.get(num(it.codeId)) || []).filter((a) => a.id !== it.id)
                    }))
                }))
            };
        } catch {
            // A swap list that could not be fetched costs the crew an alternative,
            // not the collection sheet -- which is the thing they came for.
            return batch;
        }
    };

    // Swapping a roll on the collection sheet.
    //
    // Before the batch is collected this is only a change of plan: the job is
    // pointed at a different roll and the collection that follows books whatever is
    // assigned. Once the batch IS collected the swap is a physical movement -- one
    // roll goes back on the shelf, another leaves it -- and the books have to say
    // so. Repointing the job alone leaves the swapped-out roll booked out to a job
    // that no longer uses it, while the roll actually on the machine still reads as
    // available: both balances wrong, in opposite directions.
    //
    // The two movements are written as a pair, and before the job is re-pointed. If
    // the second step then fails the stock still matches what is on the floor and
    // the journal names what is left to do; the other order would leave exactly the
    // mismatch this exists to prevent.
    //
    // The new LESS starts unsigned, so the job waits for the incharge again -- which
    // is right, since they signed for a roll that has since gone back.
    const swapRoll = async (job, fromId, toId) => {
        setUpdatingBatchId(collectingBatch?.id ?? null);
        const journal = newJournal();
        const from = (job.invItemOptions || []).find((it) => num(it.id) === num(fromId));
        const to = (from?.swaps || []).find((a) => num(a.id) === num(toId));
        const tookKg = num(from?.collectedKg);
        try {
            if (tookKg > 0) {
                const takeKg = num(to?.kg);
                if (!(takeKg > 0)) {
                    // Without a weight for the incoming roll there is no honest
                    // entry to write, and a swap that moves no stock is the bug.
                    throw new Error(`No available weight is recorded for ${to?.itemId || 'the roll chosen'},`
                        + ' so the swap cannot be booked. Refresh and try again.');
                }
                const now = Date.now() / 1000;
                const where = godownOf(from);
                await journal.run(
                    `Book ${from?.itemId || 'the roll'} back in and ${to?.itemId || 'the other'} out`,
                    () => writeRecords(TXN_TABLE, 'POST', {
                        records: [
                            { fields: {
                                Item_ID: num(fromId), Production_Job: job.id,
                                Transaction_Type: 'ADD', Weight_Kg_: roundWeight(tookKg),
                                Location: where, Transaction_Time: now
                            } },
                            { fields: {
                                Item_ID: num(toId), Production_Job: job.id,
                                Transaction_Type: 'LESS', Weight_Kg_: roundWeight(takeKg),
                                Location: where, Transaction_Time: now
                            } }
                        ]
                    })
                );
            }
            const ids = (job.invItems || []).map(num).filter(Number.isInteger);
            const next = ids.map((id) => (id === num(fromId) ? num(toId) : id));
            await journal.run(
                `Swap a roll on ${jobLabel(job)}`,
                () => writeRecords(JOBS_TABLE, 'PATCH', {
                    records: writableRecords(JOBS_TABLE, [
                        { id: job.id, fields: { Inventory_Items: ['L', ...next] } }
                    ])
                })
            );
            await fetchData(true);
        } catch (err) {
            setWriteFailure({
                title: 'The roll could not be swapped',
                error: err.message || String(err),
                steps: journal.steps
            });
        } finally {
            setUpdatingBatchId(null);
        }
    };

    // The job row behind an id, so a message can name it the way Grist does.
    const jobById = (id) => batches.flatMap((b) => b.jobs).find((j) => j.id === id);

    // Every write to Grist goes through here so a refusal always arrives as an
    // error carrying the server's own words, never as a quietly ignored response.
    const writeRecords = async (table, method, body) => {
        const headers = await getHeaders();
        const res = await fetch(getUrl(`/api/docs/${DOC_ID}/tables/${table}/records`), {
            method,
            headers: { ...headers, 'Content-Type': 'application/json' },
            body: JSON.stringify(body)
        });
        if (!res.ok) {
            const text = await res.text().catch(() => '');
            throw new Error(
                `${method === 'POST' ? 'Create' : 'Update'} in ${table} refused (${res.status} ${res.statusText})`
                + (text ? `: ${text}` : '')
            );
        }
        return res.json().catch(() => ({}));
    };

    // Several writes as one Grist bundle: applied whole, or refused whole.
    const applyActions = async (actions) => {
        const headers = await getHeaders();
        const res = await fetch(getUrl(`/api/docs/${DOC_ID}/apply`), {
            method: 'POST',
            headers: { ...headers, 'Content-Type': 'application/json' },
            body: JSON.stringify(actions)
        });
        if (!res.ok) {
            const text = await res.text().catch(() => '');
            throw new Error(`Write refused (${res.status} ${res.statusText})${text ? `: ${text}` : ''}`);
        }
        return res.json().catch(() => ({}));
    };

    const deleteRecords = async (table, ids) => {
        const headers = await getHeaders();
        const res = await fetch(getUrl(`/api/docs/${DOC_ID}/tables/${table}/data/delete`), {
            method: 'POST',
            headers: { ...headers, 'Content-Type': 'application/json' },
            body: JSON.stringify(ids)
        });
        if (!res.ok) {
            const text = await res.text().catch(() => '');
            throw new Error(`Delete from ${table} refused (${res.status} ${res.statusText})${text ? `: ${text}` : ''}`);
        }
    };

    const askSql = async (sql) => {
        const headers = await getHeaders();
        const response = await fetch(getUrl(`/api/docs/${DOC_ID}/sql`), {
            method: 'POST',
            headers: { ...headers, 'Content-Type': 'application/json' },
            body: JSON.stringify({ sql, args: [] })
        });
        if (!response.ok) {
            const text = await response.text().catch(() => '');
            throw new Error(`Query failed: ${response.statusText}${text ? ` - ${text}` : ''}`);
        }
        return (await response.json()).records || [];
    };

    // Read one set of batches and build the tree for it. Two halves of the same
    // tree, asked for together: the jobs come first so a batch and its jobs are
    // built from the rows that carry their figures, and the sub-order rows then
    // only fill in underneath.
    const readTree = async (forScope, page) => {
        const [jobRows, subRows] = await Promise.all([
            askSql(jobTreeSql(forScope, page)),
            askSql(subOrderSql(forScope, page))
        ]);
        return groupRows([...jobRows, ...subRows]);
    };

    // What each scope last showed, so going back to one is not another wait. Open
    // work and history are different sets of batches and each costs a round trip
    // plus a couple of hundred kilobytes; flipping between them paid for both
    // again every time. Shown at once and refreshed underneath -- never shown and
    // left, because a batch on this screen is work somebody is about to start.
    // `asked` means a person pressed something and is waiting on the answer, as
    // against the page loading itself. It decides whether the spinner turns.
    //
    // Showing what was cached and refreshing underneath is right when the page is
    // reading itself -- opening it, flipping scope -- but wrong the moment somebody
    // taps refresh: the list they already doubted goes back up unchanged, no
    // spinner turns because there was cached data to show, and for the two and a
    // half seconds until the reply lands the button has visibly done nothing. It
    // was working; it just never said so, which is the same thing to whoever
    // pressed it.
    const fetchData = async (silent = false, forScope = scope, asked = false) => {
        showing.current = forScope;
        const cached = cache.current[forScope];
        if (!silent && cached) setBatches(cached);
        if (!silent && (!cached || asked)) setLoading(true);
        setError(null);
        try {
            // Refreshing the history redraws the pages already read, not the
            // first one: somebody who has read back three pages and then signs
            // for a roll should not be thrown back to the top.
            const onScreen = forScope === 'closed' && forScope === scope
                ? batches.map((b) => b.id) : null;
            const page = onScreen?.length ? { ids: onScreen } : undefined;
            const [tree, counted] = await Promise.all([
                readTree(forScope, page),
                forScope === 'closed' ? askSql(closedCountSql()) : Promise.resolve(null)
            ]);
            cache.current[forScope] = tree;
            if (showing.current !== forScope) return;
            setBatches(tree);
            if (counted) setClosedTotal(num(counted[0]?.fields?.total));
        } catch (err) {
            const message = err.message || String(err) || 'Unknown error occurred';
            console.error('Production Jobs Error:', message);
            if (showing.current !== forScope) return;
            setError(message);
            // Keep what is on screen if a refresh fails: a blank list reads as a
            // batch having gone away, and somebody is working from it.
            if (!silent && !cached) setBatches([]);
        } finally {
            if (showing.current === forScope && !silent) setLoading(false);
        }
    };

    // What a person pressing refresh gets: the same read, but visibly working.
    const refresh = () => fetchData(false, scope, true);

    // The next page of the history, from below the oldest batch on screen.
    const loadMoreHistory = async () => {
        const oldest = batches[batches.length - 1];
        if (!oldest || loadingMore) return;
        setLoadingMore(true);
        setError(null);
        try {
            const older = await readTree('closed', { after: { date: oldest.date, id: oldest.id } });
            // Keyed by id rather than appended blind: a batch closing between the
            // two reads could otherwise arrive twice.
            setBatches((prev) => {
                const seen = new Set(prev.map((b) => b.id));
                return [...prev, ...older.filter((b) => !seen.has(b.id))];
            });
        } catch (err) {
            const message = err.message || String(err) || 'Unknown error occurred';
            console.error('Production Jobs Error:', message);
            setError(message);
        } finally {
            setLoadingMore(false);
        }
    };

    useEffect(() => {
        fetchData();
        // eslint-disable-next-line react-hooks/exhaustive-deps
    }, [scope]);

    // Switching between open work and history is a different set of batches, so
    // whatever was open on screen no longer exists to go back to.
    const switchScope = (next) => {
        if (next === scope) return;
        // Not blanked: if that scope has been read once its batches go straight
        // back up, and the fetch the effect fires refreshes them underneath.
        setBatches(cache.current[next] || []);
        go({ scope: next });
    };

    // Patch a job's fields by row id (optimistic), then silently refresh.
    const updateJob = async (jobId, gristFields, localPatch) => {
        setUpdatingJobId(jobId);
        const journal = newJournal();
        setBatches((prev) => prev.map((b) => ({
            ...b,
            jobs: b.jobs.map((j) => (j.id === jobId ? { ...j, ...localPatch } : j))
        })));
        try {
            await journal.run(
                `Update ${jobLabel(jobById(jobId))} (${Object.keys(gristFields).join(', ')})`,
                () => writeRecords(JOBS_TABLE, 'PATCH', {
                    records: writableRecords(JOBS_TABLE, [{ id: jobId, fields: gristFields }])
                })
            );
            await fetchData(true);
        } catch (err) {
            const message = err.message || String(err) || 'Unknown error occurred';
            console.error('Production Jobs (update) Error:', message);
            setWriteFailure({ title: `${jobLabel(jobById(jobId))} was not updated`, error: message, steps: journal.steps });
            await fetchData(true);
        } finally {
            setUpdatingJobId(null);
        }
    };

    // `open` follows the operator to the job they just started. Starting a job
    // moves it to the top of the list, and a list that rearranges itself under the
    // thumb reads as the wrong thing having been tapped -- so the tap lands on the
    // job page, which is where the work is done anyway.
    const markStarted = (job, batch, { open = false } = {}) => {
        const block = startBlocker({ batch, job, runningJob });
        if (block) {
            setError(
                block.kind === 'collect'
                    ? 'Mark the batch inventory collected before starting a job — the stock is still in the godown.'
                    : block.kind === 'ack'
                        ? `The incharge has not acknowledged ${block.count} of this job's collected item(s) yet, so the books still show the stock in the godown.`
                        : `${jobLabel(block.job)} is still running. Finish it before starting another job in this batch.`
            );
            return;
        }
        const now = Date.now() / 1000;
        // Only the flag is written; Grist's trigger stamps the time. `now` is
        // still used for the optimistic row, which the refresh then replaces.
        updateJob(
            job.id,
            { Production_Started: true },
            { started: true, startedAt: now }
        );
        if (open) setSelectedJobId(job.id);
    };

    // What still has to be added to the catalogue before these outputs can be
    // booked -- asked when the completion form opens, and again just before
    // anything is written. Throws when Grist cannot be asked: an unanswered check
    // must not read as "nothing missing".
    const checkOutputBooking = async (job, outputs) => {
        const { codes, items } = await loadBookingCatalogue([{ job, outputs }]);
        return outputBookingGaps({ job, outputs, codes, items });
    };

    // The same check for every job in a batch, run when the batch page opens so the
    // office hears about a missing code while the job is still being cut.
    const checkBatchBooking = async (batch) => {
        const jobs = (batch?.jobs || [])
            .filter((j) => !j.completed)
            .map((j) => ({ job: { ...j, name: jobLabel(j) }, outputs: bookableLines(j) }))
            .filter((e) => e.outputs.length > 0);
        if (jobs.length === 0) return [];
        const { codes, items } = await loadBookingCatalogue(jobs);
        return batchBookingGaps({ jobs, codes, items });
    };

    // The catalogue rows and stock items a set of jobs' outputs could book onto,
    // in two reads however many jobs are asked about.
    const loadBookingCatalogue = async (pairs) => {
        const headers = await getHeaders();
        const sql = async (query, args) => {
            const res = await fetch(getUrl(`/api/docs/${DOC_ID}/sql`), {
                method: 'POST',
                headers: { ...headers, 'Content-Type': 'application/json' },
                body: JSON.stringify({ sql: query, args })
            });
            if (!res.ok) throw new Error(`Could not check the item codes (${res.status}).`);
            return ((await res.json()).records || []).map((r) => r.fields);
        };
        const lines = (pairs || []).flatMap(({ job, outputs }) => (outputs || []).map((o) => ({ job, o })));
        const codeRead = codesQuery(lines.map(({ o }) => o.outputType));
        const codes = codeRead ? await sql(codeRead.sql, codeRead.args) : [];
        const found = lines
            .map(({ job, o }) => findOutputCode(codes, outputCodeSpecForJob(job, o)))
            .filter(Boolean);
        const itemRead = itemsQuery(found);
        const items = itemRead ? await sql(itemRead.sql, itemRead.args) : [];
        return { codes, items };
    };

    // Complete a job from the output form. For each produced output (per model for
    // DCUT), the planned portion lands in PRINTING AREA and any surplus in BAGS
    // GODOWN. Any leftover roll the operator reports goes back to ROLLS GODOWN.
    // Sequential (txns -> job) and throws (not setError) so the modal can show the
    // failure and the job is only marked done once every transaction succeeds.
    // Has this job already been completed? Asked of Grist, not of what is on
    // screen: the screen can be a minute stale, and by the time an operator taps
    // Complete a second time it is the only copy that still says otherwise.
    const alreadyCompleted = async (headers, jobId) => {
        const res = await fetch(getUrl(`/api/docs/${DOC_ID}/sql`), {
            method: 'POST',
            headers: { ...headers, 'Content-Type': 'application/json' },
            body: JSON.stringify({
                sql: `SELECT Production_Completed AS done FROM ${JOBS_TABLE} WHERE id = ?`,
                args: [num(jobId)]
            })
        });
        // A check that could not be run is not a licence to write twice, but nor
        // should a flaky read block a legitimate completion -- so this only reports
        // what it actually saw.
        if (!res.ok) return false;
        const row = ((await res.json()).records || [])[0];
        return truthy(row?.fields?.done);
    };

    // The output itself, for a job whose completion flag never landed. Same rule
    // as above: a read that fails does not block the save.
    const outputAlreadyBooked = async (headers, jobId) => {
        const res = await fetch(getUrl(`/api/docs/${DOC_ID}/sql`), {
            method: 'POST',
            headers: { ...headers, 'Content-Type': 'application/json' },
            body: JSON.stringify({ sql: OUTPUT_BOOKED_SQL, args: [num(jobId)] })
        });
        if (!res.ok) return null;
        return firstBooked((await res.json()).records);
    };

    const submitJobOutput = async (job, form) => {
        setUpdatingJobId(job.id);
        const journal = newJournal();
        try {
            const headers = await getHeaders();
            // Completing a job books its whole output. Doing it twice books the lot
            // twice -- stock the factory never made, and a wastage figure that goes
            // negative because the roll cannot account for it. The button disables
            // while a write is in flight, which stops a double tap but not a second
            // attempt made after the first one has already landed.
            if (job.completed || await alreadyCompleted(headers, job.id)) {
                // Not a failure: nothing was attempted, so the write-failure dialog
                // -- which exists to say which changes landed and need reversing --
                // would report "0 saved, none failed" and read like a breakage.
                //
                // The screen was stale, which is how the second tap happened, so
                // refresh before saying anything and close the form: the job is
                // done, and there is nothing left to fill in.
                setCompletingJob(null);
                await fetchData(true);
                // After the refresh, which clears the banner on its way in.
                setError(
                    `${jobLabel(job)} was already completed, so its output is already booked — `
                    + 'nothing was written a second time. If what was recorded is wrong, those '
                    + 'transactions have to be reversed rather than booked again.'
                );
                return;
            }
            // The output went in but the job was never marked done -- the last
            // write did not land. Booking again would double it, so finish what the
            // first save started: mark the job completed and say so.
            const booked = await outputAlreadyBooked(headers, job.id);
            if (booked) {
                const jobFields = { Production_Completed: true };
                if (!job.started) jobFields.Production_Started = true;
                await journal.run(
                    `Mark ${jobLabel(job)} completed`,
                    () => writeRecords(JOBS_TABLE, 'PATCH', {
                        records: writableRecords(JOBS_TABLE, [{ id: job.id, fields: jobFields }])
                    })
                );
                setCompletingJob(null);
                await fetchData(true);
                const at = formatDateTime(booked.at);
                setError(
                    `${jobLabel(job)}'s output was already saved${at ? ` (${at})` : ''}, so nothing was `
                    + 'booked a second time. The job is now marked completed. If the numbers saved '
                    + 'then were wrong, ask the office to correct them.'
                );
                return;
            }
            // One read of the catalogue, and everything below comes from it: the check
            // that nothing is missing, and the code and stock item each line books
            // under. The form checked when it opened, but ask again before writing.
            //
            // Booking used to run a lookup of its own. It selected fewer columns than
            // it matched on, so it found nothing the check had just found, and job
            // 25-255 -- every job with output, in fact -- was told its code was
            // missing. Nothing is created here any more either: a code or item the
            // office has not added stops the job, it is not quietly made up.
            const producing = (form.outputs || []).filter((o) => num(o.weight) > 0);
            const { codes, items } = await loadBookingCatalogue([{ job, outputs: producing }]);
            const gaps = outputBookingGaps({ job, outputs: producing, codes, items });
            if (gaps.length > 0) throw new Error(bookingGapMessage({ ...job, name: jobLabel(job) }, gaps));
            const targets = bookingTargets({ job, outputs: producing, codes, items });

            const now = Date.now() / 1000;
            const txnRecords = [];
            const remainingRolls = Array.isArray(form.remainingRolls) ? form.remainingRolls : [];

            // One or more produced outputs, each crediting its own item code.
            producing.forEach((o, i) => {
                const { itemId } = targets[i];
                // The check above has already refused a missing item; this only
                // stops a blank reference being written if the two ever drift.
                if (!itemId) throw new Error(`No stock item to book ${o.sizeLabel || o.outputType} onto.`);
                for (const half of outputSplit(o)) {
                    txnRecords.push({
                        fields: {
                            Item_ID: itemId, Production_Job: job.id, Transaction_Type: 'ADD',
                            Location: half.location, Transaction_Time: now, ...half.fields
                        }
                    });
                }
            });

            // Leftover roll goes back to ROLLS GODOWN as soon as the run ends: the
            // roll is free at that moment, which is what the stock figure should
            // reflect. It stays unacknowledged until the incharge actually receives
            // it, and the batch's "Mark Returned" step records that handover.
            for (const returnedRoll of remainingRolls) {
                const remaining = num(returnedRoll.weight);
                if (remaining <= 0) continue;
                const rollItemId = num(returnedRoll.itemId);
                if (!rollItemId) throw new Error('Select an Inventory Item for every returned roll weight.');
                if (job.invItems?.length && !job.invItems.includes(rollItemId)) {
                    throw new Error('Returned roll item must belong to this job.');
                }
                txnRecords.push({
                    fields: {
                        Item_ID: rollItemId, Production_Job: job.id, Transaction_Type: 'ADD',
                        Weight_Kg_: remaining, Location: godownForJob(job), Transaction_Time: now
                    }
                });
            }

            if (txnRecords.length > 0) {
                await journal.run(
                    `Book ${txnRecords.length} output transaction(s) into PRINTING AREA / the godown`,
                    () => writeRecords(TXN_TABLE, 'POST', { records: txnRecords })
                );
            } else {
                journal.skip('Book output transactions', 'Nothing was produced or returned');
            }

            // Production_Completed_At and Production_Started_At are trigger
            // formulas off these flags, so they are left for Grist to stamp.
            // Nothing about quantities is written here. What the job took, gave
            // back and produced all read off these very transactions, and wastage
            // is what those three leave over -- storing a copy would only let it
            // disagree with them.
            const jobFields = { Production_Completed: true };
            if (!job.started) jobFields.Production_Started = true;
            await journal.run(
                `Mark ${jobLabel(job)} completed`,
                () => writeRecords(JOBS_TABLE, 'PATCH', {
                    records: writableRecords(JOBS_TABLE, [{ id: job.id, fields: jobFields }])
                })
            );

            setCompletingJob(null);
            await fetchData(true);
        } catch (err) {
            // Completing a job books stock in several writes. If it stops half way
            // the operator has to be told which of them landed, because those are
            // the ones a manager has to reverse.
            setWriteFailure({
                title: `Completing ${jobLabel(job)} did not finish`,
                error: err.message || String(err),
                steps: journal.steps
            });
            await fetchData(true);
            throw err;   // the completion form stays open with its own message
        } finally {
            setUpdatingJobId(null);
        }
    };

    // Mark a batch-level inventory flag and record one Inventory_Transactions row
    // per job in the batch. Optimistic flag update, then silent refresh.
    const runInventoryAction = async (batch, cfg) => {
        setUpdatingBatchId(batch.id);
        const now = Date.now() / 1000;
        setBatches((prev) => prev.map((b) => (
            b.id === batch.id ? { ...b, [cfg.localDone]: true, [cfg.localAt]: now } : b
        )));
        const journal = newJournal();
        try {
            // 1. The movements themselves.
            // Weight_Change_Kg_ / Count_Change_Bundle_ are formula columns (sign
            // derived from Transaction_Type), so we write the magnitude to
            // Weight_Kg_. Item_Code is also a formula (derived from Item_ID), so we
            // set Item_ID (Ref:Inventory_Items) + Production_Job + Location. Without
            // a Location the by-location stock summaries never see the movement, so
            // it must always be set.
            // Some actions only set a flag — the stock has already moved.
            let txnRecords = cfg.linesFor ? batch.jobs.flatMap((j) => cfg.linesFor(j, now)) : [];
            // What this phone shows can be minutes old. Ask Grist what is already
            // booked against these jobs and write only the rest, so a second phone
            // -- or a retry after a half-finished attempt -- never books a roll twice.
            let already = [];
            if (cfg.skipBooked && txnRecords.length > 0) {
                const booked = await journal.run(
                    'Check which rolls are already booked out to these jobs',
                    () => bookedCollections(batch.jobs.map((j) => j.id))
                );
                ({ toWrite: txnRecords, already } = uncollectedLines(txnRecords, booked));
            }
            if (txnRecords.length > 0) {
                await journal.run(
                    `Book ${txnRecords.length} ${cfg.type} inventory transaction(s) against this batch's jobs`,
                    () => writeRecords(TXN_TABLE, 'POST', { records: txnRecords })
                );
            } else {
                journal.skip('Book inventory transactions', already.length > 0
                    ? 'Every roll is already booked out to these jobs'
                    : 'This batch has no jobs to book against');
            }

            // 2. Mark the batch flag. Its timestamp is a trigger formula.
            await journal.run(
                `Mark the batch ${cfg.boolField.replace(/_/g, ' ').toLowerCase()}`,
                () => writeRecords(BATCHES_TABLE, 'PATCH', {
                    records: writableRecords(BATCHES_TABLE, [{ id: batch.id, fields: { [cfg.boolField]: true } }])
                })
            );

            await fetchData(true);
            if (already.length > 0) setError(alreadyBookedText(already));
        } catch (err) {
            const message = err.message || String(err) || 'Unknown error occurred';
            console.error('Production Jobs (inventory action) Error:', message);
            // Never just a red line: the transactions may already be in Grist while
            // the flag is not, and only the operator can get that reversed.
            setWriteFailure({
                title: `${cfg.type === 'LESS' ? 'Collecting' : 'Returning'} inventory did not finish`,
                error: message,
                steps: journal.steps
            });
            await fetchData(true);
        } finally {
            setUpdatingBatchId(null);
        }
    };

    // The LESS lines that take a job's rolls off the shelf; the rules are in
    // domain/production/rawCollection.
    const collectionLines = (job, now) => rawCollectionLines(job, jobWorkPlan(job).totals.kg, now);

    // Every LESS already written against these jobs, and who wrote it. Read
    // fresh from Grist, never from the page state, which is only as current as
    // this phone's last refresh.
    const bookedCollections = async (jobIds) => {
        const ids = jobIds.filter(Number.isInteger);
        if (ids.length === 0) return [];
        const headers = await getHeaders();
        const res = await fetch(getUrl(`/api/docs/${DOC_ID}/sql`), {
            method: 'POST',
            headers: { ...headers, 'Content-Type': 'application/json' },
            body: JSON.stringify({
                sql: `SELECT t.Production_Job AS job, t.Item_ID AS item,
                             tm.Name AS who, t.Transaction_Time AS at
                      FROM ${TXN_TABLE} t
                      LEFT JOIN Team tm ON tm.id = t.Created_by
                      WHERE t.Transaction_Type = 'LESS'
                        AND t.Production_Job IN (${ids.map(() => '?').join(',')})`,
                args: ids
            })
        });
        if (!res.ok) {
            const text = await res.text().catch(() => '');
            throw new Error(`Could not check what is already collected (${res.status} ${res.statusText})${text ? `: ${text}` : ''}`);
        }
        return ((await res.json()).records || []).map((r) => r.fields);
    };

    // Who already took the rolls a collection skipped, in the words the floor uses.
    const alreadyBookedText = (already) => {
        const byWho = new Map();
        for (const b of already) {
            const who = b.who || 'Someone';
            if (!byWho.has(who)) byWho.set(who, { n: 0, at: b.at });
            const e = byWho.get(who);
            e.n += 1;
            e.at = Math.min(num(e.at) || Infinity, num(b.at) || Infinity);
        }
        const parts = [...byWho].map(([who, { n, at }]) => `${who} at ${formatDateTime(at)} (${n} roll${n === 1 ? '' : 's'})`);
        return `Already collected by ${parts.join(', ')}. Those rolls were not booked out again.`;
    };

    // Ready-made stock does not get cut, so it never joins a production run as raw
    // material: it leaves the bags godown and arrives in the printing area in one
    // movement. Two transactions per item, and no batch flag -- whether it has
    // happened is simply whether those transactions exist.
    // What a finished-stock trip would pull: each ready item the batch has not
    // booked yet, drawn down to the job's requirement rather than emptied off the
    // shelf the way a roll is taken whole. Built once and used for both the sheet
    // the operator ticks and the transactions written, so they cannot disagree.
    const finishedCollectionPlan = (batch) => (batch?.jobs || []).flatMap((job) => {
        const pending = splitStock(job.invItemOptions).finished.filter((it) => it.collectedKg == null);
        if (pending.length === 0) return [];
        // Each size draws against its OWN line, not against one pooled figure for
        // the job. A job's requirement is not fungible: 25 bundles of 6x54 side
        // patty and 7 of 6x46 are different articles answering different orders,
        // and a strip cut for one bag does not fit another. Pooling them let the
        // first item the job happened to list soak up the whole requirement and
        // empty its shelf -- 2026-09-10 - ROLLS TO SIDEPATTY - 25 - 216 asked for
        // 7 bundles of 6x46 and walked off with 26 of them, while the 6x54 it
        // wanted 25 of took the 7 that were there and went short by eighteen.
        //
        // The same figures the tick list cuts against, from the same function, so
        // what is fetched and what is cut always add up to the order.
        const drawn = readyDraw(job);
        // A job carrying an item the plan cannot name keeps the old pooled
        // behaviour: guessing which line such an item belongs to is how stock
        // leaves a shelf it should not have left, and being wrong in a known way
        // beats being wrong in a new one.
        let pooled = num(jobWorkPlan(job).totals.orderKg);
        return pending.map((item) => {
            const take = drawn
                ? num(drawn.byItem.get(item.id))
                : takeUpTo(item.kg, pooled);
            pooled -= take;
            // Ready stock is picked off the shelf by count, so say how many, not
            // just how heavy. Derived from the item's own kg-per-count, and capped
            // at the count itself -- a part of a sheet still has to be fetched as a
            // whole one, but never as more of them than the shelf is holding.
            const perCount = num(item.count) > 0 ? num(item.kg) / num(item.count) : 0;
            return {
                key: `${job.id}:${item.id}`, job, item, godown: godownOf(item), take,
                takeCount: perCount > 0
                    ? Math.min(Math.ceil(take / perCount - 1e-9), num(item.count))
                    : null
            };
        }).filter((l) => l.take > 0);
    });

    const collectFinishedStock = async (batch, picks) => {
        setUpdatingBatchId(batch.id);
        const journal = newJournal();
        const now = Date.now() / 1000;
        try {
            const records = (picks || []).flatMap(({ job, item, take, takeCount }) => {
                const base = {
                    Item_ID: item.id, Production_Job: job.id, Transaction_Time: now,
                    ...quantityFields({ type: item.type, name: item.code, kg: take, count: roundCount(item.type, takeCount) })
                };
                return [
                    { fields: { ...base, Transaction_Type: 'LESS', Location: godownOf(item) } },
                    { fields: { ...base, Transaction_Type: 'ADD', Location: PRINTING_AREA } }
                ];
            });
            // A job answered entirely from stock is finished the moment that stock
            // is collected: the trip IS the work. Marking it so is not bookkeeping
            // tidiness -- the batch's own Production_Completed_At formula reads
            //   set($Jobs.Production_Completed) == set([True])
            // so one job left open holds the whole batch open forever, and the
            // printing queue only picks up sub-orders whose production job is
            // completed. Leaving these false stalls both.
            //
            // Started and completed go together: Grist refuses a completion on a job
            // that is not started, which is how batch 25's jobs 232 and 233 were
            // left open. The *_At columns are triggers Grist stamps itself.
            const closing = jobsClosedByFinishedCollection(batch.jobs);
            const closingJobs = batch.jobs.filter((j) => closing.some((c) => c.id === j.id));
            // One bundle, so Grist takes all of it or none. Batch 86 was written in
            // three steps: the moves landed, the flag was refused, and the stock sat
            // booked to the printing area against a batch that said it was not.
            const label = [
                records.length > 0
                    ? `Move ${records.length / 2} finished item(s) from ${BAGS_GODOWN} to ${PRINTING_AREA}`
                    : 'Nothing left to move',
                'mark the batch finished stock collected',
                closing.length > 0
                    ? `start and complete ${closing.length} job(s) answered from stock — ${closingJobs.map(jobLabel).join('; ')}`
                    : null
            ].filter(Boolean).join('; ');
            await journal.run(label, () => applyActions(
                finishedCollectionActions({ batchId: batch.id, moves: records, closing })
            ));
            await fetchData(true);
        } catch (err) {
            setWriteFailure({
                // Sent as one bundle, so a refusal booked nothing at all.
                title: 'Collecting the finished stock was refused — nothing was booked',
                error: err.message || String(err),
                steps: journal.steps
            });
            await fetchData(true);
        } finally {
            setUpdatingBatchId(null);
        }
    };

    const collectRawStock = (batch) => runInventoryAction(batch, {
        boolField: 'Required_Inventory_Collected',
        localDone: 'invCollected',
        localAt: 'invCollectedAt',
        type: 'LESS',
        linesFor: collectionLines,
        skipBooked: true
    });

    // The leftover was already booked back when each job finished — the roll was
    // free from that moment. This step records that the godown has physically
    // taken it, which closes the batch; the incharge acknowledges the transactions
    // themselves separately, when the stock is in front of them.
    const markInventoryReturned = (batch) => runInventoryAction(batch, {
        boolField: 'Remaining_Inventory_Returned',
        localDone: 'invReturned',
        localAt: 'invReturnedAt',
        type: 'ADD'
    });

    // A batch answered entirely from ready stock has no roll to return, so it is
    // closed directly -- see domain/production/stockOnlyBatch.
    const closeStockOnlyBatch = async (batch) => {
        if (!canCloseStockOnlyBatch(batch)) return;
        setUpdatingBatchId(batch.id);
        const journal = newJournal();
        try {
            await journal.run(
                `Close batch ${batchLabel(batch)} (no roll to return)`,
                () => writeRecords(BATCHES_TABLE, 'PATCH', {
                    records: writableRecords(BATCHES_TABLE, [{ id: batch.id, fields: closeStockOnlyBatchFields() }])
                })
            );
            await fetchData(true);
        } catch (err) {
            setWriteFailure({
                title: 'Closing the batch was refused — only this batch type\'s operator or a doc owner can close it',
                error: err.message || String(err),
                steps: journal.steps
            });
            await fetchData(true);
        } finally {
            setUpdatingBatchId(null);
        }
    };

    const openReturn = (batch) => {
        // Only the jobs that cut a roll. A job answered from ready-made stock is
        // never started or completed, so waiting on it would hold the roll on the
        // floor for a run that was never going to happen.
        const { real } = splitJobs(batch.jobs);
        if (!real.every((j) => j.completed)) {
            setError('Every job that cuts a roll must be completed before returning the remaining inventory.');
            return;
        }
        setReturningBatch(batch);
    };

    // Undoing a batch creation. Creation only writes records -- a batch, a job per
    // group, and the two-way references those pull in -- so removing the jobs and
    // the batch is a complete reversal, provided nothing has been done against it
    // since. That is what the transaction count checks.
    const openDeleteBatch = async (batch) => {
        setDeleting({ batch, checking: true, txnCount: 0, busy: false, error: null });
        const jobIds = batch.jobs.map((j) => j.id).filter(Number.isInteger);
        if (jobIds.length === 0) {
            setDeleting((d) => (d ? { ...d, checking: false } : d));
            return;
        }
        try {
            const headers = await getHeaders();
            const resp = await fetch(getUrl(`/api/docs/${DOC_ID}/sql`), {
                method: 'POST',
                headers: { ...headers, 'Content-Type': 'application/json' },
                body: JSON.stringify({
                    sql: `SELECT COUNT(*) AS n FROM ${TXN_TABLE} WHERE Production_Job IN (${jobIds.map(() => '?').join(',')})`,
                    args: jobIds
                })
            });
            if (!resp.ok) throw new Error(resp.statusText);
            const data = await resp.json();
            setDeleting((d) => (d ? { ...d, checking: false, txnCount: num(data.records?.[0]?.fields?.n) } : d));
        } catch (err) {
            // A check that could not run must not read as "nothing has moved".
            setDeleting((d) => (d ? {
                ...d, checking: false, txnCount: 0,
                error: `Could not check for stock movements against this batch (${err.message || err}). Delete is blocked until that check succeeds.`,
                checkFailed: true
            } : d));
        }
    };

    const runDeleteBatch = async () => {
        const batch = deleting?.batch;
        if (!batch) return;
        setDeleting((d) => ({ ...d, busy: true, error: null }));
        const journal = newJournal();
        const jobIds = batch.jobs.map((j) => j.id).filter(Number.isInteger);
        try {
            // Jobs first: a batch whose jobs outlived it would be unreachable.
            if (jobIds.length > 0) {
                await journal.run(
                    `Delete ${jobIds.length} job(s) — ${batch.jobs.map(jobLabel).join('; ')}`,
                    () => deleteRecords(JOBS_TABLE, jobIds)
                );
            } else {
                journal.skip('Delete jobs', 'This batch had none');
            }
            await journal.run(`Delete batch ${batchLabel(batch)}`, () => deleteRecords(BATCHES_TABLE, [batch.id]));
            setDeleting(null);
            // Back to the list, replacing rather than pushing: an entry naming a
            // batch that has just been deleted is a Back button into nothing.
            go({ scope }, { replace: true });
            await refresh();
        } catch (err) {
            // Deleting the jobs but not the batch leaves an empty batch behind,
            // which somebody has to clear up -- so say so plainly.
            setDeleting(null);
            setWriteFailure({
                title: 'The batch was not fully deleted',
                error: err.message || String(err),
                steps: journal.steps
            });
            await fetchData(true);
        }
    };

    // --- Derived navigation state ---
    const types = [...new Set(batches.map((b) => b.type).filter(Boolean))].sort();
    const typeBatches = selectedType ? batches.filter((b) => b.type === selectedType) : batches;
    // The filter offers what this type's batches actually carry, and counts them, so
    // a tick never leads to an empty list.
    const pillOptions = pillFilterOptions(typeBatches);
    const filteredBatches = typeBatches.filter((b) => batchMatchesPills(b, pillFilter));
    const selectedBatch = batches.find((b) => b.id === selectedBatchId);
    const selectedJob = selectedBatch?.jobs.find((j) => j.id === selectedJobId);

    // Missing item codes across the open batch, found before anyone reaches a
    // completion form. Re-asked when the batch changes, or when a job in it is
    // completed or given different stock.
    const [batchBooking, setBatchBooking] = useState({ batchId: null, entries: null, error: '' });
    const batchBookingKey = selectedBatch
        ? selectedBatch.jobs.map((j) => `${j.id}:${j.completed ? 1 : 0}:${(j.invItems || []).join('.')}`).join('|')
        : '';
    const runBatchBookingCheck = async () => {
        if (!selectedBatch) return;
        const batchId = selectedBatch.id;
        setBatchBooking({ batchId, entries: null, error: '' });
        try {
            const entries = await checkBatchBooking(selectedBatch);
            setBatchBooking((s) => (s.batchId === batchId ? { batchId, entries, error: '' } : s));
        } catch (e) {
            setBatchBooking((s) => (s.batchId === batchId ? { batchId, entries: null, error: e.message || String(e) } : s));
        }
    };
    useEffect(() => {
        runBatchBookingCheck();
        // Re-ask only when the batch or its jobs' state changes, not on every render.
        // eslint-disable-next-line react-hooks/exhaustive-deps
    }, [selectedBatchId, batchBookingKey]);
    // Only one job in a batch can be on the machine at a time.
    const runningJob = selectedBatch?.jobs.find((j) => j.started && !j.completed) || null;
    // The work, and the paperwork. Only the first belongs in the operator's list.
    const { real: realJobs, latent: latentJobs } = splitJobs(selectedBatch?.jobs || []);
    const level = selectedJob ? 'job' : selectedBatch ? 'jobs' : 'batches';

    // One history stack. Going back in the page IS going back in the browser, so
    // the two can never disagree about where "back" is -- and an entry is spent
    // rather than a new one added, which is what stopped browser-forward from
    // walking deeper into a drill the operator had just climbed out of.
    //
    // Nothing of ours left on the stack means we were opened here: a link straight
    // to a job, or a reload. Then back is a step up the page, replacing rather
    // than pushing, and from the top it leaves for wherever onBack goes.
    const handleBack = () => {
        if (level !== 'batches' && depth.current > 0) {
            depth.current -= 1;
            navigate(-1);
        } else if (level === 'job') {
            go({ scope, batch: selectedBatchId }, { replace: true });
        } else if (level === 'jobs') {
            go({ scope }, { replace: true });
        } else {
            onBack();
        }
    };

    const headerTitle =
        level === 'job' ? jobLabel(selectedJob)
            : level === 'jobs' ? batchLabel(selectedBatch)
                : 'Production Jobs';

    const headerSubtitle =
        level === 'job' ? batchLabel(selectedBatch)
            : level === 'jobs' ? `${splitJobs(selectedBatch.jobs).real.length} job${splitJobs(selectedBatch.jobs).real.length !== 1 ? 's' : ''}`
                // The icon in the header carries the state, but only once you know
                // to look at it -- so the subtitle says it outright.
                : scope === 'closed' ? 'Closed batches' : 'Open batches';

    return (
        <div className="min-h-screen bg-slate-50 flex flex-col">
            <header className="bg-white border-b border-slate-200 sticky top-0 z-10 px-3 py-2.5">
                <div className="max-w-3xl mx-auto flex items-center gap-2">
                    <Button variant="ghost" onClick={handleBack} className="!px-2 shrink-0">
                        <ArrowLeft size={20} />
                    </Button>
                    <div className="w-8 h-8 bg-amber-600 rounded-lg flex items-center justify-center text-white shrink-0">
                        <Boxes size={18} />
                    </div>
                    <div className="min-w-0 flex-1">
                        <h1 className="font-bold text-slate-800 leading-tight truncate">{headerTitle}</h1>
                        {headerSubtitle && <p className="text-xs text-slate-500 truncate">{headerSubtitle}</p>}
                    </div>
                    {/* Work in hand, or what has been closed out. Two different
                        sets of batches, so this refetches rather than filtering
                        what is already on screen. Lit when history is showing, so
                        the state is readable without a label. */}
                    {level === 'batches' && (
                        <Button
                            variant="secondary"
                            onClick={() => switchScope(scope === 'closed' ? 'open' : 'closed')}
                            aria-pressed={scope === 'closed'}
                            title={scope === 'closed' ? 'Showing closed batches — back to work in progress' : 'Show closed batches'}
                            className={`!px-2.5 shrink-0 ${scope === 'closed'
                                ? '!bg-amber-100 !text-amber-800 ring-1 ring-inset ring-amber-300'
                                : ''}`}
                        >
                            <History size={18} />
                        </Button>
                    )}
                    {level === 'batches' && scope === 'open' && (
                        <Button variant="secondary" onClick={() => setShowStock(true)} className="!px-2.5 shrink-0" icon={Warehouse}
                            title="Make readymade handles for the bags godown, without orders">
                            <span className="hidden sm:inline">Make for stock</span>
                        </Button>
                    )}
                    {level === 'batches' && scope === 'open' && (
                        <Button variant="primary" onClick={() => setShowCreate(true)} className="!px-2.5 shrink-0 bg-amber-600 hover:bg-amber-700" icon={Plus}>
                            <span className="hidden sm:inline">Create Batch</span>
                        </Button>
                    )}
                    <Button variant="secondary" onClick={refresh} disabled={loading} className="!px-2.5 shrink-0">
                        <RefreshCw size={18} className={loading ? 'animate-spin' : ''} />
                    </Button>
                </div>
            </header>

            {showStock && (
                <MakeForStockModal
                    getHeaders={getHeaders}
                    getUrl={getUrl}
                    onClose={() => setShowStock(false)}
                    onCreated={() => { setShowStock(false); refresh(); }}
                />
            )}

            {showCreate && (
                <CreateBatchModal
                    getHeaders={getHeaders}
                    getUrl={getUrl}
                    onClose={() => setShowCreate(false)}
                    onCreated={() => { setShowCreate(false); refresh(); }}
                />
            )}

            {(loadingPreview || previewImage) && (
                <ImagePreviewModal src={previewImage} loading={loadingPreview && !previewImage} onClose={closePreview} />
            )}

            {writeFailure && (
                <WriteFailureModal
                    title={writeFailure.title}
                    error={writeFailure.error}
                    steps={writeFailure.steps}
                    onClose={() => setWriteFailure(null)}
                />
            )}

            {deleting && (
                <DeleteBatchModal
                    batch={deleting.batch}
                    checking={deleting.checking}
                    txnCount={deleting.txnCount}
                    checkFailed={deleting.checkFailed}
                    busy={deleting.busy}
                    error={deleting.error}
                    onClose={() => { if (!deleting.busy) setDeleting(null); }}
                    onDelete={runDeleteBatch}
                />
            )}

            {returningBatch && (
                <ReturnChecklistModal
                    batch={returningBatch}
                    updating={updatingBatchId === returningBatch.id}
                    onClose={() => setReturningBatch(null)}
                    onConfirm={async () => {
                        await markInventoryReturned(returningBatch);
                        setReturningBatch(null);
                    }}
                />
            )}

            {collectingFinished && (
                <CollectionChecklistModal
                    batch={collectingFinished}
                    lines={finishedCollectionPlan(collectingFinished)}
                    title="Collect the finished stock"
                    note="These go straight from the bags godown to the printing area — no roll is cut for them."
                    emptyText={finishedStockAlreadyMoved(collectingFinished)
                        ? 'Everything was already moved to the printing area. Mark Collected to close this batch\'s finished stock.'
                        : 'Nothing left to pull from the bags godown for this batch.'}
                    confirmEmpty={finishedStockAlreadyMoved(collectingFinished)}
                    updating={updatingBatchId === collectingFinished.id}
                    onClose={() => setCollectingFinished(null)}
                    onConfirm={async () => {
                        await collectFinishedStock(collectingFinished, finishedCollectionPlan(collectingFinished));
                        setCollectingFinished(null);
                    }}
                />
            )}

            {collectingBatch && (
                <CollectionChecklistModal
                    batch={collectingBatch}
                    updating={updatingBatchId === collectingBatch.id}
                    onClose={() => setCollectingBatch(null)}
                    onSwap={swapRoll}
                    onConfirm={async () => {
                        await collectRawStock(collectingBatch);
                        setCollectingBatch(null);
                    }}
                />
            )}

            {completingJob && (
                <OutputModal
                    job={completingJob}
                    updating={updatingJobId === completingJob.id}
                    onClose={() => setCompletingJob(null)}
                    onSubmit={(form) => submitJobOutput(completingJob, form)}
                    checkBooking={(outputs) => checkOutputBooking(completingJob, outputs)}
                />
            )}

            <main className="flex-1 p-3 overflow-auto">
                <div className="max-w-3xl mx-auto">
                    {error && (
                        <div className="mb-3 p-3 bg-red-50 text-red-700 rounded-lg border border-red-100 flex gap-2 items-start">
                            <AlertCircle size={18} className="mt-0.5 shrink-0" />
                            <div>
                                <p className="font-medium">Error</p>
                                <p className="text-sm break-words">{error}</p>
                            </div>
                        </div>
                    )}

                    {loading ? (
                        <Loading label="Loading production jobs..." />
                    ) : batches.length === 0 ? (
                        <Empty icon={Boxes} title="No Open Batches" subtitle="All production job batches are completed." />
                    ) : (
                        <>
                            {/* ---------- LEVEL 1: BATCHES ---------- */}
                            {level === 'batches' && (
                                <>
                                    {/* Orders left out of a batch for want of a roll, so
                                        the office sees what to bring in before the next one. */}
                                    {scope !== 'closed' && <WaitingForRollBox getHeaders={getHeaders} getUrl={getUrl} reloadKey={batches} />}
                                    {/* Job type filter, and beside it the filter on what
                                        each batch still owes -- the same pills the cards
                                        below show. */}
                                    <div className="flex items-start gap-2 mb-3">
                                        <div className="-ml-3 pl-3 flex-1 min-w-0 overflow-x-auto no-scrollbar">
                                            <div className="flex gap-2 w-max">
                                                <TypeChip label="All Types" active={selectedType === ''} onClick={() => setSelectedType('')} />
                                                {types.map((t) => (
                                                    <TypeChip key={t} label={t} active={selectedType === t} onClick={() => setSelectedType(t)} />
                                                ))}
                                            </div>
                                        </div>
                                        <BatchFilterMenu
                                            options={pillOptions}
                                            selected={pillFilter}
                                            onChange={setPillFilter}
                                        />
                                    </div>

                                    <p className="text-xs font-semibold text-slate-500 uppercase tracking-wider mb-2 px-1">
                                        {filteredBatches.length} {scope === 'closed' ? 'closed ' : ''}batch{filteredBatches.length !== 1 ? 'es' : ''}
                                        {scope === 'closed' && closedTotal !== null && !selectedType
                                            ? ` · ${closedTotal} in all` : ''}
                                    </p>

                                    {filteredBatches.length === 0 ? (
                                        <Empty
                                            icon={Boxes}
                                            // An emptied list should name the control that
                                            // emptied it: with a status ticked, the job type
                                            // is not what the reader has to change.
                                            title={pillFilter.length > 0
                                                ? 'No batches match that status'
                                                : scope === 'closed' ? 'No closed batches' : 'No batches of this type'}
                                            subtitle={pillFilter.length > 0
                                                ? 'Clear the status filter, or pick a different one.'
                                                : scope === 'closed'
                                                    ? 'A batch moves here once its jobs are done and the roll has been returned.'
                                                    : 'Try a different job type.'}
                                        />
                                    ) : (
                                        <div className="space-y-2.5">
                                            {filteredBatches.map((batch) => {
                                            // A batch is what its jobs add up to, worked
                                            // out the same way each job page works it out.
                                            // Only the jobs that cut a roll: the rest is
                                            // stock being moved, and adding it here would
                                            // promise the floor output it is not making.
                                            const { real: batchReal, latent: batchLatent } = splitJobs(batch.jobs);
                                            const batchTotals = batchReal.reduce((t, j) => {
                                                const { totals } = jobWorkPlan(j);
                                                return {
                                                    // What the batch has to CUT, as the job
                                                    // pages say -- the part already on the
                                                    // shelf is not output this batch owes.
                                                    count: t.count + totals.cutCount,
                                                    kg: t.kg + totals.cutKg,
                                                    // Read off the plan rather than off
                                                    // Finished_Taken_Kg, which sums a weight
                                                    // column that patty and sheets book
                                                    // nothing into -- so on exactly the
                                                    // batches that draw most stock it said
                                                    // none was drawn at all.
                                                    fromStock: t.fromStock + num(totals.readyKg),
                                                    fromStockCount: t.fromStockCount + num(totals.readyCount),
                                                    unit: totals.unit || t.unit
                                                };
                                            }, { count: 0, kg: 0, fromStock: 0, fromStockCount: 0, unit: '' });
                                            // Which days' orders the batch is answering.
                                            const orderSpan = orderSpanText(batchOrderSpan(batch.jobs));
                                            return (
                                                <button
                                                    key={batch.id}
                                                    onClick={() => setSelectedBatchId(batch.id)}
                                                    className="w-full text-left p-4 rounded-xl border bg-white border-slate-200 hover:border-amber-300 active:bg-amber-50 transition-all"
                                                >
                                                    <div className="mb-2.5 pb-2.5 border-b border-slate-100 flex items-start justify-between gap-2">
                                                        <BatchFlow batch={batch} size="sm" />
                                                        <AckDot count={unackedOf(batch)} className="mt-1" />
                                                    </div>
                                                    <div className="flex items-start justify-between gap-2">
                                                        <div className="min-w-0">
                                                            <div className="flex items-center gap-2 min-w-0">
                                                                <p className="font-semibold text-slate-800 break-words">{batch.type || 'Batch'}</p>
                                                                {/* The number the floor calls the batch by. The
                                                                    date and the type are shared by half the list;
                                                                    this is the part that picks one out. */}
                                                                {batchNumber(batch) && (
                                                                    <span
                                                                        className="shrink-0 inline-flex items-center px-2 py-0.5 rounded-md text-xs font-bold text-white bg-amber-600 tabular-nums"
                                                                        title={batchLabel(batch)}
                                                                    >
                                                                        #{batchNumber(batch)}
                                                                    </span>
                                                                )}
                                                            </div>
                                                            <div className="flex flex-wrap items-center gap-1.5 mt-1">
                                                                <span className="inline-flex items-center gap-1 px-2 py-0.5 rounded-md text-xs font-semibold text-amber-800 bg-amber-100 ring-1 ring-amber-200">
                                                                    <Clock size={12} /> {formatDate(batch.date)}
                                                                </span>
                                                                {/* The batch's own date says when it was drawn
                                                                    up; this says which days' orders went into
                                                                    it, which is the one the office asks for. */}
                                                                {orderSpan && (
                                                                    <span
                                                                        className="inline-flex items-center gap-1 px-2 py-0.5 rounded-md text-xs font-medium text-slate-600 bg-slate-100 ring-1 ring-slate-200"
                                                                        title="Orders updated to factory over this stretch"
                                                                    >
                                                                        <CalendarRange size={12} /> Orders {orderSpan}
                                                                    </span>
                                                                )}
                                                            </div>
                                                        </div>
                                                        <ChevronRight size={20} className="shrink-0 mt-0.5 text-slate-300" />
                                                    </div>
                                                    <div className="flex flex-wrap items-baseline gap-x-2 gap-y-1 mt-2">
                                                        {batchTotals.count > 0 ? (
                                                            <>
                                                                <span className="text-lg font-bold text-slate-800 tabular-nums">
                                                                    {batchTotals.count.toLocaleString('en-IN')}
                                                                </span>
                                                                <span className="text-xs font-medium text-slate-500">{batchTotals.unit}</span>
                                                                <span className="text-xs text-slate-400">≈ {fmtKg(batchTotals.kg)} kg</span>
                                                            </>
                                                        ) : (
                                                            <span className="text-lg font-bold text-slate-800 tabular-nums">{fmtKg(batchTotals.kg)} kg</span>
                                                        )}
                                                    </div>
                                                    <div className="flex flex-wrap items-center gap-x-4 gap-y-1 mt-1 text-xs text-slate-500">
                                                        <span className="flex items-center gap-1">
                                                            <Package size={13} /> {batchReal.length} job{batchReal.length !== 1 ? 's' : ''}
                                                        </span>
                                                        {batchLatent.length > 0 && (
                                                            <span className="flex items-center gap-1 text-slate-400">
                                                                <Boxes size={13} /> {batchLatent.length} from stock
                                                            </span>
                                                        )}
                                                        {batchTotals.fromStock > 0 && (
                                                            <StockPill
                                                                kg={batchTotals.fromStock}
                                                                count={batchTotals.fromStockCount}
                                                                unit={batchTotals.unit}
                                                            />
                                                        )}
                                                    </div>
                                                    {/* Where the batch is up to: the cutting, the
                                                        ready stock and the leftover roll, each
                                                        only where it applies. A batch nobody has
                                                        started yet says nothing. */}
                                                    {batchPills(batch).length > 0 && (
                                                        <div className="mt-2 flex flex-wrap gap-1.5">
                                                            {batchPills(batch).map((p) => {
                                                                const PillIcon = PILL_TONE[p.tone].icon;
                                                                return (
                                                                    <span
                                                                        key={p.key}
                                                                        className={`inline-flex items-center gap-1 px-2 py-0.5 rounded-full text-[10px] font-semibold uppercase tracking-wide ${PILL_TONE[p.tone].cls}`}
                                                                    >
                                                                        <PillIcon size={12} /> {p.label}
                                                                    </span>
                                                                );
                                                            })}
                                                        </div>
                                                    )}
                                                </button>
                                            );
                                            })}
                                        </div>
                                    )}

                                    {/* The history is read a page at a time, so
                                        the rest of it is a button away rather
                                        than silently missing. */}
                                    {scope === 'closed' && batches.length > 0
                                        && closedTotal !== null && batches.length < closedTotal && (
                                        <div className="mt-3 flex flex-col items-center gap-1.5">
                                            <Button
                                                variant="secondary"
                                                onClick={loadMoreHistory}
                                                disabled={loadingMore}
                                            >
                                                {loadingMore
                                                    ? <><Loader2 size={16} className="animate-spin" /> Loading…</>
                                                    : <><History size={16} /> Load older batches</>}
                                            </Button>
                                            <p className="text-xs text-slate-400">
                                                {closedTotal - batches.length} older batch
                                                {closedTotal - batches.length !== 1 ? 'es' : ''} not read yet
                                            </p>
                                        </div>
                                    )}
                                </>
                            )}

                            {/* ---------- LEVEL 2: JOBS ---------- */}
                            {level === 'jobs' && (
                                <>
                                    <BatchInventory
                                        batch={selectedBatch}
                                        updating={updatingBatchId === selectedBatch.id}
                                        onCollect={async () => setCollectingBatch(await loadSwaps(selectedBatch))}
                                        mayCollectFinished={mayCollectFinished}
                                        onCollectFinished={() => setCollectingFinished(selectedBatch)}
                                        onReturn={() => openReturn(selectedBatch)}
                                        onCloseStockOnly={() => closeStockOnlyBatch(selectedBatch)}
                                    />

                                    <BatchBookingBanner
                                        state={batchBooking.batchId === selectedBatch.id ? batchBooking : { entries: null, error: '' }}
                                        batchName={batchLabel(selectedBatch)}
                                        onRecheck={runBatchBookingCheck}
                                    />

                                    {/* The printing floor's own list: one row per
                                        sub-order, in bags rather than kilos. Only
                                        the batches that print get one -- sheets,
                                        and the d-cut runs whose blank is the bag. */}
                                    {isPrintingListType(selectedBatch.type) && (
                                        <Button
                                            variant="secondary"
                                            className="w-full mb-3"
                                            icon={Printer}
                                            onClick={() => downloadCsv(
                                                printingListName(selectedBatch),
                                                printingListHeaders(selectedBatch),
                                                printingListRows(selectedBatch)
                                            )}
                                        >
                                            Download printing list ({printingListRows(selectedBatch).length} sub-orders)
                                        </Button>
                                    )}

                                    <BatchProgress batch={selectedBatch} />

                                    {selectedBatch.jobs.length === 0 ? (
                                        <Empty icon={Package} title="No jobs in this batch" />
                                    ) : realJobs.length === 0 ? (
                                        <Empty
                                            icon={Boxes}
                                            title="Nothing to cut in this batch"
                                            subtitle="Every order here is answered from stock already on the shelf. Collect the finished stock above and the batch is done."
                                        />
                                    ) : (
                                        <div className="space-y-2.5">
                                            {[...realJobs].sort(byWorkOrder).map((job) => {
                                            const isUpdating = updatingJobId === job.id;
                                            const plan = jobWorkPlan(job);
                                            const isRunning = job.started && !job.completed;
                                            const block = job.started ? null : startBlocker({ batch: selectedBatch, job, runningJob });
                                            return (
                                                <Card key={job.id} className={`p-4 ${isRunning ? 'job-running ring-1 ring-blue-200' : ''}`}>
                                                    <button onClick={() => setSelectedJobId(job.id)} className="w-full text-left active:opacity-70 transition-opacity">
                                                        <div className="mb-2 pb-2 border-b border-slate-100">
                                                            <JobFlow job={job} size="sm" />
                                                        </div>
                                                        <div className="flex items-start justify-between gap-2">
                                                            <div className="min-w-0">
                                                                <div className="flex items-center gap-2 flex-wrap">
                                                                    <h3 className="font-bold text-slate-800 break-words min-w-0">{jobLabel(job)}</h3>
                                                                    <StatusBadge started={job.started} completed={job.completed} />
                                                                    <AckDot count={job.unackedTxns} />
                                                                </div>
                                                                {(job.material || job.colour || job.gsm || job.width) && (
                                                                    <div className="flex flex-wrap gap-1.5 mt-1.5">
                                                                        {job.material && <Chip>{job.material}</Chip>}
                                                                        {job.colour && <Chip>{job.colour}</Chip>}
                                                                        {job.gsm && <Chip>{job.gsm} GSM</Chip>}
                                                                        {job.width && <Chip>{job.width}{job.height ? ` × ${job.height}` : '"'}</Chip>}
                                                                    </div>
                                                                )}
                                                            </div>
                                                            <ChevronRight size={20} className="shrink-0 mt-0.5 text-slate-300" />
                                                        </div>
                                                        {/* The same figures the job page leads
                                                            with — one job cannot be quoted two
                                                            different outputs on two screens. */}
                                                        <div className="flex flex-wrap items-baseline gap-x-2 gap-y-1 mt-2">
                                                            {plan.totals.count > 0 ? (
                                                                <>
                                                                    <span className="text-lg font-bold text-slate-800 tabular-nums">
                                                                        {plan.totals.cutCount.toLocaleString('en-IN')}
                                                                    </span>
                                                                    <span className="text-xs font-medium text-slate-500">{plan.totals.unit}</span>
                                                                    <span className="text-xs text-slate-400">≈ {fmtKg(plan.totals.cutKg)} kg</span>
                                                                </>
                                                            ) : (
                                                                <span className="text-lg font-bold text-slate-800 tabular-nums">{fmtKg(plan.totals.cutKg)} kg</span>
                                                            )}
                                                        </div>

                                                        <div className="flex flex-wrap items-center gap-x-4 gap-y-1 mt-1 text-xs text-slate-500">
                                                            <span className="flex items-center gap-1"><Layers size={13} /> {plan.subOrderCount} sub-order{plan.subOrderCount !== 1 ? 's' : ''}</span>
                                                            {plan.orderCount > 0 && <span>{plan.orderCount} order{plan.orderCount !== 1 ? 's' : ''}</span>}
                                                            {plan.sizeDim !== 'suborder' && (
                                                                <span>{plan.sizeGroups.length} {plan.sizeGroups.length === 1 ? plan.sizeNoun : `${plan.sizeNoun}s`}</span>
                                                            )}
                                                            {collectedKgOf(job) != null && <span>{fmtKg(collectedKgOf(job))} kg collected</span>}
                                                            {num(plan.totals.readyKg) > 0 && (
                                                                <StockPill
                                                                    kg={plan.totals.readyKg}
                                                                    count={plan.totals.readyCount}
                                                                    unit={plan.totals.unit}
                                                                />
                                                            )}
                                                        </div>
                                                    </button>

                                                    <div className="flex gap-2 mt-3 pt-3 border-t border-slate-100">
                                                        {!job.started && (
                                                            <Button variant="primary" className="flex-1 text-sm bg-blue-600 hover:bg-blue-700"
                                                                onClick={() => markStarted(job, selectedBatch, { open: true })}
                                                                disabled={isUpdating || !!block}
                                                                icon={isUpdating ? Loader2 : block ? Lock : PlayCircle}>
                                                                {!block ? 'Start'
                                                                    : block.kind === 'collect' ? 'Not collected'
                                                                        : block.kind === 'ack' ? 'Not acknowledged' : 'Waiting'}
                                                            </Button>
                                                        )}
                                                        {job.started && !job.completed && (
                                                            <Button variant="secondary" className="flex-1 text-sm"
                                                                onClick={() => setSelectedJobId(job.id)} disabled={isUpdating} icon={ChevronRight}>
                                                                Review &amp; Complete
                                                            </Button>
                                                        )}
                                                        {job.completed && (
                                                            <div className="flex-1 flex items-center justify-center gap-2 text-sm font-medium text-green-700 py-1">
                                                                <CheckCircle2 size={18} /> Completed
                                                            </div>
                                                        )}
                                                    </div>
                                                    {!block && num(job.finishedUnacked) > 0 && !job.completed && (
                                                        <p className="text-[11px] text-sky-700 text-center mt-2 break-words">
                                                            {num(job.finishedUnacked)} ready-made item
                                                            {num(job.finishedUnacked) === 1 ? '' : 's'} still to fetch from the
                                                            godown — the machine need not wait.
                                                        </p>
                                                    )}
                                                    {block && (
                                                        <p className="text-[11px] text-slate-400 text-center mt-2 break-words">
                                                            {block.kind === 'collect'
                                                                ? 'Collect the batch inventory before starting.'
                                                                : block.kind === 'fetch'
                                                                    ? `${block.count} roll${block.count === 1 ? ' has' : 's have'} not been collected from the godown yet.`
                                                                    : block.kind === 'ack'
                                                                        ? `Waiting on the incharge to acknowledge ${block.count} collected roll${block.count === 1 ? '' : 's'}.`
                                                                        : `Finish ${jobLabel(block.job)} before starting this one.`}
                                                        </p>
                                                    )}
                                                </Card>
                                            );
                                        })}
                                        </div>
                                    )}

                                    {latentJobs.length > 0 && (
                                        <LatentJobs jobs={latentJobs} onOpen={(id) => setSelectedJobId(id)} />
                                    )}

                                    {/* Undoing a whole batch is a rare, destructive
                                        act, so it sits below the work rather than
                                        beside the buttons the floor presses daily. */}
                                    <div className="mt-6 pt-4 border-t border-slate-200 flex justify-center">
                                        <button
                                            onClick={() => openDeleteBatch(selectedBatch)}
                                            className="inline-flex items-center gap-1.5 text-xs font-medium text-slate-400 hover:text-rose-600 transition-colors"
                                        >
                                            <Trash2 size={14} /> Delete this batch
                                        </button>
                                    </div>
                                </>
                            )}

                            {/* ---------- LEVEL 3: JOB DETAIL + SUB-ORDERS ---------- */}
                            {level === 'job' && selectedJob && (
                                <JobDetail
                                    key={selectedJob.id}
                                    job={selectedJob}
                                    onViewForm={viewOrderForm}
                                    startBlock={startBlocker({ batch: selectedBatch, job: selectedJob, runningJob })}
                                    updating={updatingJobId === selectedJob.id}
                                    onStart={() => markStarted(selectedJob, selectedBatch)}
                                    onComplete={() => setCompletingJob(selectedJob)}
                                />
                            )}
                        </>
                    )}
                </div>
            </main>
        </div>
    );
};

// --- Small presentational helpers ---

const TypeChip = ({ label, active, onClick }) => (
    <button
        onClick={onClick}
        className={`px-3.5 py-1.5 rounded-full text-sm font-medium whitespace-nowrap border transition-colors ${active
            ? 'bg-amber-600 text-white border-amber-600'
            : 'bg-white text-slate-600 border-slate-200 hover:border-amber-300'
            }`}
    >
        {label}
    </button>
);

const Loading = ({ label }) => (
    <div className="flex flex-col items-center justify-center h-64 text-slate-400">
        <Loader2 size={36} className="animate-spin mb-3 text-amber-600" />
        <p>{label}</p>
    </div>
);

const Empty = ({ icon, title, subtitle }) => {
    const Icon = icon;
    return (
        <div className="text-center py-16 text-slate-500 bg-white rounded-xl border border-dashed border-slate-300">
            <Icon size={44} className="mx-auto mb-3 text-slate-300" />
            <p className="text-base font-medium mb-1">{title}</p>
            {subtitle && <p className="text-sm">{subtitle}</p>}
        </div>
    );
};

// Grist /sql can return non-scalar (marshalled) values as { type, data } objects,
// which React can't render. Coerce anything non-primitive to a dash.
const safeValue = (v) =>
    (v === null || v === undefined || v === '' || typeof v === 'object') ? '—' : v;

const DetailRow = ({ label, value }) => (
    <div className="flex justify-between gap-3 py-1.5 border-b border-slate-50 last:border-0">
        <span className="text-slate-500 text-sm">{label}</span>
        <span className="font-medium text-slate-800 text-sm text-right break-words">{safeValue(value)}</span>
    </div>
);

const Chip = ({ children }) => (
    <span className="inline-flex px-2 py-0.5 rounded text-[11px] font-medium bg-slate-100 text-slate-600">{children}</span>
);

const Field = ({ label, value }) => (
    <div className="min-w-0">
        <p className="text-[11px] text-slate-400 truncate">{label}</p>
        <p className="text-sm font-medium text-slate-700 break-words">{safeValue(value)}</p>
    </div>
);

// Batch-level inventory actions (marked by the production team).
// What the batch has taken out of the godown and is now sitting on the floor.
// Shown only once collection is marked: it is a custody list, so the crew can see
// at a glance what is in their hands and put every piece of it back.
const FLOOR_TILE_PX = 68;
const FLOOR_GAP_PX = 8;

const CollectedItems = ({ batch }) => {
    const [openKey, setOpenKey] = useState(null);
    // Only the raw stock. Ready-made items went bags-godown to printing area in
    // one move -- they were never on the production floor and never come back, so
    // listing them here would put the crew on the hook for stock they do not hold.
    const items = batch.jobs.flatMap((job) =>
        splitStock(job.invItemOptions).raw.map((item) => ({ key: `${job.id}:${item.id}`, job, item }))
    );
    // Rows are a ceiling, not a target: five on desktop and two on a phone at most,
    // but only as many as the width needs -- eleven rolls in a card with room for
    // ten sit in two rows, not a five-row block three wide.
    const { isDesktop } = useDeviceType();
    const scrollerRef = useRef(null);
    const [floorWidth, setFloorWidth] = useState(0);
    const shown = items.length > 0;
    useEffect(() => {
        const el = scrollerRef.current;
        if (!el || typeof ResizeObserver === 'undefined') return undefined;
        // The content box, inside the scroller's padding: exactly the room the
        // tiles have.
        const observer = new ResizeObserver(([entry]) => {
            setFloorWidth(Math.max(0, entry.contentRect.width));
        });
        observer.observe(el);
        return () => observer.disconnect();
    }, [shown]);
    const floorLayout = {
        count: items.length, width: floorWidth, itemWidth: FLOOR_TILE_PX, gap: FLOOR_GAP_PX,
        maxRows: isDesktop ? 5 : 2
    };
    const floorRows = wrapRows(floorLayout);
    const floorOverflows = wrapOverflows(floorLayout);
    if (items.length === 0) return null;

    // The whole story of one item, for the tooltip and the tapped-open caption.
    const metaFor = ({ job, item }) => [
        item.itemId,
        attrText({ mat: item.material, col: item.colour, gsm: item.gsm, w: item.w, h: item.h }),
        (item.collectedKg ?? item.kg) != null ? `${num(item.collectedKg ?? item.kg).toFixed(2)} kg` : null,
        `from ${godownOf(item)}`,
        jobLabel(job)
    ].filter(Boolean).join(' · ');

    const open = items.find((i) => i.key === openKey);

    return (
        <div className="mt-3 pt-3 border-t border-slate-100">
            <p className="text-[11px] font-semibold text-slate-500 uppercase tracking-wider mb-2">
                On the floor · {items.length} item{items.length === 1 ? '' : 's'}
                {floorOverflows && <span className="font-normal normal-case tracking-normal text-slate-400"> · swipe to see them all</span>}
            </p>
            {/* One row that scrolls, not a block that wraps. A batch can hold thirty
                rolls, and wrapped they pushed everything below them off the screen --
                the section is a reminder of what the crew is holding, not the main
                event. Bled to the card's edge so the last item is visibly cut off
                rather than looking like the end of the list. */}
            <div ref={scrollerRef} className="-mx-4 px-4 overflow-x-auto no-scrollbar">
            <div
                className="grid grid-flow-col gap-2 w-max pb-0.5"
                style={{ gridTemplateRows: `repeat(${floorRows}, auto)` }}
            >
                {items.map((entry) => {
                    const on = entry.key === openKey;
                    return (
                        <button
                            key={entry.key}
                            type="button"
                            title={metaFor(entry)}
                            onClick={() => setOpenKey(on ? null : entry.key)}
                            className={`shrink-0 w-[68px] flex flex-col items-center gap-0.5 p-1.5 rounded-lg border transition-colors ${on ? 'border-teal-300 bg-teal-50' : 'border-slate-200 bg-white hover:bg-slate-50'
                                }`}
                        >
                            <span style={{ width: 44 }}>
                                <ItemVisual colour={entry.item.colour} type={entry.item.type} name={entry.item.code} size="sm" />
                            </span>
                            <span className="w-full text-[9px] font-mono text-slate-400 truncate text-center">
                                {entry.item.itemId}
                            </span>
                        </button>
                    );
                })}
            </div>
            </div>
            {/* A title attribute is nothing on a touchscreen, so tapping says the
                same thing in place. */}
            {open && (
                <p className="mt-2 text-[11px] text-slate-600 bg-slate-50 border border-slate-200 rounded-lg px-2.5 py-1.5 break-words">
                    {metaFor(open)}
                </p>
            )}
        </div>
    );
};

const BatchInventory = ({ batch, updating, mayCollectFinished = true, onCollect, onCollectFinished, onReturn, onCloseStockOnly }) => {
    const stockOnly = isStockOnlyBatch(batch);
    const collectedAt = formatDateTime(batch.invCollectedAt);
    const returnedAt = formatDateTime(batch.invReturnedAt);
    // The roll goes back when the cutting is done. Jobs met from ready-made stock
    // have no roll and never complete, so they cannot be part of this test --
    // and collecting that stock is a separate step above, not a precondition here.
    const realJobs = splitJobs(batch.jobs).real;
    const allJobsCompleted = realJobs.every((job) => job.completed);
    const finishedItems = batch.jobs.flatMap((job) => splitStock(job.invItemOptions).finished);
    const finishedAt = formatDateTime(batch.finCollectedAt);
    // The two trips are to different godowns and are made by different people, in
    // whichever order the floor manages. Neither waits on the other.
    //
    // Only the roll trip is a precondition for running, though: startBlocker gates
    // a start on the roll being signed out and no longer on the ready stock, so
    // this trip can be missed outright and the batch will still run to completion.
    // 2026-09-04 - ROLLS TO SHEETS - 21 did exactly that -- the sheets it was
    // allocated had been collected by an earlier batch in the meantime, so there
    // was nothing left to pull and nobody was told. The job's own card still says
    // how many ready items are outstanding; nothing stops on it.

    return (
        <Card className="p-4 mb-3">
            <h2 className="text-xs font-semibold text-slate-500 uppercase tracking-wider mb-3 flex items-center gap-1.5">
                <Package size={14} /> Batch Inventory
            </h2>

            <div className="space-y-3">
                {finishedItems.length > 0 && (
                    <InventoryAction
                        label={`Finished stock collected (${finishedItems.length})`}
                        hint={mayCollectFinished
                            ? 'Straight from the bags godown to the printing area'
                            : 'Only a finished stock collector can mark this — ask the bags godown'}
                        done={batch.finCollected}
                        at={finishedAt}
                        actionLabel="Mark Collected"
                        doneLabel="Collected"
                        updating={updating}
                        disabled={!mayCollectFinished}
                        onClick={onCollectFinished}
                    />
                )}
                {stockOnly ? (
                    // No roll leaves the rolls godown, so there is none to collect
                    // or return -- one step closes the batch instead.
                    <InventoryAction
                        label="Close batch"
                        hint={batch.completedAt
                            ? 'No roll in this batch — nothing to return'
                            : 'No roll in this batch — collect the finished stock first'}
                        done={batch.invReturned}
                        at={returnedAt}
                        actionLabel="Close Batch"
                        doneLabel="Closed"
                        updating={updating}
                        disabled={!canCloseStockOnlyBatch(batch)}
                        onClick={onCloseStockOnly}
                    />
                ) : (
                    <>
                        <InventoryAction
                            label="Raw roll collected"
                            hint="From the rolls godown"
                            done={batch.invCollected}
                            at={collectedAt}
                            actionLabel="Mark Collected"
                            doneLabel="Collected"
                            updating={updating}
                            onClick={onCollect}
                        />
                        <InventoryAction
                            label="Remaining roll returned"
                            done={batch.invReturned}
                            at={returnedAt}
                            actionLabel="Mark Returned"
                            doneLabel="Returned"
                            updating={updating}
                            disabled={!allJobsCompleted}
                            onClick={onReturn}
                        />
                    </>
                )}
            </div>

            {batch.invCollected && !batch.invReturned && <CollectedItems batch={batch} />}
        </Card>
    );
};

const InventoryAction = ({ label, hint, done, at, actionLabel, doneLabel, updating, disabled = false, onClick }) => (
    <div className="flex items-center justify-between gap-3">
        <div className="min-w-0">
            <p className="text-sm font-medium text-slate-700">{label}</p>
            {hint && !done && <p className="text-[11px] text-slate-400">{hint}</p>}
            {done && at && (
                <p className="text-xs text-slate-400 flex items-center gap-1 mt-0.5"><Clock size={11} /> {at}</p>
            )}
        </div>
        {done ? (
            <span className="inline-flex items-center gap-1 text-sm font-medium text-green-700 shrink-0">
                <CheckCircle2 size={18} /> {doneLabel}
            </span>
        ) : (
            <Button variant="secondary" className="text-sm shrink-0" onClick={onClick} disabled={updating || disabled}
                icon={updating ? Loader2 : Circle}>
                {actionLabel}
            </Button>
        )}
    </div>
);

// Raw material -> output illustration derived from the job Type (e.g. "ROLLS TO
// SHEETS"). A ROLLS TO DCUT job can produce both DCUT and HANDLE bags, so it shows
// an output for each model present in the job's sub-orders.
const jobOutputs = (job) => {
    const { outRaw } = splitJobType(job.type);
    if ((job.type || '').trim().toUpperCase() === 'ROLLS TO DCUT' && job.subOrders?.length) {
        const models = new Set(job.subOrders.map((so) => String(so.model ?? '').trim().toUpperCase()));
        const outs = [];
        if (models.has('DCUT')) outs.push('DCUT BAG');
        if (models.has('HANDLE')) outs.push('HANDLE BAG');
        if (outs.length) return outs;
    }
    return outRaw ? [outRaw] : [];
};

// One side of a batch's flow. The items are stacked like a hand of cards rather
// than laid out side by side: five colours in a row wrapped onto a second line
// and pushed the numbers off the card, and the operator only needs to see at a
// glance which colours are in play, not study each one.
const STACK_MAX = 5;
const STACK_OVERLAP = 0.52;      // fraction of a cell hidden behind the next

const FlowRow = ({ items, label, cellW, size }) => {
    const shown = items.slice(0, STACK_MAX);
    return (
        <div className="flex flex-col items-center min-w-0">
            <div className="flex items-end">
                {shown.map((e, i) => (
                    <div
                        key={`${e.type}-${e.colour}-${i}`}
                        className="relative shrink-0"
                        style={{
                            width: cellW,
                            marginLeft: i === 0 ? 0 : -cellW * STACK_OVERLAP,
                            // Earlier items sit in front, so the stack reads
                            // left-to-right like a fanned deck.
                            zIndex: shown.length - i,
                            // A white halo keeps two adjacent shapes legible where
                            // they overlap, without drawing a border on the artwork.
                            filter: 'drop-shadow(0 0 1.5px white) drop-shadow(0 0 1.5px white)'
                        }}
                    >
                        <ItemVisual colour={e.colour} type={e.type} name={e.name} size={size} />
                    </div>
                ))}
                {items.length > STACK_MAX && (
                    <span className="relative z-0 ml-1 text-[11px] font-semibold text-slate-400 self-center">
                        +{items.length - STACK_MAX}
                    </span>
                )}
            </div>
            <span className="text-[11px] font-medium text-slate-500 mt-0.5 whitespace-nowrap">{label}</span>
        </div>
    );
};

// A batch runs several jobs, each on its own roll and often in its own colour.
// Showing only the first job's colour told the operator the batch was red when
// half of it is white — so every distinct raw and every distinct output appears,
// deduplicated on what actually differs: the item type and its colour.
const BatchFlow = ({ batch, size = 'sm' }) => {
    const { inRaw } = splitJobType(batch.type);
    const inForm = itemForm(inRaw);
    const cellW = size === 'sm' ? 56 : 80;

    const uniq = (entries) => {
        const map = new Map();
        for (const e of entries) {
            const key = `${e.type}|${String(e.colour || '').trim().toUpperCase()}`;
            if (!map.has(key)) map.set(key, e);
        }
        return [...map.values()];
    };

    // Ready-made stock is not raw material — it is the finished article, pulled
    // off a shelf. Drawing it here labelled "Raw" said the batch cuts something it
    // does not, so it gets its own group.
    const raws = uniq((batch.jobs || []).flatMap((job) => {
        const { raw } = splitStock(job.invItemOptions);
        return raw.length > 0
            ? raw.map((it) => ({ type: inRaw, colour: it.colour, name: it.code }))
            : (job.invItemOptions || []).length === 0 ? [{ type: inRaw, colour: job.colour, name: job.itemName }] : [];
    }));
    const ready = uniq((batch.jobs || []).flatMap((job) =>
        splitStock(job.invItemOptions).finished.map((it) => ({ type: it.type, colour: it.colour, name: it.code }))
    ));

    const outs = uniq((batch.jobs || []).flatMap((job) =>
        jobOutputs(job).flatMap((out) => {
            const subs = job.subOrders || [];
            return subs.length > 0
                ? subs.map((so) => ({ type: out, colour: outputColour((job.type || '').trim().toUpperCase(), planShape(so)) }))
                : [{ type: out, colour: job.colour }];
        })
    ));

    return (
        <div className="flex items-center justify-center gap-2 min-w-0 flex-wrap">
            {raws.length > 0 && (
                <FlowRow items={raws} label={`Raw · ${FORM_LABEL[inForm]}`} cellW={cellW} size={size} />
            )}
            {ready.length > 0 && (
                <FlowRow
                    items={ready}
                    label={`Ready · ${[...new Set(ready.map((r) => FORM_LABEL[itemForm(r.type)] || r.type))].join(' / ')}`}
                    cellW={cellW}
                    size={size}
                />
            )}
            {outs.length > 0 && (raws.length > 0 || ready.length > 0) && (
                <ArrowRight size={size === 'sm' ? 16 : 22} className="text-slate-300 shrink-0" />
            )}
            {outs.length > 0 && (
                <FlowRow
                    items={outs}
                    label={`Output · ${[...new Set(outs.map((o) => FORM_LABEL[itemForm(o.type)]))].join(' / ')}`}
                    cellW={cellW}
                    size={size}
                />
            )}
        </div>
    );
};

const JobFlow = ({ job, size = 'md' }) => {
    const { inRaw } = splitJobType(job.type);
    const inForm = itemForm(inRaw);
    const outputs = jobOutputs(job);
    const cellW = size === 'sm' ? 56 : 80;
    return (
        <div className="flex items-center justify-center gap-3">
            <div className="flex flex-col items-center">
                <div style={{ width: cellW }}>
                    <ItemVisual colour={job.colour} type={inRaw} size={size} />
                </div>
                <span className="text-[11px] font-medium text-slate-500 mt-0.5 whitespace-nowrap">Raw · {FORM_LABEL[inForm]}</span>
            </div>
            {outputs.length > 0 && (
                <>
                    <ArrowRight size={size === 'sm' ? 16 : 22} className="text-slate-300 shrink-0" />
                    <div className="flex items-center gap-2">
                        {outputs.map((out) => (
                            <div key={out} className="flex flex-col items-center">
                                <div style={{ width: cellW }}>
                                    <ItemVisual colour={job.colour} type={out} size={size} />
                                </div>
                                <span className="text-[11px] font-medium text-slate-500 mt-0.5 whitespace-nowrap">Output · {FORM_LABEL[itemForm(out)]}</span>
                            </div>
                        ))}
                    </div>
                </>
            )}
        </div>
    );
};

// How long a job has been running, in the units the floor thinks in.
const elapsedText = (fromEpoch, toEpoch) => {
    const start = num(fromEpoch);
    if (!start) return null;
    const mins = Math.max(0, Math.round((num(toEpoch) || Date.now() / 1000) - start) / 60);
    if (mins < 1) return 'just now';
    if (mins < 60) return `${Math.round(mins)}m`;
    const hrs = Math.floor(mins / 60);
    if (hrs < 24) return `${hrs}h ${Math.round(mins % 60)}m`;
    return `${Math.floor(hrs / 24)}d ${hrs % 24}h`;
};

// One headline figure per job, in the unit that job is counted in: pressing
// handles come off the roll as pieces, side patty is bundled, sheets are sheets.
// The kg is what leaves the godown, and stays alongside because the roll is
// issued by weight whatever the output is counted in.
//
// What is left to CUT, not what the orders came to. The figure sits directly above
// the tick list and is read as its total, so quoting the orders here while the
// lines quote the cutting makes one of the two look wrong -- and the one that
// would be believed is the big number at the top. What the shelf covers is said
// underneath in the same unit, so the order can still be seen whole.
const OutputHeadline = ({ totals }) => {
    const { cutCount: count, cutKg: kg, unit, readyCount, readyKg } = totals;
    return (
        <div className="rounded-xl bg-slate-900 text-white px-4 py-3">
            <p className="text-[10px] font-semibold uppercase tracking-wider text-slate-400">To produce</p>
            <div className="flex items-baseline gap-2 flex-wrap mt-0.5">
                {totals.count > 0 ? (
                    <>
                        <span className="text-2xl font-bold tabular-nums">{count.toLocaleString('en-IN')}</span>
                        <span className="text-sm font-medium text-slate-300">{unit}</span>
                    </>
                ) : (
                    <span className="text-2xl font-bold tabular-nums">{fmtKg(kg)} kg</span>
                )}
                {totals.count > 0 && kg > 0 && <span className="text-sm text-slate-400">≈ {fmtKg(kg)} kg</span>}
            </div>
            {num(readyKg) > 0 && (
                <p className="text-[11px] text-sky-300 mt-1">
                    + {readyCount > 0
                        ? `${readyCount.toLocaleString('en-IN')} ${unit}`
                        : `${fmtKg(readyKg)} kg`} of the order collected ready from the godown
                </p>
            )}
            {(!totals.exact || totals.unknown > 0) && (
                <p className="text-[10px] text-amber-300/90 mt-1">
                    {totals.unknown > 0
                        ? `${totals.unknown} sub-order(s) could not be counted`
                        : 'Approximate — backed out of weight-quoted orders'}
                </p>
            )}
        </div>
    );
};

// How much of an item the row is talking about, in the unit that item is actually
// handled in. A roll is weighed and a bundle of patty is counted, and the person
// reading this is about to carry one or the other: telling them 0.55 kg of side
// patty is no help when what they lift is 25 bundles. The weight still rides
// along underneath, because the plan behind the pick is reckoned in kg.
const stockQty = (item) => {
    const where = item.collectedKg != null ? 'collected' : 'on the shelf';
    const qty = item.collectedKg != null ? item.collectedCount : item.count;
    const kg = `${fmtKg(item.collectedKg ?? item.kg)} kg`;
    if (primaryUnitFor(item.type, item.code) === 'count' && num(qty) > 0) {
        return { main: `${num(qty).toLocaleString('en-IN')} ${countUnitFor(item.type, item.code)}`, sub: `${where} · ${kg}` };
    }
    return { main: kg, sub: where };
};

// What the job draws on, split by where it comes from. A job can be part raw
// roll and part ready-made stock off the shelf, and those are different errands:
// one gets cut, the other gets carried. The item's own code says which it is, so
// no extra column is needed to tell them apart.
const StockGroup = ({ title, meta, items, tone, foldable = false }) => {
    // Ready stock is not this operator's errand: it never reaches the machine, and
    // a long list of it pushes the rolls -- the thing they are about to cut -- off
    // the screen. Folded away, still one tap from anyone who wants it.
    const [open, setOpen] = useState(!foldable);
    if (items.length === 0) return null;
    return (
        <div>
            {foldable ? (
                <button
                    type="button"
                    onClick={() => setOpen(!open)}
                    aria-expanded={open}
                    className={`w-full flex items-center gap-1 text-[10px] font-semibold uppercase tracking-wider mb-1.5 ${tone}`}
                >
                    <ChevronDown size={12} className={'transition-transform ' + (open ? '' : '-rotate-90')} />
                    {title}
                    {meta && <span className="ml-auto tabular-nums">{meta}</span>}
                </button>
            ) : (
                <p className={`flex items-baseline gap-2 text-[10px] font-semibold uppercase tracking-wider mb-1.5 ${tone}`}>
                    <span>{title}</span>
                    {meta && <span className="ml-auto tabular-nums">{meta}</span>}
                </p>
            )}
            {open && <div className="space-y-1.5">
                {items.map((item) => (
                    <div key={item.id} className="flex items-center gap-2.5 rounded-lg border border-slate-200 px-2.5 py-1.5">
                        <span className="w-9 shrink-0">
                            <ItemVisual colour={item.colour} type={item.type} name={item.code} size="sm" />
                        </span>
                        <span className="min-w-0 flex-1">
                            <span className="block font-mono text-[11px] font-semibold text-slate-800 break-all">{item.itemId}</span>
                            <span className="block text-[10px] text-slate-500 break-words">
                                {attrText({ mat: item.material, col: item.colour, gsm: item.gsm, w: item.w, h: item.h })}
                            </span>
                        </span>
                        {(item.collectedKg != null || item.kg != null) && (
                            <span className="text-right shrink-0">
                                <span className="block text-[11px] font-semibold text-slate-700 tabular-nums">
                                    {stockQty(item).main}
                                </span>
                                <span className="block text-[9px] text-slate-400">
                                    {stockQty(item).sub}
                                </span>
                            </span>
                        )}
                    </div>
                ))}
            </div>}
        </div>
    );
};

const JobStock = ({ job }) => {
    const items = job.invItemOptions || [];
    if (items.length === 0) return null;
    const isRoll = (it) => String(it.type ?? '').trim().toUpperCase() === 'ROLL';
    const rolls = items.filter(isRoll);
    const finished = items.filter((it) => !isRoll(it));
    // What the whole errand weighs. The operator carries these rolls to the
    // machine one by one, and the sum is the figure they check the trolley
    // against -- it is not on the card anywhere else, only the per-roll weights.
    const rollsKg = rolls.reduce((t, it) => t + num(it.collectedKg ?? it.kg), 0);
    return (
        <div className="space-y-2.5">
            <StockGroup
                title={rolls.length === 1 ? 'Roll to cut' : `${rolls.length} rolls to cut`}
                meta={rollsKg > 0 ? `${fmtKg(rollsKg)} kg total` : null}
                items={rolls}
                tone="text-amber-600"
            />
            <StockGroup
                title={finished.length === 1 ? 'Ready stock to pull' : `${finished.length} ready items to pull`}
                items={finished}
                tone="text-sky-600"
                foldable
            />
        </div>
    );
};

// A labelled row of tags. Renders nothing at all when the group has no values,
// so a bag-only order does not show three empty headings.
const TagGroup = ({ label, tags }) => {
    const shown = tags.filter((t) => t && t.value !== null && t.value !== undefined && String(t.value).trim() !== '' && String(t.value) !== '—');
    if (shown.length === 0) return null;
    return (
        <div className="flex items-start gap-2 py-1.5">
            <span className="text-[10px] font-semibold uppercase tracking-wider text-slate-400 w-[68px] shrink-0 pt-1">{label}</span>
            <span className="flex flex-wrap gap-1 min-w-0">
                {shown.map((t) => (
                    <span
                        key={`${t.key}`}
                        className={`inline-flex items-center px-1.5 py-0.5 rounded text-[11px] font-medium ${t.tone === 'size' ? 'bg-teal-50 text-teal-700 ring-1 ring-teal-200' : 'bg-slate-100 text-slate-700'}`}
                    >
                        {t.value}
                    </span>
                ))}
            </span>
        </div>
    );
};

// The roll weight this job has taken off the shelf, or null before collection.
// Once collected the item's available weight is 0, so the shelf figure stops
// being the thing the operator is holding.
const collectedKgOf = (job) => {
    // Raw stock only, and already so: the query counts a LESS towards this figure
    // when the item is a roll, so ready-made stock pulled straight to the printing
    // area -- never cut from, and no part of what the run has to account for --
    // was never in it to be taken back out.
    if (num(job.collectedKg) > 0) return roundWeight(num(job.collectedKg));
    const items = splitStock(job.invItemOptions).raw.filter((it) => it.collectedKg != null);
    if (items.length === 0) return null;
    return items.reduce((t, it) => t + num(it.collectedKg), 0);
};

// Which of the candidate item codes an output belongs to: the one whose
// specification IS the article's, or none.
//
// This used to try a ladder of looser matches -- same GSM and roll width, then
// merely the same GSM, and failing everything, the first row it happened to have.
// The ladder came from a time when bags and patty had one code per specification
// with the size left blank, so matching on size would have found nothing. Once
// every code carried its own size those rungs stopped meaning "any size" and
// started meaning "some other size", and a lookup that cannot fail will always
// return something: 12x16 handle bags were filed as 12x18, a 4.5" bottom patty as
// a 6.5" one. Silently, because the caller only checks for null.
//
// There is no case where guessing beats refusing. A missing code is a five-second
// fix in the catalogue; a mis-filed transaction moves two stock balances the wrong
// way and hides the shortfall, because the plan and the output are joined by size.
//
// So: exact, or null. Null makes the caller raise the error it already has, which
// names the code to create.
// Why a job cannot be started yet, or null when it can. The stock has to be off
// the shelf before the machine runs, and the machine runs one job at a time.
const startBlocker = ({ batch, job, runningJob }) => {
    if (!batch?.invCollected) return { kind: 'collect' };
    // Collected is the floor's word for it; acknowledged is the godown's. Running
    // on stock the incharge has not signed out leaves the books showing it still
    // on the shelf while it is being cut.
    // Never booked out is the floor's problem; booked and unsigned is the
    // incharge's. Saying "waiting on the incharge" for roll nobody has fetched
    // sends the operator to someone who has already signed everything in front of
    // them, so the two are named separately.
    if (num(job?.rawUncollected) > 0) return { kind: 'fetch', count: num(job.rawUncollected) };
    if (num(job?.rawUnacked) > 0) return { kind: 'ack', count: num(job.rawUnacked) };

    if (runningJob && runningJob.id !== job.id) return { kind: 'running', job: runningJob };
    return null;
};

// Everything about a job that both the batch list and the job page have to agree
// on: how the work splits into lines, what each line produces, and the totals.
// Computed once, here, because the two screens showing different numbers for the
// same job is worse than either number being wrong.
const jobWorkPlan = (job) => {
    const jobType = (job.type || '').trim().toUpperCase();
    // ROLLS TO SHEETS groups by sheet size, side patty by the strip it cuts, DCUT
    // by MODEL + bag size (a DCUT job mixes DCUT and HANDLE bags), handles by
    // sub-order (the strip is identical whatever bag it goes on).
    const sizeDim = SIZE_DIM[jobType] || 'bag';
    const isDcut = jobType === 'ROLLS TO DCUT';
    const cell = (v) => (v === null || v === undefined || v === '' || typeof v === 'object') ? '—' : v;
    // The floor is ticking off what it has cut, so a patty line has to name the
    // strip it produces -- width by the length that wraps the bag -- not just the
    // width the order asked for. Same figure the batch review showed.
    const pattySize = (so) => outputSizeLabel(jobType, planShape(so)).value;
    // The dimensions of the thing this line turns out -- not of the roll it comes
    // from. Used to find the right item code (a 16x20 sheet and a 16x24 sheet are
    // different codes) and to name the stock item where one code covers every size.
    //
    // Shared with batch creation, which checks the same codes exist before the
    // jobs are made. A side patty used to report only its width here, on the
    // belief that the length "lives in the stock item's name" -- but the
    // catalogue keys patty codes on both (a 6x40 strip and a 6x54 are different
    // articles), so half a size was never enough to name one, and every patty
    // job fell through to whichever code happened to share its GSM. Likewise a
    // handle: its lines carry no size of their own, but the article is a fixed
    // 2x13 strip and its code says so.
    //
    // A side patty is named at the weight of the roll on the machine, not the one
    // the order asked for -- they differ when a roll was assigned by hand.
    const rollGsm = splitStock(job.invItemOptions || []).raw[0]?.gsm ?? null;
    const dimsFor = (so) => outputDims(jobType, planShape(so), rollGsm);
    // A token safe to put in an item id, from the label the operator sees.
    const tagFor = (so) => {
        const d = dimsFor(so);
        if (!d || !d.w) return '';
        return d.h ? `${d.w}X${d.h}` : `${d.w}`;
    };
    const sizeKeyFor = (so) => {
        if (sizeDim === 'suborder') return String(so.id);
        if (sizeDim === 'sheet') return String(cell(so.sheetSize));
        if (sizeDim === 'patty') return pattySize(so);
        const bag = `${cell(so.bagW)}×${cell(so.bagH)}`;
        return isDcut ? `${cell(so.model)} | ${bag}` : bag;
    };
    const sizeLabelFor = (so) => {
        if (sizeDim === 'suborder') return so.shop || `Sub-order #${so.id}`;
        if (sizeDim === 'sheet') return String(cell(so.sheetSize));
        if (sizeDim === 'patty') return pattySize(so);
        const bag = `${cell(so.bagW)}″ × ${cell(so.bagH)}″`;
        return isDcut ? `${cell(so.model)} · ${bag}` : bag;
    };

    // Quantity in the batch's unit: STITCHING piece counts are converted to kg via
    // sheet geometry (reusing the batch-creation rule); pieces/weight pass through.
    // A job is measured with the overage it was planned with, not whatever the
    // config says today. An empty Grist column reads as 0, and a job created
    // before the column existed has nothing in it — neither is a rate the job was
    // planned with, so those fall back to the config. A configured rate of 0
    // lands on the same answer either way.
    // A stock job makes exactly its target: there is no order to cover misprints for.
    const rate = isStockJob(job) ? 0 : (num(job.overage) > 0 ? num(job.overage) : null);
    const soQty = (so) => effectiveQty(jobType, planShape(so), rate);
    const countUnit = OUTPUT_COUNT_UNIT[jobType] || 'pieces';
    const soOutput = (so) => {
        const c = outputCount(jobType, planShape(so), rate);
        return c ? c.count : 0;
    };

    const subOrders = job.subOrders || [];
    // What the operator ticks off, with both figures a line needs: the items to
    // make and the roll weight they come out of. Biggest job first.
    const map = new Map();
    for (const so of subOrders) {
        const key = sizeKeyFor(so);
        if (!map.has(key)) {
            map.set(key, {
                key, label: sizeLabelFor(so), qty: 0, made: 0, count: 0, rows: [],
                // Constant within a line: DCUT splits DCUT BAG from HANDLE BAG on
                // model, and model is part of the key, so a line never mixes them.
                outputType: outputTypeFor(job.type, planShape(so)),
                dims: dimsFor(so),
                sizeTag: tagFor(so),
                // On a per-sub-order list the label is the shop, so the bag size
                // is what tells two lines apart on the machine.
                chip: sizeDim === 'suborder' && so.bagW && so.bagH ? `${so.bagW}″ × ${so.bagH}″` : null
            });
        }
        const g = map.get(key);
        g.qty += soQty(so);
        g.made += soOutput(so);
        g.count += 1;
        g.rows.push(so);
    }
    // A model number is printed onto plain white stock off a plate made for that
    // customer, and the plate is only worth setting up for a round run -- so the
    // job was given roll for the minimum, not for the orders. The line total is
    // what the machine cuts, floor included, because that is what the operator is
    // being asked for; a line reading 2,640 against a job carrying roll for 4,400
    // is read as the answer and the rest of the run never happens.
    //
    // The orders' own share is kept beside it. All of the run goes to the printing
    // area when the job is closed, because the model design is printed on every
    // sheet of it; the printing job then sends the orders' share on and the rest
    // back to the godown, printed (outputSplit.printingPlan, modelRuns).
    // Sheets on the job already printed with a model answer its orders without the
    // press, so that model has no plate run to cut (modelSheetRuns).
    const printedKgByModel = new Map();
    for (const it of splitStock(job.invItemOptions || []).finished) {
        if (String(it.type || '').trim().toUpperCase() !== 'MODEL NUMBER SHEET') continue;
        const model = String(it.colour || '').trim().toUpperCase();
        const kg = it.collectedKg != null ? num(it.collectedKg) : num(it.kg);
        printedKgByModel.set(model, (printedKgByModel.get(model) || 0) + kg);
    }
    for (const g of map.values()) {
        g.minRuns = modelSheetRuns(jobType, g.rows.map(planShape), rate, printedKgByModel);
        g.orderQty = g.qty;
        g.orderMade = g.made;
        for (const r of g.minRuns) {
            g.qty += r.extraKg;
            g.made += r.extraSheets;
        }
    }
    // A fast-moving size is one the floor runs often. Where the machine carries
    // several rolls at once, the job is also given extra roll on purpose so the
    // pass runs full -- and then the operator has to know which line that is, or
    // the surplus goes back to the shelf uncut and the pass was wasted. On a
    // machine that takes one roll at a time no extra is given, so the mark is
    // only a mark and the note below stays away.
    const fillsMachine = rollsPerRun(jobType, num(job.width)) > 1;
    // What the machine is actually being asked for, which is the orders less the
    // part of them already answered off the shelf. A line whose whole requirement
    // came ready is nothing to cut at all, and telling an operator to cut 25
    // bundles of a strip when 7 are arriving on a trolley -- from a roll that
    // holds 17 -- is how a job runs out of fabric half way down its own tick list.
    //
    // Taken a sub-order at a time, because one size line can hold more than one
    // article: a 16x19 sheet line carries plain orders and model-number ones, and
    // a printed M3 sheet answers only the second kind.
    //
    // The plate's own minimum is never answered from stock -- it is cut, by
    // definition -- so only the orders' share is reduced and the extra rides
    // through untouched.
    const drawn = readyDraw(job);
    const drawLeft = new Map(drawn ? drawn.byArticle : []);
    const cutOf = (g) => {
        let ready = 0;
        for (const so of g.rows) {
            const k = readyKeyForSubOrder(jobType, planShape(so));
            if (!k) continue;
            const take = Math.min(num(drawLeft.get(k)), num(soQty(so)) - 0);
            if (!(take > 0)) continue;
            drawLeft.set(k, num(drawLeft.get(k)) - take);
            ready += take;
        }
        const orderQty = num(g.orderQty);
        const cutOrderQty = Math.max(orderQty - ready, 0);
        const share = orderQty > 0 ? cutOrderQty / orderQty : 0;
        // Ready stock answered the orders at their own weight; what is left is cut
        // from the roll, and weighs what the roll weighs. Without this job 25-255's
        // 11 bundles read as 25.29 kg of an 80 GSM roll that yielded 18.7.
        const onRoll = g.rows.length ? rollWeightFactor(jobType, planShape(g.rows[0]), rollGsm) : 1;
        return {
            readyQty: roundWeight(ready),
            cutQty: roundWeight((cutOrderQty + (num(g.qty) - orderQty)) * onRoll),
            cutMade: num(g.orderMade) * share + (num(g.made) - num(g.orderMade)),
            // The orders' own share of the cutting, with no plate minimum in it --
            // what the completion form books against the orders.
            cutOrderQty: roundWeight(cutOrderQty * onRoll),
            cutOrderMade: num(g.orderMade) * share
        };
    };
    const sizeGroups = [...map.values()]
        .map((g) => ({ ...g, ...cutOf(g), fastMoving: isFastMovingArticle(job.material, g.outputType, g.dims) }))
        .sort((a, b) => b.made - a.made || b.qty - a.qty);

    // The line items follow the tick list exactly: an operator working down one
    // and looking things up in the other should not have to hunt.
    const groupRank = new Map(sizeGroups.map((g, i) => [g.key, i]));
    const orderedSubOrders = [...subOrders].sort((a, b) =>
        (groupRank.get(sizeKeyFor(a)) ?? 0) - (groupRank.get(sizeKeyFor(b)) ?? 0)
        || soOutput(b) - soOutput(a)
        || num(a.id) - num(b.id)
    );

    // The headline is the sum of the very lines beneath it. Counting it separately
    // and rounding once left the two disagreeing by a piece or two, which reads as
    // a bug to whoever is holding the tally sheet.
    const rollup = groupOutputCount(jobType, subOrders.map(planShape), rate);
    const totals = {
        count: sizeGroups.reduce((t, g) => t + (g.made > 0 ? Math.ceil(g.made - 1e-9) : 0), 0),
        kg: sizeGroups.reduce((t, g) => t + g.qty, 0),
        // The same sum over what is left to cut. The headline on the job card and
        // the lines beneath it are read together, and a card quoting the orders
        // over a list quoting the cutting reads as one of them being wrong.
        cutCount: sizeGroups.reduce((t, g) => t + (g.cutMade > 0 ? Math.ceil(g.cutMade - 1e-9) : 0), 0),
        cutKg: sizeGroups.reduce((t, g) => t + num(g.cutQty), 0),
        readyKg: sizeGroups.reduce((t, g) => t + num(g.readyQty), 0),
        // What the shelf covers is the difference between the two, never a third
        // figure rounded on its own: rounding each half up put 18 to cut beside 8
        // off the shelf against a line of 25, and an operator reading that has
        // found a bug whether or not there is one.
        readyCount: sizeGroups.reduce((t, g) =>
            t + (g.made > 0 ? Math.ceil(g.made - 1e-9) : 0)
              - (g.cutMade > 0 ? Math.ceil(g.cutMade - 1e-9) : 0), 0),
        // What the orders themselves came to, before any plate minimum. The two
        // differ only on a model-number sheet job, and where the question is what
        // the orders are owed -- how much ready stock may answer them -- it is this
        // figure and not the run that answers it.
        orderCount: sizeGroups.reduce((t, g) => t + (g.orderMade > 0 ? Math.ceil(g.orderMade - 1e-9) : 0), 0),
        orderKg: sizeGroups.reduce((t, g) => t + num(g.orderQty), 0),
        unit: countUnit,
        exact: rollup.exact,
        unknown: rollup.unknown
    };

    return {
        jobType, sizeDim, isDcut, sizeKeyFor, sizeLabelFor, soQty, countUnit, rate,
        sizeGroups, orderedSubOrders, totals, fillsMachine,
        // Several sub-orders can belong to one customer order — different bag
        // sizes on the same sheet of paper — so the two counts are not the same
        // thing and must not be labelled as though they were.
        subOrderCount: subOrders.length,
        orderCount: new Set(subOrders.map((so) => so.orderId).filter((v) => v != null)).size,
        sizeTitle: isDcut ? 'Output (model · size)' : SIZE_TITLE[sizeDim],
        // Singular, lower case, for prose: "3 bag sizes", "tick every sheet size".
        sizeNoun: isDcut ? 'variant' : (SIZE_TITLE[sizeDim] || 'Sizes').replace(/s$/, '').toLowerCase()
    };
};

const JobDetail = ({ job, updating, onStart, onComplete, onViewForm, startBlock }) => {
    // A job whose whole requirement was already on the shelf: a record of a trip
    // from the bags godown, not a run on a machine.
    const latent = isLatentJob(job);
    const startedAt = formatDateTime(job.startedAt);
    const completedAt = formatDateTime(job.completedAt);
    const {
        jobType, sizeDim, sizeKeyFor, soQty, countUnit,
        sizeGroups, orderedSubOrders, totals, sizeTitle, sizeNoun,
        subOrderCount, orderCount, fillsMachine
    } = jobWorkPlan(job);

    const [checked, setChecked] = useState({});
    const toggle = (key) => setChecked((prev) => ({ ...prev, [key]: !prev[key] }));
    // Only the lines with something to cut. A size answered entirely off the shelf
    // is not work, and a tick box against it is a question the operator cannot
    // answer: there is nothing to do and nothing to have done. Worse, it holds the
    // job open -- completion waits on every box being ticked, and a line that can
    // never honestly be ticked is a job that can never honestly be finished.
    const cutGroups = sizeGroups.filter((g) => num(g.cutQty) > 0 || num(g.cutMade) > 0);
    // Still shown, just not as work: the operator should be able to see that a
    // size was ordered and where it went, or a line vanishing reads as a mistake.
    const stockedGroups = sizeGroups.filter((g) => !cutGroups.includes(g));
    const total = cutGroups.length;
    const doneCount = cutGroups.filter((g) => checked[g.key]).length;
    const allChecked = total === 0 || doneCount === total;

    return (
        <div className="space-y-3">
            {/* Everything the operator needs before touching the machine, in one
                thumb-reachable card: what to make, from what, and where it is up to. */}
            <Card className={`p-3.5 ${job.started && !job.completed ? 'job-running ring-1 ring-blue-200' : ''}`}>
                <div className="flex items-start justify-between gap-2 mb-2">
                    <h3 className="font-bold text-slate-800 text-sm break-words min-w-0 leading-snug">{jobLabel(job)}</h3>
                    <StatusBadge started={job.started} completed={job.completed} />
                </div>

                <div className="flex flex-wrap items-center gap-x-3 gap-y-1 text-[11px] text-slate-500 mb-3">
                    {job.started ? (
                        <span className="inline-flex items-center gap-1">
                            <Clock size={12} className="shrink-0" />
                            {job.completed
                                ? `Ran ${elapsedText(job.startedAt, job.completedAt) || '—'}`
                                : `Running ${elapsedText(job.startedAt) || '—'}`}
                        </span>
                    ) : (
                        <span className="inline-flex items-center gap-1"><Clock size={12} /> Not started</span>
                    )}
                    {startedAt && <span>Started {startedAt}</span>}
                    {completedAt && <span>Done {completedAt}</span>}
                </div>

                <div className="mb-3">
                    <JobFlow job={job} size="sm" />
                </div>

                <OutputHeadline totals={totals} />

                <div className="flex flex-wrap gap-1.5 my-3">
                    <Chip>{subOrderCount} sub-order{subOrderCount === 1 ? '' : 's'}</Chip>
                    {orderCount > 0 && <Chip>{orderCount} order{orderCount === 1 ? '' : 's'}</Chip>}
                    {/* On a per-sub-order job the line count IS the sub-order count,
                        so repeating it just prints the same chip twice. */}
                    {sizeDim !== 'suborder' && (
                        <Chip>{sizeGroups.length} {sizeGroups.length === 1 ? sizeNoun : `${sizeNoun}s`}</Chip>
                    )}
                    {num(job.finishedTakenKg) > 0 && <Chip>{fmtKg(job.finishedTakenKg)} kg from stock</Chip>}
                    {job.material && <Chip>{job.material}</Chip>}
                    {job.colour && <Chip>{job.colour}</Chip>}
                    {job.gsm && <Chip>{job.gsm} GSM</Chip>}
                    {job.width && <Chip>{job.width}{job.height ? ` × ${job.height}` : '"'}</Chip>}
                </div>

                <JobStock job={job} />

                {/* Nothing here is cut, so there is nothing to start. Offering the
                    button anyway invites an operator to open a run on a machine
                    that will never be threaded, and a job started is a job the
                    batch then waits on. */}
                {latent && !job.started && (
                    <div className="mt-3 pt-3 border-t border-slate-100">
                        <p className="text-[11px] text-slate-500 bg-slate-50 border border-slate-200 rounded-lg px-2.5 py-2 break-words">
                            Answered from stock already on the shelf — there is no roll to cut and nothing
                            to start. Collecting the batch&apos;s finished stock is all this needs, and the
                            batch does not wait on it.
                        </p>
                    </div>
                )}
                {/* Starting is the only action here; finishing belongs with the
                    list the operator ticks off. */}
                {!latent && !job.started && (
                    <div className="mt-3 pt-3 border-t border-slate-100">
                        <Button variant="primary" className="w-full py-3 bg-blue-600 hover:bg-blue-700"
                            onClick={onStart} disabled={updating || !!startBlock}
                            icon={updating ? Loader2 : startBlock ? Lock : PlayCircle}>
                            {!startBlock ? 'Mark Started'
                                : startBlock.kind === 'collect' ? 'Inventory not collected'
                                    : startBlock.kind === 'ack' ? 'Awaiting incharge' : 'Another job is running'}
                        </Button>
                        {startBlock && (
                            <p className="text-[11px] text-slate-400 text-center mt-2 break-words">
                                {startBlock.kind === 'collect'
                                    ? 'The stock is still on the godown shelf — mark the batch inventory collected first.'
                                    : startBlock.kind === 'ack'
                                        ? `${startBlock.count} of this job's collected item${startBlock.count === 1 ? ' is' : 's are'} not acknowledged by the incharge yet. Until every one is, the books still show the stock in the godown.`
                                        : `Finish ${jobLabel(startBlock.job)} first — the machine is set up for it.`}
                            </p>
                        )}
                    </div>
                )}
                {job.completed && (
                    <div className="mt-3 pt-3 border-t border-slate-100 flex items-center justify-center gap-2 text-sm font-semibold text-green-700">
                        <CheckCircle2 size={18} /> Job completed
                    </div>
                )}
            </Card>

            {/* The work list: tick each line as it comes off the machine, then
                finish the job from the same card -- the operator should not have
                to scroll back up to a button. */}
            {sizeGroups.length > 0 && (
                <Card className="p-3.5">
                    <h2 className="text-[11px] font-semibold text-slate-500 uppercase tracking-wider mb-2 flex items-center gap-1.5">
                        <Layers size={14} /> {sizeTitle}
                        <span className="ml-auto font-normal text-slate-400 normal-case tracking-normal">{doneCount}/{total} done</span>
                    </h2>
                    <div className="divide-y divide-slate-100">
                        {cutGroups.map((g) => {
                            const on = !!checked[g.key];
                            // What is left to cut, not what the orders came to: the
                            // part already on a trolley is not this operator's work.
                            const made = g.cutMade > 0 ? Math.ceil(g.cutMade - 1e-9) : null;
                            const fromStock = num(g.readyQty) > 0;
                            // Both halves in the unit the line is worked in, so the
                            // part pulled and the part cut can be read against each
                            // other without converting anything in your head. The
                            // shelf's share is what the order has over the cutting,
                            // so the two always add up to the line above them.
                            const ordered = g.made > 0 ? Math.ceil(g.made - 1e-9) : null;
                            const ready = ordered != null ? ordered - (made ?? 0) : null;
                            return (
                                <label
                                    key={g.key}
                                    // The whole row is tinted, not just the tag: on a tally
                                    // sheet of eight sizes the operator is looking down the
                                    // left edge, and a chip on the right is easy to miss.
                                    className={`flex items-center gap-3 py-3 cursor-pointer select-none ${g.fastMoving
                                        ? 'bg-indigo-50 -mx-2 px-2 rounded-lg'
                                        : ''}`}
                                >
                                    <input
                                        type="checkbox"
                                        checked={on}
                                        onChange={() => toggle(g.key)}
                                        disabled={job.completed}
                                        className="w-6 h-6 rounded border-slate-300 text-green-600 focus:ring-green-500 shrink-0"
                                    />
                                    <span className="min-w-0 flex-1">
                                        <span className="flex items-start gap-2">
                                            <span className={`font-semibold text-sm break-words min-w-0 flex-1 ${on ? 'text-slate-400 line-through' : 'text-slate-800'}`}>
                                                {g.label}
                                            </span>
                                            {g.chip && (
                                                <span className="shrink-0 inline-flex items-center px-1.5 py-0.5 rounded text-[10px] font-semibold bg-slate-100 text-slate-600 whitespace-nowrap">
                                                    {g.chip}
                                                </span>
                                            )}
                                            {g.fastMoving && (
                                                <span
                                                    className="shrink-0 inline-flex items-center gap-0.5 px-1.5 py-0.5 rounded text-[10px] font-semibold bg-indigo-100 text-indigo-800 whitespace-nowrap"
                                                    title={fillsMachine
                                                        ? 'A size that sells: this job carries extra roll so the machine runs full. Cut all of it.'
                                                        : 'A size that sells — worth keeping the shelf stocked'}
                                                >
                                                    <Zap size={9} /> fast-moving
                                                </span>
                                            )}
                                        </span>
                                        <span className="block text-[11px] text-slate-500">
                                            {[
                                                made != null ? `${made.toLocaleString('en-IN')} ${countUnit} to cut` : 'nothing to cut',
                                                made != null ? `${fmtKg(g.cutQty)} kg` : null,
                                                sizeDim === 'suborder' ? null : `${g.count} sub-order${g.count !== 1 ? 's' : ''}`
                                            ].filter(Boolean).join(' · ')}
                                        </span>
                                        {/* Where the rest of the line went. Without
                                            this the figure above looks short against
                                            the orders the job was made for. */}
                                        {fromStock && (
                                            <span className="block text-[11px] font-medium text-sky-700">
                                                {made != null ? '' : 'the whole line — '}
                                                {ready != null
                                                    ? `${ready.toLocaleString('en-IN')} of the ${ordered.toLocaleString('en-IN')} ${countUnit} ordered`
                                                    : `${fmtKg(g.readyQty)} kg of the ${fmtKg(g.qty)} kg ordered`}
                                                {' '}comes ready off the shelf
                                            </span>
                                        )}
                                        {/* Why the line asks for more than the orders
                                            do, model by model: the plate's own run,
                                            and how it divides. Without this the total
                                            above reads as a mistake. */}
                                        {(g.minRuns || []).map((r) => (
                                            <span key={r.model} className="block text-[11px] font-medium text-violet-700">
                                                includes {r.runSheets.toLocaleString('en-IN')} for the {r.model} plate
                                                {r.orderSheets > 0
                                                    ? ` — ${r.orderSheets.toLocaleString('en-IN')} for the orders,`
                                                    : ' —'}
                                                {' '}{r.extraSheets.toLocaleString('en-IN')} back to stock after printing
                                            </span>
                                        ))}
                                    </span>
                                </label>
                            );
                        })}
                    </div>

                    {/* Ordered, but nothing to cut for: named so the operator can
                        see the whole order and where each part of it comes from,
                        and deliberately not a tick box -- see cutGroups above. */}
                    {stockedGroups.length > 0 && (
                        <p className="mt-3 text-[11px] text-sky-900 bg-sky-50 border border-sky-200 rounded-lg px-2.5 py-2">
                            <span className="font-semibold">
                                {stockedGroups.map((g) => g.label).join(', ')}
                            </span>
                            {stockedGroups.length === 1 ? ' is' : ' are'} answered in full from stock already on
                            the shelf — collected with the batch, nothing to cut.
                        </p>
                    )}

                    {sizeGroups.some((g) => (g.minRuns || []).length > 0) && (
                        <p className="mt-3 text-[11px] text-violet-900 bg-violet-50 border border-violet-200 rounded-lg px-2.5 py-2">
                            A model design is printed from the company&apos;s model plate, and the plate is only
                            worth setting up for a full run — which is why the line above asks for more than
                            the orders do. <span className="font-semibold">Cut the whole line total.</span> All
                            of the run goes to the printing area for the model design on the multi-colour
                            machine. After that the orders&apos; sheets go on to the customer&apos;s print and the
                            rest come back to the bags godown, already printed, for the next order.
                        </p>
                    )}

                    {fillsMachine && sizeGroups.some((g) => g.fastMoving) && (
                        <p className="mt-3 text-[11px] text-indigo-900 bg-indigo-50 border border-indigo-200 rounded-lg px-2.5 py-2">
                            This job was given more roll than the orders need, so the machine runs at full
                            width. <span className="font-semibold">Cut the whole allocation</span> — the
                            fast-moving sizes above sell, and whatever the orders do not take becomes stock.
                            Leaving roll uncut wastes the pass.
                        </p>
                    )}

                    {job.started && !job.completed && (
                        <div className="mt-3 pt-3 border-t border-slate-100">
                            <Button variant="primary" className="w-full py-3"
                                onClick={onComplete} disabled={updating || !allChecked} icon={updating ? Loader2 : CheckCircle2}>
                                Mark Completed
                            </Button>
                            {!allChecked && (
                                <p className="text-[11px] text-amber-600 text-center mt-2">
                                    Tick every {sizeNoun} to finish ({doneCount}/{total} done)
                                </p>
                            )}
                        </div>
                    )}
                    {!job.started && (
                        <p className="text-[11px] text-slate-400 text-center mt-3 pt-3 border-t border-slate-100">
                            Start the job to tick these off.
                        </p>
                    )}
                </Card>
            )}

            {/* Sub-order line items */}
            <div>
                <h2 className="text-xs font-semibold text-slate-500 uppercase tracking-wider mb-2 px-1 flex items-center gap-1.5">
                    <FileText size={14} /> Sub-Order Line Items
                </h2>

                {job.subOrders.length === 0 ? (
                    <Empty icon={FileText} title="No sub-orders linked to this job" />
                ) : (
                    <div className="space-y-2.5">
                        {orderedSubOrders.map((so) => {
                            const shaped = planShape(so);
                            const outputType = outputTypeFor(job.type, shaped);
                            const outForm = itemForm(outputType);
                            const counted = outputCount(jobType, shaped);
                            const madeCount = counted ? Math.ceil(counted.count - 1e-9) : null;
                            const convKg = soQty(so);
                            const ordered = orderedText(so);
                            // The gusset this bag needs, sized the way the floor cuts
                            // it — the order only carries the strip width.
                            const patty = pattyDims(shaped);
                            const bottom = bottomSheetDims(shaped);
                            // "2″ × 14.5″" -> two pills; anything else stays whole.
                            const outSize = outputSizeLabel(jobType, shaped);
                            const outDims = /^\s*[\d.]+″\s*×\s*[\d.]+″\s*$/.test(outSize.value)
                                ? outSize.value.split('×').map((v) => v.trim())
                                : [];
                            return (
                            <Card key={so.id} className={`p-3.5 ${checked[sizeKeyFor(so)] ? 'ring-1 ring-green-300 bg-green-50/40' : ''}`}>
                                <div className="flex items-start justify-between gap-2 mb-2.5">
                                    <h4 className="font-semibold text-slate-800 text-sm break-words min-w-0 flex-1 leading-snug">
                                        {so.shop || `Sub-order #${so.id}`}
                                    </h4>
                                    {/* The bag this line is for. Never the tick-list
                                        label — on a handle job that is the shop name,
                                        and printing it twice wrecked the layout. */}
                                    {so.bagW && so.bagH && (
                                        <span className="shrink-0 inline-flex items-center px-2 py-0.5 rounded text-[11px] font-semibold bg-slate-100 text-slate-600 whitespace-nowrap">
                                            {so.bagW}″ × {so.bagH}″
                                        </span>
                                    )}
                                </div>

                                {/* What this line turns into, at the size it is made */}
                                <div className="flex items-center gap-3 mb-2.5 pb-2.5 border-b border-slate-100">
                                    <div className="w-14 shrink-0">
                                        {/* A handle is the handle's colour, not the
                                            bag's -- a RED handle on a WHITE bag was
                                            being drawn white. */}
                                        <ItemVisual colour={outputColour(jobType, shaped) || job.colour} type={outputType} size="md" />
                                    </div>
                                    <div className="min-w-0">
                                        <p className="text-[11px] font-semibold text-slate-600">Output: {FORM_LABEL[outForm]}</p>
                                        <div className="flex flex-wrap gap-1.5 mt-1">
                                            {/* The size of the thing being made. For a
                                                handle that is the strip, not the bag it
                                                will be sewn onto. */}
                                            {outDims.length > 0
                                                ? outDims.map((d) => <Dim key={d}>{d}</Dim>)
                                                : <Dim>{outSize.value}</Dim>}
                                        </div>
                                        <p className="text-[11px] text-slate-500 mt-1.5">
                                            {[
                                                ordered,
                                                madeCount != null ? `${madeCount.toLocaleString('en-IN')} ${countUnit}` : null,
                                                `${fmtKg(convKg)} kg`
                                            ].filter(Boolean).join(' · ')}
                                        </p>
                                    </div>
                                </div>

                                {/* Specification, grouped the way the floor reads it */}
                                <div className="divide-y divide-slate-50">
                                    <TagGroup label="Bag" tags={[
                                        { key: 'size', value: so.bagW && so.bagH ? `${so.bagW}″ × ${so.bagH}″` : null },
                                        { key: 'gsm', value: so.bagGsm && `${so.bagGsm} GSM` },
                                        { key: 'col', value: choiceText(so.bagColour) },
                                        { key: 'mat', value: so.rollMaterial },
                                        { key: 'print', value: so.print },
                                        { key: 'sheet', value: so.sheetSize && `sheet ${so.sheetSize}` }
                                    ]} />
                                    <TagGroup label="Side patty" tags={patty?.kind === 'SIDEPATTY' ? [
                                        { key: 'size', value: `${patty.width}″ × ${patty.length}″` },
                                        { key: 'gsm', value: patty.gsm && `${patty.gsm} GSM` },
                                        { key: 'col', value: so.sidepattyColour }
                                    ] : [
                                        { key: 'w', value: so.sidepattyWidth && `${so.sidepattyWidth}″ wide` },
                                        { key: 'gsm', value: so.sidepattyGsm && `${so.sidepattyGsm} GSM` },
                                        { key: 'col', value: so.sidepattyColour }
                                    ]} />
                                    <TagGroup label="Bottom patty" tags={patty?.kind === 'BOTTOMPATTY' ? [
                                        { key: 'size', value: `${patty.width}″ × ${patty.length}″` },
                                        { key: 'gsm', value: patty.gsm && `${patty.gsm} GSM` },
                                        { key: 'col', value: so.handleColour },
                                        { key: 'sheet', value: bottom && `from ${bottom.sheetW}″ × ${bottom.sheetH}″ · ${bottom.piecesPerSheet}/sheet` }
                                    ] : []} />
                                    <TagGroup label="Handle" tags={[
                                        { key: 'col', value: so.handleColour }
                                    ]} />
                                </div>

                                <div className="flex items-center justify-between gap-2 mt-2.5 pt-2.5 border-t border-slate-100">
                                    <span className="text-[10px] text-slate-400 min-w-0 break-words">
                                        {so.orderId != null ? `Order #${so.orderId} · ` : ''}
                                        Ordered {formatDate(so.orderFormDate)} · Factory {formatDate(so.factoryUpdatedDate)}
                                        {so.areaGroup ? ` · ${so.areaGroup}` : ''}
                                    </span>
                                    {parseAttachmentId(so.orderForm) != null && onViewForm && (
                                        <button
                                            onClick={() => onViewForm(so.orderForm)}
                                            className="shrink-0 inline-flex items-center gap-1 px-2 py-1.5 rounded-lg text-[11px] font-semibold text-indigo-700 bg-indigo-50 hover:bg-indigo-100"
                                        >
                                            <FileText size={13} /> Order Form
                                        </button>
                                    )}
                                </div>
                            </Card>
                            );
                        })}
                    </div>
                )}
            </div>
        </div>
    );
};

// Output form shown when completing a job. Captures produced weight per output
// product (per model for DCUT) and, optionally, leftover roll to return. Each
// product's planned portion goes to PRINTING AREA, surplus to BAGS GODOWN; the
// leftover roll goes to ROLLS GODOWN. Output codes are resolved on submit, so a
// missing code surfaces here as an error rather than silently failing.
// A roll the job drew on, with enough of it drawn and spelled out that the
// operator can check the roll in their hands is the one on the screen before
// booking weight against it.
const RollRow = ({ item, value, onChange, children }) => (
    <div className="rounded-lg border border-slate-200 p-2.5">
        <div className="flex items-center gap-2.5">
            <span className="w-10 shrink-0">
                <ItemVisual colour={item.colour} type={item.type} name={item.code} size="sm" />
            </span>
            <span className="min-w-0 flex-1">
                <span className="block font-mono text-[11px] font-semibold text-slate-800 break-all">{item.itemId}</span>
                <span className="block text-[10px] text-slate-500 break-words">
                    {attrText({ mat: item.material, col: item.colour, gsm: item.gsm, w: item.w, h: item.h })}
                </span>
            </span>
            {onChange && (
                <input
                    type="number" inputMode="decimal" min="0" step="any" value={value}
                    onChange={(e) => onChange(e.target.value)}
                    placeholder="Kg"
                    className="w-24 shrink-0 px-2.5 py-2 border border-slate-300 rounded-lg focus:ring-2 focus:ring-teal-500 focus:border-teal-500 outline-none text-sm text-right"
                />
            )}
        </div>
        {children}
    </div>
);

// The lines a job's completion form will ask to book: the same filter the form
// uses, and none at all for a job with no roll to cut. Shared with the batch page,
// which checks them ahead of the form.
const bookableLines = (job) => {
    const hasRoll = job.invItemOptions?.length
        ? splitStock(job.invItemOptions).raw.length > 0
        : (job.invItems || []).length > 0;
    if (!hasRoll) return [];
    return jobWorkPlan(job).sizeGroups
        .filter((g) => num(g.cutQty) > 0 || num(g.cutMade) > 0)
        .map((g) => ({ key: g.key, label: g.label, outputType: g.outputType, dims: g.dims }));
};

// What the batch still needs from the office before its jobs can be completed,
// shown on the batch page so it is asked for while the jobs are being cut. Silent
// when nothing is missing.
const BatchBookingBanner = ({ state, batchName, onRecheck }) => {
    // Remembers what was copied, so "Copied" lapses by itself once the message changes.
    const [copiedText, setCopiedText] = useState('');
    const entries = state?.entries;
    const message = entries && entries.length > 0 ? batchGapMessage(batchName, entries) : '';
    const copied = copiedText !== '' && copiedText === message;
    const files = bookingImportFiles(entries || []);
    const fileStem = String(batchName || 'batch').replace(/[^A-Za-z0-9-]+/g, '-').replace(/-+/g, '-').replace(/^-|-$/g, '');

    if (state?.error) {
        return (
            <div className="mb-3 p-3 bg-red-50 text-red-700 rounded-lg border border-red-100 text-sm space-y-2">
                <p className="flex gap-2 items-start break-words"><AlertCircle size={18} className="mt-0.5 shrink-0" />{state.error}</p>
                <Button variant="ghost" icon={RefreshCw} onClick={onRecheck}>Check again</Button>
            </div>
        );
    }
    if (!message) return null;
    const copy = async () => {
        try {
            await navigator.clipboard.writeText(message);
            setCopiedText(message);
        } catch {
            setCopiedText('');
        }
    };
    return (
        <div className="mb-3 p-3 bg-red-50 text-red-800 rounded-lg border border-red-200 text-sm space-y-2">
            <p className="flex gap-2 items-start font-semibold">
                <AlertTriangle size={18} className="mt-0.5 shrink-0" />
                {entries.length} job{entries.length === 1 ? '' : 's'} in this batch cannot be completed — item code missing
            </p>
            <p className="text-xs text-red-700">
                Send this to the office now, so the codes are in place before the jobs are finished. Tap Check again once they are added.
            </p>
            <pre className="whitespace-pre-wrap break-words rounded bg-white/70 border border-red-100 p-2 text-xs text-slate-800 font-sans select-all">{message}</pre>
            <div className="flex flex-wrap gap-2">
                <Button variant="ghost" icon={Copy} onClick={copy}>{copied ? 'Copied' : 'Copy message'}</Button>
                {files.codes.rows.length > 0 && (
                    <Button variant="ghost" icon={Download} onClick={() => downloadCsv(`${fileStem}-item-codes.csv`, files.codes.headers, files.codes.rows)}>
                        Item codes CSV ({files.codes.rows.length})
                    </Button>
                )}
                {files.items.rows.length > 0 && (
                    <Button variant="ghost" icon={Download} onClick={() => downloadCsv(`${fileStem}-items.csv`, files.items.headers, files.items.rows)}>
                        Items CSV ({files.items.rows.length})
                    </Button>
                )}
                <Button variant="ghost" icon={RefreshCw} onClick={onRecheck}>Check again</Button>
            </div>
            {(files.codes.rows.length > 0 || files.items.rows.length > 0) && (
                <p className="text-xs text-red-700">
                    Import into Grist in this order: the item codes file into Inventory_Item_Codes first, then the items file into Inventory_Items.
                </p>
            )}
        </div>
    );
};

const OutputModal = ({ job, updating, onClose, onSubmit, checkBooking }) => {
    const { jobType, countUnit, sizeGroups, sizeTitle, sizeNoun } = jobWorkPlan(job);
    // A pressing handle is pressed straight onto the bag, so it is never shelved:
    // everything produced belongs to the run, with no surplus to the bags godown.
    // It is counted and entered like any other output.
    const neverStocked = jobType === 'ROLLS TO PRESSING HANDLES';

    // One line per size, exactly the lines the job page ticks off -- the same
    // filter, so a size the operator was never asked to cut is not then asked
    // about. A job that cuts three sheet sizes made three different articles, and
    // a single total for all of them cannot say how many of each, so each size is
    // entered on its own and is booked on its own.
    //
    // How much still has to be PRODUCED rather than pulled ready-made off the
    // shelf is worked out per size, by the same function the tick list and the
    // collection sheet use. It used to be one ratio for the whole job, scaled off
    // the weight of ready stock drawn -- which shrank every size by the same
    // proportion whatever the shelf actually covered, and did nothing at all for
    // patty and sheets, whose movements book a count and carry no weight to scale
    // by.
    const outputs = sizeGroups.filter((g) => num(g.cutQty) > 0 || num(g.cutMade) > 0).map((g) => {
        // The orders' share and the whole of a model-number plate run: the run
        // goes through the multi-colour machine before any of it is stock
        // (printingPlan). Only over-cutting beyond that goes to the bags godown.
        const { planned, plannedCount } = printingPlan(g);
        // A stock job's output is all for the shelf: none of it is owed to an
        // order in the printing area, so every handle goes to the bags godown.
        const toGodown = isStockJob(job);
        return {
            key: g.key,
            label: g.label,
            chip: g.chip,
            outputType: g.outputType,
            dims: g.dims,
            sizeTag: g.sizeTag,
            colour: g.colour,
            // The orders' figure too: the gap between this and `planned` is named
            // "from stock" in the form, and a floor run is not stock pulled.
            required: roundWeight(num(g.orderQty ?? g.qty)),
            planned,
            plannedCount,
            // The operator counts items; the godown books kg. One item's share of
            // the planned weight converts between the two.
            kgPerItem: plannedCount > 0 ? planned / plannedCount : 0,
            // What the printing area is owed; the rest is booked to the bags godown.
            owed: toGodown ? 0 : planned,
            // A stock job holds every colour at once, so each line names its own
            // handle item; an order's job books under the roll it was cut from.
            ...(g.rows?.[0]?.forStock ? { stockColour: g.rows[0].stockColour, stockGsm: g.rows[0].stockGsm } : {})
        };
    });

    // Only raw stock can be left over. Ready-made items were pulled to the
    // printing area to be used, not cut from -- offering them here invited the
    // operator to hand back side patty that never was a roll.
    const rollOptions = job.invItemOptions?.length
        ? splitStock(job.invItemOptions).raw
        : (job.invItems || []).map((id) => ({ id, itemId: `Item #${id}` }));
    const hasRoll = rollOptions.length > 0;
    // A job whose whole requirement was met from ready stock has no roll to cut
    // and nothing to make: the finished-stock collection already moved the goods
    // to the printing area, so completing it is just recording that it is done.
    const nothingToProduce = !hasRoll;
    // Once collection is booked the shelf figure is 0; what the job actually holds
    // is what it took out.
    const heldKg = collectedKgOf(job) ?? 0;

    const [counts, setCounts] = useState({});
    const [returnRoll, setReturnRoll] = useState(false);
    const [returns, setReturns] = useState({});      // item id -> kg string
    const [wastageAccepted, setWastageAccepted] = useState(false);
    const [err, setErr] = useState('');

    const touched = () => { setWastageAccepted(false); setErr(''); };

    // Whether every line has an item code and a stock item to book onto. Asked
    // when the form opens, before anyone counts a thing: null while asking, a list
    // of what to add once answered. An operator cannot add codes, so the answer is
    // written to be passed on, and the job stays incomplete until the office has
    // acted and the check comes back clean.
    const [gaps, setGaps] = useState(nothingToProduce ? [] : null);
    const [checkErr, setCheckErr] = useState('');
    const [copied, setCopied] = useState(false);
    const outputsKey = outputs.map((o) => `${o.key}|${o.outputType}|${o.dims?.w}x${o.dims?.h}@${o.dims?.gsm}`).join(';');
    const runCheck = async () => {
        if (nothingToProduce || !checkBooking) { setGaps([]); return; }
        setGaps(null);
        setCheckErr('');
        setCopied(false);
        try {
            setGaps(await checkBooking(outputs));
        } catch (e) {
            setCheckErr(e.message || String(e));
        }
    };
    useEffect(() => {
        runCheck();
        // Re-ask only when the lines themselves change, not on every render.
        // eslint-disable-next-line react-hooks/exhaustive-deps
    }, [job.id, outputsKey]);
    const gapText = gaps && gaps.length > 0 ? bookingGapMessage({ ...job, name: jobLabel(job) }, gaps) : '';
    const bookable = gaps !== null && gaps.length === 0 && !checkErr;
    const copyGaps = async () => {
        try {
            await navigator.clipboard.writeText(gapText);
            setCopied(true);
        } catch {
            setCopied(false);
        }
    };

    // A bag is held in kg, so a bag job is entered in kg -- asking for a count and
    // converting would put a derived figure into the books where the real one was
    // already on the scale. Counted forms stay as counts.
    const byWeight = (o) => primaryUnitFor(o.outputType) === 'kg';
    const entered = (o) => Number(counts[o.key]) || 0;
    const outputKg = (o) => (byWeight(o) ? entered(o) : entered(o) * o.kgPerItem);
    const outputCountOf = (o) => (byWeight(o) ? 0 : entered(o));
    const totalOut = roundWeight(outputs.reduce((s, o) => s + outputKg(o), 0));
    const returnedRows = rollOptions
        .map((item) => ({ itemId: item.id, weight: Number(returns[item.id]) || 0 }))
        .filter((row) => row.weight > 0);
    const totalReturned = returnRoll ? roundWeight(returnedRows.reduce((s, r) => s + r.weight, 0)) : 0;
    // Whatever did not come back was consumed by the run.
    // Wastage is worked out here, from what the job took out against what it
    // produced and handed back. The operator agrees the figure rather than typing
    // one, and that agreement is what gates completion.
    const wastageKg = roundWeight(heldKg - totalOut - totalReturned);
    const overReturned = totalReturned > heldKg + 1e-6;

    const valid = !updating && !overReturned && bookable && (nothingToProduce
        || (totalOut > 0 && wastageKg >= 0 && (wastageKg === 0 || wastageAccepted)));

    const submit = async () => {
        setErr('');
        if (!bookable) {
            setErr(gapText || checkErr || 'Still checking the item codes for this job.');
            return;
        }
        if (overReturned) {
            setErr('More roll is being returned than this job took out.');
            return;
        }
        if (!nothingToProduce && wastageKg < 0) {
            setErr('Output plus returned roll cannot exceed the roll this job took out.');
            return;
        }
        if (!nothingToProduce && wastageKg > 0 && !wastageAccepted) {
            setErr('Agree the wastage figure before completing the job.');
            return;
        }
        try {
            await onSubmit({
                outputs: nothingToProduce ? [] : outputs
                    // A size nobody made is not booked at all.
                    .filter((o) => outputKg(o) > 0 || outputCountOf(o) > 0)
                    .map((o) => ({
                        outputType: o.outputType,
                        planned: o.owed,
                        stockColour: o.stockColour,
                        stockGsm: o.stockGsm,
                        count: outputCountOf(o),
                        unit: countUnit,
                        weight: roundWeight(outputKg(o)),
                        allToPrinting: neverStocked,
                        // What was made, so the booking can find the right item
                        // code and name the stock item by its size.
                        sizeTag: o.sizeTag,
                        sizeLabel: o.label,
                        dims: o.dims
                    })),
                remainingRolls: returnRoll ? returnedRows : [],
                wastageKg
            });
        } catch (e) {
            setErr(e.message || String(e) || 'Failed to complete job.');
        }
    };

    return (
        <div className="fixed inset-0 bg-black/50 flex items-end sm:items-center justify-center z-50 sm:p-4" onClick={onClose}>
            <div className="bg-white w-full sm:max-w-md sm:rounded-2xl shadow-xl max-h-[92vh] flex flex-col" onClick={(e) => e.stopPropagation()}>
                <div className="border-b border-slate-200 px-4 py-3 flex items-start justify-between gap-2">
                    <div className="min-w-0">
                        <h2 className="font-bold text-slate-800 break-words text-sm leading-snug">Complete {jobLabel(job)}</h2>
                        <p className="text-xs text-slate-500">
                            {nothingToProduce
                                ? 'Nothing to make — the stock came ready'
                                : outputs.length > 1
                                    ? `Record what was produced — one figure per ${sizeNoun}`
                                    : 'Record produced output'}
                        </p>
                    </div>
                    <button onClick={onClose} className="text-slate-400 hover:text-slate-700 p-1 shrink-0"><X size={20} /></button>
                </div>

                <div className="p-4 space-y-3 overflow-auto">
                    {!nothingToProduce && gaps === null && !checkErr && (
                        <div className="p-3 bg-slate-50 text-slate-600 rounded-lg border border-slate-200 flex gap-2 items-center text-sm">
                            <Loader2 size={16} className="animate-spin shrink-0" />
                            <span>Checking the item codes for this job…</span>
                        </div>
                    )}
                    {checkErr && (
                        <div className="p-3 bg-red-50 text-red-700 rounded-lg border border-red-100 text-sm space-y-2">
                            <p className="flex gap-2 items-start break-words"><AlertCircle size={18} className="mt-0.5 shrink-0" />{checkErr}</p>
                            <Button variant="ghost" icon={RefreshCw} onClick={runCheck}>Check again</Button>
                        </div>
                    )}
                    {gapText && (
                        <div className="p-3 bg-red-50 text-red-800 rounded-lg border border-red-200 text-sm space-y-2">
                            <p className="flex gap-2 items-start font-semibold">
                                <AlertTriangle size={18} className="mt-0.5 shrink-0" />
                                Item code missing — this job cannot be completed yet
                            </p>
                            <p className="text-xs text-red-700">
                                Send this message to the office. Once they have added it, tap Check again.
                            </p>
                            <pre className="whitespace-pre-wrap break-words rounded bg-white/70 border border-red-100 p-2 text-xs text-slate-800 font-sans select-all">{gapText}</pre>
                            <div className="flex flex-wrap gap-2">
                                <Button variant="ghost" icon={Copy} onClick={copyGaps}>{copied ? 'Copied' : 'Copy message'}</Button>
                                <Button variant="ghost" icon={RefreshCw} onClick={runCheck}>Check again</Button>
                            </div>
                        </div>
                    )}
                    {err && (
                        <div className="p-3 bg-red-50 text-red-700 rounded-lg border border-red-100 flex gap-2 items-start text-sm">
                            <AlertCircle size={18} className="mt-0.5 shrink-0" />
                            <p className="break-words">{err}</p>
                        </div>
                    )}

                    {nothingToProduce && (
                        <div className="rounded-lg border border-sky-200 bg-sky-50 p-3 flex items-center gap-3">
                            <span className="w-11 shrink-0">
                                <ItemVisual colour={outputs[0]?.colour || job.colour} type={outputs[0]?.outputType} size="md" />
                            </span>
                            <p className="text-xs text-sky-900">
                                This job&apos;s whole requirement was met from ready stock, which already moved to
                                the printing area. There is no roll to cut and nothing to count — completing it
                                just records that it is done.
                            </p>
                        </div>
                    )}

                    {!nothingToProduce && outputs.map((o) => {
                        const inKg = byWeight(o);
                        const typed = entered(o);
                        const kg = outputKg(o);
                        const split = outputSplit({
                            outputType: o.outputType, unit: countUnit, planned: o.owed,
                            count: outputCountOf(o), weight: kg, allToPrinting: neverStocked
                        });
                        // What the godown will call these: sheets one at a time,
                        // everything else in bundles.
                        const bookedUnit = countUnitFor(o.outputType);
                        return (
                            <div key={o.key} className="rounded-lg border border-slate-200 p-3">
                                <div className="flex items-center gap-2.5 mb-2">
                                    <span className="w-10 shrink-0">
                                        <ItemVisual colour={o.colour || job.colour} type={o.outputType} size="sm" />
                                    </span>
                                    <span className="min-w-0 flex-1">
                                        <span className="block text-sm font-semibold text-slate-800 break-words">{o.label}</span>
                                        <span className="flex flex-wrap items-center gap-1.5 mb-0.5">
                                            <span className="inline-block px-1.5 py-0.5 rounded bg-slate-100 text-[10px] font-medium text-slate-600">
                                                {o.outputType}
                                            </span>
                                            {o.chip && (
                                                <span className="inline-block px-1.5 py-0.5 rounded bg-slate-100 text-[10px] font-medium text-slate-600">
                                                    {o.chip}
                                                </span>
                                            )}
                                        </span>
                                        <span className="block text-[11px] text-slate-400">
                                            {inKg || !(o.plannedCount > 0)
                                                ? `${fmtKg(o.planned)} kg to produce`
                                                : `${o.plannedCount.toLocaleString('en-IN')} ${countUnit} to produce`}
                                            {o.planned < o.required && <span className="text-sky-600"> · {fmtKg(o.required - o.planned)} kg from stock</span>}
                                        </span>
                                    </span>
                                </div>
                                <div className="relative">
                                    <input
                                        type="number" inputMode="numeric" min="0" step="any"
                                        value={counts[o.key] ?? ''}
                                        onChange={(e) => { touched(); setCounts((c) => ({ ...c, [o.key]: e.target.value })); }}
                                        placeholder={inKg ? 'Produced kg' : `Produced ${countUnit}`}
                                        className="w-full px-3 py-2 pr-20 border border-slate-300 rounded-lg focus:ring-2 focus:ring-amber-500 focus:border-amber-500 outline-none"
                                    />
                                    <span className="absolute right-3 top-1/2 -translate-y-1/2 text-xs font-medium text-slate-400">{inKg ? 'kg' : countUnit}</span>
                                </div>
                                {typed > 0 && (
                                    <>
                                        <p className="text-[11px] text-slate-500 mt-1.5">
                                            {inKg
                                                ? (o.kgPerItem > 0 && (
                                                    <>≈ <span className="font-semibold text-slate-700">
                                                        {Math.round(kg / o.kgPerItem).toLocaleString('en-IN')} {countUnit}
                                                    </span></>
                                                ))
                                                : (<>≈ <span className="font-semibold text-slate-700">{fmtKg(kg)} kg</span> of roll
                                                    {countDivisor(o.outputType, countUnit) > 1 && (
                                                        <> · booked as <span className="font-semibold text-slate-700">
                                                            {(outputCountOf(o) / countDivisor(o.outputType, countUnit)).toFixed(2)} bundles
                                                        </span></>
                                                    )}</>)}
                                        </p>
                                        {/* Exactly the lines that will be written, in
                                            the unit each is stored in. */}
                                        <div className="mt-1.5 space-y-0.5">
                                            {split.map((half) => (
                                                <div key={half.location} className="flex justify-between gap-3 text-[11px]">
                                                    <span className="text-slate-500">→ {half.location}</span>
                                                    <span className="font-semibold text-slate-700 tabular-nums">
                                                        {half.fields.Count_Bundles_ != null
                                                            ? `${num(half.fields.Count_Bundles_).toLocaleString('en-IN')} ${bookedUnit}`
                                                            : `${fmtKg(half.fields.Weight_Kg_)} kg`}
                                                        <span className="font-normal text-slate-400"> · {fmtKg(half.kg)} kg</span>
                                                    </span>
                                                </div>
                                            ))}
                                        </div>
                                    </>
                                )}
                            </div>
                        );
                    })}

                    {hasRoll && (
                        <div className="rounded-lg border border-slate-200 p-3">
                            <label className="flex items-center gap-2 cursor-pointer select-none mb-2.5">
                                <input type="checkbox" checked={returnRoll}
                                    onChange={(e) => { touched(); setReturnRoll(e.target.checked); }}
                                    className="w-4 h-4 rounded border-slate-300 text-teal-600 focus:ring-teal-500" />
                                <span className="text-sm font-medium text-slate-700">Roll left over — back to Rolls Godown</span>
                            </label>
                            {returnRoll && (
                                <div className="space-y-2">
                                    {/* One row per roll the job took out: there is
                                        nothing else it could legitimately return, and
                                        picking from a dropdown of ids invited the
                                        wrong roll being credited. */}
                                    {rollOptions.map((item) => (
                                        <RollRow
                                            key={item.id}
                                            item={item}
                                            value={returns[item.id] ?? ''}
                                            onChange={(v) => { touched(); setReturns((r) => ({ ...r, [item.id]: v })); }}
                                        >
                                            {item.collectedKg != null && (
                                                <p className="text-[10px] text-slate-400 mt-1.5 pl-[3.25rem]">
                                                    {fmtKg(item.collectedKg)} kg taken out
                                                    {Number(returns[item.id]) > 0 && (
                                                        <span className="text-slate-500"> · {fmtKg(Math.max(num(item.collectedKg) - Number(returns[item.id]), 0))} kg used</span>
                                                    )}
                                                </p>
                                            )}
                                        </RollRow>
                                    ))}
                                    <p className="text-[10px] text-slate-400">
                                        Booked back to the godown now — the incharge acknowledges it when the
                                        roll reaches them.
                                    </p>
                                </div>
                            )}
                        </div>
                    )}

                    {!nothingToProduce && outputs.length > 1 && (
                        <div className="flex justify-between items-baseline rounded-lg bg-slate-100 px-3 py-2 text-xs">
                            <span className="text-slate-500">
                                {outputs.filter((o) => entered(o) > 0).length} of {outputs.length} {sizeTitle.toLowerCase()} entered
                            </span>
                            <span className="font-bold text-slate-800 tabular-nums">{fmtKg(totalOut)} kg in all</span>
                        </div>
                    )}

                    {/* Where the roll went */}
                    <div className="rounded-lg border border-slate-200 bg-slate-50 p-3 text-xs space-y-1">
                        <div className="flex justify-between">
                            <span className="text-slate-500">{nothingToProduce ? 'Pulled from ready stock' : 'Roll taken out'}</span>
                            <span className="font-semibold text-slate-700">
                                {fmtKg(nothingToProduce ? num(job.finishedTakenKg) : heldKg)} kg
                            </span>
                        </div>
                        {!nothingToProduce && (
                            <div className="flex justify-between">
                                <span className="text-slate-500">− Produced output</span>
                                <span className="font-medium text-slate-600">{fmtKg(totalOut)} kg</span>
                            </div>
                        )}
                        {returnRoll && (
                            <div className="flex justify-between">
                                <span className="text-slate-500">− Returned roll</span>
                                <span className="font-medium text-slate-600">{fmtKg(totalReturned)} kg</span>
                            </div>
                        )}
                        {!nothingToProduce && (
                        <div className="flex justify-between border-t border-slate-200 pt-1">
                            <span className="text-slate-500">= Wastage</span>
                            <span className={`font-bold ${wastageKg < 0 ? 'text-red-600' : 'text-slate-800'}`}>
                                {fmtKg(wastageKg)} kg
                            </span>
                        </div>
                        )}
                    </div>

                    {overReturned && (
                        <div className="rounded-lg border border-red-100 bg-red-50 p-3 text-sm text-red-700">
                            More roll is being returned than this job took out.
                        </div>
                    )}

                    {!nothingToProduce && wastageKg > 0 && (
                        <label className="flex items-start gap-2.5 rounded-lg border border-amber-200 bg-amber-50 p-3 cursor-pointer select-none">
                            <input
                                type="checkbox"
                                checked={wastageAccepted}
                                onChange={(e) => setWastageAccepted(e.target.checked)}
                                className="mt-0.5 w-4 h-4 rounded border-amber-300 text-amber-600 focus:ring-amber-500 shrink-0"
                            />
                            <span className="w-9 shrink-0">
                                <ItemVisual colour={job.colour} type={rollOptions[0]?.type || 'ROLL'} name={rollOptions[0]?.code} size="sm" />
                            </span>
                            <span className="text-sm text-amber-900 min-w-0">
                                <span className="font-semibold">{fmtKg(wastageKg)} kg</span> was wasted — what the job
                                took out, less what it produced and handed back. Tick to agree.
                            </span>
                        </label>
                    )}

                    {!nothingToProduce && wastageKg < 0 && (
                        <div className="rounded-lg border border-red-100 bg-red-50 p-3 text-sm text-red-700">
                            Output plus returned roll exceeds the roll this job took out by <span className="font-semibold">{fmtKg(Math.abs(wastageKg))} kg</span>.
                        </div>
                    )}

                </div>

                <div className="border-t border-slate-200 px-4 py-3 flex gap-2 justify-end">
                    <Button variant="ghost" onClick={onClose} disabled={updating}>Cancel</Button>
                    <Button variant="primary" onClick={submit} disabled={!valid}
                        icon={updating ? Loader2 : CheckCircle2}>
                        Complete Job
                    </Button>
                </div>
            </div>
        </div>
    );
};

export default ProductionJobsView;
