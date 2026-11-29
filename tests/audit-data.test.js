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
const duplicatePrompts = [
  { id: 'same', name: 'A', text: 'a' },
  { id: 'same', name: 'B', text: 'b' },
  ...['default', 'ask', 'visuals'].map(id => ({ id, name: id, text: id })),
  { id: 'legacy-prompt-1', name: 'existing', text: 'keep' },
  { name: 'missing', text: 'm' },
];
const duplicateSnippets = [{ id: 's', name: 'A', text: 'a' }, { id: 's', name: 'B', text: 'b' }, { name: 'C', text: 'c' }];
const imported = lib.validateBackup({ settings: { prompts: duplicatePrompts, snippets: duplicateSnippets } }).settings;
assert.equal(new Set(imported.prompts.map(p => p.id)).size, duplicatePrompts.length);
assert.equal(new Set(imported.snippets.map(p => p.id)).size, duplicateSnippets.length);
assert.ok(imported.prompts.every(p => !['default', 'ask', 'visuals'].includes(p.id)));
assert.equal(imported.prompts[0].id, 'same');
assert.equal(imported.prompts[5].id, 'legacy-prompt-1');
assert.equal(imported.snippets[0].id, 's');
assert.deepEqual(lib.cleanPrompts(duplicatePrompts), imported.prompts);
assert.deepEqual(lib.cleanSnippets(duplicateSnippets), imported.snippets);
assert.deepEqual(lib.cleanPrompts([...imported.prompts].reverse()), [...imported.prompts].reverse());
assert.deepEqual(lib.cleanSnippets([...imported.snippets].reverse()), [...imported.snippets].reverse());
console.log('Audit data regression tests passed');
