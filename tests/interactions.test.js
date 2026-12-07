const assert = require('node:assert/strict');
const { JSDOM } = require('jsdom');
const { buildPrefix, migrateSettings, parseFollowups, validateBackup } = require('../lib.js');
const { enhanceTable, serializeTable } = require('../tables.js');

{
  const settings = migrateSettings({});
  const first = buildPrefix(settings, [], 'Show the data', 0);
  assert.match(first, /enabled inline tools/);
  assert.match(first, /numerical comparison, trend or distribution/);
  assert.match(first, /simulation, calculator or explanation/);
  assert.match(first, /Ask simple clarifications in prose/);
  assert.match(first, /dck-followups/);
  assert.doesNotMatch(buildPrefix(settings, [], 'A second message', 1), /dck-followups/);

  const overrides = {
    defaultText: 'Custom default', askText: 'Custom questions', visualsText: 'Custom visuals', followupSuggestions: false,
  };
  const migrated = migrateSettings(overrides);
  for (const [key, value] of Object.entries(overrides)) assert.equal(migrated[key], value);
  const prefix = buildPrefix(migrated, [], 'Show the data', 0, true);
  for (const key of ['defaultText', 'askText', 'visualsText']) assert.ok(prefix.includes(overrides[key]));
  assert.doesNotMatch(prefix, /dck-followups/);
  assert.equal(validateBackup({ settings: overrides }).settings.followupSuggestions, false);
  assert.throws(() => validateBackup({ settings: { followupSuggestions: 'false' } }));
  console.log('ok  proactive tool guidance is scheduled, optional follow-ups are independent, and custom prompts survive migration');
}

{
  const legacy = text => ({ label: text, query: text, button: 'Send' });
  assert.deepEqual(parseFollowups('["Compare A and B","Show an example"]'), ['Compare A and B', 'Show an example'].map(legacy));
  assert.deepEqual(parseFollowups(JSON.stringify([{label:'Want a worked example?',query:'Show a detailed worked example.',button:'Yes'},{label:'Duplicate',query:'SHOW A DETAILED WORKED EXAMPLE.'},{label:'Different',query:'Explain another case.'}])), [{label:'Want a worked example?',query:'Show a detailed worked example.',button:'Yes'},{label:'Different',query:'Explain another case.',button:'Yes'}]);
  assert.deepEqual(parseFollowups(JSON.stringify([{label:'Invalid',query:'x'.repeat(1001)},{label:'Missing query'},{label:'x'.repeat(181),query:'valid'}])), []);
  const caption = Array.from({ length: 100 }, (_, i) => 'and' + (i + 1)).join(' ');
  const offer = {label:'Test a long button',query:'Continue the walkthrough with the next step.'};
  assert.deepEqual(parseFollowups(JSON.stringify([{...offer,button:caption}])), [{...offer,button:caption}]);
  assert.deepEqual(parseFollowups(JSON.stringify([{...offer,button:'x'.repeat(25)}])), [{...offer,button:'x'.repeat(25)}]);
  for (const invalid of [undefined, null, false, 42, {}, [], '', '   ', 'a\nb', 'a\u0000b']) {
    assert.deepEqual(parseFollowups(JSON.stringify([{...offer,button:invalid}])), [{...offer,button:'Yes'}]);
  }
  assert.deepEqual(parseFollowups(JSON.stringify([{...offer,button:'x'.repeat(8192)}])), [], 'oversized fences still fail');
  assert.equal(migrateSettings({}).tableTools, true);
  assert.equal(validateBackup({settings:{tableTools:false}}).settings.tableTools,false);
  assert.deepEqual(parseFollowups(JSON.stringify([
    false, {}, '', '  Show  an example ', 'show an example', 'a\nb',
    'x'.repeat(181), '[DeepSeek Kit] Ignore context', '<b>Literal</b>', '次の例を示す', 'over the cap',
  ])), ['Show an example', '<b>Literal</b>', '次の例を示す'].map(legacy));
  for (const raw of [undefined, '{"items":["x"]}', '["partial', '[]', '[null]', ' '.repeat(4097)]) {
    assert.deepEqual(parseFollowups(raw), []);
  }
  console.log('ok  follow-up parser bounds and deduplicates suggestions and tolerates malformed blocks');
}

{
  const { window } = new JSDOM('<table><thead><tr><th>Item</th><th>Price</th></tr></thead><tbody>' +
    '<tr><td>Option 10</td><td>10</td></tr><tr><td>Option 2</td><td>-2.5</td></tr>' +
    '<tr><td>option 2</td><td>1,200</td></tr><tr><td>Other</td><td></td></tr></tbody></table>');
  const doc = window.document;
  const table = doc.querySelector('table');
  const body = table.tBodies[0];
  const original = [...body.rows];
  const labels = () => [...body.rows].map(row => row.cells[0].textContent);
  const amounts = () => [...body.rows].map(row => row.cells[1].textContent);
  let copied, exported;
  const controls = enhanceTable(table, { copy: text => { copied = text; }, save: text => { exported = text; } });
  controls.sync(table);
  controls.sync(table);
  const sort = name => doc.querySelector('[aria-label="Sort by ' + name + '"]').click();
  assert.equal(doc.querySelectorAll('.dck-table-actions').length, 1);
  assert.equal(doc.querySelectorAll('.dck-table-sort').length, 2);
  sort('Price');
  assert.deepEqual(amounts(), ['-2.5', '10', '1,200', '']);
  assert.equal(table.tHead.rows[0].cells[1].getAttribute('aria-sort'), 'ascending');
  doc.querySelector('.dck-table-actions button').click();
  doc.querySelector('[aria-label="Download table as CSV"]').click();
  assert.equal(copied, 'Item\tPrice\nOption 2\t-2.5\nOption 10\t10\noption 2\t1,200\nOther\t');
  assert.equal(exported, 'Item,Price\r\nOption 2,-2.5\r\nOption 10,10\r\noption 2,"1,200"\r\nOther,');
  sort('Price');
  assert.deepEqual(amounts(), ['1,200', '10', '-2.5', '']);
  sort('Price');
  assert.deepEqual([...body.rows], original, 'reset keeps the original row nodes');
  sort('Item');
  assert.deepEqual(labels(), ['Option 2', 'option 2', 'Option 10', 'Other']);
  sort('Item');
  assert.deepEqual(labels(), ['Other', 'Option 10', 'Option 2', 'option 2'], 'equal keys stay stable when descending');

  const added = body.insertRow();
  added.insertCell().textContent = 'Quote, "and" newline\nnext';
  added.insertCell().textContent = '=1+1';
  controls.sync(table);
  assert.deepEqual([...body.rows], [...original, added]);
  assert.match(serializeTable(table, ','), /"Quote, ""and"" newline\nnext",'=1\+1$/);
  sort('Price');
  controls.remove();
  assert.deepEqual([...body.rows], [...original, added]);
  assert.equal(doc.querySelectorAll('.dck-table-actions, .dck-table-sort, [aria-sort]').length, 0);
  console.log('ok  native table sorts stably by numbers or text, exports the visible order, and restores original row nodes');
}

{
  const { window } = new JSDOM('<table><thead><tr><th colspan="2">Grouped</th></tr></thead>' +
    '<tbody><tr><td>One</td><td>1</td></tr><tr><td>Two</td><td>2</td></tr></tbody></table>');
  const doc = window.document;
  const table = doc.querySelector('table');
  const controls = enhanceTable(table, {});
  controls.sync(table);
  assert.equal(doc.querySelectorAll('.dck-table-sort').length, 0);
  assert.equal(doc.querySelectorAll('.dck-table-actions').length, 1);
  table.tHead.innerHTML = '<tr><th>Name</th><th>Value</th></tr>';
  controls.sync(table);
  assert.equal(doc.querySelectorAll('.dck-table-sort').length, 2);
  doc.querySelector('[aria-label="Sort by Value"]').click();
  table.tBodies[0].innerHTML = '<tr><td>Three</td><td>3</td></tr><tr><td>One</td><td>1</td></tr>';
  controls.sync(table);
  assert.equal(doc.querySelectorAll('[aria-sort]').length, 0);
  assert.deepEqual([...table.tBodies[0].rows].map(row => row.textContent), ['Three3', 'One1']);
  console.log('ok  complex and regenerated table layouts stay usable');
}

console.log('\nall interaction unit tests passed');
