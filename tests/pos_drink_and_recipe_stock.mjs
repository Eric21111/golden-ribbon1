// A recipe line and the chosen drink may be the same inventory product. confirm_sale sums those
// units. The POS limit has to use that combined need, or the cashier can add a sale the server rejects.
import assert from 'node:assert/strict';

import { loadTs } from './_load_ts.mjs';

const { buildStockContext, cartUsage, findShortages, maxAdditional, maxLineQuantity, withCartLimits } = loadTs(
  'src/features/pos/posAvailability.ts',
);

const coke = 'coke';
const royal = 'royal';
const rice = 'rice';
const meal = 'meal';
const plain = 'plain';
const variant = 'with-rice';

function mealItem(cokeStock, recipeQty = 1) {
  return {
    product: { id: meal, name: 'Meal' },
    quantity_on_hand: 10,
    variants: [{ id: variant, name: 'With Rice', selling_price: 85, sellable_quantity: cokeStock }],
    stock_uses: {
      product: [{ ingredient_product_id: rice, quantity: 1 }],
      variants: {
        [variant]: [
          { ingredient_product_id: rice, quantity: 1 },
          { ingredient_product_id: coke, quantity: recipeQty },
        ],
      },
      drinks: { [variant]: [coke, royal] },
      ingredient_stock: { [rice]: 10, [coke]: cokeStock, [royal]: 8 },
      ingredient_names: { [rice]: 'Rice', [coke]: 'Coke', [royal]: 'Royal' },
    },
  };
}

function context(cokeStock, recipeQty = 1, extra = []) {
  return buildStockContext([mealItem(cokeStock, recipeQty), ...extra]);
}

const same = { product_id: meal, variant_id: variant, drink_product_id: coke };

// 5 Coke. Each meal uses 1 from the recipe and 1 as the drink, so 2 meals fit and 3 do not.
{
  const ctx = context(5);
  assert.deepEqual([...cartUsage(ctx, [{ ...same, quantity: 1 }])], [[rice, 1], [coke, 2]]);
  assert.equal(maxAdditional(ctx, [], meal, variant, coke), 2);
  assert.deepEqual(findShortages(ctx, [{ ...same, quantity: 2 }]), []);
  assert.equal(findShortages(ctx, [{ ...same, quantity: 3 }])[0].needed, 6);
  const [limited] = withCartLimits([mealItem(5)], ctx, []);
  assert.equal(limited.variants[0].drink_options.find((option) => option.id === coke).max_quantity, 2);
}

// Recipe and drink use different products: the limit is the smaller of the two stocks.
{
  const separate = {
    ...mealItem(5),
    stock_uses: {
      ...mealItem(5).stock_uses,
      variants: { [variant]: [{ ingredient_product_id: rice, quantity: 1 }] },
    },
  };
  const ctx = buildStockContext([separate]);
  assert.equal(maxAdditional(ctx, [], meal, variant, coke), 5);
  assert.equal(maxAdditional(ctx, [], meal, variant, royal), 8);
  assert.deepEqual([...cartUsage(ctx, [{ product_id: meal, variant_id: variant, quantity: 1, drink_product_id: royal }])], [
    [rice, 1],
    [royal, 1],
  ]);
}

// Coke already in the cart counts against the combined need.
{
  const bottled = {
    product: { id: coke, name: 'Coke' },
    quantity_on_hand: 5,
    variants: [],
  };
  const ctx = context(5, 1, [bottled]);
  const cart = [{ product_id: coke, variant_id: null, quantity: 1 }];
  assert.equal(maxAdditional(ctx, cart, meal, variant, coke), 2);
  assert.equal(maxLineQuantity(ctx, [...cart, { ...same, quantity: 2 }], meal, variant, coke), 2);
  assert.equal(maxAdditional(ctx, [{ product_id: coke, variant_id: null, quantity: 4 }], meal, variant, coke), 0);
}

// Half a Coke in the recipe plus one Coke as the drink is 1.5 per meal.
{
  const ctx = context(3, 0.5);
  assert.equal(maxAdditional(ctx, [], meal, variant, coke), 2);
  assert.equal(maxAdditional(context(1, 0.5), [], meal, variant, coke), 0);
}

// One Coke cannot cover a meal that needs two. Zero Coke covers none.
{
  assert.equal(maxAdditional(context(1), [], meal, variant, coke), 0);
  assert.equal(maxAdditional(context(0), [], meal, variant, coke), 0);
}

// No drink, and a product with no recipe, keep the previous limits.
{
  const solo = {
    product: { id: plain, name: 'Plain' },
    quantity_on_hand: 4,
    variants: [],
    stock_uses: {
      product: [{ ingredient_product_id: rice, quantity: 2 }],
      variants: {},
      drinks: {},
      ingredient_stock: { [rice]: 9 },
      ingredient_names: { [rice]: 'Rice' },
    },
  };
  assert.equal(maxAdditional(buildStockContext([solo]), [], plain, null), 4);
  const legacy = { product: { id: 'snack', name: 'Snack' }, quantity_on_hand: 6, variants: [] };
  assert.equal(maxAdditional(buildStockContext([legacy]), [], 'snack', null), 6);
  assert.deepEqual(findShortages(buildStockContext([legacy]), []), []);
}

console.log('pos_drink_and_recipe_stock: ALL PASS');
