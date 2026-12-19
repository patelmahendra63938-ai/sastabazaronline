/**
 * NimbusPost Partner API v2: https://api-v2.nimbuspost.com/docs/reference/v2
 * Website prices are GST-inclusive and already reflect applied offers.
 * NimbusPost expects tax-exclusive unit prices and buyer charges in org_charges.
 * order_amount explicitly declares the authoritative total (including rounding).
 */
type Money = number | string | null | undefined;
interface BookingOrder {
  subtotal?: Money;
  shipping_charge?: Money;
  cod_charge?: Money;
  grand_total?: Money;
  total_amount?: Money;
  tax_amount?: Money;
}
interface BookingItem {
  quantity?: Money;
  unit_price?: Money;
  line_total?: Money;
  gst_rate?: Money;
}

function paise(value: Money, field: string): number {
  if (value == null || value === '') throw new Error(`NimbusPost: missing ${field}.`);
  const amount = Number(value);
  const rounded = Math.round((amount + Number.EPSILON) * 100);
  if (!Number.isFinite(amount) || amount < 0 || !Number.isSafeInteger(rounded)) {
    throw new Error(`NimbusPost: invalid ${field}.`);
  }
  return rounded;
}

export function buildNimbusBookingAmounts(order: BookingOrder, items: BookingItem[], isCod: boolean) {
  const total = paise(order.grand_total ?? order.total_amount, 'grand total');
  const subtotal = paise(order.subtotal, 'subtotal');
  const shipping = paise(order.shipping_charge ?? 0, 'shipping charge');
  // Historical orders may have included a COD fee without a persisted cod_charge.
  const cod = order.cod_charge == null && isCod
    ? Math.max(0, total - subtotal - shipping)
    : paise(order.cod_charge ?? 0, 'COD charge');

  if (isCod && total === 0) throw new Error('NimbusPost: COD grand total must be positive.');
  if (Math.abs(total - subtotal - shipping - cod) > 1) {
    throw new Error('NimbusPost: order total does not reconcile with subtotal and buyer charges.');
  }

  if (items.length === 0) throw new Error('NimbusPost: no product items.');
  let itemGross = 0;
  const itemAmounts = items.map((item) => {
    const qty = Number(item.quantity);
    if (!Number.isSafeInteger(qty) || qty < 1 || qty > 9999) {
      throw new Error('NimbusPost: invalid item quantity.');
    }
    if (item.line_total == null && (item.unit_price == null || item.unit_price === '')) {
      throw new Error('NimbusPost: missing item price.');
    }
    const gross = item.line_total == null
      ? paise(Number(item.unit_price) * qty, 'item line total')
      : paise(item.line_total, 'item line total');
    itemGross += gross;
    const taxRate = Number(item.gst_rate ?? 0);
    if (!Number.isFinite(taxRate) || taxRate < 0) throw new Error('NimbusPost: invalid GST rate.');
    // Reverse the inclusive line total using NimbusPost's ceiling-to-paisa rule.
    // Keep full per-unit precision for quantities that do not divide evenly.
    const inclusiveTax = Math.ceil(gross * taxRate / (100 + taxRate) - 1e-9);
    const taxable = Math.max(0, gross - inclusiveTax);
    return { qty, price: taxable / 100 / qty, tax_rate: taxRate };
  });
  // Product-level offers/coupons already appear in line_total. Only a remaining
  // order-level reduction belongs here; never subtract discount_amount again.
  if (itemGross + 1 < subtotal) {
    throw new Error('NimbusPost: item totals do not reconcile with order subtotal.');
  }
  const remainingDiscount = Math.max(0, itemGross - subtotal);
  const charges = {
    shipping_charges: shipping / 100,
    cod_charges: cod / 100,
    other_charges: 0,
    discount_amount: remainingDiscount / 100,
    ...(order.tax_amount != null ? { tax_amount: paise(order.tax_amount, 'order tax') / 100 } : {}),
  };
  return {
    itemAmounts,
    orderFields: {
      order_amount: total / 100,
      org_charges: charges,
      ...(isCod ? { order_collectable_amount: total / 100 } : {}),
    },
  };
}
