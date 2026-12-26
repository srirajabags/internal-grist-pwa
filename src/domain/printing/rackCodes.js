// Rack codes, as the office writes them at the end of a shop's name.
//
//   BHAVANI MENS WEAR TYPE-3 AFT K-1290        plate in rack K, slot 1290
//   Harsha Mens Wear - Type 3 (AFT) K 761 Kd 228   a plate, and a digital plate
//   Om Pavan Shopping Mall TYPE-1 AFT DS - 128  a stereo in rack D, slot 128
//
// A code is the rack letter, an optional kind letter and the slot number, with
// any spacing or dash between them. The kind letter matches the orders behind
// it (checked against every sub-order, Nov 2026): S on stereo orders, D mostly
// on multi-colour plate orders, none on ordinary plates.
//
// Codes are read from the END of the name and reading stops at the first word
// that is not one, so a number inside the shop's own name is never taken for a
// slot. The design markers that come before the codes -- AFT, TYPE-3, P30, PW7
// -- are never codes; P30 and its kin look like a rack-P code, so they are named.
//
// Some names carry a note or a marker AFTER a code: B472(TR)279/-, B53-Sp,
// K426 (RC), N-828 AFT, D 254 - TYPE 2. Those are stepped over, by name only
// (26 Dec 2026: 59 plates had no slot because of them); any other word stops it.

export const KIND = { PLATE: 'PLATE', DIGITAL: 'DIGITAL', STEREO: 'STEREO' };

const KIND_BY_LETTER = { '': KIND.PLATE, D: KIND.DIGITAL, S: KIND.STEREO };
const LETTER_BY_KIND = { [KIND.PLATE]: '', [KIND.DIGITAL]: 'D', [KIND.STEREO]: 'S' };

// The design markers spelled like a code. Seen in shop names: P7, P10, P15, P20,
// P25, P30, P40, P45 (PW7 cannot be read as a code, W being no kind letter).
const MARKERS = new Set(['P7', 'P10', 'P15', 'P20', 'P25', 'P30', 'P40', 'P45']);

// One code at the very end of the text: a letter not inside a word, an
// optional S or D, then the number. Trailing dots, commas and brackets are
// tolerated, and a comma after the kind letter (UD,12).
// The letter may follow a digit, because codes are often written run together
// -- K223KD59, D64DD18 -- and the digit belongs to the code before it; or an AFT
// it was joined to (AFTJD-55).
const AT_END = /(^|[^A-Za-z]|\bAFT)([A-Za-z])\s*(?:([SsDd])\s*,?)?\s*-?\s*(\d{1,5})[\s.,)]*$/i;

// Notes the office writes after a code, at the very end of the text.
const NOTES = [
    /\(\s*TR\s*\)\s*\d+\s*\/-[\s.,]*$/i,      // (TR)279/-
    /[\s-]*\(\s*(?:TR|SP|RC)\s*\)[\s.,)]*$/i, // (RC)
    /\s*-\s*(?:TR|SP)[\s.,]*$/i,              // -TR, -Sp
    /\(\s*D\s*-[^()]*\)[\s.,]*$/i,            // (D- WISIDOM )
    /\s*&\s*$/
];

// The design markers, where a code was written before them.
const DESIGN_MARKERS = [
    /[\s-]*(?<![A-Za-z])\(?\s*(?:AFT|PW7|P(?:0?7|10|15|20|25|30|40|45))\s*\)?[\s.,]*$/i,
    /[\s-]*\bTYPE\s*-?\s*\d[\s.,]*$/i
];

// Before a design marker usually comes the shop's own name, so a short number
// there is the name's: "Maruthi Mobile M3 TYPE-3 AFT". Every real code found
// before a marker has two digits or more. A shop called just "G 999" is its name
// too, so a code there needs something before it.
const MIN_SLOT_BEFORE_MARKER = 10;

// The text without the notes and markers at its end, and whether a design
// marker was among them.
const stepOver = (text) => {
    let rest = text;
    let marker = false;
    for (;;) {
        const isMarker = DESIGN_MARKERS.find((re) => re.test(rest));
        const found = isMarker || NOTES.find((re) => re.test(rest));
        if (!found) return { rest, marker };
        if (isMarker) marker = true;
        rest = rest.replace(found, '');
    }
};

export const rackCode = ({ rack, kind, slot }) => (rack && slot
    ? `${rack}${LETTER_BY_KIND[kind] ?? ''}-${slot}`
    : '');

export const parseRackCodes = (shopName) => {
    let text = String(shopName ?? '').trim();
    const codes = [];
    for (;;) {
        const { rest, marker } = stepOver(text);
        const m = AT_END.exec(rest);
        if (!m) break;
        const rack = m[2].toUpperCase();
        const kindLetter = (m[3] || '').toUpperCase();
        const slot = Number(m[4]);
        if (!kindLetter && MARKERS.has(`${rack}${slot}`)) break;
        if (marker && (slot < MIN_SLOT_BEFORE_MARKER || !rest.slice(0, m.index).trim())) break;
        const kind = KIND_BY_LETTER[kindLetter];
        const code = rackCode({ rack, kind, slot });
        if (!codes.some((c) => c.code === code)) codes.unshift({ rack, kind, slot, code });
        text = rest.slice(0, m.index + m[1].length).trim();
    }
    return codes;
};
