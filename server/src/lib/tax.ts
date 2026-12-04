export type TaxMode = 'INCLUSIVE' | 'EXCLUSIVE';
export type DiscountType = 'PERCENTAGE' | 'FIXED_PAISE';

export interface DiscountInput {
  type: DiscountType;
  value: number; // Percentage (0-95) or paise
}

export interface LineItemPricingInput {
  listedPricePaise: number;
  quantity: number;
  taxMode: TaxMode;
  gstRateBps: number; // e.g. 1800 = 18.00%
  discount?: DiscountInput | null;
}

export interface LineItemPricingResult {
  listedPricePaise: number;
  quantity: number;
  subtotalPaise: number;
  discountPaise: number;
  taxableValuePaise: number;
  gstPaise: number;
  finalTotalPaise: number;
  taxMode: TaxMode;
  gstRateBps: number;
}

/**
 * Computes auditable Indian GST breakdown in integer paise.
 * Supports both tax-inclusive (e.g. Rs.399 inclusive of 18% GST) and tax-exclusive pricing.
 */
export function calculateLineItemPricing(input: LineItemPricingInput): LineItemPricingResult {
  const qty = Math.max(1, Math.floor(input.quantity));
  const unitPrice = Math.max(0, Math.round(input.listedPricePaise));
  const subtotalPaise = unitPrice * qty;

  let discountPaise = 0;
  if (input.discount && subtotalPaise > 0) {
    if (input.discount.type === 'PERCENTAGE') {
      const pct = Math.min(100, Math.max(0, input.discount.value));
      discountPaise = Math.round((subtotalPaise * pct) / 100);
    } else {
      discountPaise = Math.min(subtotalPaise, Math.max(0, Math.round(input.discount.value)) * qty);
    }
  }

  const netAfterDiscount = Math.max(0, subtotalPaise - discountPaise);
  const rateBps = Math.max(0, Math.round(input.gstRateBps));

  let taxableValuePaise: number;
  let gstPaise: number;
  let finalTotalPaise: number;

  if (input.taxMode === 'INCLUSIVE') {
    // Final payable is the netAfterDiscount; extract base taxable value and GST
    finalTotalPaise = netAfterDiscount;
    taxableValuePaise = Math.round((finalTotalPaise * 10000) / (10000 + rateBps));
    gstPaise = finalTotalPaise - taxableValuePaise;
  } else {
    // Tax-exclusive: add GST on top of netAfterDiscount
    taxableValuePaise = netAfterDiscount;
    gstPaise = Math.round((taxableValuePaise * rateBps) / 10000);
    finalTotalPaise = taxableValuePaise + gstPaise;
  }

  return {
    listedPricePaise: unitPrice,
    quantity: qty,
    subtotalPaise,
    discountPaise,
    taxableValuePaise,
    gstPaise,
    finalTotalPaise,
    taxMode: input.taxMode,
    gstRateBps: rateBps,
  };
}

export function aggregateOrderTotals(items: LineItemPricingResult[]) {
  return items.reduce(
    (acc, item) => ({
      subtotalPaise: acc.subtotalPaise + item.subtotalPaise,
      discountPaise: acc.discountPaise + item.discountPaise,
      taxableValuePaise: acc.taxableValuePaise + item.taxableValuePaise,
      gstPaise: acc.gstPaise + item.gstPaise,
      totalPaise: acc.totalPaise + item.finalTotalPaise,
    }),
    {
      subtotalPaise: 0,
      discountPaise: 0,
      taxableValuePaise: 0,
      gstPaise: 0,
      totalPaise: 0,
    },
  );
}
