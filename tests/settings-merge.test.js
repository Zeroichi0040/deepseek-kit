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
console.log('settings merge regression tests passed');
