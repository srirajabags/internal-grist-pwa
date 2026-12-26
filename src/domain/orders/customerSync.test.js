// The ERP -> Grist customer sync: the button's rules (23 Nov 2026, Shop Name
// only for customers already in Grist) and the guards the nightly run adds
// (26 Dec 2026) so a broken ERP export cannot rename shops unattended.
import { describe, it, expect } from 'vitest';
import { parseErpList, customerSyncPlan, newCustomerRecord, NIGHTLY_LIMITS } from './customerSync';

const HEAD = 'Customer id\tShop name\tShop type\tCustomer first name\tCustomer last name\tAddress\tState\tDistrict\tCity\tPhone number\tMobile number\tEmail\tSalesmen name\tDate of entry\tsecondary mobile\tTin number\tStatus\t';
const erpRow = (id, name) => ({ 'Customer id': String(id), 'Shop name': name, City: 'Kurnool' });

describe('parseErpList', () => {
    it('reads the tab-separated list by its header, ignoring the trailing tab', () => {
        const rows = parseErpList(`${HEAD}\n364\tR.VISHAL KD 5 K 775\tGarments\tR\t\t\tAndhra Pradesh\tKurnool\tKurnool\t\t98\t\tNagendra\t2024-05-01\t\t\tActive\t\n\n`);
        expect(rows).toHaveLength(1);
        expect(rows[0]).toMatchObject({ 'Customer id': '364', 'Shop name': 'R.VISHAL KD 5 K 775', City: 'Kurnool', Status: 'Active' });
        expect(Object.keys(rows[0])).not.toContain('');
    });
    it('reads nothing from an empty answer', () => {
        expect(parseErpList('')).toEqual([]);
    });
});

describe('customerSyncPlan', () => {
    const grist = [
        { id: 353, customerId: 364, shopName: 'R.VISHAL, Raymond Vishal  Main Bazar - Type -3 (AFT) KD 5 K 775 ( DAMAGE )' },
        { id: 10, customerId: 11, shopName: 'Crazy Boys - Type-3 Aft' },
        { id: 11, customerId: 11, shopName: 'Crazy Boys - Type-3 Aft' },
        { id: 12, customerId: 12, shopName: 'Sri Lakshmi  Stores' }
    ];

    it('renames customers already in Grist and adds the new ones', () => {
        const { adds, renames, stopped } = customerSyncPlan({ grist, erp: [
            erpRow(364, 'R.VISHAL, Raymond Vishal  Main Bazar - Type -3 (AFT) KD 5 K 775'),
            erpRow(11, 'Crazy Boys New - Type-3 Aft'),
            erpRow(12, 'Sri Lakshmi Stores'),
            erpRow(31988, 'New Shop A-700')
        ] });
        expect(stopped).toBeNull();
        expect(adds.map((c) => c['Customer id'])).toEqual(['31988']);
        // Both rows of Customer 11 are renamed; a spacing-only difference is not a change.
        expect(renames.map((r) => r.id)).toEqual([353, 10, 11]);
        expect(renames[0]).toMatchObject({ customerId: 364, after: 'R.VISHAL, Raymond Vishal  Main Bazar - Type -3 (AFT) KD 5 K 775' });
    });

    it('never blanks a Grist name', () => {
        expect(customerSyncPlan({ grist, erp: [erpRow(12, '')] }).renames).toEqual([]);
    });

    it('stops when the ERP sends nothing', () => {
        expect(customerSyncPlan({ grist, erp: [] }).stopped).toMatch(/empty/);
    });

    it('stops the nightly run on a short list, but not a person', () => {
        const erp = [erpRow(364, 'X K-1')];
        expect(customerSyncPlan({ grist, erp, limits: NIGHTLY_LIMITS }).stopped).toMatch(/1 customers, under 90% of the 3/);
        expect(customerSyncPlan({ grist, erp }).stopped).toBeNull();
    });

    it('stops the nightly run when more names would change than a night allows', () => {
        const many = Array.from({ length: 4 }, (_, i) => ({ id: i + 1, customerId: i + 1, shopName: `Shop ${i}` }));
        const erp = many.map((r) => erpRow(r.customerId, `${r.shopName} renamed`));
        expect(customerSyncPlan({ grist: many, erp, limits: { minShare: 0.9, maxRenames: 3 } }).stopped).toMatch(/4 shop names would change, more than the 3/);
        expect(customerSyncPlan({ grist: many, erp, limits: { minShare: 0.9, maxRenames: 4 } }).stopped).toBeNull();
    });
});

describe('newCustomerRecord', () => {
    it('adds a customer by its ID with the ERP details, as the button does', () => {
        expect(newCustomerRecord(erpRow(31988, 'New Shop A-700'))).toMatchObject({
            require: { Customer_ID: '31988' }, fields: { Customer_ID: '31988', Shop_Name: 'New Shop A-700', City: 'Kurnool' }
        });
    });
});
