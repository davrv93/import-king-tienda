import { describe, it, expect } from 'vitest';
import { uniqueText, uniqueHits, validatedProduct, unlistedReferences } from '../core/screening.js';
const product = { id: 1, name: 'Producto', stock: 9 };
const good = { id: 3, lot: 'AP-03', expiry_date: '2027-01-01', qty_available: 5, status: 'ok', quality_status: 'aprobado' };
const day = '2026-09-11';
describe('screening selection and availability', () => {
  it('deduplicates numeric/string IDs without losing sanitary blocks', () => {
    expect(uniqueHits([{ id: 1, digemid_blocked: true }, { id: '1', digemid_blocked: false }, { id: 2 }, { name: 'unknown' }])).toEqual([{ id: '1', digemid_blocked: true }, { id: 2, digemid_blocked: false }]);
  });
  it('does not merge different products sharing an active ingredient', () => {
    expect(uniqueHits([{ id: 1, name: 'A' }, { id: 2, name: 'A' }])).toHaveLength(2);
  });
  it('removes repeated wording while keeping distinct warnings', () => {
    expect(uniqueText([' Precaución ', 'precaucion', 'Otra alerta'])).toEqual(['precaucion', 'Otra alerta']);
  });
  it('excludes expired, blocked and quarantined lots and uses valid FEFO', () => {
    const lots = [{ ...good, qty_available: 100, expiry_date: '2020-01-01' }, { ...good, status: 'digemid' }, { ...good, quality_status: 'cuarentena' }, good];
    expect(validatedProduct(product, lots, day).product).toMatchObject({ stock: 5, lot: 'AP-03', expiry: '2027-01-01' });
  });
  it('respects lower server availability and refuses invalid or missing stock', () => {
    expect(validatedProduct({ ...product, stock: 2 }, [good], day).product.stock).toBe(2);
    for (const stock of [0, -1, NaN, undefined]) expect(validatedProduct({ ...product, stock }, [good], day).reason).toBeTruthy();
  });
  it('refuses missing lots, invalid quantities and product alerts', () => {
    expect(validatedProduct(product, [], day).reason).toBeTruthy();
    expect(validatedProduct(product, null, day).reason).toBeTruthy();
    expect(validatedProduct(product, [{ ...good, qty_available: 'bad' }], day).reason).toBeTruthy();
    expect(validatedProduct({ ...product, digemidAlert: true }, [good], day).reason).toMatch(/alerta/);
  });
  it('does not label a whole family as stocked due to a shared first word', () => {
    expect(unlistedReferences([{ nom_prod: 'Amoxicilina 500', num_regsan: 'R-1' }, { nom_prod: 'Amoxicilina 250', num_regsan: 'R-2' }], [{ name: 'Amoxicilina 500', num_regsan: 'R-1' }])).toHaveLength(1);
  });
});
