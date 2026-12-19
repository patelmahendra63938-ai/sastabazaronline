import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { buildNimbusBookingAmounts } from '../lib/nimbuspost/booking-amounts.ts';

const order = { subtotal: '400.00', shipping_charge: '71.00', cod_charge: '35.99', grand_total: '506.99', tax_amount: '19.05' };
const item = { quantity: 1, unit_price: '400.00', line_total: '400.00', gst_rate: 5 };
const simulate = ({ qty, price, tax_rate }) => {
  const taxable = Math.round(price * qty * 100);
  return (taxable + Math.ceil(taxable * tax_rate / 100 - 1e-9)) / 100;
};
test('SBZ-2026-946050: preserves exact COD and maps verified V2 charges and included GST', () => {
  const { itemAmounts, orderFields } = buildNimbusBookingAmounts(order, [item], true);
  assert.deepEqual(orderFields, { order_amount: 506.99, order_collectable_amount: 506.99, org_charges: { shipping_charges: 71, cod_charges: 35.99, other_charges: 0, discount_amount: 0, tax_amount: 19.05 } });
  assert.deepEqual(itemAmounts, [{qty: 1, price: 380.95, tax_rate: 5}]);
  assert.equal(simulate(itemAmounts[0]), 400);
});
test('prepaid: no collectable amount, shipping included', () => {
  const { orderFields } = buildNimbusBookingAmounts({...order, cod_charge: 0, grand_total: 471}, [item], false);
  assert.equal(orderFields.order_amount, 471);
  assert.equal('order_collectable_amount' in orderFields, false);
});
test('persisted discounts already in item totals are not deducted again', () => {
  const { orderFields, itemAmounts } = buildNimbusBookingAmounts({...order, subtotal: 350, grand_total: 456.99, discount_amount: 50}, [{...item, line_total: 350, unit_price: 350}], true);
  assert.equal(orderFields.org_charges.discount_amount, 0);
  assert.equal(simulate(itemAmounts[0]), 350);
  assert.equal(orderFields.order_collectable_amount, 456.99);
});
test('genuine residual order-level discount mapped once', () => {
  const { orderFields } = buildNimbusBookingAmounts({...order, subtotal: 350, grand_total: 456.99}, [item], true);
  assert.equal(orderFields.org_charges.discount_amount, 50);
});
test('multiple units and rate: preserves quantity and authoritative amount', () => {
  const { itemAmounts, orderFields } = buildNimbusBookingAmounts({subtotal: 1180, shipping_charge: 0, cod_charge: 0, grand_total: 1180}, [{quantity: 3, line_total: 1180, gst_rate: 18}], false);
  assert.equal(itemAmounts[0].qty, 3);
  assert.equal(simulate(itemAmounts[0]), 1180);
  assert.equal(orderFields.order_amount, 1180);
});
test('fractional paise and free shipping use declared authoritative total', () => {
  const { orderFields } = buildNimbusBookingAmounts({subtotal: 333.33, shipping_charge: 0, cod_charge: 0, grand_total: 333.33}, [{quantity: 3, line_total: 333.33, gst_rate: 5}], true);
  assert.equal(orderFields.order_collectable_amount, 333.33);
  assert.equal(orderFields.org_charges.shipping_charges, 0);
});
test('legacy COD charge residual only when field missing', () => {
  const {orderFields} = buildNimbusBookingAmounts({...order, cod_charge: null}, [item], true);
  assert.equal(orderFields.org_charges.cod_charges, 35.99);
});
test('invalid totals, invalid quantity, and zero COD fail closed', () => {
  assert.throws(() => buildNimbusBookingAmounts({...order, grand_total: 507.99}, [item], true), /reconcile/);
  assert.throws(() => buildNimbusBookingAmounts(order, [{...item, quantity: 0}], true), /quantity/);
  assert.throws(() => buildNimbusBookingAmounts(order, [{quantity: 1}], true), /missing item price/);
  assert.throws(() => buildNimbusBookingAmounts({subtotal: 0, grand_total: 0}, [{...item, line_total: 0}], true), /positive/);
});
test('GST-free line has no extra tax', () => {
  const {itemAmounts} = buildNimbusBookingAmounts({...order, tax_amount: 0}, [{...item, gst_rate: 0}], true);
  assert.equal(itemAmounts[0].price, 400);
  assert.equal(itemAmounts[0].tax_rate, 0);
});
test('booking source retains local duplicate guard, single POST and 409 recovery', () => {
  const src = readFileSync(new URL('../actions/shipping.ts', import.meta.url), 'utf8');
  const booking = src.slice(src.indexOf('export async function pushOrderToNimbusPost('));
  const post = booking.indexOf('const response = await fetch');
  assert.ok(booking.indexOf('if (existingShipment)') < post);
  assert.ok(booking.indexOf('buildNimbusBookingAmounts(') < post);
  assert.equal((booking.match(/method: 'POST'/g) || []).length, 1);
  assert.ok(booking.includes('response.status === 409 || isAlreadyExistsNimbusError'));
  assert.ok(booking.includes('recoverExistingNimbusShipment('));
});
