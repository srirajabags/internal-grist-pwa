import { describe, it, expect } from 'vitest';
import { parseRackCodes, rackCode, KIND } from './rackCodes';

const codes = (name) => parseRackCodes(name).map((c) => c.code);

// Every name here is a real shop name from Customers (Nov 2026).
describe('parseRackCodes — the rack codes at the end of a shop name', () => {
    it('reads the code the plate sheet shows', () => {
        expect(parseRackCodes('BHAVANI MENS WEAR TYPE-3 AFT K-1290'))
            .toEqual([{ rack: 'K', kind: KIND.PLATE, slot: 1290, code: 'K-1290' }]);
    });

    it('reads every spacing the office uses', () => {
        expect(codes('Sri Sai Kalyan Jewellers Minchin Bazar (AFT) K 660')).toEqual(['K-660']);
        expect(codes('Bhavani Garments TYPE-3 (Aft) T51')).toEqual(['T-51']);
        expect(codes('BHAVANI MENS WEAR (P45). K91')).toEqual(['K-91']);
        expect(codes('Pooja Collection C Camp TYPE-1  (AFT). K51')).toEqual(['K-51']);
    });

    it('reads stereo and digital codes, in the order written', () => {
        expect(codes('Om Pavan Shopping Mall TYPE-1 AFT DS - 128')).toEqual(['DS-128']);
        expect(codes('Addanki Fashions/ Ranjith Textiles Main Bazar - Type -2 (AFT).  K173 Ks 43 KD 160'))
            .toEqual(['K-173', 'KS-43', 'KD-160']);
        expect(codes('Jai Bhavani Mens Wear - Type -3 Aft PS69 PD 145')).toEqual(['PS-69', 'PD-145']);
        expect(codes('BASAVA SILK HOUSE - TYPE-3 AFT    GD-335   G-828')).toEqual(['GD-335', 'G-828']);
    });

    it('splits codes written run together', () => {
        expect(codes('New Sri Sai Cloth Stores & Garments  - Type -2 (PW7). K223KD59')).toEqual(['K-223', 'KD-59']);
        expect(codes('Bhuvana Textiles - Type -1 (PW7) DS32DD 1')).toEqual(['DS-32', 'DD-1']);
        expect(codes('Sohail Textiles - Type -3 P30C147')).toEqual(['C-147']);
    });

    it('reads codes separated by commas', () => {
        expect(codes('Balaji Electronics - Type -3 (Aft)  T11 , Ts 56 TS72')).toEqual(['T-11', 'TS-56', 'TS-72']);
    });

    it('stops at the design markers before the codes', () => {
        expect(codes('Heeras Textiles Show Room  TYPE-3 P30  B-432')).toEqual(['B-432']);
        expect(codes('NEW Mobile Plaza TYPE-3 PW7   K-1179')).toEqual(['K-1179']);
        expect(codes('Sri Venkateswara Textiles TYPE-2 (PW7) KD 219   K-1161')).toEqual(['KD-219', 'K-1161']);
    });

    it('takes a design marker spelled like a code for a marker', () => {
        // 84 names end in P30: a rack-P slot 30 would be a guess.
        expect(codes('Chandu Sri Garments TYPE-3 P30')).toEqual([]);
        expect(codes('Mahashakti Garments Old Bustand TYPE-1 PW7')).toEqual([]);
    });

    // 26 Dec 2026: 59 plates had no slot although the shop name held one, because
    // something was written after the number or joined to it.
    it('reads past what the office writes after a code', () => {
        expect(codes('Roop Sagar Garments Type-2 (AFT) B472(TR)279/-')).toEqual(['B-472']);
        expect(codes('Sri Payal  - Type -3 (Aft)-SP-TR B360(TR )150/-')).toEqual(['B-360']);
        expect(codes('Sai Ram Garments - Type -1 (Aft) MD42 MS126(TR)491/-')).toEqual(['MD-42', 'MS-126']);
        expect(codes('G MART - Type -2 AFT K1049 KD 360(TR)65/-  KS-207')).toEqual(['K-1049', 'KD-360', 'KS-207']);
        expect(codes('Moeen Coollections - Type -3 (AFT)  B53-Sp')).toEqual(['B-53']);
        expect(codes('Sri Mangaladri Handlooms (P30). M117-TR MD147')).toEqual(['M-117', 'MD-147']);
        expect(codes('New Pavan Tailors TYPE-3 Aft. K426 (RC)')).toEqual(['K-426']);
        expect(codes('Popular Foot Wear (TR) TYPE-3 (AFT). S79 (SP))')).toEqual(['S-79']);
        expect(codes('Kanaka Durga Silks & Readymades TYPE-3(PW7) N702 & ND57')).toEqual(['N-702', 'ND-57']);
        expect(codes('RCR OFFSET PRINTERS TYPE-3 Aft KD264 (D- WISIDOM )')).toEqual(['KD-264']);
    });

    it('reads a code written before the design markers', () => {
        expect(codes('INTREND MENS WEAR TYPE-3 N-828 AFT')).toEqual(['N-828']);
        expect(codes('BALAJI ELECTRONICS TYPE-3  PS-92AFT')).toEqual(['PS-92']);
        expect(codes('Vinod Garments - Type -3 (AFT) D 254 - TYPE 2')).toEqual(['D-254']);
        expect(codes('SRI VASAVI MOBILES(KOWTHALAM)). K294 TYPE-3 AFT')).toEqual(['K-294']);
        expect(codes('SNEHA HOME NEEDS - TYPE-3  GD-322 (P30)')).toEqual(['GD-322']);
        expect(codes('NEW CHENNAI SILKS - TYPE-1   CD-177 (AFT)  CS-45')).toEqual(['CD-177', 'CS-45']);
    });

    it('reads a code joined to AFT', () => {
        expect(codes('Sai Sri Venkateswara Cloth Show Room TYPE-2 AFTJD-55')).toEqual(['JD-55']);
        expect(codes('AMBE TELECOM TYPE-2 AFTK-1280')).toEqual(['K-1280']);
        expect(codes('SRI VINAYAKA BOOK SELLERS( STONE HILL SCHOLL) - TYPE-1 (AFTAD-162')).toEqual(['AD-162']);
        expect(codes('Raymonds Tailors / JM Fashions - TYPE-3 AFTG259 GD 277')).toEqual(['G-259', 'GD-277']);
    });

    it('reads a comma between the letters and the number', () => {
        expect(codes('Sri Poorna Nanda Banian Center (D- Sri Sai Balaji Cloth Store) - Type -2 (PW7) , US 1,UD,12 U12'))
            .toEqual(['US-1', 'UD-12', 'U-12']);
    });

    it('takes a discount, a date or a misspelt TYPE for no code', () => {
        expect(codes('Classic Kids Wear & Acceries TYPE-3  (Aft) D4%')).toEqual([]);
        expect(codes('Hira Cut Piece Center TYPE-2 (AFT) D- 5% KD 150')).toEqual(['KD-150']);
        expect(codes('Lavanya Jewellers  TYPE-3 Aft 01.04.15 Lalapet')).toEqual([]);
        expect(codes('SREE VENKATESWARA POOJA SAMAGRI GENERAL STORE  TYPR-3 AFT')).toEqual([]);
        expect(codes('SIRI HANDLO0MS P30  MD-264')).toEqual(['MD-264']);
    });

    it('takes a short number before the design markers for the shop\'s own name', () => {
        expect(codes('Maruthi Mobile M3 TYPE-3 AFT A-537')).toEqual(['A-537']);
        expect(codes('Shantharam Uday Bandhar E-2 TYPE-2 (Aft) CD-182')).toEqual(['CD-182']);
        expect(codes('Sha Opticals TYP[E-3 (Aft) A97')).toEqual(['A-97']);
        expect(codes('G 999 TYPE-2 P30 MS-159')).toEqual(['MS-159']);
        expect(codes('Sri Vidya Ladies Bridal House (P40). H73 (RC)')).toEqual(['H-73']);
    });

    it('reads a code written twice as one', () => {
        // Two different codes of a kind mean "which slot?"; the same one twice does not.
        expect(codes('MUMMY DADDY SHOPPING MALL (TR). G171 - Type -3 (PW7).   G171 GS 160')).toEqual(['G-171', 'GS-160']);
    });

    it('finds nothing in a name with no code', () => {
        expect(codes('Gentleman Kids & Mens Wear  TYPE-3 AFT')).toEqual([]);
        expect(codes('Moghal Show Room  TYPE-3 (AFT)')).toEqual([]);
        expect(codes('Bhavani Mens Wear')).toEqual([]);
    });

    it('never reads a number inside the shop\'s own name', () => {
        // Stops at "Mega" -- the 1 + 1 is part of the name.
        expect(codes('New 1 + 1 Mega Jeans Corner Park Road')).toEqual([]);
        expect(codes('Vimala Textiles - Type -3  AFT')).toEqual([]);
    });
});

describe('rackCode — the label written back', () => {
    it('writes kind letters only for stereo and digital', () => {
        expect(rackCode({ rack: 'K', kind: KIND.PLATE, slot: 5 })).toBe('K-5');
        expect(rackCode({ rack: 'K', kind: KIND.STEREO, slot: 5 })).toBe('KS-5');
        expect(rackCode({ rack: 'K', kind: KIND.DIGITAL, slot: 5 })).toBe('KD-5');
    });

    it('is blank until the plate has a slot', () => {
        expect(rackCode({ rack: 'K', kind: KIND.PLATE, slot: null })).toBe('');
    });
});
