import assert from "node:assert/strict";
import { IMPORT_TEMPLATE, decodeCsvBytes, parseItemImport, plainNumber } from "../src/itemsCalc.ts";

// the shipped template is clean
let r = parseItemImport(IMPORT_TEMPLATE);
assert.deepEqual(r.errors, []); assert.equal(r.rows.length, 4); assert.deepEqual(r.warnings, []);
assert.equal(r.rows[1].openingMilli, 25_500);

// common column names are understood, so quantities are no longer silently dropped
r = parseItemImport("Item Code,Item Name,UOM,Selling Price,Quantity,Cost Price\r\nAPL,Apple,litre,1000,12,600\r\n");
assert.deepEqual(r.errors, []); assert.equal(r.rows[0].openingMilli, 12_000); assert.equal(r.rows[0].openingUnitCost, 600); assert.equal(r.rows[0].unit, "litre"); assert.deepEqual(r.warnings, []);

// no quantity column at all: the user is told
r = parseItemImport("code,name,price,type\r\nA,Alpha,100,stock\r\nB,Beta,200,service\r\n");
assert.equal(r.errors.length, 0); assert.equal(r.warnings.length, 1); assert.match(r.warnings[0], /no quantity column.*1 stock item/);
// some blank, some zero
r = parseItemImport("code,name,price,opening_qty,opening_unit_cost\r\nA,Alpha,100,,\r\nB,Beta,200,0,\r\nC,Gamma,300,5,\r\n");
assert.deepEqual(r.errors, []); assert.match(r.warnings.join("|"), /2 stock item\(s\) have no quantity.*A, B/); assert.match(r.warnings.join("|"), /valued at 0: C/);
assert.equal(r.rows[1].openingMilli, 0, "a quantity of 0 is accepted and means no opening stock");
// unused columns are reported
r = parseItemImport("code,name,price,opening_qty,opening_unit_cost,supplier\r\nA,Alpha,100,5,50,Acme\r\n");
assert.match(r.warnings.join("|"), /"supplier".*ignored/);

// a list exported from Msingi can be imported again (on_hand and average_cost are understood, stock_value is quietly ignored)
r = parseItemImport("code,name,barcode,category,type,unit,price,price_includes_vat,vat,reorder_level,on_hand,average_cost,stock_value\r\nAPL,Apple,,Fruit,stock,litre,1000,yes,standard,5,12,600,7200\r\n");
assert.deepEqual(r.errors, []); assert.deepEqual(r.warnings, []); assert.equal(r.rows[0].openingMilli, 12_000); assert.equal(r.rows[0].openingUnitCost, 600);

// numbers
assert.equal(plainNumber("1,000"), 1000); assert.equal(plainNumber("1 250 000"), 1250000); assert.equal(plainNumber("2,500,000.5"), 2500000.5); assert.equal(plainNumber("25.5"), 25.5);
assert.throws(() => plainNumber("25,5"), /unclear.*25\.5/); assert.throws(() => plainNumber("TSh 100"), /not a number/); assert.throws(() => plainNumber("-5"), /not a number/);
r = parseItemImport("code,name,price,opening_qty,opening_unit_cost\r\nA,Alpha,1000,\"1,000\",\"2,800\"\r\nB,Beta,500,25,5\r\n");
assert.equal(r.rows[0].openingMilli, 1_000_000); assert.equal(r.rows[0].openingUnitCost, 2800);
r = parseItemImport("code,name,price,opening_qty\r\nA,Alpha,100,\"25,5\"\r\n");
assert.match(r.errors[0], /Row 2.*A.*unclear/);
r = parseItemImport("code,name,price\r\nA,Alpha,\"TSh 1,000\"\r\nB,Beta,\r\n");
assert.equal(r.errors.length, 2); assert.match(r.errors[0], /price for A/);

// Excel quirks: sep= line, semicolons, title rows above the header, byte-order mark
r = parseItemImport("sep=;\r\ncode;name;price;opening_qty;opening_unit_cost\r\nA;Alpha;100;5;40\r\n");
assert.deepEqual(r.errors, []); assert.equal(r.rows[0].openingMilli, 5000);
r = parseItemImport("My shop stock list\r\n\r\nCode,Name,Price,Qty\r\nA,Alpha,100,5\r\nB,Beta,x,2\r\n");
assert.equal(r.rows.length, 1); assert.match(r.errors[0], /Row 5/, "line numbers match the file, counting the title rows");
r = parseItemImport("﻿code,name,price\r\nA,Alpha,100\r\n"); assert.deepEqual(r.errors, []);
r = parseItemImport("Stock list\r\ncode;name;price;opening_qty\r\nA;Alpha;100;5\r\n"); assert.deepEqual(r.errors, []); assert.equal(r.rows[0].openingMilli, 5000, "semicolons are found even with a title line");
// missing required columns still stop with a clear message
assert.match(parseItemImport("name,price\r\nA,1\r\n").errors[0], /"code" column/);

// bytes: UTF-8 as is; Excel's ANSI "CSV (Comma delimited)" decodes as Windows-1252
assert.equal(decodeCsvBytes(new TextEncoder().encode("Café – naïve")), "Café – naïve");
assert.equal(decodeCsvBytes(new Uint8Array([0x43, 0x61, 0x66, 0xe9])), "Café");
console.log("items import tests passed");
