// Which printing machine a sub-order runs on.
//
// The presses on the floor and what each prints (user, 22 Dec 2026):
//
//   SINGLE COLOUR OFFSET ×3   d-cut, handle and stitching, single colour
//   DOUBLE COLOUR OFFSET      d-cut, handle and stitching, double colour -- only
//                             double colour; anything else goes there by hand
//   4 COLOUR OFFSET           digital multi, BOPP multi, laminated multi
//   3 COLOUR OFFSET           handle and d-cut BOPP multi, or three inks
//   PLASTIC SINGLE OFFSET     d-cut plastic plate print
//   8 COLOUR STEREO           plastic stereos, rafia, u-cut plastic and
//                             biodegradable
//   SCREEN PRINT              dark-colour box bags
//
// Every press has its own operator, so a batch is one press -- the three
// single-colour presses are three batches (user, 22 Dec 2026). The routing below
// names the kind of press; which of the single-colour presses takes an ink is
// decided when the day's batches are made (machinePlan.js), from how many are
// running.
//
// Two-colour work runs in one pass on the two-colour press, so a RED + BLUE
// order is one job in one batch, never a RED pass and a BLUE pass.
//
// The machine is a suggestion: it is worked out from the order here, shown when
// the batch is made, and stored on the batch, so the person making it can move
// an order or a shop to another press, and a later change to these rules cannot
// move work already planned.

import { parseChoiceList } from '../../grist/gristValues.js';

export const MACHINES = {
    SINGLE: 'SINGLE COLOUR OFFSET',
    DOUBLE: 'DOUBLE COLOUR OFFSET',
    THREE: '3 COLOUR OFFSET',
    FOUR: '4 COLOUR OFFSET',
    PLASTIC: 'PLASTIC SINGLE OFFSET',
    STEREO: '8 COLOUR STEREO',
    SCREEN: 'SCREEN PRINT'
};

// Three single-colour presses, each its own batch and operator.
export const SINGLE_PRESSES = 3;
export const singlePress = (n) => `${MACHINES.SINGLE} ${n}`;
const SINGLE_LIST = Array.from({ length: SINGLE_PRESSES }, (_, i) => singlePress(i + 1));

// Every press a batch can name, in the order the floor lists them.
export const MACHINE_LIST = [
    ...SINGLE_LIST, MACHINES.DOUBLE, MACHINES.THREE, MACHINES.FOUR,
    MACHINES.PLASTIC, MACHINES.STEREO, MACHINES.SCREEN
];

// The kind of press a batch's machine is: SINGLE COLOUR OFFSET 2 is a single
// colour offset. The kind decides the list's columns.
export const machineKind = (machine) => {
    const m = norm(machine);
    if (SINGLE_LIST.includes(m) || m === MACHINES.SINGLE) return MACHINES.SINGLE;
    return LEGACY_KIND[m] || m;
};

// Batches made before 22 Dec 2026 name the machines as first guessed in Nov.
// They keep their names; this says what they are now.
export const LEGACY_KIND = {
    'SINGLE COLOUR': MACHINES.SINGLE,
    'SINGLE COLOUR LAMINATION': MACHINES.SINGLE,
    'TWO COLOUR': MACHINES.DOUBLE,
    'THREE COLOUR': MACHINES.THREE,
    'MULTI COLOUR': MACHINES.FOUR,
    'PLS SINGLE COLOUR': MACHINES.PLASTIC,
    STEREO: MACHINES.STEREO
};

// The Team role that runs each press. Spaces, not underscores, like every
// other role on the Team table. The Nov roles still open the page.
export const operatorRoleFor = (machine) => `${machine} PRINTING OPERATOR`;
export const OPERATOR_ROLES = [
    ...MACHINE_LIST.map(operatorRoleFor),
    ...Object.keys(LEGACY_KIND).map(operatorRoleFor)
];

export const MULTI_COLOUR = 'MULTI COLOUR';

const norm = (v) => String(v ?? '').trim().toUpperCase();

// The inks an order prints in, cleaned and in a fixed order, so RED + BLUE and
// BLUE + RED are the same set.
export const printingColours = (so) => [...new Set(parseChoiceList(so?.printingColour).map(norm))]
    .filter(Boolean)
    .sort();

// Whether an order gets a printing job at all.
//
// An order that says NO PRINT is a plain bag and is skipped (user, 22 Dec 2026),
// whatever its colour says -- the office copies the bag colour into the printing
// colour on many of them (Balaji 14697: NO PRINT, printing colour IVORY). An
// order with no colour at all is plain too.
//
// A MISPRINT order is met from bags already printed wrongly, so it has nothing
// to print, though it names a colour and a plate like any other (user,
// 26 Dec 2026: "misprint not related to print").
export const printingState = (so) => {
    if (norm(so?.model) === 'MISPRINT') return 'MISPRINT';
    if (norm(so?.print) === 'NO PRINT') return 'PLAIN';
    if (printingColours(so).length === 0) return 'PLAIN';
    return 'PRINT';
};

// The colour set as a batch reads it. Anything naming MULTI COLOUR is a full
// design, and those orders share one job: the press prints a design, not a
// chosen ink.
export const isFullDesign = (so) => printingColours(so).includes(MULTI_COLOUR) || norm(so?.print) === MULTI_COLOUR;

export const colourKey = (so) => (isFullDesign(so) ? MULTI_COLOUR : printingColours(so).join(' + '));

// The order a press runs its inks in (user, 28 Dec 2026). An ink not named comes after these, a full design last;
// a set of inks goes by its first, then its next.
export const COLOUR_SEQUENCE = ['BLACK', 'BROWN', 'RED', 'ORANGE', 'MAGENTA', 'PURPLE', 'VIOLET', 'BLUE', 'ROYAL BLUE', 'GREEN'];

// The single colour inks that always run together, and on which press (user,
// 28 Dec 2026). Grist has both VIOLET and PURPLE, and both BLUE and ROYAL BLUE.
// Any other ink goes to the single colour press with the least work.
export const INK_HOMES = [
    { inks: ['BLACK', 'BROWN'], machine: singlePress(1) },
    { inks: ['RED', 'ORANGE', 'MAGENTA', 'PURPLE', 'VIOLET'], machine: singlePress(2) },
    { inks: ['BLUE', 'ROYAL BLUE', 'GREEN'], machine: MACHINES.DOUBLE }
];
export const inkHome = (ink) => INK_HOMES.find((h) => h.inks.includes(norm(ink)))?.machine || null;
const inkRanks = (key) => String(key ?? '').split('+').map((ink) => {
    const i = COLOUR_SEQUENCE.indexOf(norm(ink));
    if (i >= 0) return i;
    return norm(ink) === MULTI_COLOUR ? COLOUR_SEQUENCE.length + 1 : COLOUR_SEQUENCE.length;
}).sort((a, b) => a - b);
export const byColour = (a, b) => {
    const [x, y] = [inkRanks(a), inkRanks(b)];
    for (let i = 0; i < Math.min(x.length, y.length); i += 1) if (x[i] !== y[i]) return x[i] - y[i];
    return x.length - y.length || String(a ?? '').localeCompare(String(b ?? ''));
};

const LAMINATED = 'BOPP LAMINATED';
const PLASTIC_LIKE = ['PLASTIC', 'BIO-DEGRADABLE'];

// Whether production has to cut an order before it can be printed. Cloth bags
// always; plastic covers and rafia come ready, and dark box bags are printed on
// bags already in stock, so none of those ever gets a production job (Grist,
// 1-19 Dec 2026: 0 of 292 plastic orders had one, 377 of 382 others did).
export const needsProduction = (so) => ![...PLASTIC_LIKE, 'RAFIA'].includes(norm(so?.material)) && norm(so?.model) !== 'BOX BAG';
export const NOT_IN_PRODUCTION = 'NOT IN PRODUCTION';

// A bag in one of the dark colours (DARK PURPLE, DARK GREEN, ... or BLACK).
export const isDarkBag = (so) => parseChoiceList(so?.bagColour)
    .map(norm)
    .some((c) => c === 'BLACK' || c.startsWith('DARK '));

// The kind of press an order runs on.
//
//   box bag                           screen print -- ready dark-colour bags
//   stereo plate, u-cut, rafia        8 colour stereo -- a stereo fits nothing else
//   full design, d-cut/handle BOPP    3 colour offset
//   full design, anything else        4 colour offset (digital, stitching BOPP)
//   three inks / four or more         3 / 4 colour offset
//   plastic, plate print              plastic single offset
//   two inks                          double colour offset
//   one ink                           single colour offset
export const suggestedMachine = (so) => {
    const model = norm(so?.model);
    const material = norm(so?.material);
    // Dark-colour box bags are ready bags printed on the screen press, whatever
    // their ink count or plate (Model BOX BAG, Grist 24 Dec 2026).
    if (model === 'BOX BAG') return MACHINES.SCREEN;
    // Offset ink does not show on dark cloth, so any dark-colour bag goes to the
    // screen press too -- KPR Fashions' black outside lamination handle bag
    // (user, 2 Jan 2027: "dark colour bags separate list for screen print").
    if (isDarkBag(so)) return MACHINES.SCREEN;
    if (norm(so?.plate) === 'STEREO' || model === 'UCUT' || material === 'RAFIA') return MACHINES.STEREO;
    if (isFullDesign(so)) {
        return material === LAMINATED && ['DCUT', 'HANDLE'].includes(model) ? MACHINES.THREE : MACHINES.FOUR;
    }
    const n = printingColours(so).length;
    if (n >= 4) return MACHINES.FOUR;
    if (n === 3) return MACHINES.THREE;
    if (PLASTIC_LIKE.includes(material)) return MACHINES.PLASTIC;
    if (n === 2) return MACHINES.DOUBLE;
    return MACHINES.SINGLE;
};

// Which batches an operator sees: the ones for the presses their roles name.
// Supervisors (FACTORY PRINTING, OWNER) see every press. A Nov role sees the
// presses of its kind.
export const SUPERVISOR_ROLES = ['OWNER', 'FACTORY PRINTING'];

// Who makes the day's lists: Sudhakar, who is not a doc owner (user,
// 26 Dec 2026). The role makes batches; it does not run a press.
export const LIST_MAKER = 'PRINTING LIST MAKER';
export const canMakeLists = (roles = []) => roles.some((r) => r === LIST_MAKER || SUPERVISOR_ROLES.includes(r));

// Who may change a shop's figures once saved: not the operator who entered them
// (user, 26 Dec 2026), only whoever makes the lists or supervises.
export const canCorrectFigures = canMakeLists;

// Who brings each shop's bags or sheets, and its plate, to the press and says so;
// and who enters misprint and wastage in the checking area after printing (user,
// 26 Dec 2026). The collector also holds PRINTING PLATES INCHARGE, for the plates.
export const MATERIAL_COLLECTOR = 'PRINTING MATERIAL COLLECTOR';
export const CHECKER = 'PRINTING CHECKING';
const roleOrSupervisor = (role) => (roles = []) => roles.some((r) => r === role || SUPERVISOR_ROLES.includes(r));
export const canKeepMaterials = roleOrSupervisor(MATERIAL_COLLECTOR);
export const canCheckPrinting = roleOrSupervisor(CHECKER);

export const machinesFor = (roles = []) => {
    if (roles.some((r) => SUPERVISOR_ROLES.includes(r))) return MACHINE_LIST;
    const kinds = new Set(Object.entries(LEGACY_KIND)
        .filter(([old]) => roles.includes(operatorRoleFor(old)))
        .map(([, kind]) => kind));
    return MACHINE_LIST.filter((m) => roles.includes(operatorRoleFor(m)) || kinds.has(machineKind(m)));
};

// Whether a batch's machine is one the roles may see -- a Nov batch names its
// machine the old way.
export const seesMachine = (roles, machine) => {
    const list = machinesFor(roles);
    if (list.includes(machine)) return true;
    if (roles.some((r) => SUPERVISOR_ROLES.includes(r))) return true;
    return roles.includes(operatorRoleFor(machine));
};

// Model-number orders whose model design is not printed yet are held back
// (modelRuns.ordersAwaitingRun): the customer's details go onto the printed
// sheet, so there is nothing to print them on until the run is done.
export const AWAITING_RUN = 'AWAITING RUN';
