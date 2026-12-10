import assert from 'node:assert/strict';
import { test } from 'node:test';
import { parseCsv, tableRows } from './csv.mjs';

test('quoted fields keep their commas, quotes and line breaks', () => {
  assert.deepEqual(parseCsv('a,"b,c",d\n"say ""hi""",x\r\n"two\nlines",y\n'), [
    ['a', 'b,c', 'd'],
    ['say "hi"', 'x'],
    ['two\nlines', 'y'],
  ]);
});

test('a memo stored as JSON in a reference cell stays one cell', () => {
  const line = 'out,USDC,0.30,"{""v"":1,""t"":""seal"",""walrus"":""5gfTeInYUh6b6bJIYd8Ss5fd5Vy9EMLj8bQj9fzvda4""}",76407407';
  assert.deepEqual(parseCsv(line)[0], ['out', 'USDC', '0.30', '{"v":1,"t":"seal","walrus":"5gfTeInYUh6b6bJIYd8Ss5fd5Vy9EMLj8bQj9fzvda4"}', '76407407']);
});

test('the table is the lines above the first blank line, where the totals start', () => {
  const text = 'direction,amount\nout,1.25\nout,"0,80"\n\nentries,2\ntotal_out,2.05\n';
  assert.deepEqual(tableRows(text), [
    ['direction', 'amount'],
    ['out', '1.25'],
    ['out', '0,80'],
  ]);
  assert.deepEqual(tableRows('a,b\n1,2'), [['a', 'b'], ['1', '2']]);
});
