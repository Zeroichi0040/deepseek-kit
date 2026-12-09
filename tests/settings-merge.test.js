const assert = require('node:assert/strict');
const { migrateSettings, mergeSettingsEdits } = require('../lib.js');
const clone = v => JSON.parse(JSON.stringify(v));
const base = migrateSettings({
  prompts: [{id:'a',name:'A',text:'original A'},{id:'b',name:'B',text:'original B'}],
  snippets: [{id:'x',name:'X',text:'original X'}]
});
const local = clone(base), remote = clone(base);
local.prompts[0].text = 'local A';
remote.prompts[1].text = 'remote B';
local.snippets.unshift({id:'y',name:'Y',text:'local Y'});
remote.snippets[0].text = 'remote X';
local.drawerOrganization.prompts.collapsed = ['General'];
remote.drawerOrganization.snippets.categories = ['Work'];
const merged = mergeSettingsEdits(base, local, remote);
assert.deepEqual(merged.prompts.map(p=>p.text), ['local A','remote B']);
assert.deepEqual(merged.snippets.map(s=>s.text), ['local Y','remote X']);
assert.deepEqual(merged.drawerOrganization.prompts.collapsed,['General']);
assert.deepEqual(merged.drawerOrganization.snippets.categories,['Work']);
remote.prompts[0].text = 'conflicting A';
local.showSummary = false;
const conflicts = [];
const conflict = mergeSettingsEdits(base, local, remote, key=>conflicts.push(key));
assert.deepEqual(conflicts,['prompts']);
assert.equal(conflict.prompts[0].text,'conflicting A');
assert.equal(conflict.showSummary,false);
// A storage round trip may return the same object keys in a different order.
// Only a changed value should make the first edit conflict.
for (const [key, field, value] of [['prompts', 'enabled', false], ['snippets', 'text', 'first edit']]) {
  const mine = clone(base), stored = clone(base);
  mine[key][0][field] = value;
  stored[key][0] = Object.fromEntries(Object.entries(stored[key][0]).reverse());
  const saved = mergeSettingsEdits(base, mine, stored, assert.fail);
  assert.deepEqual(saved, mine);

  stored[key][0].name = 'Changed in another tab';
  const conflicts = [];
  const rejected = mergeSettingsEdits(base, mine, stored, key => conflicts.push(key));
  assert.deepEqual(conflicts, [key]);
  assert.deepEqual(rejected[key], stored[key]);
}
// A deleted or concurrently modified item cannot discard an unrelated edit.
for (const key of ['prompts', 'snippets']) {
  const start = migrateSettings({[key]: [{id:'one', text:'first'}, {id:'two', text:'second'}]});
  const mine = clone(start), theirs = clone(start);
  mine[key][0].text = 'stale edit';
  mine[key][1].text = 'keep this edit';
  mine[key].unshift({id:'new', text:'new'});
  theirs[key].shift();
  theirs[key].push({id:'remote', text:'remote'});
  const conflicts = [];
  const result = mergeSettingsEdits(start, mine, theirs, key => conflicts.push(key));
  assert.deepEqual(conflicts, [key]);
  assert.deepEqual(result[key].map(row => row.id), ['new', 'two', 'remote']);
  assert.equal(result[key][1].text, 'keep this edit');
}
{
  const mine = clone(base), theirs = clone(base);
  mine.drawerOrganization.prompts.order = ['b', 'a'];
  mine.drawerOrganization.prompts.collapsed.push('Local');
  theirs.drawerOrganization.prompts.collapsed.push('Remote');
  theirs.prompts[0].enabled = false;
  const result = mergeSettingsEdits(base, mine, theirs);
  assert.deepEqual(result.drawerOrganization.prompts.order, ['b', 'a']);
  assert.deepEqual(result.drawerOrganization.prompts.collapsed, ['Remote', 'Local']);
  assert.equal(result.prompts[0].enabled, false);
  theirs.drawerOrganization.prompts.order = ['a', 'b'];
  const conflicts = [];
  const raced = mergeSettingsEdits(base, mine, theirs, key => conflicts.push(key));
  assert.deepEqual(conflicts, ['prompts order']);
  assert.deepEqual(raced.drawerOrganization.prompts.order, ['a', 'b']);
}
{
  const mine = clone(base), theirs = clone(base);
  mine.prompts.reverse();
  theirs.prompts[0].enabled = false;
  const result = mergeSettingsEdits(base, mine, theirs);
  assert.deepEqual(result.prompts.map(row => row.id), ['b', 'a']);
  assert.equal(result.prompts[1].enabled, false);
}
const legacy = {systemPrompt:'old', prompts:[{id:'legacy-prompt-0',text:'custom'}]};
assert.deepEqual(migrateSettings(legacy), migrateSettings(legacy));
console.log('settings merge regression tests passed');
