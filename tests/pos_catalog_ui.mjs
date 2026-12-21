// Cashier POS catalog and item sheet, calmer and easier to scan: prices are blue and medium weight (not heavy black), "From" sits
// above the price, the item sheet has no explanation paragraphs, options and drinks are compact, and quantity + Add share one row.
// Source checks plus a real render of the row. The cart / stock logic is covered by the other POS tests and is not touched here.
import assert from 'node:assert/strict';
import { createRequire } from 'node:module';
import { readFileSync } from 'node:fs';
import { loadTs } from './_load_ts.mjs';

const read = (p) => readFileSync(p, 'utf8').replace(/\r\n/g, '\n');

// ---------------------------------------------------------------- 1. the product row
{
  const require = createRequire(import.meta.url);
  const React = require('react');
  const { renderToStaticMarkup } = require('react-dom/server');
  const rnw = require('react-native-web');
  const { PosProductRow } = loadTs('src/features/pos/PosProductRow.tsx', {
    'react-native': rnw,
    '@react-native-vector-icons/ionicons': { __esModule: true, default: () => null },
    '@/components/GlyphIcon': { GlyphIcon: () => null },
  });
  const text = (item, cartQuantity = 0) => renderToStaticMarkup(React.createElement(PosProductRow, { item, cartQuantity, onPress() {} })).replace(/<[^>]+>/g, '|').replace(/\|+/g, '|');
  const base = { product: { id: 'p', name: 'Beef Curry', sku: 'BC', product_category: 'meals', selling_price: 88, sell_in_pos: true }, quantity_on_hand: 25 };
  assert.match(text({ ...base, variants: [{ selling_price: 88 }, { selling_price: 98 }] }), /Beef Curry\|From\|₱88(?![\d.])\|Available: 25 pcs/, '"From" above the cheapest price');
  const single = text({ ...base, variants: [{ selling_price: 30 }] });
  assert.match(single, /₱30(?![\d.])/);
  assert.doesNotMatch(single, /From/, 'one price: no "From"');
  assert.match(text(base, 2), /×2\|.*₱88(?![\d.])/, 'the quantity badge sits before the price');
  assert.match(text({ ...base, quantity_on_hand: 0 }), /Out of stock/);
  // every option out (server sellable quantity) or unavailable = the product is out, even when quantity_on_hand is not 0
  const allOut = text({ ...base, variants: [{ selling_price: 48, sellable_quantity: 0 }, { selling_price: 40, unavailable: true }] });
  assert.match(allOut, /Out of stock/, 'all options out: greyed out with "Out of stock"');
  assert.doesNotMatch(text({ ...base, variants: [{ selling_price: 48, sellable_quantity: 0 }, { selling_price: 40, sellable_quantity: 3 }] }), /Out of stock/, 'one option left: still sellable');
  const outMarkup = renderToStaticMarkup(React.createElement(PosProductRow, { item: { ...base, variants: [{ selling_price: 48, sellable_quantity: 0 }] }, cartQuantity: 0, onPress() {} }));
  assert.doesNotMatch(outMarkup, /role="button"/, 'an all-out product cannot be opened');

  const row = read('src/features/pos/PosProductRow.tsx');
  assert.ok(row.includes("price: { color: managerColors.royalBlue, fontFamily: 'Inter_600SemiBold', fontSize: 15 }"), 'blue, medium weight');
  assert.doesNotMatch(row, /price: \{[^}]*Inter_700Bold/, 'no heavy black price');
  console.log('1. product row: ok');
}

// ---------------------------------------------------------------- 2. category pills instead of the funnel
{
  const pos = read('app/(cashier)/cashier/pos.tsx');
  assert.ok(pos.includes('options={CATEGORY_CHIPS}') && pos.includes('keepSelectedVisible'));
  assert.doesNotMatch(pos, /ListFiltersSheet/, 'no product filter sheet: category stays as pills');
  // one funnel beside the search box, for the stock only (in stock by default, out of stock, all products)
  assert.ok(pos.includes("<FilterIconButton count={stockFilter === 'all' ? 0 : 1} onPress={() => setStockFilterOpen(true)} />"), 'stock funnel, badge when not the default');
  assert.ok(pos.includes('POS_STOCK_FILTER_OPTIONS.map((option) =>') && pos.includes('setStockFilter(option.value);'), 'the sheet lists the stock choices');
  // the search row (search + funnel) is above the pills, on the phone layout and the tablet split
  assert.equal((pos.match(/<View style=\{styles\.searchWrap\}>\{searchField\}<\/View>/g) ?? []).length, 2);
  console.log('2. pills: ok');
}

// ---------------------------------------------------------------- 3. the item sheet
{
  const sheet = read('src/features/pos/PosItemSheet.tsx');
  assert.doesNotMatch(sheet, /One stock deduction per item|Prefer \{|A drink chosen here|Included in the meal price|Out of stock cannot be selected/, 'no explanation paragraphs');
  assert.doesNotMatch(sheet, /qtyCard|Subtotal|subtotalValue/, 'the subtotal card is gone: the total is on the Add button');
  assert.ok(sheet.includes("const addLabel = quantity > 0 && remaining > 0 ? `Add · ${formatMoney(subtotal)}` : 'Add';") && sheet.includes('label={addLabel}'), 'Add shows what it adds');
  assert.match(
    sheet,
    /style=\{\[styles\.actionRow, addStacked && styles\.actionRowStacked\]\}[\s\S]{0,260}<View style=\{\[styles\.stepperPill, addStacked && styles\.stepperPillStacked\]\}>/,
    'stepper and Add share a row (Add goes under it only when the amount cannot fit beside it)',
  );
  assert.ok(sheet.includes('Choose an option') && sheet.includes('Choose a drink') && sheet.includes('Included in price'));
  assert.ok(sheet.includes("name=\"cafe-outline\"") && sheet.includes('styles.drinkChip'), 'drinks are compact chips');
  assert.ok(sheet.includes("optionPriceSelected: { color: managerColors.royalBlue"), 'option prices in blue when chosen');
  // behaviour that must not change
  assert.match(sheet, /canAdd = remaining > 0 && quantity > 0 && \(!needsDrink \|\| selectedDrink !== null\)/);
  assert.match(sheet, /onAdd\(selectedVariant, quantity, selectedDrink \?/);
  assert.doesNotMatch(sheet, /Maximum available quantity selected/, 'no sentence at the limit (the + button is off); the card component has none either');
  assert.doesNotMatch(read('src/features/pos/PosProductCard.tsx'), /Maximum available quantity selected/);
  assert.doesNotMatch(sheet, /No more stock available\./, 'no out-of-stock sentence (Add and + are already off)');
  assert.match(sheet, /disabled=\{out\}/, 'an out-of-stock drink cannot be picked');
  assert.match(sheet, /disabled=\{blocked\}/, 'an unavailable or out-of-stock option cannot be picked');
  assert.match(sheet, /const note = unavailable \? 'Unavailable' : outOfStock \? 'Out of stock' : 'Max in order';/, 'two reasons, two notes');
  assert.match(sheet, /\{blocked \? note : formatMoney\(variant\.selling_price\)\}/, 'the note replaces the price');
  assert.match(sheet, /blocked && styles\.optionOut/, 'a blocked option is greyed out');
  assert.match(sheet, /blocked && \(unavailable \|\| outOfStock \? styles\.optionPriceOut : styles\.optionPriceLimit\)/, 'only out of stock is red');
  assert.ok(sheet.includes("optionPriceOut: { color: '#B91C1C'") && sheet.includes("optionPriceLimit: { color: '#92400E'"), 'red vs amber');
  // the stock-only limits come from the same cart-limit rule with an empty order (no new stock math)
  const posScreen = read('app/(cashier)/cashier/pos.tsx');
  assert.match(posScreen, /withCartLimits\(inventory\.data \?\? \[\], stockContext, \[\]\)/, 'stock-only = the cart rule with an empty order');
  assert.match(posScreen, /stockOnlyItem=\{activeSheetItem \? stockOnlyInventory\.get\(activeSheetItem\.product\.id\) \?\? null : null\}/);
  assert.match(sheet, /\{soldOut && itemOutOfStock && onCorrectStock \?/, 'View branch inventory only for real out of stock');
  console.log('3. item sheet: ok');
}

// ---------------------------------------------------------------- 4. item sheet: out-of-stock options (real render)
// An option with nothing more to add (counting the cart) is greyed out and cannot be picked. Instead of its price it says
// "Out of stock" (red) when the stock alone allows none, or "Max in order" (amber) when the order already holds what is
// left. Opening picks the first option that can still be added; when none can, nothing is selected and Add is off.
{
  const require = createRequire(import.meta.url);
  const React = require('react');
  const { renderToStaticMarkup } = require('react-dom/server');
  const rnw = require('react-native-web');
  let selected = null;
  let effects = [];
  let stateIndex = 0;
  const { PosItemSheet } = loadTs('src/features/pos/PosItemSheet.tsx', {
    // useState #0 is the selected option; the first effect is the one that picks it when the sheet opens
    react: { ...React,
      useState: (initial) => {
        const i = stateIndex++;
        return [i === 0 ? selected : initial, (v) => { if (i === 0) selected = typeof v === 'function' ? v(selected) : v; }];
      },
      useEffect: (fn) => { effects.push(fn); },
      useRef: (v) => ({ current: v }),
    },
    'react-native': rnw,
    '@react-native-vector-icons/ionicons': { __esModule: true, default: () => null },
    '@/components/dashboard/useMeasuredWidth': { useMeasuredWidth: () => ({ ref: null, onLayout() {}, width: 360 }) },
    '@/components/dashboard/ManagerActionButton': {
      ManagerActionButton: (p) => React.createElement('button', { disabled: p.disabled }, p.label),
    },
    '@/components/dashboard/ManagerBottomSheet': { ManagerBottomSheet: (p) => React.createElement('div', null, p.children) },
    '@/features/products/CategoryIcon': { CategoryIcon: () => null },
  });
  const open = (item, cart = new Map(), extra = {}) => {
    selected = null;
    const props = { item, quantityByVariant: cart, onAdd() {}, onClose() {}, onCorrectStock() {}, ...extra };
    effects = []; stateIndex = 0;
    renderToStaticMarkup(React.createElement(PosItemSheet, props));
    effects[0]();
    effects = []; stateIndex = 0;
    const html = renderToStaticMarkup(React.createElement(PosItemSheet, props));
    return { html, text: html.replace(/<[^>]+>/g, '|').replace(/\|+/g, '|') };
  };
  const product = { id: 'p', name: 'Any Veggie', sku: 'ANY-VEGGIE', product_category: 'meals', selling_price: 48 };
  const rice = { id: 'r', name: 'With Rice', selling_price: 48, max_quantity: 0 };
  const viand = { id: 'v', name: 'Viand Only', selling_price: 40, max_quantity: 3 };

  let view = open({ product, quantity_on_hand: 5, variants: [rice] });
  assert.equal(selected, null, 'every option out: nothing selected');
  assert.match(view.text, /ANY-VEGGIE · Out of stock\|Choose an option\|With Rice\|Out of stock\|/, 'red note instead of the price');
  assert.match(view.html, /aria-disabled="true"/, 'the option cannot be picked');
  assert.match(view.html, /<button disabled="">Add<\/button>/, 'Add is off and shows no amount');
  assert.match(view.text, /View branch inventory/, 'really out: the way to the stock is offered');
  assert.match(view.html, /aria-label="With Rice, out of stock"/);
  // react-native-web renders each color as its own atomic class: compare the classes of the two notes
  const noteColor = (html, label) => html.match(new RegExp(`class="[^"]*(r-color-[\\w-]+)[^"]*">${label}<`))?.[1];
  const redNote = noteColor(view.html, 'Out of stock');
  assert.ok(redNote, 'the out-of-stock note has its (red) color');
  // the same with the stock-only limits passed (as the POS screen does)
  view = open({ product, quantity_on_hand: 5, variants: [rice] }, new Map(), { stockOnlyItem: { product, quantity_on_hand: 5, variants: [rice] } });
  assert.match(view.text, /ANY-VEGGIE · Out of stock\|.*With Rice\|Out of stock\|/);

  view = open({ product, quantity_on_hand: 5, variants: [rice, viand] });
  assert.equal(selected, 'v', 'opens on the option that is in stock');
  assert.match(view.text, /ANY-VEGGIE · 3 available\|.*With Rice\|Out of stock\|Viand Only\|₱40(?![.\d])\|/);

  // the order already holds all that is left: blocked too, but it is not out of stock
  const rice2 = { ...rice, max_quantity: 2 };
  const stockOnly = { product, quantity_on_hand: 5, variants: [rice2] };
  view = open({ product, quantity_on_hand: 5, variants: [rice2] }, new Map([['r', 2]]), { stockOnlyItem: stockOnly });
  assert.equal(selected, null, 'the cart already holds every one: nothing to add');
  assert.match(view.text, /ANY-VEGGIE · Max in order\|Choose an option\|With Rice\|Max in order\|/, 'Max in order, not Out of stock');
  assert.doesNotMatch(view.text, /Out of stock/);
  assert.match(view.html, /aria-label="With Rice, maximum already in the order"/);
  assert.match(view.html, /<button disabled="">Add<\/button>/, 'Add is still off');
  assert.doesNotMatch(view.text, /View branch inventory/, 'a full order is not a stock problem');
  assert.ok(noteColor(view.html, 'Max in order'), 'the note has a color');
  assert.notEqual(noteColor(view.html, 'Max in order'), redNote, 'Max in order is not red');
  // without the stock-only limits the sheet falls back to: something in the order and stock on the server = Max in order
  view = open({ product, quantity_on_hand: 5, variants: [rice2] }, new Map([['r', 2]]));
  assert.match(view.text, /With Rice\|Max in order\|/);
  // the stock alone allows none even though the order also holds some: Out of stock wins
  view = open({ product, quantity_on_hand: 0, variants: [rice2] }, new Map([['r', 2]]), { stockOnlyItem: { product, quantity_on_hand: 0, variants: [rice] } });
  assert.match(view.text, /ANY-VEGGIE · Out of stock\|.*With Rice\|Out of stock\|/);

  // a product without options (its cart key is null), the order holds all of it
  view = open({ product, quantity_on_hand: 4, max_quantity: 4 }, new Map([[null, 4]]), { stockOnlyItem: { product, quantity_on_hand: 4, max_quantity: 4 } });
  assert.match(view.text, /ANY-VEGGIE · Max in order\|/);
  assert.doesNotMatch(view.text, /View branch inventory/);
  view = open({ product, quantity_on_hand: 0, max_quantity: 0 }, new Map(), { stockOnlyItem: { product, quantity_on_hand: 0, max_quantity: 0 } });
  assert.match(view.text, /ANY-VEGGIE · Out of stock\|/);
  assert.match(view.text, /View branch inventory/);

  // drinks: Coke is held by the order (stock-only allows 2), Sprite has no stock at all
  const meal = { id: 'm', name: 'Meal + Drink', selling_price: 99, max_quantity: 1,
    drink_options: [{ id: 'coke', name: 'Coke', max_quantity: 2 }, { id: 'sprite', name: 'Sprite', max_quantity: 0 }, { id: 'tea', name: 'Iced Tea', max_quantity: 1 }] };
  const mealStock = { ...meal, drink_options: [{ id: 'coke', name: 'Coke', max_quantity: 2 }, { id: 'sprite', name: 'Sprite', max_quantity: 0 }, { id: 'tea', name: 'Iced Tea', max_quantity: 1 }] };
  view = open({ product, quantity_on_hand: 5, variants: [meal] }, new Map([['m', 2]]), {
    quantityByLine: new Map([['m:coke', 2]]),
    stockOnlyItem: { product, quantity_on_hand: 5, variants: [mealStock] },
  });
  assert.equal(selected, 'm', 'Iced Tea is still left, so the option can be picked');
  assert.match(view.text, /Coke\|Max in order\|/);
  assert.match(view.text, /Sprite\|Out of stock\|/);
  assert.match(view.html, /aria-label="Coke, maximum already in the order"/);
  assert.match(view.html, /aria-label="Sprite, out of stock"/);
  assert.match(view.html, /aria-label="Drink: Iced Tea"/);

  view = open({ product, quantity_on_hand: 5, variants: [{ ...rice, name: 'With Drink', unavailable: true }, viand] });
  assert.match(view.text, /With Drink\|Unavailable\|/, 'an unavailable option keeps its own note');
  assert.equal(selected, 'v');
  console.log('4. item sheet out-of-stock options: ok');
}

console.log('pos_catalog_ui: ALL PASS');
