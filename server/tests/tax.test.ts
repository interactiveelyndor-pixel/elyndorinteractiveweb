import { describe, expect, it } from 'vitest';
import { aggregateOrderTotals, calculateLineItemPricing } from '../src/lib/tax.js';

describe('Indian GST & Discount Pricing Engine', () => {
  it('extracts GST accurately for tax-inclusive Rs.399 (18% GST)', () => {
    const res = calculateLineItemPricing({
      listedPricePaise: 39900,
      quantity: 1,
      taxMode: 'INCLUSIVE',
      gstRateBps: 1800,
    });
    expect(res.finalTotalPaise).toBe(39900);
    expect(res.taxableValuePaise + res.gstPaise).toBe(39900);
    expect(res.taxableValuePaise).toBe(33814);
    expect(res.gstPaise).toBe(6086);
  });

  it('adds GST on top for tax-exclusive pricing', () => {
    const res = calculateLineItemPricing({
      listedPricePaise: 50000,
      quantity: 1,
      taxMode: 'EXCLUSIVE',
      gstRateBps: 1800,
    });
    expect(res.taxableValuePaise).toBe(50000);
    expect(res.gstPaise).toBe(9000);
    expect(res.finalTotalPaise).toBe(59000);
  });

  it('applies percentage discount before GST extraction', () => {
    const res = calculateLineItemPricing({
      listedPricePaise: 40000,
      quantity: 1,
      taxMode: 'INCLUSIVE',
      gstRateBps: 1800,
      discount: { type: 'PERCENTAGE', value: 25 },
    });
    expect(res.discountPaise).toBe(10000);
    expect(res.finalTotalPaise).toBe(30000);
    expect(res.taxableValuePaise + res.gstPaise).toBe(30000);
  });

  it('aggregates multiple line items accurately', () => {
    const a = calculateLineItemPricing({
      listedPricePaise: 39900,
      quantity: 1,
      taxMode: 'INCLUSIVE',
      gstRateBps: 1800,
    });
    const b = calculateLineItemPricing({
      listedPricePaise: 10000,
      quantity: 2,
      taxMode: 'EXCLUSIVE',
      gstRateBps: 1800,
    });
    const totals = aggregateOrderTotals([a, b]);
    expect(totals.totalPaise).toBe(39900 + 23600);
    expect(totals.taxableValuePaise + totals.gstPaise).toBe(totals.totalPaise);
  });
});
