const assert = require('node:assert/strict');
const lib = require('../lib.js');
for (const bad of [null, [], {}, { settings: {} }, { settings: [] }, { memories: {} },
  { memories: [{ key: 'x' }] }, { settings: { prompts: [null] } },
  { settings: { enabled: 'false' }, memories: [] }, { settings: { snippets: [{ name: 'x' }] } }]) {
  assert.throws(() => lib.validateBackup(bad));
}
const valid = lib.validateBackup({ settings: lib.migrateSettings({}), memories: [] });
assert.deepEqual(valid.memories, []);
assert.equal(valid.settings.enabled, true);
assert.deepEqual(lib.validateBackup({ memories: [] }), { memories: [] });
assert.equal(lib.validateBackup({ settings: { systemPrompt: 'legacy' } }).settings.prompts[0].text, 'legacy');
const legacy = [{ key: 'a', value: '1' }, { key: 'b', value: '2' }, { id: 'legacy-memory-0', key: 'c', value: '3' }];
const migrated = lib.cleanMemories(legacy);
assert.equal(new Set(migrated.map(m => m.id)).size, 3);
assert.deepEqual(lib.cleanMemories(legacy), migrated);
assert.deepEqual(lib.cleanMemories([...migrated].reverse()), [...migrated].reverse());
assert.equal(lib.hasLegacyKeys({ chipsInline: false }), true);
assert.equal(lib.hasLegacyKeys({ starterSeeded: false }), true);
assert.equal(new Set(Array.from({length: 1000}, () => lib.newId())).size, 1000);
assert.deepEqual(lib.looseJson('prefix {"x":"keep,]",} suffix'), {x: 'keep,]'});
assert.deepEqual(lib.looseJson('[1,2,]'), [1,2]);
assert.equal(lib.stripContext('before ' + lib.MARKER_START + '\nsecret\n' + lib.MARKER_END + '\nhello'), 'before hello');
console.log('Audit data regression tests passed');
