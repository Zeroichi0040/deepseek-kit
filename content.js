/* DeepSeek Kit - local-only, no network calls, no request patching.
 * It edits the text in your message box (and optionally hides its own inserted block in the chat view).
 * Pure logic lives in lib.js and everything that knows DeepSeek's markup lives in site.js; both load first. */
(function () {
  'use strict';

  const {
    BUILTIN_DEFAULT_PROMPT, VISUALS_PROMPT, ASK_PROMPT, askPromptText, cleanMemories, visualsPromptText, VARIABLES, migrateSettings, hasLegacyKeys, validateBackup, tokens, applyVariables, shouldInject,
    buildPrefix, summarize, describeSummary, memoryLabel, alreadyHasContext, stripContext, slashQuery, continueList,
    cleanSnippetName, filterSnippets, searchSnippets, describeSchedule, insertAt, defaultPromptText, newId,
    langFromClass, detectBlock, suggestFilename, uniqueName, makeZip,
    resolveCount, addCounts, pruneCounts, MARKER_START, parseFollowups, sameStoredValue,
  } = globalThis.DCK_LIB;
  const SITE = globalThis.DCK_SITE;
  const VIS = globalThis.DCK_VIS;
  const MD = globalThis.DCK_MD;
  const ASK = globalThis.DCK_ASK;
  const TABLES = globalThis.DCK_TABLES;

  // ---------- Extension runtime ----------
  const store = chrome.storage.local;
  // Every write goes through here so a failure (full storage, extension reloaded under an open tab) is told to you.
  const storage = { error: '', lastToast: 0 };
  function storageFailed(msg) {
    storage.error = String(msg || 'unknown error');
    if (Date.now() - storage.lastToast > 10000) {
      storage.lastToast = Date.now();
      toast('Could not save your changes (' + storage.error + '). If you reloaded the extension, reload this page.');
    }
    logEvent('Storage error: ' + storage.error);
  }
  function storeSet(obj) {
    try {
      store.set(obj, () => {
        const e = typeof chrome !== 'undefined' && chrome.runtime && chrome.runtime.lastError;
        if (e) storageFailed(e.message); else storage.error = '';
      });
    } catch (e) { storageFailed(e && e.message); }
  }
  // Where the Kit button lives: docked on one side edge, at a fraction of the window height.
  const FAB_DEFAULT = { side: 'right', y: 0.62 };
  let fabPos = { side: FAB_DEFAULT.side, y: FAB_DEFAULT.y };
  function cleanFab(v) {
    if (!v || typeof v !== 'object') return { side: FAB_DEFAULT.side, y: FAB_DEFAULT.y };
    const y = Number(v.y);
    return { side: v.side === 'left' ? 'left' : 'right', y: isFinite(y) ? Math.min(0.97, Math.max(0.03, y)) : FAB_DEFAULT.y };
  }
  const diag = { events: [], stripped: 0, started: Date.now() };
  function logEvent(msg) {
    diag.events.push({ t: new Date(), msg: msg });
    if (diag.events.length > 30) diag.events.shift();
  }
  let settings = migrateSettings({});
  let memories = [];
  const clone = value=>JSON.parse(JSON.stringify(value));
  let noteBase=[], settingsBase=null, noteSaves=0;
  const ui = { drawer: null, strip: null, tab: 'prompts', editingId: null, editingSnippetId: null, editingMemory: null, categoryEdit: null, dragPrompt: null, settingsOpen: null, helpOpen: null, search: '', memorySearch: '', showAllVars: false, preview: null, diagAll: false, diagEvents: false };
  let bypass = false; // true while we dispatch our own Enter
  let counts = {}; // messages sent per chat path, saved so a page refresh does not forget them
  let newChatCount = 0; // messages sent from the new-chat screen ("/") before the page moves to the chat's own URL
  let lastPath = location.pathname;

  function getCount(path) {
    return path === '/' ? newChatCount : resolveCount(counts, path);
  }

  // The counters are shared by every open tab, so a tab never stores its own copy of them. It stores increments:
  // pendingAdds waits to be saved, inflightAdds is being saved right now, and the stored copy plus both is what this
  // tab shows (counts). Saving is read-add-write, one at a time inside this tab (countQueue) and across tabs (a Web
  // Lock), so two tabs sending in the same chat each add 1 and two tabs on different chats each keep their entry.
  // Reset all bumps countEpoch: a save that was already reading when it happened sees the new epoch and writes nothing.
  let pendingAdds = {};
  let pendingFresh = {}; // chats whose very first messages these are: no earlier message to assume (see resolveCount)
  let inflightAdds = {};
  let inflightFresh = {};
  let countEpoch = 0; // bumped by this tab's Reset all: a save already reading must write nothing
  let countGen = ''; // which Reset all the counters belong to (stored beside them, so every tab sees a reset)
  let countQueue = Promise.resolve();
  const lastError = () => typeof chrome !== 'undefined' && chrome.runtime && chrome.runtime.lastError;
  function storeGet(keys) {
    return new Promise((resolve, reject) => {
      try {
        store.get(keys, (r) => { const e = lastError(); if (e) reject(new Error(e.message)); else resolve(r); });
      } catch (e) { reject(e); }
    });
  }
  function storePut(obj) {
    return new Promise((resolve, reject) => {
      try {
        store.set(obj, () => { const e = lastError(); if (e) reject(new Error(e.message)); else { storage.error = ''; resolve(); } });
      } catch (e) { reject(e); }
    });
  }
  function withCountLock(fn) {
    try {
      if (navigator.locks && navigator.locks.request) return navigator.locks.request('dck_counts', fn);
    } catch (e) { /* no Web Locks here: tabs are then only ordered by the storage itself */ }
    return fn();
  }
  // A chat with no stored count starts at 1 (it already has messages) unless these are its first messages.
  const startOf = (fresh) => (k) => (fresh[k] ? 0 : resolveCount({}, k));
  function viewOf(stored) {
    return pruneCounts(addCounts(addCounts(stored, inflightAdds, startOf(inflightFresh)), pendingAdds, startOf(pendingFresh)), 300);
  }
  function queueCounts(op) {
    countQueue = countQueue.then(() => withCountLock(op)).catch((e) => storageFailed(e && e.message));
    return countQueue;
  }
  async function flushCounts() {
    if (!Object.keys(pendingAdds).length) return;
    const epoch = countEpoch;
    const gen = countGen;
    const mine = pendingAdds;
    const mineFresh = pendingFresh;
    pendingAdds = {}; pendingFresh = {};
    inflightAdds = mine; inflightFresh = mineFresh;
    try {
      const r = await storeGet(['dck_counts', 'dck_counts_gen']);
      if (epoch !== countEpoch) return;
      if ((r && r.dck_counts_gen || '') !== gen) { // another tab did Reset all after these messages were counted here
        countGen = (r && r.dck_counts_gen) || '';
        pendingAdds = {}; pendingFresh = {};
        inflightAdds = {}; inflightFresh = {};
        counts = viewOf(r && r.dck_counts);
        return;
      } // Reset all happened while reading: these increments belong to counts that were just wiped
      const merged = pruneCounts(addCounts(r && r.dck_counts, mine, startOf(mineFresh)), 300);
      await storePut({ dck_counts: merged });
      if (epoch === countEpoch) { inflightAdds = {}; inflightFresh = {}; counts = viewOf(merged); }
    } catch (e) {
      if (epoch === countEpoch) { // keep them for the next save
        pendingAdds = addCounts(mine, pendingAdds);
        pendingFresh = Object.assign({}, mineFresh, pendingFresh);
      }
      throw e;
    } finally {
      if (epoch === countEpoch) { inflightAdds = {}; inflightFresh = {}; }
    }
  }
  // fresh: the chat is brand new (its first message(s) came from the new-chat screen)
  function addCount(path, n, fresh) {
    if (path === '/') { newChatCount += n; return; }
    const has = Object.prototype.hasOwnProperty.call(counts, path);
    const v = (has ? Number(counts[path]) || 0 : fresh ? 0 : resolveCount(counts, path)) + n;
    delete counts[path]; // re-insert so the most recent chats stay at the end
    counts[path] = v;
    pendingAdds[path] = (pendingAdds[path] || 0) + n;
    if (fresh) pendingFresh[path] = true;
    queueCounts(flushCounts);
  }
  function resetCounts() {
    countEpoch++;
    newChatCount = 0;
    counts = {};
    pendingAdds = {}; pendingFresh = {};
    inflightAdds = {}; inflightFresh = {};
    countGen = newId();
    const gen = countGen;
    queueCounts(() => storePut({ dck_counts: {}, dck_counts_gen: gen }));
  }
  // A change to the stored counters made by another tab (or echoed back from this one). Reset all stores an empty
  // object, which then clears them here too (what this tab has not saved yet is kept).
  function adoptCounts(stored) {
    counts = viewOf(stored);
  }

  function kitVersion() {
    try { return chrome.runtime.getManifest().version; } catch (e) { return 'unknown'; }
  }

  function load() {
    return new Promise((resolve) => {
      const done = (r) => {
        r = r && typeof r === 'object' ? r : {};
        fabPos = cleanFab(r.dck_fab);
        settings = migrateSettings(r.dck_settings);
        settingsBase=clone(settings);
        memories = cleanMemories(r.dck_memories);
        noteBase=clone(memories);memoryReviewed=XM.xmReviewed(r.dck_memory_reviewed);
        const dirty = hasLegacyKeys(r.dck_settings);
        countGen = typeof r.dck_counts_gen === 'string' ? r.dck_counts_gen : '';
        counts = r.dck_counts && typeof r.dck_counts === 'object' && !Array.isArray(r.dck_counts) ? r.dck_counts : {};
        if (dirty) save(); // write the migrated shape back once
        resolve();
      };
      try {
        store.get(['dck_settings', 'dck_memories', 'dck_counts', 'dck_counts_gen', 'dck_fab', 'dck_memory_reviewed'], (r) => {
          const e = typeof chrome !== 'undefined' && chrome.runtime && chrome.runtime.lastError;
          if (e) storage.error = e.message;
          done(r);
        });
      } catch (e) { storage.error = String((e && e.message) || e); done({}); }
    });
  }
  // Every save carries a fresh tag. Other tabs see the tag change and reload; this tab recognises its own tags and ignores them.
  const myRevs = [];
  function rememberRev(rev){
    myRevs.push(rev);if(myRevs.length>20)myRevs.shift();
  }
  // Staged snapshots describe successive user edits, not successful writes. Keep
  // each transaction until storage acknowledges it so a failed save can be retried
  // by the next save without losing changes to unrelated notes or settings.
  const noteQueue = [];
  let noteDrainRunning = false;
  let pendingSaveError = '';
  async function drainNoteQueue() {
    if (noteDrainRunning) return;
    noteDrainRunning = true;
    let attemptedLength;
    try {
      while (noteQueue.length) {
        // A later edit may shrink a snapshot that previously exceeded quota.
        // Replay failed edits in order, then persist their combined result once.
        const batch = pendingSaveError ? noteQueue.slice() : [noteQueue[0]];
        attemptedLength = batch.length;
        const write = async () => {
          const r = await storeGet(['dck_memories','dck_memory_reviewed','dck_settings']);
          let merged = cleanMemories(r.dck_memories);
          let mergedSettings = r.dck_settings ? migrateSettings(r.dck_settings) : null;
          for (const op of batch) {
            merged = op.replaceNotes ? op.desired : XM.mergeMemoryEdits(op.base, op.desired, merged, e => toast(e.message));
            mergedSettings = op.replaceSettings || !mergedSettings ? op.nextSettings
              : XM.mergeSettingsEdits(op.previousSettings, op.nextSettings, mergedSettings,
                  key => toast('Concurrent edit to ' + key + ' - reopen the item and try again'));
          }
          const rev = batch.at(-1).rev;
          const resetReview = batch.some(op => op.resetReview);
          rememberRev(rev);
          await storePut({dck_settings:mergedSettings,dck_memories:merged,dck_rev:rev,...(resetReview?{dck_memory_reviewed:[]}: {})});
          pendingSaveError = '';
          noteQueue.splice(0, batch.length);
          noteSaves = noteQueue.length;
          if (!noteSaves) {
            const changed = !sameStoredValue(memories, merged);
            const settingsChanged = !sameStoredValue(settings, mergedSettings);
            if(settingsChanged)settings=mergedSettings;
            settingsBase=clone(mergedSettings);
            if(changed)memories=merged;
            noteBase=clone(merged);
            memoryReviewed=resetReview?[]:XM.xmReviewed(r.dck_memory_reviewed);
            if (changed) xmStripDraft();
            if (changed || settingsChanged) refreshStoredEdits();
          }
        };
        if (navigator.locks?.request) await navigator.locks.request('dck_notes', write);
        else await write();
      }
    } catch(e) {
      storageFailed(e.message);
      pendingSaveError = storage.error;
      // Retain the failed operation and any later edits. Do not spin if storage
      // remains unavailable. The next explicit save resumes the queue.
      toast('Could not save (' + storage.error + '). Unsaved edits retained in this tab - make another save to retry before reloading.');
    } finally {
      noteDrainRunning = false;
      // A save requested during the failed write also counts as a retry.
      if (noteQueue.length > attemptedLength) void drainNoteQueue();
    }
  }
  function save(replaceNotes=false,resetReview=false,replaceSettings=false) {
    const rev=newId();
    const base=clone(noteBase), nextSettings=clone(settings), previousSettings=settingsBase||{};
    settingsBase=clone(nextSettings);
    const old=new Map(base.map(n=>[n.id,n]));
    for(const n of memories)if(old.has(n.id)&&!sameStoredValue(n, old.get(n.id)))n.memoryRev=newId();
    const desired=cleanMemories(clone(memories));noteBase=clone(desired);
    noteQueue.push({rev,base,desired,nextSettings,previousSettings,replaceNotes,resetReview,replaceSettings});
    noteSaves=noteQueue.length;
    void drainNoteQueue();
  }
  // Without this, a tab opened earlier keeps its old copy of your notes and overwrites newer ones on its next save.
  function listenForOtherTabs() {
    try {
      if (!chrome.storage.onChanged) return;
      chrome.storage.onChanged.addListener((changes, area) => {
        if (area !== 'local') return;
        if (changes.dck_counts_gen) {
          const g = changes.dck_counts_gen.newValue || '';
          if (g !== countGen) {
            countEpoch++; countGen = g; newChatCount = 0;
            pendingAdds = {}; pendingFresh = {}; inflightAdds = {}; inflightFresh = {};
            adoptCounts(changes.dck_counts?.newValue);
          }
        }
        if (changes.dck_counts) adoptCounts(changes.dck_counts.newValue);
        if(changes.dck_memory_reviewed)memoryReviewed=XM.xmReviewed(changes.dck_memory_reviewed.newValue);
        if (!changes.dck_rev || myRevs.indexOf(changes.dck_rev.newValue) >= 0) return;
        const s = changes.dck_settings;
        const m = changes.dck_memories;
        if (s && s.newValue && !noteSaves) {settings=migrateSettings(s.newValue);settingsBase=clone(settings);}
        if (m && Array.isArray(m.newValue) && !noteSaves) {memories=cleanMemories(m.newValue);noteBase=clone(memories);xmStripDraft();}
        refreshStoredEdits();
        logEvent('Updated from another tab');
      });
    } catch (e) { logEvent('Could not watch for changes from other tabs'); }
  }
  function refreshStoredEdits() {
    if (!xmEnabled()) xmCancel(); else if (!settings.memoryAutoSave) xmAuto = null;
    ui.dragPrompt = null;
    applyFold();
    // Editors hold unsaved DOM values. Their Save/Delete handlers recheck the
    // current record, and closing the editor rebuilds the drawer from storage.
    if (!ui.drawer?.querySelector('.dck-item-overlay')) render();
    syncAll();
    refreshAll(true);
    if (settings.showInjected === false) scheduleStrip([document.body]);
  }
  function commit(replaceNotes=false,resetReview=false,replaceSettings=false) {
    if(!xmEnabled())xmCancel();else if(!settings.memoryAutoSave)xmAuto=null;
    if(!sameStoredValue(noteBase, memories))xmStripDraft();
    save(replaceNotes,resetReview,replaceSettings);
    applyFold(); // keeps the reasoning fold in step with the On switch and the Collapse reasoning setting
    refreshAll(true);
    if (settings.enabled && settings.showInjected === false) scheduleStrip([document.body]);
  }

  // A new chat lives at "/" until the first message creates /a/chat/s/<id>. Carry the count over only if a message
  // was really sent from "/"; opening an existing chat from there must not reset that chat's count.
  setInterval(() => {
    const p = location.pathname;
    if (p !== lastPath) {
      if(xmAuto&&xmAuto.bound&&p!==xmAuto.bound)xmAutoStop('chat changed');
      if (lastPath === '/' && p !== '/') {
        if (newChatCount > 0) addCount(p, newChatCount, true);
        newChatCount = 0;
      }
      lastPath = p;
      for (const [key, entry] of askPending) if (entry.path !== p) askPending.delete(key);
    }
    if (!document.hidden) refreshAll(false); // nothing to lay out in a background tab
  }, 500);

  const getComposer = () => SITE.composer();

  function setNativeValue(el, value) {
    const setter = Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype, 'value').set;
    setter.call(el, value);
    el.dispatchEvent(new Event('input', { bubbles: true }));
  }

  function selectionText() {
    try { return String(window.getSelection() || '').slice(0, 4000); } catch (e) { return ''; }
  }

  function chatCount() {
    return getCount(location.pathname);
  }

  function ctxFor(count) {
    return { now: new Date(), messageNumber: count + 1, selection: selectionText() };
  }

  function toast(msg) {
    let t = document.getElementById('dck-toast');
    if (!t) {
      t = document.createElement('div');
      t.id = 'dck-toast';
      document.body.appendChild(t);
    }
    t.textContent = msg;
    t.style.display = 'block';
    clearTimeout(toast._h);
    toast._h = setTimeout(() => (t.style.display = 'none'), 2800);
  }

  function insertContext(force) {
    const el = getComposer();
    if (!el) { logEvent('Message box not found'); toast('Message box not found'); return false; }
    const text = el.value;
    if (!text.trim()) { if (force) toast('Type a message first'); return false; }
    if (alreadyHasContext(text)) { if (force) toast('Context is already in the message'); return false; }
    const count = chatCount();
    if (!force && !shouldInject(settings, count, memories)) return false;
    const prefix = buildPrefix(settings, memories, text, count, force, ctxFor(count));
    if (!prefix) { if (force) toast('Nothing to insert - switch on a prompt or add a memory note'); return false; }
    setNativeValue(el, prefix + text);
    logEvent('Context inserted (' + prefix.length + ' chars, message #' + count + ')');
    return true;
  }

  // ---------- Sending ----------
  // The one place that knows how a message is sent and how to tell that it went out. "Sent" always means the same
  // thing: the message box is empty again (or the site replaced it). Hidden mode and question forms both use
  // sendWithConfirmation; the message counter (watchSend) uses the same test, so a count and a send never disagree.
  function clickSend(el) {
    const b = SITE.sendButton(el);
    if (!b) return false;
    const was = bypass;
    bypass = true; // our own click: the Kit's click handler must not treat it as a new send
    try { b.click(); } finally { bypass = was; }
    return true;
  }

  // Enter on a textarea is handled by cancelling its native newline. Once the site claims the
  // synthetic Enter, never click Send as a timeout fallback: its composer may be slow to clear.
  // Only an unhandled Enter is eligible for one fallback click.
  const SEND_WAIT = 1500;
  const SEND_ACK_WAIT = 5000;
  function pressEnter(el, skipKit) {
    const event = new KeyboardEvent('keydown', { key: 'Enter', code: 'Enter', keyCode: 13, which: 13, bubbles: true, cancelable: true });
    const wasBypassed = bypass;
    if (skipKit) bypass = true;
    try {
      el.dispatchEvent(event);
    } finally {
      bypass = wasBypassed;
    }
    return event.defaultPrevented;
  }

  const boxCleared = (el) => !!el?.isConnected && !el.value.trim();

  // Polls check() every 100 ms; resolves with its first truthy value, or null once `ms` have passed.
  function waitFor(check, ms) {
    return new Promise((resolve) => {
      const t0 = Date.now();
      const tick = () => {
        const r = check();
        if (r) { resolve(r); return; }
        if (Date.now() - t0 >= ms) { resolve(null); return; }
        setTimeout(tick, 100);
      };
      setTimeout(tick, 100);
    });
  }

  // ----- what you typed vs what the site did to the box
  // beforeinput fires only for real edits (typing, paste, cut, delete, IME); the site clearing the box after a send
  // fires nothing. When it fires the box still holds the old value: empty means the site already cleared it (the
  // earlier message went out, and this is a new draft); anything else means you are changing the draft.
  const editStamp = new WeakMap(); // how many times you changed the draft in this box
  const editsOf = (el) => editStamp.get(el) || 0;
  document.addEventListener('beforeinput', (e) => {
    const el = e.target;
    if (!(el instanceof HTMLTextAreaElement)) return;
    if (el.value.trim()) editStamp.set(el, editsOf(el) + 1);
    editedBox(el);
  }, true);

  // Presses Enter in the message box and watches for the box to clear. Resolves with
  //   'sent'        the box cleared
  //   'review'      (reviewOnContext only) the Kit's own Enter handling put due context in the box instead of sending
  //   'cancelled'   you changed the draft, or the page moved to another chat, before the fallback click: nothing more is sent
  //   'unconfirmed' the site took the Enter but the box did not clear in time (it is never pressed again)
  //   'nobutton'    the site ignored the Enter and no send button was found
  //   'failed'      the site ignored the Enter and the one fallback click did not send either
  // opts.skipKit: the Enter bypasses the Kit's own handler (the caller has already attached the context).
  const hiddenSends = new WeakMap(); // box -> the hidden send in progress (its context is in the box until it clears)
  async function sendWithConfirmation(el, opts) {
    const o = opts || {};
    const path = location.pathname;
    const stamp = editsOf(el);
    const hadContext = alreadyHasContext(el.value);
    const expected = messageText(el.value);
    const oldMatches = matchingUsers(expected);
    const earlier = hiddenSends.get(el);
    const handled = pressEnter(el, !!o.skipKit);
    // The Kit's own Enter handling started a hidden send: that is this send, and the context sitting in the box
    // until the site clears it is not a "review".
    const running = hiddenSends.get(el);
    if (running && running !== earlier) return running;
    if (o.reviewOnContext && !hadContext && alreadyHasContext(el.value)) return 'review';
    const base = el.value;
    const state = () => {
      if (editsOf(el) !== stamp) return 'cancelled'; // you changed or deleted the draft: an empty box is then not a send
      const currentPath = location.pathname;
      if (currentPath !== path && !(path === '/' && newChatPath(currentPath))) return 'cancelled';
      if (!el.isConnected || currentPath !== path) {
        // Replacing the composer is not a send acknowledgement. Require a
        // newly rendered matching user message, never an assistant reply.
        return hasNewMatchingUser(expected, oldMatches) ? 'sent' : null;
      }
      if (boxCleared(el)) return 'sent';
      if (el.value !== base) return 'cancelled';
      return null;
    };
    const first = await waitFor(state, handled ? SEND_ACK_WAIT : SEND_WAIT);
    if (first) return first;
    if (handled) return 'unconfirmed';
    const now = state();
    if (now) return now;
    if (location.pathname !== path || !el.isConnected) return 'unconfirmed'; // never retry in a replacement composer or another chat
    if (!clickSend(el)) return 'nobutton';
    logEvent('Send: used the send button');
    return (await waitFor(state, SEND_WAIT)) || 'failed';
  }

  // Hidden mode: the context is already in the box; send it and say so when that did not work out.
  function hiddenSend(el) {
    const p = sendWithConfirmation(el, { skipKit: true }).then((r) => {
      if (r === 'sent') logEvent('Hidden send: message went out');
      else if (r === 'cancelled') logEvent('Hidden send cancelled: the draft or the chat changed');
      else if (r === 'unconfirmed') {
        logEvent('Hidden send was handled but not confirmed');
        toast('Enter was accepted but the send was not confirmed - check the chat before trying again');
      } else if (r === 'nobutton') {
        logEvent('Hidden send failed: no send button found');
        toast('Could not send automatically - press Enter to send');
      } else {
        logEvent('Hidden send not confirmed');
        toast('Could not confirm the message was sent - check it, then press Enter if needed');
      }
      if (hiddenSends.get(el) === p) hiddenSends.delete(el);
      return r;
    });
    hiddenSends.set(el, p);
    return p;
  }

  // ----- the message counter
  // A message counts when it really leaves: once Enter (or a click on the send button) is followed by the box
  // clearing. Counting on the keypress itself drifted whenever the site ignored it (Enter while a reply is still being
  // written). Every send is its own record, so a second message sent right after the first is counted too; a record
  // ends when the box clears (counted), when you change the draft (not counted: you cleared it yourself, or edited it
  // and it is a different message now), or when 5 s pass without a clear.
  const sends = new Set();
  let sendTimer = 0;
  // Compare the visible message rather than the inserted context (Hidden mode may have stripped it already).
  const messageText = (text) => stripContext(text).replace(/\s+/g, ' ').trim();
  const newChatPath = (path) => /^\/a\/chat\/s\/[^/]+\/?$/.test(path);
  function finishSend(r, sent, destination) {
    if (!sends.delete(r)) return;
    if (!sent) { logEvent('Send not confirmed'); return; }
    logEvent('Send confirmed by composer/message evidence');
    (r.askEntries || []).forEach(entry => {
      if (askPending.get(entry.key) === entry) askPending.delete(entry.key);
      askMarkSent(entry.key, entry.answers);
    });
    if (r.askEntries.length) logEvent('Question submissions confirmed: ' + r.askEntries.length);
    if (r.followup) {
      usedFollowups.add(r.followup.key);
      if (stagedFollowup === r.followup) stagedFollowup = null;
      setFollowupButtons();
    }
    if(r.xm)xmArm(r.xm,destination);
    if (!r.countEnabled) return;
    if (destination) addCount(destination, 1, true);
    else countSend(r.path);
  }
  // A home send may create its chat before its composer clears, or even before our first poll.
  // Hold that attempt briefly for a newly rendered matching message; never infer a send from navigation alone.
  // A second route change or a known conversation cancels the attempt.
  function checkTransition(r, path) {
    if (r.path !== '/' || !newChatPath(path) || (r.destination && r.destination !== path)) {
      finishSend(r, false);
      return;
    }
    if (!r.destination) {
      if (Object.prototype.hasOwnProperty.call(counts, path)) { finishSend(r, false); return; }
      r.destination = path;
    }
    if (hasNewMatchingUser(r.expected, r.oldMatches)) {
      finishSend(r, true, path);
    }
  }
  function matchingUsers(expected) {
    if (!expected) return [];
    return SITE.memoryUserMessages().filter(u => messageText(u.text) === expected ||
      u.fragments.some(t => messageText(t) === expected)).map(u => u.el);
  }
  function hasNewMatchingUser(expected, oldMatches) {
    // Rebuilding a historical bubble with the same text is not a new message.
    const matches = matchingUsers(expected);
    return matches.length > oldMatches.length && matches.some(el => !oldMatches.includes(el));
  }
  function checkSends() {
    const now = Date.now();
    Array.from(sends).forEach((r) => {
      const path = location.pathname;
      if (now - r.t0 >= SEND_ACK_WAIT) { finishSend(r, false); }
      else if (path !== r.path || r.destination) checkTransition(r, path);
      else if (boxCleared(r.el) || (!r.el.isConnected && hasNewMatchingUser(r.expected, r.oldMatches))) finishSend(r, true);
    });
    if (!sends.size) { clearInterval(sendTimer); sendTimer = 0; }
  }
  function watchSend(el, countEnabled = true) {
    const text = el.value;
    const path = location.pathname;
    for (const r of Array.from(sends)) {
      if (r.el !== el) {
        if (!r.el.isConnected) finishSend(r, false);
        continue;
      }
      if (r.path !== path || r.destination) {
        checkTransition(r, path);
        finishSend(r, false); // a new explicit send supersedes an unresolved transition
        continue;
      }
      if (r.text === text) return; // the same send, triggered twice (Enter and a click, or Enter pressed again)
      finishSend(r, hasNewMatchingUser(r.expected, r.oldMatches));
    }
    const askEntries = [...askPending.values()].filter(entry => entry.path === path && entry.el === el && text.includes(entry.text));
    const followup = stagedFollowup && stagedFollowup.el === el && stagedFollowup.path === path && messageText(text) === messageText(stagedFollowup.query) ? stagedFollowup : null;
    if (!countEnabled && !askEntries.length && !followup) return;
    const xm=xmTrackSend(text,path);
    const expected = messageText(text);
    sends.add({ el, path, text, expected, oldMatches: matchingUsers(expected), countEnabled, askEntries, xm, followup, t0: Date.now() });
    logEvent('Send awaiting confirmation (' + askEntries.length + ' pending question form(s))');
    if (!sendTimer) sendTimer = setInterval(checkSends, 100);
  }
  // You are editing the box: a send that already went out (box cleared) counts, one still waiting is dropped.
  function editedBox(el) {
    Array.from(sends).forEach((r) => {
      if (r.el !== el) return;
      if (location.pathname !== r.path || r.destination) {
        checkTransition(r, location.pathname);
        finishSend(r, false);
      } else finishSend(r, boxCleared(el));
    });
  }
  // "/" is the new-chat screen: its messages are held in newChatCount until the page moves to the chat's own address.
  function countSend(path) {
    addCount(path, 1);
  }

  // ---------- Chips above the message box + the strip in the drawer ----------
  const chips = { el: null, inline: false };
  let liveSig = '';

  function currentSummary() {
    const el = getComposer();
    const text = el ? stripContext(el.value) : '';
    return summarize(settings, memories, text, chatCount());
  }

  function renderStrip(sum) {
    if (!ui.strip) return;
    ui.strip.textContent = '';
    if (!settings.showSummary) { ui.strip.style.display = 'none'; return; }
    ui.strip.style.display = '';
    if (sum.state !== 'ready') {
      ui.strip.append(h('span', { class: 'dck-dot off' }), h('span', {}, describeSummary(sum)));
      return;
    }
    const text = h('span', { class: 'dck-grow' }, 'Next message includes ');
    sum.names.forEach((n, i) => { if (i) text.append(', '); text.append(h('b', {}, n)); });
    if (sum.memories) text.append(' + ' + memoryLabel(sum.memories));
    if (sum.skipped) text.append(' (' + sum.skipped + ' over budget)');
    ui.strip.append(h('span', { class: 'dck-dot' }), text, h('span', { class: 'dck-faint' }, '~' + sum.tokens + ' tokens'));
  }

  function renderChips(sum) {
    if (!settings.showChips) { if (chips.el) chips.el.style.display = 'none'; return; }
    if (!chips.el) {
      chips.el = h('div', { id: 'dck-chips' });
      document.body.append(chips.el);
    }
    chips.el.textContent = '';
    chips.el.append(h('span', { class: 'dck-chip kit' }, h('span', { class: 'dck-dot' }), 'Kit'));
    const note = (settings.showInjected !== false ? 'Visible' : 'Hidden') + (sum.state === 'ready' ? ' - ~' + sum.tokens + ' tokens' : '');
    chips.el.title = note;
    if (chips.inline) {
      // In the toolbar there is little room: one summary chip (cut with an ellipsis), the full detail in the tooltip.
      const parts = sum.state === 'ready' ? sum.names.slice() : [sum.state === 'off' ? 'Off' : 'Nothing due'];
      if (sum.state === 'ready' && sum.memories) parts.push(memoryLabel(sum.memories));
      if (sum.state === 'ready' && sum.skipped) parts.push(sum.skipped + ' over budget');
      chips.el.append(h('span', { class: 'dck-chip summary' + (sum.skipped ? ' warn' : '') }, parts.join(', ')));
      chips.el.append(h('span', { class: 'dck-chip mode' }, settings.showInjected !== false ? 'Visible' : 'Hidden'));
      return;
    }
    if (sum.state === 'ready') {
      sum.names.slice(0, 3).forEach((n) => chips.el.append(h('span', { class: 'dck-chip' }, n)));
      if (sum.names.length > 3) chips.el.append(h('span', { class: 'dck-chip' }, '+' + (sum.names.length - 3)));
      if (sum.memories) chips.el.append(h('span', { class: 'dck-chip' }, memoryLabel(sum.memories)));
      if (sum.skipped) chips.el.append(h('span', { class: 'dck-chip warn' }, sum.skipped + ' over budget'));
    } else {
      chips.el.append(h('span', { class: 'dck-chip' }, sum.state === 'off' ? 'Off' : 'Nothing due'));
    }
    chips.el.append(h('span', { class: 'dck-chips-note' }, note));
  }

  function composerRect(el) {
    const box = SITE.composerBox(el);
    return (box || el).getBoundingClientRect();
  }

  const CHIP_GAP = 12; // space between the chip row and the message box

  function positionChips() {
    if (!chips.el) return;
    const el = getComposer();
    const r = el ? composerRect(el) : null;
    const show = settings.enabled && settings.showChips && r && r.width > 0;
    if (!show) { chips.el.style.display = 'none'; return; }
    // Prefer the message box toolbar (no vertical space needed, so it can never touch the reply above or the heading).
    const pills = r.width >= 560 ? SITE.toolbarPills(SITE.composerBox(el)) : [];
    const pill = pills.length ? pills[pills.length - 1] : null; // the chip row goes after the last pill
    const wantInline = !!pill;
    if (wantInline !== chips.inline) { chips.inline = wantInline; liveSig = ''; refreshAll(true); return; }
    if (wantInline) {
      if (chips.el.previousElementSibling !== pill) pill.after(chips.el);
      chips.el.classList.add('inline');
      chips.el.style.cssText = '';
      return;
    }
    if (chips.el.parentElement !== document.body) document.body.append(chips.el);
    chips.el.classList.remove('inline');
    chips.el.style.display = 'flex';
    chips.el.style.left = Math.max(8, r.left + 4) + 'px';
    chips.el.style.width = Math.max(260, Math.min(r.width - 8, 760)) + 'px';
    chips.el.style.bottom = Math.max(8, window.innerHeight - r.top + CHIP_GAP) + 'px';
  }

  // The ZIP pill sits just above the message box, at its right end, so it never covers the toolbar or the chips.
  function placeZip() {
    const z = tools.zip;
    if (!z || z.style.display === 'none') return;
    const el = getComposer();
    const r = el ? composerRect(el) : null;
    if (!r || r.width <= 0) { z.style.right = '24px'; z.style.bottom = '24px'; return; }
    z.style.right = Math.max(8, window.innerWidth - r.right + 4) + 'px';
    z.style.bottom = Math.max(8, window.innerHeight - r.top + CHIP_GAP) + 'px';
  }

  const codeRenderingOn = () => settings.codeTools !== false || !!settings.lineNumbers;
  let lastRecoveryScan = 0;
  function refreshAll(force) {
    applyFold(); // cheap and idempotent: puts the attribute back if the site ever removes it
    const sum = currentSummary();
    const sig = [settings.showInjected, settings.showSummary, settings.showChips, sum.state, sum.names.join('|'), sum.memories, sum.skipped, sum.tokens].join('~');
    if (force || sig !== liveSig) {
      liveSig = sig;
      renderStrip(sum);
      renderChips(sum);
    }
    positionChips();
    placeZip();
    // Recover missed host mutations periodically; check only tracked visuals between scans.
    const recover = force || Date.now() - lastRecoveryScan >= 2000;
    if (recover) {
      lastRecoveryScan = Date.now();
      if (!force && codeRenderingOn()) syncAll();
    }
    if (recover || tableGeneration) syncTables(recover ? null : []);
    if (visOn() || vis.list.length) syncVisuals(recover ? null : vis.list.map(st => st.pre));
    syncFollowups(recover ? null : []);
    xmSyncCards(force);
  }

  // ---------- Slash picker ----------
  const picker = { el: null, items: [], index: 0 };

  function pickerOpen() {
    return !!picker.el && picker.el.style.display !== 'none' && picker.items.length > 0;
  }
  function closePicker() {
    if (picker.el) picker.el.style.display = 'none';
    picker.items = [];
    picker.index = 0;
  }

  function renderPicker() {
    picker.el.textContent = '';
    picker.items.forEach((s, i) => {
      const preview = s.text.replace(/\s+/g, ' ').slice(0, 70);
      const row = h('div', { class: 'dck-pick' + (i === picker.index ? ' sel' : '') },
        h('span', { class: 'pn' }, '/' + s.name), h('span', { class: 'pp' }, preview));
      row.addEventListener('mousedown', (e) => { e.preventDefault(); chooseSnippet(s); });
      picker.el.append(row);
    });
    picker.el.append(h('div', { class: 'dck-pick-foot' }, h('span', {}, 'Up/Down to move'), h('span', {}, 'Enter to insert')));
  }

  function updatePicker() {
    const el = getComposer();
    if (!el || !settings.enabled) { closePicker(); return; }
    const q = slashQuery(el.value);
    if (q === null) { closePicker(); return; }
    const items = filterSnippets(settings.snippets, q, 8).filter((s) => (s.text || '').trim()); // skip blank snippets
    if (!items.length) { closePicker(); return; }
    picker.items = items;
    if (picker.index >= items.length) picker.index = 0;
    if (!picker.el) {
      picker.el = h('div', { id: 'dck-picker' });
      document.body.append(picker.el);
    }
    renderPicker();
    const r = composerRect(el);
    const lift = chips.el && chips.el.style.display !== 'none' ? CHIP_GAP + 34 : 10;
    picker.el.style.left = Math.max(8, r.left) + 'px';
    picker.el.style.width = Math.max(260, Math.min(r.width, 560)) + 'px';
    picker.el.style.bottom = Math.max(8, window.innerHeight - r.top + lift) + 'px';
    picker.el.style.display = 'block';
  }

  function chooseSnippet(s) {
    const el = getComposer();
    if (!el || !s) return;
    const text = applyVariables(s.text, ctxFor(chatCount()));
    closePicker();
    setNativeValue(el, text);
    el.focus();
    try { el.setSelectionRange(text.length, text.length); } catch (e) { /* ignore */ }
  }

  // Registered before the main Enter handler so the picker gets first pick of the keys.
  document.addEventListener(
    'keydown',
    (e) => {
      if (!pickerOpen() || !(e.target instanceof HTMLTextAreaElement)) return;
      if (e.key === 'ArrowDown' || e.key === 'ArrowUp') {
        e.preventDefault();
        e.stopImmediatePropagation();
        const n = picker.items.length;
        picker.index = (picker.index + (e.key === 'ArrowDown' ? 1 : n - 1)) % n;
        renderPicker();
      } else if ((e.key === 'Enter' || e.key === 'Tab') && !e.isComposing) {
        e.preventDefault();
        e.stopImmediatePropagation();
        chooseSnippet(picker.items[picker.index]);
      } else if (e.key === 'Escape') {
        closePicker();
      }
    },
    true
  );
  document.addEventListener('input', (e) => {
    if (e.target instanceof HTMLTextAreaElement && !e.target.closest('#dck-drawer, .dck-vis')) {
      // A page can refill the box before the acknowledgement poll observes the clear.
      if (sends.size && boxCleared(e.target)) checkSends();
      updatePicker(); refreshAll(false);
    }
  }, true);

  // ---------- Lists in the message box: Shift+Enter continues a "1." / "-" / ">" list, on an empty item it leaves it ----------
  // The edit goes in through the browser's own text insertion, so Ctrl+Z still undoes it and the site sees normal input.
  function applyListEdit(el, edit) {
    const before = el.value;
    const want = before.slice(0, edit.from) + edit.insert + before.slice(edit.to);
    el.focus();
    el.setSelectionRange(edit.from, edit.to);
    let ok = false;
    try { ok = edit.insert ? document.execCommand('insertText', false, edit.insert) : document.execCommand('delete'); } catch (e) { ok = false; }
    if (!ok || el.value !== want) setNativeValue(el, want); // the browser would not do it: set the same result directly
    const caret = edit.from + edit.insert.length;
    try { el.setSelectionRange(caret, caret); } catch (e) { /* ignore */ }
  }
  document.addEventListener(
    'keydown',
    (e) => {
      if (bypass || e.key !== 'Enter' || !e.shiftKey || e.isComposing || e.ctrlKey || e.metaKey || e.altKey) return;
      if (!settings.enabled || !settings.listContinue) return;
      const el = e.target;
      if (!(el instanceof HTMLTextAreaElement) || el.closest('#dck-drawer, .dck-vis') || pickerOpen()) return;
      const edit = continueList(el.value, el.selectionStart, el.selectionEnd);
      if (!edit) return; // not in a list: Shift+Enter keeps its normal newline
      e.preventDefault();
      e.stopImmediatePropagation();
      applyListEdit(el, edit);
    },
    true
  );

  // ---------- Enter handling ----------
  document.addEventListener(
    'keydown',
    (e) => {
      if (bypass) return; // our own synthetic Enter
      const el = e.target;
      if (!(el instanceof HTMLTextAreaElement)) return;
      if (el.closest('#dck-drawer, .dck-vis')) return; // typing in the drawer or in a question form never triggers sends
      if (e.key !== 'Enter' || e.shiftKey || e.isComposing) return;
      if (!settings.enabled || !el.value.trim()) return;
      logEvent(e.isTrusted ? 'Send intent: keyboard' : 'Send intent: programmatic Enter');
      if (!settings.autoInsertOnEnter) { watchSend(el, false); return; }
      onSendIntent(e, el);
    },
    true
  );

  // A send made with the mouse goes through the same steps as Enter: due context is attached (or put in the box for
  // review), the message is counted. Otherwise "first message" and "every N messages" schedules would depend on how you send.
  document.addEventListener('click', (e) => {
    if (bypass || !settings.enabled || !(e.target instanceof Element)) return;
    if (e.target.closest('#dck-drawer, .dck-vis')) return;
    const el = getComposer();
    if (!el || !el.value.trim()) return;
    const b = SITE.sendButton(el, true); // only a recognized Send action; unrelated toolbar clicks are left alone
    if (b && b.contains(e.target)) {
      logEvent('Send intent: mouse/button');
      if (settings.autoInsertOnEnter) onSendIntent(e, el);
      else watchSend(el, false);
    }
  }, true);

  // The message in `el` is about to be sent by Enter or by a click on the send button (e is that event).
  function onSendIntent(e, el) {
    checkSends(); // reconcile a preceding send before evaluating the next schedule
    const p = location.pathname;
    if (alreadyHasContext(el.value)) {
      // Context is already in the box: this one sends.
      watchSend(el);
      return;
    }
    const count = getCount(p);
    if (!shouldInject(settings, count, memories)) {
      watchSend(el);
      return;
    }

    if (settings.showInjected !== false) {
      // Visible mode: put the context in the box, you review it and send again.
      if (insertContext(false)) {
        e.preventDefault();
        e.stopImmediatePropagation();
        toast('Context added - review it, then send');
      } else {
        watchSend(el);
      }
      return;
    }

    // Hidden mode: attach the context and send in one step; the inserted block is hidden in the chat view.
    const prefix = buildPrefix(settings, memories, el.value, count, false, ctxFor(count));
    if (!prefix) { watchSend(el); return; }
    e.preventDefault();
    e.stopImmediatePropagation();
    setNativeValue(el, prefix + el.value);
    watchSend(el);
    hiddenSend(el);
  }

  // ---------- Hide the inserted block in the chat view (hidden mode only) ----------
  function stripNode(node) {
    if (!settings.enabled || settings.showInjected !== false) return;
    if (node.nodeType === 3) {
      if (!SITE.userMessageText(node)) return;
      const original = node.nodeValue || '';
      if (!/^\s*\[DeepSeek Kit\]\s*\n\s*(?:Instructions \(|Memories:|Things to remember about me:)/.test(original)) return;
      const v = stripContext(original);
      if (v !== original) { node.nodeValue = v; diag.stripped += 1; }
    } else if (node.nodeType === 1) {
      const walker = document.createTreeWalker(node, NodeFilter.SHOW_TEXT);
      const hits = [];
      let n;
      while ((n = walker.nextNode())) hits.push(n);
      hits.forEach(stripNode);
    }
  }

  let stripPending = new Set();
  let stripQueued = false;
  function scheduleStrip(nodes) {
    nodes.forEach((n) => stripPending.add(n));
    if (stripQueued) return;
    stripQueued = true;
    requestAnimationFrame(() => {
      stripQueued = false;
      const batch = Array.from(stripPending);
      stripPending = new Set();
      batch.forEach((n) => { if (n.isConnected) stripNode(n); });
    });
  }

  function startObserver() {
    new MutationObserver((records) => {
      const code = codeRenderingOn();
      const visuals = visOn() || vis.list.length > 0;
      if (code || visuals || xmEnabled()) {
        const dirty = SITE.affectedCodeBlocks(records);
        if (dirty.length) {
          if(xmEnabled())xmPrimeCards(dirty);
          if (code) scheduleCodeScan(dirty);
          if (visuals) scheduleVisScan(dirty);
          if (settings.enabled) scheduleFollowupScan(dirty);
        }
      }
      if (settings.enabled && settings.tableTools !== false) {
        const tables = SITE.affectedTables(records);
        if (tables.length) scheduleTableScan(tables);
      }
      if (settings.collapseThinking) scheduleThinkScan();
      if (settings.enabled || tt.timer) scheduleThinkTimerScan();
      if (!settings.enabled || settings.showInjected !== false) return;
      const nodes = [];
      records.forEach((r) => {
        if (r.type === 'attributes') return;
        if (r.type === 'characterData') nodes.push(r.target);
        else r.addedNodes.forEach((n) => nodes.push(n));
      });
      if (nodes.length) scheduleStrip(nodes);
    }).observe(document.body, { childList: true, subtree: true, characterData: true, attributes: true, attributeFilter: ['class', 'aria-disabled', 'disabled'] });
  }

  // ---------- UI helpers ----------
  const SVGNS = 'http://www.w3.org/2000/svg';
  const ICONS = {
    close: 'M18 6 6 18|M6 6l12 12',
    chev: 'M6 9l6 6 6-6',
    info: 'M12 2a10 10 0 1 0 0 20 10 10 0 0 0 0-20z|M12 16v-4|M12 8h.01',
    eye: 'M1 12s4-7 11-7 11 7 11 7-4 7-11 7S1 12 1 12z|M12 9a3 3 0 1 0 0 6 3 3 0 0 0 0-6z',
    code: 'M16 18l6-6-6-6|M8 6l-6 6 6 6',
    expand: 'M15 3h6v6|M9 21H3v-6|M21 3l-7 7|M3 21l7-7',
    check: 'M20 6 9 17l-5-5',
    archive: 'M21 8v13H3V8|M1 3h22v5H1z|M10 12h4',
    shrink: 'M4 14h6v6|M20 10h-6V4|M14 10l7-7|M3 21l7-7',
    edit: 'M12 20h9|M16.5 3.5a2.1 2.1 0 0 1 3 3L7 19l-4 1 1-4z',
    trash: 'M3 6h18|M8 6V4h8v2|M7 6l1 14h8l1-14',
    plus: 'M12 5v14|M5 12h14',
    search: 'M21 21l-4.3-4.3|M11 4a7 7 0 1 0 0 14 7 7 0 0 0 0-14z',
    down: 'M12 3v12|M12 15l-4-4|M12 15l4-4|M4 21h16',
    up: 'M12 15V3|M12 3L8 7|M12 3l4 4|M4 21h16',
  };

  function icon(name, size) {
    const s = document.createElementNS(SVGNS, 'svg');
    s.setAttribute('width', size || 16);
    s.setAttribute('height', size || 16);
    s.setAttribute('viewBox', '0 0 24 24');
    s.setAttribute('fill', 'none');
    s.setAttribute('stroke', 'currentColor');
    s.setAttribute('stroke-width', '2');
    s.setAttribute('stroke-linecap', 'round');
    s.setAttribute('stroke-linejoin', 'round');
    s.setAttribute('aria-hidden', 'true');
    ICONS[name].split('|').forEach((d) => {
      const p = document.createElementNS(SVGNS, 'path');
      p.setAttribute('d', d);
      s.append(p);
    });
    return s;
  }

  function h(tag, attrs, ...kids) {
    const n = document.createElement(tag);
    for (const [k, v] of Object.entries(attrs || {})) {
      if (k === 'class') n.className = v;
      else if (k === 'style' || k === 'role' || k === 'list' || k === 'referrerpolicy' || k.indexOf('aria-') === 0 || k.indexOf('data-') === 0) n.setAttribute(k, v);
      else if (k.indexOf('on') === 0) n.addEventListener(k.slice(2), v);
      else n[k] = v;
    }
    for (const c of kids.flat()) {
      if (c === null || c === undefined || c === false) continue;
      n.append(c && c.nodeType ? c : document.createTextNode(String(c)));
    }
    return n;
  }

  function sw(checked, onchange, label) {
    return h('label', { class: 'dck-switch' },
      h('input', { type: 'checkbox', checked: !!checked, 'aria-label': label, onchange: (e) => onchange(e.target.checked) }),
      h('span', { class: 'dck-slider' }));
  }

  function iconBtn(name, label, onclick) {
    return h('button', { type: 'button', class: 'dck-iconbtn', 'aria-label': label, onclick: onclick }, icon(name));
  }

  function group(text) {
    return h('div', { class: 'dck-group' }, text);
  }

  function toggleCard(title, sub, checked, onchange) {
    return h('div', { class: 'dck-card dck-rowcard' },
      h('div', { class: 'dck-grow' }, h('div', { class: 'dck-name' }, title), sub ? h('div', { class: 'dck-sub' }, sub) : null),
      sw(checked, onchange, title));
  }

  function scheduleSelect(value, onchange, label) {
    return h('select', { 'aria-label': label || 'Schedule', onchange: (e) => onchange(e.target.value) },
      h('option', { value: 'first', selected: value === 'first' }, 'First message'),
      h('option', { value: 'every', selected: value === 'every' }, 'Every N messages'),
      h('option', { value: 'always', selected: value === 'always' }, 'Every message'));
  }

  // Inserts {{name}} at the caret of a textarea. Expanding the list redraws only this row, so unsaved typing survives.
  function varChips(target) {
    const wrap = h('div', { class: 'dck-chiprow' });
    const fill = () => {
      wrap.textContent = '';
      wrap.append(h('span', { class: 'dck-faint' }, 'Insert'));
      const list = ui.showAllVars ? VARIABLES : VARIABLES.slice(0, 4);
      list.forEach((v) => {
        wrap.append(h('button', {
          type: 'button',
          class: 'dck-vchip',
          onclick: () => {
            const r = insertAt(target.value, target.selectionStart, target.selectionEnd, '{{' + v.name + '}}');
            target.value = r.value;
            target.focus();
            try { target.setSelectionRange(r.caret, r.caret); } catch (e) { /* ignore */ }
          },
        }, '{{' + v.name + '}}'));
      });
      if (VARIABLES.length > 4) {
        wrap.append(h('button', { type: 'button', class: 'dck-vchip plain', onclick: () => { ui.showAllVars = !ui.showAllVars; fill(); } },
          ui.showAllVars ? 'Less' : '+' + (VARIABLES.length - 4)));
      }
    };
    fill();
    return wrap;
  }

  // ---------- Shared drawer organization ----------
  const GENERAL = 'General';
  const BUILTIN_SECTION = 'Built-in';
  const NEW_ITEM = Symbol('new item');
  const org = (tab) => settings.drawerOrganization[tab];
  const itemsFor = (tab) => tab === 'memory' ? memories : settings[tab];
  const categoryName = (value) => {
    const name = String(value || '').trim().replace(/\s+/g, ' ');
    return !name || name.toLowerCase() === 'general' ? GENERAL : name;
  };
  function categoryNames(tab) {
    const names = [GENERAL];
    for (const raw of [...org(tab).categories, ...itemsFor(tab).map(x => x.category)]) {
      const name = categoryName(raw);
      if (tab === 'prompts' && name.toLowerCase() === 'built-in') continue;
      if (!names.some(n => n.toLowerCase() === name.toLowerCase())) names.push(name);
    }
    return names;
  }
  function itemCategory(tab, item) {
    const name = categoryName(item.category);
    return categoryNames(tab).find(n => n.toLowerCase() === name.toLowerCase()) || GENERAL;
  }
  function setCategory(tab, item, name) {
    item.category = name === GENERAL ? '' : name;
  }
  function categorySelect(tab, item) {
    const selected = itemCategory(tab, item);
    return h('select', { 'aria-label': 'Category' },
      categoryNames(tab).map(name => h('option', { value: name, selected: name === selected }, name)));
  }
  function expandCategory(tab, name) {
    org(tab).collapsed = org(tab).collapsed.filter(n => n !== name);
  }
  function newButton(label, action) {
    return h('button', { type: 'button', class: 'dck-btn dashed', onclick: action }, icon('plus'), label);
  }
  function categoryButton(tab) {
    return h('button', { type: 'button', class: 'dck-btn dck-new-category', onclick: () => { ui.categoryEdit = { tab, old: null }; render(); } }, icon('plus', 14), 'New category');
  }
  function categorySection(tab, name, rows, opts = {}) {
    const open = opts.forceOpen || !org(tab).collapsed.includes(name);
    const head = h('div', { class: 'dck-category-head' },
      h('button', { type: 'button', class: 'dck-category-toggle', 'aria-expanded': String(!!open), 'aria-label': name + ' category', disabled: !!opts.forceOpen,
        onclick: () => {
          const list = org(tab).collapsed;
          org(tab).collapsed = list.includes(name) ? list.filter(n => n !== name) : [...list, name];
          commit(); render();
        } }, icon('chev', 14), h('span', { class: 'dck-grow' }, name), h('span', { class: 'dck-faint' }, String(rows.length))),
      opts.protected ? null : iconBtn('edit', 'Manage ' + name + ' category', () => { ui.categoryEdit = { tab, old: name }; render(); }));
    if (tab === 'prompts' && name !== BUILTIN_SECTION) promptDrop(head, name, null);
    const section = h('section', { class: 'dck-category', 'data-category': name }, head);
    if (open) section.append(h('div', { class: 'dck-category-body' }, rows.length ? rows : h('div', { class: 'dck-hint' }, 'No items')));
    return section;
  }
  function overlay(drawer, title, content, close) {
    const panel = h('div', { class: 'dck-preview dck-item-overlay', role: 'dialog', 'aria-modal': 'true', 'aria-label': title },
      h('div', { class: 'dck-head' }, h('span', { class: 'dck-title' }, title), iconBtn('close', 'Close editor', close)),
      h('div', { class: 'dck-previewbody' }, content));
    const editState = () => {
      if (ui.categoryEdit) return categoryNames(ui.categoryEdit.tab);
      const builtin = Object.hasOwn(BUILTINS, ui.editingId) && BUILTINS[ui.editingId];
      if (builtin) return [builtin.current(), settings[builtin.sched], settings[builtin.every]];
      if (ui.editingId !== null) return settings.prompts.find(row => row.id === ui.editingId);
      if (ui.editingSnippetId !== null) return settings.snippets.find(row => row.id === ui.editingSnippetId);
      return memories.find(row => row.id === ui.editingMemory);
    };
    const original = clone(editState() ?? null);
    panel.addEventListener('click', event => {
      const button = event.target.closest('button');
      if (!button || !['Save', 'Delete', 'Restore', 'Reset to built-in'].includes(button.textContent.trim())) return;
      const category = panel.querySelector('select[aria-label="Category"]');
      if (!sameStoredValue(original, editState() ?? null) || (category && !categoryNames(ui.tab).includes(category.value))) {
        event.stopImmediatePropagation();
        toast('This item or category changed in another tab. Copy your draft and reopen the editor.');
      }
    }, true);
    const siblings = Array.from(drawer.children);
    siblings.forEach(el => { el.inert = true; });
    drawer.append(panel);
    panel.addEventListener('keydown', e => {
      if (e.key === 'Escape') { e.preventDefault(); e.stopPropagation(); close(); }
      if (e.key === 'Tab') {
        const controls = Array.from(panel.querySelectorAll('button:not([disabled]), input:not([disabled]), select:not([disabled]), textarea:not([disabled])')).filter(el => el.getClientRects().length);
        const first = controls[0], last = controls[controls.length - 1];
        if (!first || !last) return;
        if (e.shiftKey && document.activeElement === first) { e.preventDefault(); last.focus(); }
        else if (!e.shiftKey && document.activeElement === last) { e.preventDefault(); first.focus(); }
      }
    });
    // Focus immediately after mounting, before the user can begin typing.
    // Deferred focus can interrupt a later field's input and leave Save blocked by validation.
    if (drawer.classList.contains('open')) {
      const initial = panel.querySelector('input:not([style*="display:none"]), textarea') || panel.querySelector('button');
      initial.focus({ preventScroll: true });
    }
  }
  function categoryEditor(drawer) {
    const { tab, old } = ui.categoryEdit;
    const close = () => { ui.categoryEdit = null; render(); };
    const input = h('input', { value: old || '', placeholder: 'Category name', 'aria-label': 'Category name' });
    const save = () => {
      const name = categoryName(input.value);
      if (name === GENERAL || (tab === 'prompts' && name.toLowerCase() === 'built-in') ||
        categoryNames(tab).some(n => n !== old && n.toLowerCase() === name.toLowerCase())) { toast('Choose a unique category name'); return; }
      const data = org(tab);
      if (old) {
        itemsFor(tab).forEach(x => { if (itemCategory(tab, x) === old) setCategory(tab, x, name); });
        data.categories = data.categories.filter(n => categoryName(n).toLowerCase() !== old.toLowerCase());
        data.collapsed = data.collapsed.map(n => n === old ? name : n);
      }
      data.categories.push(name);
      ui.categoryEdit = null; commit(); render();
    };
    const remove = () => {
      if (!window.confirm('Delete this category? Its items will move to General.')) return;
      itemsFor(tab).forEach(x => { if (itemCategory(tab, x) === old) setCategory(tab, x, GENERAL); });
      const data = org(tab);
      data.categories = data.categories.filter(n => categoryName(n).toLowerCase() !== old.toLowerCase());
      data.collapsed = data.collapsed.filter(n => n !== old);
      expandCategory(tab, GENERAL);
      ui.categoryEdit = null; commit(); render();
    };
    overlay(drawer, old ? 'Manage category' : 'New category', h('div', { class: 'dck-editor' }, input,
      h('div', { class: 'dck-actions' },
        h('button', { type: 'button', class: 'dck-btn primary', onclick: save }, 'Save'),
        h('button', { type: 'button', class: 'dck-btn', onclick: close }, 'Cancel'),
        old ? h('button', { type: 'button', class: 'dck-btn danger push', onclick: remove }, 'Delete') : null)), close);
  }
  function orderedPrompts() {
    const ranks = new Map(org('prompts').order.map((id, i) => [id, i]));
    return settings.prompts.slice().sort((a, b) => (ranks.get(a.id) ?? Infinity) - (ranks.get(b.id) ?? Infinity));
  }
  function movePrompt(id, category, target, after = false) {
    const item = settings.prompts.find(p => p.id === id);
    if (!item || target === id || !categoryNames('prompts').includes(category)) return;
    const order = orderedPrompts().map(p => p.id).filter(x => x !== id);
    const index = target == null ? -1 : order.indexOf(target);
    if (index < 0) order.push(id); else order.splice(index + (after ? 1 : 0), 0, id);
    setCategory('prompts', item, category);
    org('prompts').order = order;
    expandCategory('prompts', category);
    commit(); render();
  }
  const DROP_CLASSES = ['dck-drop-before', 'dck-drop-after', 'dck-drop-append'];
  function clearPromptDrop() {
    if (ui.drawer) ui.drawer.querySelectorAll(DROP_CLASSES.map(c => '.' + c).join(',')).forEach(el => el.classList.remove(...DROP_CLASSES));
  }
  function promptDrop(node, category, target) {
    const isAfter = e => {
      const rect = node.getBoundingClientRect();
      return e.clientY >= rect.top + rect.height / 2;
    };
    node.addEventListener('dragover', e => {
      if (!ui.dragPrompt) return;
      e.stopPropagation();
      clearPromptDrop();
      if (ui.dragPrompt === target) return;
      e.preventDefault();
      e.dataTransfer.dropEffect = 'move';
      node.classList.add(target == null ? 'dck-drop-append' : isAfter(e) ? 'dck-drop-after' : 'dck-drop-before');
    });
    node.addEventListener('dragleave', e => {
      if (!e.relatedTarget || !node.contains(e.relatedTarget)) node.classList.remove(...DROP_CLASSES);
    });
    node.addEventListener('drop', e => {
      if (!ui.dragPrompt) return;
      e.preventDefault(); e.stopPropagation();
      clearPromptDrop();
      const id = ui.dragPrompt; ui.dragPrompt = null;
      movePrompt(id, category, target, target != null && isAfter(e));
    });
  }
  function draggablePrompt(p, category, peers) {
    const row = promptRow(p, false);
    const handle = h('button', { type: 'button', class: 'dck-drag-handle', draggable: true,
      'aria-label': 'Reorder ' + p.name + ' prompt', title: 'Drag to reorder or move; Alt+Up/Down to reorder',
      ondragstart: e => { ui.dragPrompt = p.id; e.dataTransfer.setData('text/plain', p.id); e.dataTransfer.effectAllowed = 'move'; },
      ondragend: () => { ui.dragPrompt = null; clearPromptDrop(); },
      onkeydown: e => {
        if (!e.altKey || !['ArrowUp', 'ArrowDown'].includes(e.key)) return;
        e.preventDefault();
        const i = peers.indexOf(p);
        if (e.key === 'ArrowUp' && i > 0) movePrompt(p.id, category, peers[i-1].id);
        if (e.key === 'ArrowDown' && i < peers.length - 1) movePrompt(p.id, category, peers[i+1].id, true);
        Array.from(ui.drawer.querySelectorAll('.dck-drag-handle')).find(el => el.getAttribute('aria-label') === 'Reorder ' + p.name + ' prompt')?.focus();
      } }, '⠿');
    row.prepend(handle);
    promptDrop(row, category, p.id);
    return row;
  }

  // ---------- Prompts tab ----------
  // The two prompts that ship with the Kit. Each keeps its switch, text override and schedule in its own settings keys.
  const BUILTINS = {
    default: { name: 'Default', on: 'defaultEnabled', text: 'defaultText', sched: 'defaultSchedule', every: 'defaultEveryN', base: () => BUILTIN_DEFAULT_PROMPT, current: () => defaultPromptText(settings) },
    ask: { name: 'Questions', on: 'askPrompt', text: 'askText', sched: 'askSchedule', every: 'askEveryN', base: () => ASK_PROMPT, current: () => askPromptText(settings) },
    visuals: { name: 'Visuals', on: 'visualsPrompt', text: 'visualsText', sched: 'visualsSchedule', every: 'visualsEveryN', base: () => VISUALS_PROMPT, current: () => visualsPromptText(settings) },
  };

  function promptRow(p, builtin) {
    const b = builtin ? BUILTINS[builtin] : null;
    const name = b ? b.name : (p.name || 'Untitled');
    const customized = b && (settings[b.text] || '').trim();
    return h('div', { class: 'dck-card dck-rowcard' },
      sw(b ? settings[b.on] !== false : p.enabled, (v) => {
        if (b) settings[b.on] = v; else p.enabled = v;
        commit();
      }, 'Enable ' + name + ' prompt'),
      h('div', { class: 'dck-grow' },
        h('div', { class: 'dck-name' }, name,
          b ? h('span', { class: 'dck-badge' }, customized ? 'Customized' : 'Built-in') : null),
        h('div', { class: 'dck-sub' }, b ? describeSchedule(settings[b.sched], settings[b.every]) : describeSchedule(p.schedule, p.everyN))),
      iconBtn('edit', 'Edit ' + name + ' prompt', () => { ui.editingId = b ? builtin : p.id; render(); }));
  }

  function promptEditor(p, builtin, creating = false) {
    const b = builtin ? BUILTINS[builtin] : null;
    const name = h('input', { value: b ? '' : (p.name || ''), placeholder: 'Name', 'aria-label': 'Prompt name', style: b ? 'display:none' : '' });
    const text = h('textarea', { value: b ? b.current() : p.text, placeholder: 'Prompt text', 'aria-label': 'Prompt text' });
    let sched = b ? (settings[b.sched] || 'first') : (p.schedule || 'first');
    const everyN = h('input', { type: 'number', min: 1, value: b ? (settings[b.every] || 5) : (p.everyN || 5), 'aria-label': 'Every N messages', style: sched === 'every' ? '' : 'display:none' });
    const sel = scheduleSelect(sched, (v) => { sched = v; everyN.style.display = v === 'every' ? '' : 'none'; });
    const cat = b ? null : categorySelect('prompts', p);
    return h('div', { class: 'dck-card dck-editor' },
      name, text, varChips(text), sel, everyN, cat,
      h('div', { class: 'dck-actions' },
        h('button', {
          type: 'button', class: 'dck-btn primary',
          onclick: () => {
            const n = Math.max(1, parseInt(everyN.value, 10) || 5);
            if (b) {
              settings[b.text] = text.value.trim() === b.base().trim() ? '' : text.value;
              settings[b.sched] = sched;
              settings[b.every] = n;
            } else {
              if (!creating) p = settings.prompts.find(row => row.id === p.id);
              p.name = name.value.trim() || 'Untitled';
              p.text = text.value;
              p.schedule = sched;
              p.everyN = n;
              setCategory('prompts', p, cat.value);
              expandCategory('prompts', cat.value);
              if (creating) settings.prompts.push(p);
            }
            ui.editingId = null; commit(); render();
          },
        }, 'Save'),
        h('button', { type: 'button', class: 'dck-btn', onclick: () => { ui.editingId = null; render(); } }, 'Cancel'),
        b
          ? h('button', { type: 'button', class: 'dck-btn danger push', onclick: () => { settings[b.text] = ''; ui.editingId = null; commit(); render(); } }, 'Reset to built-in')
          : creating ? null : h('button', { type: 'button', class: 'dck-btn danger push', onclick: () => { settings.prompts = settings.prompts.filter((x) => x.id !== p.id); org('prompts').order = org('prompts').order.filter(id => id !== p.id); ui.editingId = null; commit(); render(); } }, 'Delete')));
  }

  function renderPrompts(body) {
    body.append(categorySection('prompts', BUILTIN_SECTION, Object.keys(BUILTINS).map(id => promptRow(null, id)), { protected: true }));
    const ordered = orderedPrompts();
    for (const name of categoryNames('prompts')) {
      const peers = ordered.filter(p => itemCategory('prompts', p) === name);
      body.append(categorySection('prompts', name, peers.map(p => draggablePrompt(p, name, peers)), { protected: name === GENERAL }));
    }
    body.append(newButton('New prompt', () => { ui.editingId = NEW_ITEM; render(); }), categoryButton('prompts'));
  }

  // ---------- Automatic memory ----------
  const XM=globalThis.DCK_LIB;
  let memoryReviewed=[], xmBusy=false, xmSession=0, xmAuto=null, xmSendSerial=0, xmLastScan=0;
  const xmCards=new Map(),xmReceipts=new Map();
  function xmEnabled(){return settings.enabled&&settings.memoryEnabled;}
  function xmRedraw(){
    if(ui.drawer&&ui.tab==='memory'&&ui.editingMemory===null&&ui.categoryEdit===null&&!ui.preview)render();
    refreshAll(true);
  }
  function xmStripDraft(){
    const el=getComposer();
    if(el&&alreadyHasContext(el.value)&&(el.value.includes('Instructions (Automatic memory):')||el.value.includes('\nMemories:')||el.value.includes('\nThings to remember about me:')))setNativeValue(el,stripContext(el.value));
  }
  function xmCancel(){
    xmSession++;xmSendSerial++;xmAuto=null;xmReceipts.clear();xmStripDraft();
  }
  async function xmAction(fn){
    if(xmBusy)return;
    xmBusy=true;
    try{await fn();}catch(e){toast(e.message||'Memory operation failed');}
    finally{xmBusy=false;xmRedraw();}
  }
  function xmChangeNotes(fn){
    if(!navigator.locks?.request)throw new Error('Web Locks unavailable; memory changes cannot safely be saved');
    return navigator.locks.request('dck_notes',async()=>{
      const r=await storeGet(['dck_memories','dck_memory_reviewed','dck_settings']);
      const stored=migrateSettings(r.dck_settings);
      if(!xmEnabled()||!stored.enabled||!stored.memoryEnabled)throw new Error('Automatic memory is no longer enabled');
      const result=fn(cleanMemories(r.dck_memories),XM.xmReviewed(r.dck_memory_reviewed),stored);
      const rev=newId();rememberRev(rev);
      await storePut({dck_memories:result.notes,dck_memory_reviewed:result.reviewed,dck_rev:rev});
      memoryReviewed=result.reviewed;
      // A queued manual edit owns the optimistic UI until its own storage transaction settles.
      if(!noteSaves){memories=result.notes;noteBase=clone(memories);xmStripDraft();}
    });
  }

  function xmAssistantBlock(pre) {
    return !!pre.closest('.ds-message') && !!pre.closest('.ds-markdown') && !pre.closest('.ds-think-content, #dck-drawer, .dck-vis, .dck-mdprev, .ds-message--user, .ds-user-message, [data-message-author-role="user"], [data-message-role="user"], [data-role="user"]');
  }
  // Read all memory blocks belonging to one assistant reply. A malformed block
  // blocks auto-save for the reply, but valid neighboring blocks remain reviewable.
  function xmResponseState(response,notes,now=Date.now()){
    const path=location.pathname,blocks=[],entries=[];
    let settled=true,valid=true,autoSettled=true;
    const el=getComposer(),generating=el&&SITE.sendControl(el,true).state==='stop';
    const latest=generating?SITE.chatMessages().at(-1):null;
    for(const pre of SITE.codeBlocks(response)){
      if(SITE.blockLang(pre)!=='dck-memory'||!xmAssistantBlock(pre)||pre.closest('.ds-message')!==response)continue;
      const st=xmCards.get(pre),raw=pre.textContent||'';
      const busy=!st||st.raw!==raw||SITE.blockBusy(pre)||(latest&&latest.contains(pre));
      const ready=!busy&&now-st.changed>=800;
      const parsed=ready?XM.xmParseBatch(raw):null;
      if(!ready)settled=false;
      if(!ready||now-st.changed<1500)autoSettled=false;
      if(ready&&!parsed)valid=false;
      const block={pre,st,ready,parsed,rows:[]};
      blocks.push(block);
      if(!parsed)continue;
      for(const p of parsed){
        const item={id:JSON.stringify([path,p]),path,p,pre};
        let before=null;
        try{before=XM.xmFind(notes,p);}catch(_){}
        const row={item,before,targetError:''};
        entries.push(row);block.rows.push(row);
      }
    }
    const issues=XM.xmBatchIssues(notes,entries.map(x=>x.item.p));
    entries.forEach((x,i)=>x.targetError=issues[i]);
    return {blocks,entries,settled,valid,autoSettled};
  }

  // Inline memory cards share the existing note store.
  const xmReceiptKey = (name,id) => JSON.stringify([name,id]);
  function xmRememberReceipt(name,id,receipt) {
    if (xmSession !== name) return;
    xmReceipts.set(xmReceiptKey(name,id),receipt);
    while (xmReceipts.size > 100) xmReceipts.delete(xmReceipts.keys().next().value);
  }
  function xmReviewMany(rows,approve,auto=false,tracking=null){
    const session=xmSession,serial=xmSendSerial;
    // Duplicate identical proposals share the existing persistent review ID.
    const unique=[...new Map(rows.map(row=>[row.item.id,row])).values()];
    if(!unique.length)return;
    return xmAction(async()=>{
      let receipts=[];
      await xmChangeNotes((notes,reviewed,stored)=>{
        const path=location.pathname;
        if(session!==xmSession||unique.some(x=>x.item.path!==path))throw new Error('Proposal is no longer available; reopen review');
        if(auto&&(stored.memoryAutoSave!==true||serial!==xmSendSerial||!tracking||tracking.serial!==serial))throw new Error('Automatic saving is no longer available');
        const response=unique[0].item.pre.closest('.ds-message');
        if(!response||!response.isConnected||unique.some(x=>x.item.pre.closest('.ds-message')!==response))throw new Error('Proposal is no longer available');
        const state=xmResponseState(response,notes);
        if(approve&&!state.settled)throw new Error('Wait until all memory proposals have finished generating');
        if(auto&&(!state.valid||!state.autoSettled||state.entries.some(x=>x.targetError)||state.blocks.some(x=>tracking.oldBlocks.has(x.pre)||tracking.oldProposals.has(x.pre.textContent||''))))throw new Error('This reply needs manual review');
        const changes=unique.map(row=>{
          const found=state.entries.find(x=>x.item.id===row.item.id&&x.item.pre===row.item.pre);
          if(!found||reviewed.includes(row.item.id))throw new Error('Proposal is no longer available; reopen review');
          if(approve&&found.targetError)throw new Error(found.targetError);
          return {id:row.item.id,p:row.item.p,before:row.before,approve};
        });
        const result=XM.xmReviewBatch(notes,reviewed,changes,auto,newId);
        receipts=result.receipts;
        return result;
      });
      for(const {id,receipt} of receipts)xmRememberReceipt(session,id,receipt);
    });
  }
  function xmReviewProposal(item,before,proposal,approve){
    return xmReviewMany([{item,before}],approve);
  }
  function xmUndo(item,receipt){
    const session=xmSession;
    return xmAction(async()=>{
      await xmChangeNotes((notes,reviewed)=>{
        if(session!==xmSession||location.pathname!==item.path||xmReceipts.get(xmReceiptKey(session,item.id))!==receipt)throw new Error('Undo is no longer available');
        return {notes:XM.xmUndoChange(notes,reviewed,item.id,receipt),reviewed};
      });
      xmRememberReceipt(session,item.id,{status:'undone',undoable:false});
    });
  }
  // Track only confirmed ordinary sends. Opening a chat, regeneration,
  // page refresh and edited historical messages are never enough to arm automatic saving.
  function xmTrackSend(text,path) {
    xmAuto = null;
    const serial = ++xmSendSerial;
    if (!xmEnabled() || settings.memoryAutoSave !== true) return null;
    // Track the actual send attempt immediately, independently of the message counter.
    // A newly rendered exact user message is still required before any save is possible.
    const el = getComposer();
    const oldUsers = new Set(SITE.memoryUserMessages().map(x=>x.el));
    const oldBlocks = new Set(SITE.codeBlocks());
    const oldProposals = new Set([...oldBlocks].filter(pre=>SITE.blockLang(pre)==='dck-memory').map(pre=>pre.textContent || ''));
    xmAuto = { name:xmSession, serial, path, text:messageText(text), el, oldUsers, oldBlocks, oldProposals,
      oldPaths:new Set(Object.keys(counts)), started:Date.now(), bound:XM.XM_PATH.test(path)?path:'', confirmed:false };
    logEvent('Memory auto-save: tracking send');
    return xmAuto;
  }
  function xmArm(tracked,destination) {
    if (!xmEnabled() || settings.memoryAutoSave !== true || xmAuto !== tracked || tracked.name !== xmSession || tracked.serial !== xmSendSerial) return;
    if (destination && tracked.bound && destination !== tracked.bound) { xmAuto=null; return; }
    if (destination) tracked.bound=destination;
    tracked.confirmed=true;
  }
  function xmAutoStop(reason) {
    if (xmAuto) logEvent('Memory auto-save: '+reason);
    xmAuto=null;
  }
  function xmAutoResponse() {
    const a = xmAuto, path = location.pathname, now=Date.now();
    if (!a) return null;
    if (!xmEnabled() || settings.memoryAutoSave !== true || a.name !== xmSession || a.serial !== xmSendSerial || now-a.started > 300000) { xmAutoStop('tracking expired or disabled'); return null; }
    if (a.bound && a.bound !== path) { xmAutoStop('chat changed'); return null; }
    if (!XM.XM_PATH.test(path)) return null;
    if (!a.bound && a.oldPaths.has(path)) { xmAutoStop('existing chat opened'); return null; }
    const users = SITE.memoryUserMessages();
    const matching = users.filter(u => !a.oldUsers.has(u.el) &&
      (messageText(u.text) === a.text || u.fragments.some(t=>messageText(t)===a.text)));
    // Nested wrappers may describe the same bubble; the innermost matching one comes last.
    const user = matching.at(-1)?.el;
    if (!user) {
      if (now-a.started > 12000) xmAutoStop('no matching newly rendered user message');
      return null;
    }
    const laterUser = users.some(u=>u.el!==user && !u.el.contains(user) && !user.contains(u.el) && (user.compareDocumentPosition(u.el)&Node.DOCUMENT_POSITION_FOLLOWING));
    if (laterUser) { xmAutoStop('a newer user message appeared'); return null; }
    // For a home-to-chat transition, require either the regular send acknowledgement or
    // the original composer to have cleared, in addition to the exact visible user text.
    if (!a.confirmed && !boxCleared(a.el)) return null;
    if (!a.bound) a.bound=path;
    if (!a.userSeen) { a.userSeen=true; logEvent('Memory auto-save: matched new user message'); }
    const candidates=SITE.codeBlocks().filter(pre=>SITE.blockLang(pre)==='dck-memory' && xmAssistantBlock(pre) &&
      !a.oldBlocks.has(pre) && !a.oldProposals.has(pre.textContent || '') &&
      (user.compareDocumentPosition(pre)&Node.DOCUMENT_POSITION_FOLLOWING));
    if (!candidates.length) return null;
    const response=candidates.at(-1).closest('.ds-message');
    if (!response) return null;
    if (a.response && a.response !== response) { xmAutoStop('reply changed'); return null; }
    a.response=response;
    const el=getComposer(), state=el && SITE.sendControl(el,true).state;
    if (state==='stop') {
      if (a.idleAt) xmAutoStop('generation restarted');
      return null;
    }
    // The native copy control is also completion evidence when a site's composer icon
    // cannot be recognized. Never treat an unknown icon alone as completion.
    const copyReady=candidates.every(pre=>!!SITE.copyButton(pre) && !SITE.blockBusy(pre));
    if (!['ready','disabled'].includes(state) && !copyReady) return null;
    if (!a.idleAt) a.idleAt=now;
    if (now-a.idleAt>6500) { xmAutoStop('settled reply window expired'); return null; }
    return response;
  }
  function xmCardBox(pre) {
    const box = pre.closest('.md-code-block');
    return box && box.querySelectorAll('pre').length === 1 ? box : pre;
  }
  function xmDropCard(st) {
    st.box.removeAttribute('data-dck-memory-source');
    st.box.removeAttribute('data-dck-memory-open');
    st.card.remove();
  }
  function xmSetSourceOpen(st,open) {
    st.box.toggleAttribute('data-dck-memory-open',open);
  }
  function xmShowPending(st) {
    if (st.sig==='pending') return;
    st.sig='pending';
    xmSetSourceOpen(st,false);
    st.card.replaceChildren(h('div',{class:'dck-memory-body'},
      h('div',{class:'dck-memory-pending'},
        h('span',{class:'dck-visph-dot','aria-hidden':'true'}),'Processing memory...')));
  }
  function xmShowInvalid(st) {
    if (st.sig==='invalid') return;
    st.sig='invalid';
    xmSetSourceOpen(st,false);
    const toggle=h('button',{type:'button',class:'dck-memory-btn','aria-expanded':'false',onclick:()=>{
      const open=!st.box.hasAttribute('data-dck-memory-open');
      xmSetSourceOpen(st,open);
      toggle.textContent=open?'Hide source':'Show source';
      toggle.setAttribute('aria-expanded',String(open));
    }},'Show source');
    st.card.replaceChildren(h('div',{class:'dck-memory-body'},
      h('div',{class:'dck-memory-title'},icon('info',14),'Invalid memory proposal'),
      h('div',{class:'dck-memory-key'},'The response contains incomplete or invalid memory data. Nothing was saved.'),
      h('div',{class:'dck-memory-actions'},toggle)));
  }
  function xmEnsureCard(pre,path,now,dark) {
    const box=xmCardBox(pre), raw=pre.textContent || '';
    let st=xmCards.get(pre);
    if (st && (st.box!==box || st.path!==path)) {xmDropCard(st);xmCards.delete(pre);st=null;}
    if (!st) {
      st={box,path,raw,changed:now,sig:'',card:h('div',{class:'dck-vis dck-memory-inline','data-dck-memory-card':'','aria-live':'polite'})};
      xmCards.set(pre,st);
      xmShowPending(st);
    } else if (raw!==st.raw) {
      st.raw=raw;st.changed=now;
      xmShowPending(st);
    }
    const theme=dark?'dark':'light';
    if (st.card.getAttribute('data-theme')!==theme) st.card.setAttribute('data-theme',theme);
    if (!st.card.isConnected || st.card.previousElementSibling!==box) box.after(st.card);
    if (!box.hasAttribute('data-dck-memory-source')) box.setAttribute('data-dck-memory-source','');
    return st;
  }
  function xmPrimeCards(pres) {
    const path=location.pathname;
    if (!xmEnabled() || !XM.XM_PATH.test(path)) return;
    const now=Date.now(),dark=pageIsDark();
    for (const pre of pres) {
      if (!pre.isConnected) continue;
      if (SITE.blockLang(pre)==='dck-memory' && xmAssistantBlock(pre)) {
        xmEnsureCard(pre,path,now,dark);
      } else if (xmCards.has(pre)) {
        xmDropCard(xmCards.get(pre));xmCards.delete(pre);
      }
    }
  }
  function xmDrawRow(item,before,receipt,reviewed,targetError,grouped=false) {
    const {p} = item;
    const name = xmSession;
    const title = receipt ? ({saved:receipt.auto?'Memory saved automatically':'Memory saved',dismissed:'Memory proposal dismissed',undone:'Memory save undone'})[receipt.status] : reviewed ? 'Memory proposal reviewed' : p.action === 'delete' ? 'Memory deletion proposed' : before ? 'Memory update proposed' : 'Memory proposed';
    const label = h('div',{class:'dck-memory-title'},icon(receipt?.status==='saved'?'check':receipt?.status==='dismissed'?'close':'archive',14),title);
    const value = receipt && receipt.status === 'saved' && receipt.after ? receipt.after.value : p.value;
    const prior = !reviewed && before ? h('div',{class:'dck-memory-prior'},before.value) : null;
    const manualHint = !reviewed && targetError ? h('div',{class:'dck-memory-key'},targetError) : !reviewed && before && (!before.automatic || !before.enabled) ? h('div',{class:'dck-memory-key'},'Manual or inactive memory · approval required') : null;
    const actions = h('div',{class:'dck-memory-actions'});
    const btn = (label,fn) => h('button',{type:'button',class:'dck-memory-btn',onclick:()=>{if(name===xmSession)fn();}},label);
    if (!reviewed) {
      if(!targetError)actions.append(btn('Approve',()=>xmReviewProposal(item,before,p,true)));
      actions.append(btn('Dismiss',()=>xmReviewProposal(item,before,p,false)));
    } else if (receipt && receipt.status === 'saved' && receipt.undoable && sameStoredValue(before,receipt.after)) {
      actions.append(btn('Undo',()=>xmUndo(item,receipt)));
    }
    const memoryName=XM.memoryTitle(before||receipt?.before||receipt?.after||{key:p.title||p.key||'Memory'});
    const details=[prior,value?h('div',{class:'dck-memory-value'},value):null,manualHint];
    if(grouped){
      label.classList.add('dck-memory-batch-status');
      return h('div',{class:'dck-memory-body dck-memory-batch-row'},
        h('div',{class:'dck-memory-batch-details'},h('div',{class:'dck-memory-key'},memoryName),...details,label),actions);
    }
    return h('div',{class:'dck-memory-body'},label,h('div',{class:'dck-memory-key'},memoryName),...details,actions);
  }
  function xmDrawCard(st,rows){
    const session=xmSession;
    const state=rows.map(row=>{
      const reviewed=memoryReviewed.includes(row.item.id);
      const receipt=reviewed?xmReceipts.get(xmReceiptKey(session,row.item.id)):null;
      return {...row,reviewed,receipt};
    });
    if(rows.length===1){
      const r=state[0];st.card.replaceChildren(xmDrawRow(r.item,r.before,r.receipt,r.reviewed,r.targetError));return;
    }
    const pending=state.filter(x=>!x.reviewed),approvable=pending.filter(x=>!x.targetError);
    const saved=state.filter(x=>x.receipt?.status==='saved').length;
    const reviewedCount=state.length-pending.length;
    const title=state.length+' memory proposals';
    const status=saved?saved+' saved'+(pending.length?' · '+pending.length+' pending':''):reviewedCount?reviewedCount+' reviewed':'';
    const header=h('div',{class:'dck-memory-batch-head'},h('div',{class:'dck-memory-title'},icon('archive',14),title),status?h('span',{class:'dck-memory-key'},status):null);
    const actions=h('div',{class:'dck-memory-actions dck-memory-batch-actions'});
    const btn=(label,fn)=>h('button',{type:'button',class:'dck-memory-btn',onclick:()=>{if(session===xmSession)fn();}},label);
    if(approvable.length>1)actions.append(btn(approvable.length===pending.length?'Approve all':'Approve valid',()=>{
      if(approvable.some(x=>x.item.p.action==='delete')&&!window.confirm('Approve all valid memory proposals, including deletions?'))return;
      xmReviewMany(approvable,true);
    }));
    if(pending.length>1)actions.append(btn('Dismiss all',()=>xmReviewMany(pending,false)));
    st.card.replaceChildren(header,...state.map(r=>xmDrawRow(r.item,r.before,r.receipt,r.reviewed,r.targetError,true)),actions);
  }
  function xmSyncCards(force = false) {
    const now=Date.now();
    if (!xmEnabled()) {
      for (const st of xmCards.values()) xmDropCard(st);
      xmCards.clear(); xmAuto=null; return;
    }
    if (!force && now-xmLastScan < 400) return;
    xmLastScan=now;
    const path=location.pathname;
    const live = new Set();
    const response = xmAutoResponse();
    const el = getComposer();
    const generating = el && SITE.sendControl(el,true).state === 'stop';
    const latest = generating ? SITE.chatMessages().at(-1) : null;
    const dark=pageIsDark(),responses=new Set();
    if(XM.XM_PATH.test(path))for(const pre of SITE.codeBlocks()){
      if(SITE.blockLang(pre)!=='dck-memory'||!xmAssistantBlock(pre))continue;
      live.add(pre);
      const st=xmEnsureCard(pre,path,now,dark);
      if(SITE.blockBusy(pre)||(latest&&latest.contains(pre))){st.changed=now;xmShowPending(st);}
      responses.add(pre.closest('.ds-message'));
    }
    for(const [pre,st] of xmCards)if(!live.has(pre)||!pre.isConnected){xmDropCard(st);xmCards.delete(pre);}
    let autoRows=null;
    for(const reply of responses){
      const state=xmResponseState(reply,memories,now);
      for(const b of state.blocks){
        if(!b.st)continue;
        if(!b.ready){xmShowPending(b.st);continue;}
        if(!b.parsed){xmShowInvalid(b.st);continue;}
        // Do not present actionable buttons while a sibling is still streaming.
        if(!state.settled){xmShowPending(b.st);continue;}
        const sig=JSON.stringify([xmSession,b.rows.map(r=>{
          const reviewed=memoryReviewed.includes(r.item.id),receipt=reviewed?xmReceipts.get(xmReceiptKey(xmSession,r.item.id)):null;
          return [r.item.id,r.before,r.targetError,reviewed,receipt?.status,receipt?.undoable];
        })]);
        if(b.st.sig!==sig){xmSetSourceOpen(b.st,false);xmDrawCard(b.st,b.rows);b.st.sig=sig;}
      }
      if(reply===response&&xmAuto&&state.settled&&state.valid&&state.autoSettled&&!state.entries.some(x=>x.targetError)&&state.blocks.every(b=>!xmAuto.oldBlocks.has(b.pre)&&!xmAuto.oldProposals.has(b.pre.textContent||''))){
        autoRows=state.entries.filter(r=>!memoryReviewed.includes(r.item.id)&&r.item.p.action==='upsert'&&(!r.before||(r.before.automatic&&r.before.enabled)));
      }
    }
    if(!xmBusy&&xmAuto&&autoRows&&autoRows.length){
      const tracking=xmAuto;xmAuto=null;
      logEvent('Memory auto-save: saving '+autoRows.length+' settled proposal(s)');
      xmReviewMany(autoRows,true,true,tracking);
    }
  }


  // ---------- Memory tab ----------
  function memoryRow(m) {
    const title=XM.memoryTitle(m);
    return h('div',{class:'dck-memory-row'+(m.enabled===false?' inactive':'')},
      h('div',{class:'dck-grow'},
        h('div',{class:'dck-name'},title,m.enabled===false?h('span',{class:'dck-memory-inactive'},'Inactive'):null),
        h('div',{class:'dck-sub clip',title:m.value},m.value)),
      iconBtn('edit','Edit '+title,()=>{ui.editingMemory=m.id;render();}));
  }
  function memoryEditor(m, creating=false) {
    const key=h('input',{value:creating?'':XM.memoryTitle(m),placeholder:'Title','aria-label':'Title'});
    const val=h('textarea',{value:m.value,placeholder:'Memory','aria-label':'Memory',rows:4});
    const cat=categorySelect('memory',m);
    const save=restore=>{
      if(!key.value.trim()||!val.value.trim()){
        toast('A memory needs a title and a value');
        (!key.value.trim()?key:val).focus();return;
      }
      if (!creating) m = memories.find(row => row.id === m.id);
      if(creating||key.value.trim()!==XM.memoryTitle(m))m.key=key.value.trim();
      m.value=val.value.trim();m.importance='first';
      if(restore)m.enabled=true;
      setCategory('memory',m,cat.value);expandCategory('memory',cat.value);
      if(creating){memories.push(m);ui.memorySearch='';}
      ui.editingMemory=null;commit();render();
    };
    return h('div',{class:'dck-card dck-editor active'},
      key,val,cat,
      !creating&&m.enabled===false?h('div',{class:'dck-sub'},'This legacy memory is inactive. Restore it to include it in new chats.'):null,
      h('div',{class:'dck-actions'},
        h('button',{type:'button',class:'dck-btn primary',onclick:()=>save(false)},'Save'),
        !creating&&m.enabled===false?h('button',{type:'button',class:'dck-btn',onclick:()=>save(true)},'Restore'):null,
        h('button',{type:'button',class:'dck-btn',onclick:()=>{ui.editingMemory=null;render();}},'Cancel'),
        creating?null:h('button',{type:'button',class:'dck-btn danger push',onclick:()=>{memories=memories.filter(note=>note.id!==m.id);ui.editingMemory=null;commit();render();}},'Delete')));
  }
  function renderMemory(body) {
    const help='Include active memories and memory instructions with the first message of each new chat, or use Insert now. DeepSeek can propose memory changes. Notes are shared across DeepSeek accounts in this browser extension.';
    const use=settingRow('Use memory',help,settings.memoryEnabled,v=>{settings.memoryEnabled=v;commit();render();});
    const auto=settingRow('Automatically save memories',null,settings.memoryAutoSave===true,v=>{
      if(v&&!window.confirm('Automatically save model-suggested memories? Suggestions can be inaccurate or sensitive. Manual or inactive memories and deletions still require approval.')){render();return;}
      settings.memoryAutoSave=v;xmAuto=null;xmSendSerial++;commit();render();
    });
    body.append(h('div',{class:'dck-card dck-memory-controls'},use,settings.memoryEnabled?auto:null));
    const query=h('input',{type:'search',class:'dck-memory-search',value:ui.memorySearch,placeholder:'Search memories…','aria-label':'Search memories'});
    const count=h('span',{class:'dck-faint'},'');
    const head=h('div',{class:'dck-memory-list-head'},group('Memories'),count);
    const list=h('div',{class:'dck-memory-list'});
    const draw=()=>{
      const q=ui.memorySearch.trim().toLowerCase();
      const matches=memories.filter(m=>!q||[XM.memoryTitle(m),m.key,m.value,itemCategory('memory',m)].some(x=>String(x||'').toLowerCase().includes(q)));
      count.textContent=(q?matches.length+' of ':'')+memories.length+' '+(memories.length===1?'note':'notes');
      list.replaceChildren();
      for(const name of categoryNames('memory')){
        const rows=matches.filter(m=>itemCategory('memory',m)===name).map(memoryRow);
        if(q&&!rows.length)continue;
        const section=categorySection('memory',name,rows,{protected:name===GENERAL,forceOpen:!!q});
        section.classList.add('dck-memory-category');list.append(section);
      }
      if(!matches.length)list.append(h('div',{class:'dck-hint'},q?'No matching memories.':'No notes yet.'));
    };
    query.addEventListener('input',()=>{ui.memorySearch=query.value;draw();});
    body.append(head,query,list);
    const size=XM.memoryPlan(memories,'',0,{sentCount:0}).tokens;
    if(size>XM.MEMORY_WARN_TOKENS)body.append(h('div',{class:'dck-hint dck-memory-warning'},'Your saved memories are large (~'+size.toLocaleString()+' estimated tokens). Consider consolidating them to reduce context usage.'));
    body.append(newButton('New note',()=>{ui.editingMemory=NEW_ITEM;render();}),categoryButton('memory'));
    draw();
  }

  // ---------- Snippets tab ----------
  function snippetEditor(s, creating = false) {
    const name = h('input', { value: s.name, placeholder: 'name (used after the /)', 'aria-label': 'Snippet name' });
    const text = h('textarea', { value: s.text, placeholder: 'Snippet text', 'aria-label': 'Snippet text' });
    const cat = categorySelect('snippets', s);
    return h('div', { class: 'dck-card dck-editor active' },
      h('div', { class: 'dck-slashname' }, h('span', {}, '/'), name),
      text, varChips(text), cat,
      h('div', { class: 'dck-actions' },
        h('button', {
          type: 'button', class: 'dck-btn primary',
          onclick: () => {
            const nm = cleanSnippetName(name.value);
            if (!nm) { toast('Give the snippet a name'); return; }
            if (!creating) s = settings.snippets.find(row => row.id === s.id);
            s.name = nm; s.text = text.value; setCategory('snippets', s, cat.value); expandCategory('snippets', cat.value);
            if (creating) settings.snippets.unshift(s);
            ui.search = ''; ui.editingSnippetId = null; commit(); render();
          },
        }, 'Save'),
        h('button', { type: 'button', class: 'dck-btn', onclick: () => { ui.editingSnippetId = null; render(); } }, 'Cancel'),
        creating ? null : h('button', { type: 'button', class: 'dck-btn danger push', onclick: () => { settings.snippets = settings.snippets.filter((x) => x.id !== s.id); ui.editingSnippetId = null; commit(); render(); } }, 'Delete')));
  }

  function renderSnippets(body) {
    const search = h('input', { class: 'dck-search', value: ui.search, placeholder: 'Search snippets, or type / in chat', 'aria-label': 'Search snippets' });
    search.addEventListener('input', () => {
      ui.search = search.value;
      render();
      const again = ui.drawer.querySelector('.dck-search');
      if (again) { again.focus(); try { again.setSelectionRange(again.value.length, again.value.length); } catch (e) { /* ignore */ } }
    });
    body.append(h('div', { class: 'dck-searchwrap' }, h('span', { class: 'dck-searchicon' }, icon('search')), search));

    const list = searchSnippets(settings.snippets, ui.search);
    const searching = !!ui.search.trim();
    for (const name of categoryNames('snippets')) {
      const rows = list.filter(s => itemCategory('snippets', s) === name).map(s =>
        h('div', { class: 'dck-card dck-rowcard' },
          h('div', { class: 'dck-grow' },
            h('div', { class: 'dck-name' }, '/' + s.name),
            h('div', { class: 'dck-sub clip' }, s.text.replace(/\s+/g, ' ').slice(0, 90))),
          iconBtn('edit', 'Edit /' + s.name, () => { ui.editingSnippetId = s.id; render(); })));
      if (!searching || rows.length) body.append(categorySection('snippets', name, rows, { protected: name === GENERAL, forceOpen: searching }));
    }
    if (searching && !list.length) body.append(h('div', { class: 'dck-hint' }, 'No snippets match your search.'));
    body.append(newButton('New snippet', () => { ui.editingSnippetId = NEW_ITEM; render(); }), categoryButton('snippets'));
  }

  // ---------- Settings tab ----------
  // ---------- Diagnostics ----------
  function diagnostics() {
    const p = SITE.probe();
    const rows = [];
    const add = (label, ok, detail, warning = false) => rows.push({ label, ok, detail, warning });
    const hidden = settings.showInjected === false;
    add('Message box', p.composer, p.composer ? '<' + p.composerTag + '>' + (p.box ? ', rounded box found (' + p.boxWidth + 'px wide)' : ', rounded box not found') : 'not found - the site may have changed');
    const sendDetail = {
      ready: [true, 'recognized (' + (p.sendMethod === 'icon' ? 'Send icon' : 'button label/type') + ')'],
      stop: [null, 'Stop icon recognized - generating response'],
      disabled: [null, 'Send control recognized but disabled'],
      fallback: [null, 'unverified - positional fallback only; mouse sends not detected', true],
      unknown: [false, 'unrecognized composer action - site markup may have changed'],
      missing: [false, 'not found - mouse send detection and automatic fallback unavailable'],
    }[p.sendState];
    if (sendDetail) {
      if (p.sendFallback && p.sendState === 'disabled') sendDetail[1] += '; unverified fallback available';
      add('Send button', sendDetail[0], sendDetail[1], !!sendDetail[2] || (p.sendFallback && p.sendState !== 'ready'));
    }
    add('Toolbar pills', settings.showChips === false ? null : (p.pills > 0 ? true : null), p.pills + ' found (DeepThink, Search)' + (p.pills || settings.showChips === false ? '' : ' - chips will sit above the box'));
    add('Chip row', settings.showChips === false ? null : !!document.getElementById('dck-chips'), settings.showChips === false ? 'turned off' : (chips.inline ? 'in the message box toolbar' : 'above the message box (toolbar not found or box too narrow)'));
    const vOn = chartsOn();
    add('Widget sandbox', !vOn ? null : (vis.sandbox === 'ok' ? true : vis.sandbox === 'blocked' ? false : null), !vOn ? 'visuals are off' : vis.sandbox === 'ok' ? 'isolated frames run scripts here' : vis.sandbox === 'blocked' ? 'blocked on this page - charts still work, widgets will not' : 'checking...');
    add('Visuals on page', null, vOn ? vis.list.filter((x) => x.kind !== 'ask').length + ' chart/viz block(s), ' + vis.list.filter((x) => x.kind !== 'ask' && x.rendered).length + ' drawn, ' + vis.list.filter((x) => x.kind !== 'ask' && x.error).length + ' with an error' : 'off');
    add('Question forms', null, vis.list.filter((x) => x.kind === 'ask').length + ' on this page, ' + vis.list.filter((x) => x.kind === 'ask' && x.error).length + ' with an error, ' + [...askPending.values()].filter(entry => entry.path === location.pathname).length + ' pending submission(s)');
    add('Send tracking', null, sends.size + ' awaiting confirmation');
    const error = pendingSaveError || storage.error;
    add('Storage', error ? false : null, error ? 'last write failed: ' + error : 'writes OK');
    add('Hidden-mode cleanup', null, !settings.enabled ? 'off (Kit is disabled)' : hidden ? 'on, ' + diag.stripped + ' block(s) hidden this session' : 'off (context is Visible)');
    const toolsState = settings.codeTools === false ? 'tools off' : 'tools on';
    add('Code block headers', settings.codeTools === false || !p.codeBlocks ? null : p.codeHeaders === p.codeBlocks, p.codeBlocks + ' code block(s), ' + p.codeHeaders + ' with a Copy button found, ' + toolsState);
    add('Reasoning blocks', null, p.reasoning + ' found (' + p.reasoningOpen + ' open, ' + p.reasoningLive + ' thinking), fold ' + (document.documentElement.hasAttribute('data-dck-fold') ? 'on' : 'off'));
    add('Chat', null, chatPathLabel() + ', message count ' + chatCount());
    let bytes = 0;
    try { bytes = JSON.stringify({ settings, memories, counts }).length; } catch (e) { bytes = 0; }
    add('Stored data', null, memories.length + ' notes, ' + (settings.snippets || []).length + ' snippets, ' + Object.keys(counts || {}).length + ' chats counted, ~' + (bytes / 1024).toFixed(1) + ' KB');
    return rows;
  }

  function chatPathLabel() { return location.pathname === '/' ? 'new chat' : 'existing chat'; }

  function diagnosticsText() {
    const manifest = chrome.runtime && chrome.runtime.getManifest ? chrome.runtime.getManifest() : { version: '?' };
    const lines = ['DeepSeek Kit ' + manifest.version, 'Chart runtime: ' + (globalThis.DCK_VEGA_RUNTIME ? 'Vega-Lite available (verify each chart engine marker)' : 'Native SVG only'), 'Page: ' + location.pathname.replace(/[^/]+$/, '<id>'), 'Browser: ' + navigator.userAgent, ''];
    diagnostics().forEach((r) => lines.push((r.ok === true ? '[ok]   ' : r.ok === false ? '[FAIL] ' : r.warning ? '[warn] ' : '[info] ') + r.label + ': ' + r.detail));
    lines.push('', 'Recent events:');
    diag.events.forEach((e) => lines.push('  ' + e.t.toTimeString().slice(0, 8) + ' ' + e.msg));
    if (!diag.events.length) lines.push('  (none)');
    return lines.join('\n');
  }

  function renderDiagnostics(body) {
    const rows = diagnostics();
    const bad = rows.filter((r) => r.ok === false);
    const warnings = rows.filter(r => r.ok !== false && r.warning);
    const rest = rows.filter(r => r.ok !== false && !r.warning);
    const dot = (r) => h('span', { class: 'dck-diagdot ' + (r.ok === true ? 'ok' : r.ok === false ? 'bad' : r.warning ? 'warn' : 'info') });
    const line = (r, compact) => h('div', { class: 'dck-diagrow' + (compact ? ' compact' : '') }, dot(r), h('div', { class: 'dck-grow' }, h('div', { class: 'dck-name' }, r.label), h('div', { class: 'dck-sub' }, r.detail)));
    const toggle = (label, open, flip) => h('button', { type: 'button', class: 'dck-diagtoggle' + (open ? ' open' : ''), 'aria-expanded': open ? 'true' : 'false', onclick: () => { flip(); render(); } }, icon('chev', 14), label);
    const card = h('div', { class: 'dck-diag' });
    if (!bad.length && !warnings.length) card.append(h('div', { class: 'dck-diagsum ok' }, dot({ ok: true }), 'Everything found'));
    bad.forEach(r => card.append(line(r, false)));
    warnings.forEach(r => card.append(line(r, false)));
    card.append(toggle((bad.length || warnings.length ? 'Other checks (' : 'All checks (') + rest.length + ')', ui.diagAll, () => { ui.diagAll = !ui.diagAll; }));
    if (ui.diagAll) rest.forEach((r) => card.append(line(r, true)));
    card.append(toggle('Recent events (' + diag.events.length + ')', ui.diagEvents, () => { ui.diagEvents = !ui.diagEvents; }));
    if (ui.diagEvents) {
      if (!diag.events.length) card.append(h('div', { class: 'dck-sub' }, 'Nothing yet this session.'));
      diag.events.slice(-8).reverse().forEach((e) => card.append(h('div', { class: 'dck-sub dck-diagevent' }, e.t.toTimeString().slice(0, 8) + '  ' + e.msg)));
    }
    body.append(card);
    body.append(h('div', { class: 'dck-two' },
      h('button', { type: 'button', class: 'dck-btn', onclick: () => { render(); if (chartsOn()) runSandboxProbe().then(() => render()); } }, 'Refresh'),
      h('button', {
        type: 'button', class: 'dck-btn',
        onclick: () => {
          const text = diagnosticsText();
          const done = () => toast('Report copied (no message text included)');
          if (navigator.clipboard && navigator.clipboard.writeText) navigator.clipboard.writeText(text).then(done, () => toast('Could not copy'));
          else toast('Could not copy');
        },
      }, 'Copy report')));
  }

  // A setting row. `help` is optional: a string (or a function returning one, for text that depends on a live value)
  // adds an info button beside the name that opens the explanation inline, under the name. Only one panel is open at a time.
  function settingRow(title, help, checked, onchange) {
    const row = h('div', { class: 'dck-setrow' });
    const name = h('div', { class: 'dck-name' }, h('span', {}, title));
    const grow = h('div', { class: 'dck-grow' }, name);
    if (help) {
      const id = 'dck-help-' + title.toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-|-$/g, '');
      const panel = h('div', { class: 'dck-help', id: id, role: 'note' });
      panel.hidden = true;
      const btn = h('button', { type: 'button', class: 'dck-infobtn', 'aria-label': 'About ' + title, 'aria-expanded': 'false', 'aria-controls': id }, icon('info', 14));
      const show = (open) => {
        btn.setAttribute('aria-expanded', open ? 'true' : 'false');
        if (open) panel.textContent = typeof help === 'function' ? help() : help;
        panel.hidden = !open;
        row.classList.toggle('helpopen', open);
      };
      btn.addEventListener('click', () => {
        const open = ui.helpOpen !== id;
        if (open && ui.drawer) ui.drawer.querySelectorAll('.dck-infobtn[aria-expanded="true"]').forEach((b) => { if (b !== btn) b.click(); });
        ui.helpOpen = open ? id : null;
        show(open);
      });
      name.append(btn);
      grow.append(panel);
      if (ui.helpOpen === id) show(true); // survives a re-render of the drawer
    }
    row.append(grow, sw(checked, onchange, title));
    return row;
  }

  function accordion(id, title, sub, buildBody) {
    const open = ui.settingsOpen === id;
    const wrap = h('div', { class: 'dck-acc' + (open ? ' open' : '') },
      h('button', {
        type: 'button', class: 'dck-acchead', 'aria-expanded': open ? 'true' : 'false',
        onclick: () => { ui.settingsOpen = open ? null : id; ui.helpOpen = null; render(); },
      },
        h('div', { class: 'dck-grow' }, h('div', { class: 'dck-name' }, title), h('div', { class: 'dck-sub' }, sub)),
        icon('chev')));
    if (open) { const box = h('div', { class: 'dck-accbody' }); buildBody(box); wrap.append(box); }
    return wrap;
  }

  function renderSettings(body) {
    const onCount = (list) => list.filter(Boolean).length + ' of ' + list.length + ' on';
    body.append(group('Chat Behavior'));
    body.append(accordion('messages', 'Messages', onCount([settings.autoInsertOnEnter, settings.showSummary, settings.showChips, !!settings.collapseThinking, !!settings.listContinue, !!settings.askAutoSend, settings.followupSuggestions !== false, settings.tableTools !== false]), (box) => {
      box.append(settingRow('Continue lists with Shift+Enter', null, !!settings.listContinue, (v) => { settings.listContinue = v; commit(); }));
      box.append(settingRow('Insert context on Enter', 'When enabled, Kit automatically adds scheduled prompts and eligible memory to your message when you send it. When disabled, use Insert now to add context manually.', settings.autoInsertOnEnter, (v) => { settings.autoInsertOnEnter = v; commit(); }));
      box.append(settingRow('Next-message summary', 'Shows which prompts and memories are scheduled to be included in your next message. This is not a summary of your conversation.', settings.showSummary, (v) => { settings.showSummary = v; commit(); }));
      box.append(settingRow('Collapse reasoning', 'Folds DeepSeek\'s reasoning content to its header while it is generating and after it finishes. Click the header to expand it.', !!settings.collapseThinking, (v) => { settings.collapseThinking = v; commit(); }));
      box.append(settingRow('Chips in the toolbar', 'Displays which prompts and memories are due for your next message, along with whether context is Visible or Hidden, beside DeepThink and Search.', settings.showChips !== false, (v) => { settings.showChips = v; commit(); liveSig = ''; refreshAll(true); }));
      box.append(settingRow('Send answers straight away', 'When enabled, submitting a question form sends your answers immediately. When disabled, answers are inserted into the message box for you to review and send.', !!settings.askAutoSend, (v) => {
        settings.askAutoSend = v; commit();
        vis.list.forEach((st) => { if (st.ask) st.ask.setSubmitLabel(askLabel()); });
      }));
      box.append(settingRow('Follow-up suggestions', null, settings.followupSuggestions !== false, (v) => {
        settings.followupSuggestions = v; commit();
      }));
      box.append(settingRow('Markdown table tools', null, settings.tableTools !== false, (v) => {
        settings.tableTools = v; commit();
      }));
      box.append(h('div', { class: 'dck-setrow' },
        h('div', { class: 'dck-grow' }, h('div', { class: 'dck-name' }, 'Kit button position'), h('div', { class: 'dck-sub' }, 'Drag the button to move it; it docks to the nearest side')),
        h('button', { type: 'button', class: 'dck-btn', onclick: () => { resetFab(); toast('Button position reset'); } }, 'Reset')));
    }));

    body.append(group('Response Display'));
    body.append(accordion('code', 'Code blocks', settings.codeTools === false ? 'Off' : 'Collapse, ZIP, preview and line numbers', (box) => {
      box.append(settingRow('Code block tools', 'Adds Collapse/Expand and + ZIP controls to code block headers.', settings.codeTools !== false, (v) => {
        settings.codeTools = v;
        commit(); syncAll();
      }));
      box.append(settingRow('Line numbers', null, !!settings.lineNumbers, (v) => { settings.lineNumbers = v; commit(); syncAll(); }));
      box.append(settingRow('Markdown preview', null, settings.mdPreview !== false, (v) => { settings.mdPreview = v; commit(); syncAll(); }));
      // "Always collapse" takes over from "Collapse long blocks": while it is on, that switch and its line limit are greyed out.
      const alwaysRow = settingRow('Always collapse', 'Collapses every code block of more than ' + COLLAPSE_MIN_LINES + ' lines, whatever its length. Individual blocks can still be expanded. While on, Collapse long blocks does not apply.', !!settings.collapseAlways, (v) => {
        settings.collapseAlways = v;
        commit(); syncAll(); syncCollapseRows();
      });
      const longRow = settingRow('Collapse long blocks', () => 'Automatically collapses code blocks exceeding ' + (settings.collapseLines || 20) + ' lines. Individual blocks can still be expanded.', !!settings.collapseLong, (v) => {
        settings.collapseLong = v;
        commit(); syncAll(); syncCollapseRows();
      });
      const linesIn = h('input', { type: 'number', min: COLLAPSE_MIN_LINES, step: 1, value: Math.max(COLLAPSE_MIN_LINES, settings.collapseLines || 20), 'aria-label': 'Lines before a block collapses', class: 'dck-linesin' });
      linesIn.addEventListener('change', () => {
        const parsed = parseInt(linesIn.value, 10);
        const n = Number.isFinite(parsed) ? Math.max(COLLAPSE_MIN_LINES, parsed) : 20;
        linesIn.value = n;
        if (n === settings.collapseLines) return;
        settings.collapseLines = n;
        commit(); syncAll();
      });
      const linesRow = h('div', { class: 'dck-setrow' }, h('div', { class: 'dck-grow' }, h('div', { class: 'dck-name' }, 'Lines before collapsing')), linesIn);
      function syncCollapseRows() {
        const always = !!settings.collapseAlways;
        const idle = always || !settings.collapseLong;
        longRow.classList.toggle('dck-disabled', always);
        longRow.querySelector('input[type=checkbox]').disabled = always;
        linesRow.classList.toggle('dck-disabled', idle);
        linesIn.disabled = idle;
      }
      syncCollapseRows();
      box.append(alwaysRow, longRow, linesRow);
    }));

    body.append(accordion('visuals', 'Visuals', settings.visualsEnabled === false ? 'Off' : 'Charts and widgets drawn in the chat', (box) => {
      box.append(settingRow('Draw charts and widgets', 'Renders chart and viz code blocks as inline cards. Widgets execute generated code in an isolated iframe, but can navigate that frame. Treat generated widget code as untrusted.', settings.visualsEnabled !== false, (v) => {
        settings.visualsEnabled = v; commit(); syncVisuals(); liveSig = ''; refreshAll(true);
      }));
      box.append(settingRow('Ask the model for visuals', null, settings.visualsPrompt !== false, (v) => {
        settings.visualsPrompt = v; commit(); liveSig = ''; refreshAll(true);
      }));
    }));

    body.append(group('Tools & Maintenance'));
    body.append(accordion('vars', 'Variables', VARIABLES.length + ' available in prompts, notes and snippets', (box) => {
      const grid = h('div', { class: 'dck-vargrid' });
      VARIABLES.forEach((v) => grid.append(h('div', {}, h('span', { class: 'dck-vchip static' }, '{{' + v.name + '}}'), h('div', { class: 'dck-faint' }, v.desc))));
      box.append(grid);
    }));

    const checks = diagnostics();
    const problems = checks.filter(r => r.ok === false).length;
    const warnings = checks.filter(r => r.ok !== false && r.warning).length;
    const summary = [problems ? problems + (problems === 1 ? ' problem found' : ' problems found') : '', warnings ? warnings + (warnings === 1 ? ' warning' : ' warnings') : ''].filter(Boolean).join(', ') || 'Everything found';
    body.append(accordion('diag', 'Diagnostics', summary, (box) => renderDiagnostics(box)));

    const importInput = h('input', { type: 'file', accept: 'application/json', style: 'display:none', 'aria-label': 'Import file' });
    importInput.addEventListener('change', async () => {
      try {
        const file = importInput.files[0];
        if (!file) return;
        if (file.size > 5 * 1024 * 1024) throw new Error('too large');
        const data = validateBackup(JSON.parse(await file.text()));
        const summary = [];
        if (data.settings) summary.push('Settings, prompts (' + settings.prompts.length + ' → ' + data.settings.prompts.length + '), snippets (' + settings.snippets.length + ' → ' + data.settings.snippets.length + ')');
        if (data.memories) summary.push('Memory notes (' + memories.length + ' → ' + data.memories.length + ')');
        if (!window.confirm('Replace the following data with this backup?\n\n' + summary.join('\n') + '\n\nExport your current data first if you need a recovery copy.')) return;
        if (data.settings) settings = data.settings;
        if (data.memories) memories = data.memories;
        xmCancel();commit(!!data.memories,false,!!data.settings); syncAll(); render(); toast('Imported');
      } catch (err) { toast('Invalid file'); }
      finally { importInput.value = ''; } // also reset after cancellation
    });
    body.append(accordion('data', 'Backup', 'Export or import your prompts, notes and snippets', (box) => {
      box.append(h('div', { class: 'dck-two' },
        h('button', {
          type: 'button', class: 'dck-btn',
          onclick: () => {
            saveFile('deepseek-kit.json', JSON.stringify({ settings, memories }, null, 2), 'application/json');
          },
        }, icon('down'), 'Export'),
        h('button', { type: 'button', class: 'dck-btn', onclick: () => importInput.click() }, icon('up'), 'Import')),
        importInput);
    }));
  }

  // ---------- Drawer ----------
  function previewData() {
    const el = getComposer();
    const text = el ? stripContext(el.value) : '';
    const count = chatCount();
    const due = shouldInject(settings, count, memories);
    return { due: due, text: buildPrefix(settings, memories, text, count, !due, ctxFor(count)) };
  }

  function renderPreview(drawer) {
    const d = previewData();
    drawer.append(h('div', { class: 'dck-preview', role: 'dialog', 'aria-label': 'Preview' },
      h('div', { class: 'dck-head' }, h('span', { class: 'dck-title' }, 'Preview'),
        iconBtn('close', 'Close preview', () => { ui.preview = null; render(); })),
      h('div', { class: 'dck-previewbody' },
        h('div', { class: 'dck-hint' }, d.due ? 'This is added to your next message.' : 'Nothing is due for the next message. Insert now would add:'),
        h('pre', { class: 'dck-pre' }, d.text || 'Nothing to add yet. Switch on a prompt or add a memory note.'))));
  }

  function render() {
    const drawer = ui.drawer;
    if (!drawer) return;
    const oldBody = drawer.querySelector('.dck-body');
    const scroll = oldBody ? oldBody.scrollTop : 0;
    drawer.textContent = '';

    drawer.append(h('div', { class: 'dck-head' },
      h('div', { class: 'dck-titlewrap' }, h('span', { class: 'dck-title' }, 'DeepSeek Kit'), h('span', { class: 'dck-faint' }, 'v' + kitVersion())),
      h('div', { class: 'dck-headright' },
        h('label', { class: 'dck-onlabel' }, h('span', {}, 'On'), sw(settings.enabled, (v) => { settings.enabled = v; commit(); }, 'Enable DeepSeek Kit')),
        iconBtn('close', 'Close panel', () => drawer.classList.remove('open')))));

    const segBtns = [];
    const vis = (label, value) => {
      const b = h('button', {
        type: 'button', class: 'dck-seg', 'aria-pressed': 'false',
        onclick: () => {
          settings.showInjected = value;
          segBtns.forEach((x) => { x.el.className = 'dck-seg' + (x.value === value ? ' on' : ''); x.el.setAttribute('aria-pressed', String(x.value === value)); });
          commit();
          if (!value) scheduleStrip([document.body]);
        },
      }, label);
      const on = (settings.showInjected !== false) === value;
      b.className = 'dck-seg' + (on ? ' on' : '');
      b.setAttribute('aria-pressed', String(on));
      segBtns.push({ el: b, value: value });
      return b;
    };
    ui.strip = h('div', { class: 'dck-strip', id: 'dck-strip' });
    drawer.append(h('div', { class: 'dck-ctx' },
      h('div', { class: 'dck-ctxrow' },
        h('span', { class: 'dck-ctxlabel' }, 'Context in chat'),
        h('div', { class: 'dck-segs', role: 'group', 'aria-label': 'Context visibility' }, vis('Visible', true), vis('Hidden', false))),
      ui.strip));

    const tabs = [
      { id: 'prompts', label: 'Prompts', count: 0 },
      { id: 'memory', label: 'Memory', count: memories.length },
      { id: 'snippets', label: 'Snippets', count: settings.snippets.length },
      { id: 'settings', label: 'Settings', count: 0 },
    ];
    drawer.append(h('div', { class: 'dck-tabs', role: 'tablist', 'aria-label': 'Sections' },
      tabs.map((t) => h('button', {
        type: 'button', role: 'tab', class: 'dck-tab' + (ui.tab === t.id ? ' on' : ''), 'aria-selected': String(ui.tab === t.id),
        onclick: () => { ui.tab = t.id; ui.editingId = null; ui.editingSnippetId = null; ui.editingMemory = null; ui.categoryEdit = null; ui.dragPrompt = null; render(); },
      }, t.label, t.count ? h('span', { class: 'dck-badge' }, String(t.count)) : null))));

    const body = h('div', { class: 'dck-body', role: 'tabpanel' });
    if (ui.tab === 'prompts') renderPrompts(body);
    else if (ui.tab === 'memory') renderMemory(body);
    else if (ui.tab === 'snippets') renderSnippets(body);
    else renderSettings(body);
    drawer.append(body);
    body.scrollTop = scroll;

    let foot;
    if (ui.tab === 'snippets') {
      foot = h('div', { class: 'dck-foot' }, h('span', { class: 'dck-faint' }, 'Type / in chat to use a snippet.'));
    } else if (ui.tab === 'settings') {
      foot = h('div', { class: 'dck-foot between' },
        h('span', { class: 'dck-faint' }, 'v' + kitVersion() + ' - your data stays on this device'),
        h('button', {
          type: 'button', class: 'dck-btn danger',
          onclick: () => {
            if (!window.confirm('Reset all Kit settings, prompts, memory and snippets?')) return;
            settings = migrateSettings({}); memories = []; memoryReviewed=[]; ui.editingMemory = null; resetCounts(); resetFab(); ui.editingId = null; ui.editingSnippetId = null; commit(true,true,true); syncAll(); render();
          },
        }, 'Reset all'));
    } else {
      foot = h('div', { class: 'dck-foot' },
        h('button', { type: 'button', class: 'dck-btn primary grow', onclick: () => { if (insertContext(true)) toast('Context inserted'); } }, 'Insert now'),
        h('button', { type: 'button', class: 'dck-btn', onclick: () => { ui.preview = true; render(); } }, 'Preview'));
    }
    drawer.append(foot);

    if (ui.preview) renderPreview(drawer);
    else if (ui.categoryEdit) categoryEditor(drawer);
    else if (ui.tab === 'prompts' && ui.editingId !== null) {
      const creating = ui.editingId === NEW_ITEM;
      const builtin = !creating && Object.prototype.hasOwnProperty.call(BUILTINS, ui.editingId) ? ui.editingId : null;
      const p = creating ? { id: newId(), name: '', text: '', enabled: true, schedule: 'first', everyN: 5 } : settings.prompts.find(p => p.id === ui.editingId);
      if (p || builtin) overlay(drawer, creating ? 'New prompt' : 'Edit prompt', promptEditor(p, builtin, creating), () => { ui.editingId = null; render(); });
    } else if (ui.tab === 'memory' && ui.editingMemory !== null) {
      const creating = ui.editingMemory === NEW_ITEM;
      const m = creating ? { id: newId(), key: '', value: '', importance: 'first', enabled: true } : memories.find(note => note.id === ui.editingMemory);
      if (m) overlay(drawer, creating ? 'New note' : 'Edit note', memoryEditor(m, creating), () => { ui.editingMemory = null; render(); });
    } else if (ui.tab === 'snippets' && ui.editingSnippetId !== null) {
      const creating = ui.editingSnippetId === NEW_ITEM;
      const item = creating ? { id: newId(), name: '', text: '' } : settings.snippets.find(x => x.id === ui.editingSnippetId);
      if (item) overlay(drawer, creating ? 'New snippet' : 'Edit snippet', snippetEditor(item, creating), () => { ui.editingSnippetId = null; render(); });
    }
    refreshAll(true);
  }

  // ---------- DeepThink reasoning: fold ----------
  // The site draws a reasoning block as one container (it carries an inline `--collapsible-area-title-height`) whose
  // first child is the header ("Thought for N seconds") and whose other children are the steps: `.ds-think-content`
  // text plus the "Found N web pages" and "Read N pages" rows. A block the site has closed is just the header plus
  // two empty spacer divs.
  // With collapseThinking on, <html> gets the attribute `data-dck-fold` and a rule in content.css hides every non-empty child
  // after the header, so the block looks exactly like a closed one, while streaming and after a refresh alike.
  // Nothing is clicked and no site state changes. That is the point: the site's virtual list measures a folded block
  // from the start, so it never sees a block shrink after it has been measured (closing blocks by clicking their
  // header did exactly that, and made the page jump when scrolling up after a refresh).
  // The site still thinks a folded block is open, so a click on its header is handled here (initThinkTracker): it
  // unfolds the block by adding `dck-open`. The key of that message is remembered for this page session, so a block
  // you opened stays open when the site rebuilds that message as you scroll.
  const think = { opened: new Set() };
  const scheduleThinkScan = SITE.oncePerFrame(() => scanThinking());

  function applyFold() {
    const on = !!(settings.enabled && settings.collapseThinking);
    const root = document.documentElement;
    if (on !== root.hasAttribute('data-dck-fold')) { if (on) root.setAttribute('data-dck-fold', ''); else root.removeAttribute('data-dck-fold'); }
  }

  // Marks the blocks you opened again when the site has rebuilt their message.
  function scanThinking() {
    if (!think.opened.size || !settings.enabled || !settings.collapseThinking) return;
    SITE.reasoningBlocks().forEach((block) => {
      if (block.classList.contains('dck-open')) return;
      const key = SITE.blockKey(block);
      if (key && think.opened.has(key)) block.classList.add('dck-open');
    });
  }

  // A real click on a reasoning block's header. Capture phase, so it runs before the site's own handler.
  function initThinkTracker() {
    document.addEventListener('click', (e) => {
      if (!e.isTrusted || !settings.enabled || !settings.collapseThinking || !(e.target instanceof Element)) return;
      let el = e.target;
      for (let i = 0; i < 6 && el.parentElement; i++, el = el.parentElement) {
        const block = SITE.blockOfHeader(el);
        if (!block) continue; // not the header of a block
        if (block.classList.contains('dck-open')) return; // you already opened it: the site handles this click
        const key = SITE.blockKey(block);
        if (key) think.opened.add(key);
        block.classList.add('dck-open');
        if (SITE.blockIsOpen(block)) {
          // Folded by us, open as far as the site knows: unfold only. Letting the click through would close it.
          e.preventDefault();
          e.stopPropagation();
          logEvent('Reasoning block opened');
        } // else the site had it closed: let this click open it, and it will not be folded
        return;
      }
    }, true);
  }

  // ---------- DeepThink reasoning: live timer ----------
  // The site only writes "Thought for N seconds" at the end. While a block still says "Thinking", the Kit shows a
  // clock after the label ("23s", "86s"), counted from the moment it first saw that block thinking. Nothing is
  // requested and nothing on the site changes; our <span class="dck-think-timer"> is the only addition. It is checked
  // four times a second, only while a block is thinking, so the shown second is never more than a moment late.
  // After a refresh the real start is unknown, so a block that was already thinking when the page loaded gets no clock
  // (it would show a wrong number). Such a block is recognised by already holding a good amount of reasoning text, or
  // by appearing within the first seconds after the page loaded in an existing chat.
  const tt = { live: new Map(), hidden: new Set(), timer: 0, born: Date.now(), path: location.pathname };
  const TT_MIN_CHARS = 80; // a block that is just starting holds less text than this
  const TT_BOOT_MS = 4000;

  function scanThinkTimer() {
    const on = !!settings.enabled;
    if (location.pathname !== tt.path) {
      if (tt.path !== '/') { tt.live.clear(); tt.hidden.clear(); } // "/" becomes the chat's own address after the first message
      tt.path = location.pathname;
    }
    const now = Date.now();
    let anyLive = false;
    SITE.reasoningBlocks().forEach((block) => {
      const item = block.closest('[data-virtual-list-item-key]');
      const key = item ? String(item.getAttribute('data-virtual-list-item-key')) : block;
      const el = block.querySelector('.dck-think-timer');
      if (!SITE.blockLive(block)) { // finished (or not a reasoning header): no clock
        if (el) el.remove();
        tt.live.delete(key); tt.hidden.delete(key);
        return;
      }
      anyLive = true;
      if (!on || tt.hidden.has(key)) { if (el) el.remove(); return; }
      if (!tt.live.has(key)) {
        if (SITE.blockThoughtLength(block) > TT_MIN_CHARS || (now - tt.born < TT_BOOT_MS && location.pathname !== '/')) {
          tt.hidden.add(key); // thinking began before the Kit could see it
          return;
        }
        tt.live.set(key, now);
      }
      const text = DCK_LIB.formatElapsed(now - tt.live.get(key));
      const label = SITE.blockLabel(block);
      if (!label || !label.parentElement) return;
      let span = el;
      if (!span || span.previousElementSibling !== label) {
        if (span) span.remove();
        span = document.createElement('span');
        span.className = 'dck-think-timer';
        span.title = 'Time spent thinking so far (DeepSeek Kit)';
        label.after(span);
      }
      if (span.textContent !== text) span.textContent = text;
    });
    if (anyLive && on && !tt.timer) tt.timer = setInterval(scanThinkTimer, 250);
    else if ((!anyLive || !on) && tt.timer) { clearInterval(tt.timer); tt.timer = 0; }
  }
  const scheduleThinkTimerScan = SITE.oncePerFrame(scanThinkTimer);

  // ---------- Code block tools (buttons in the code block header: collapse, ZIP basket) ----------
  const tools = { basket: [], zip: null };
  // manual: block -> what the person chose with its Collapse/Expand button (true = collapsed). A manual choice outlasts any
  // collapse setting for as long as the page is loaded; everything else follows the collapse settings (see applyCollapse).
  const collapse = { manual: new WeakMap() };

  function lineCount(pre) { return (pre.textContent || '').replace(/\n$/, '').split('\n').length; }

  function setCollapsed(pre, on) {
    if (on) pre.setAttribute('data-dck-collapsed', ''); else pre.removeAttribute('data-dck-collapsed');
  }

  function blockInfo(pre) {
    const codeEl = pre.querySelector('code');
    const text = (codeEl || pre).textContent.replace(/\n$/, '');
    const hints = [langFromClass((codeEl && codeEl.className) || ''), langFromClass(pre.className)];
    // The header label comes from SITE.blockLang (first text node of the header). Reading the header's textContent
    // ran the label into the Copy/Download buttons ("pythonCopyDownload"), so every block fell back to .txt.
    const label = SITE.blockLang(pre);
    if (label) hints.push(label);
    const info = detectBlock(hints, text);
    const all = SITE.codeBlocks();
    return { text, lang: info.lang, kind: info.kind, name: suggestFilename(info.lang, text, all.indexOf(pre) + 1) };
  }

  function saveFile(name, data, type) {
    const blob = new Blob([data], { type: type || 'application/octet-stream' });
    const a = h('a', { href: URL.createObjectURL(blob), download: name, style: 'display:none' });
    document.body.append(a);
    a.click();
    setTimeout(() => { a.remove(); URL.revokeObjectURL(a.href); }, 1000);
  }

  // ----- ZIP basket (a small pill at the bottom of the page)
  function updateZipChip() {
    if (!tools.zip) { tools.zip = h('div', { id: 'dck-zipchip', style: 'display:none' }); document.body.append(tools.zip); }
    const n = tools.basket.length;
    tools.zip.style.display = n ? 'flex' : 'none';
    tools.zip.textContent = '';
    if (!n) return;
    tools.zip.append(
      h('button', { type: 'button', class: 'dck-cbtn primary', onclick: basketZip }, 'Download ZIP (' + n + ')'),
      h('button', { type: 'button', class: 'dck-cbtn', 'aria-label': 'Clear collected blocks', onclick: () => { tools.basket = []; updateZipChip(); syncAll(); } }, 'Clear'));
    placeZip();
  }

  function toggleBasket(pre) {
    const at = tools.basket.findIndex((b) => b.el === pre);
    if (at >= 0) tools.basket.splice(at, 1);
    else { const info = blockInfo(pre); tools.basket.push({ el: pre, name: info.name, text: info.text }); }
    updateZipChip();
    syncAll();
  }

  function basketZip() {
    const used = new Set();
    const files = tools.basket.map((b) => ({ name: uniqueName(b.name, used), data: b.text }));
    saveFile('code-blocks.zip', makeZip(files, new Date()), 'application/zip');
    logEvent('ZIP downloaded (' + files.length + ' files)');
    toast(files.length + (files.length === 1 ? ' file' : ' files') + ' zipped');
    tools.basket = [];
    updateZipChip();
    syncAll();
  }

  // ----- Markdown preview: a "Preview" button on markdown code blocks swaps the source for a rendered view.
  // The source block stays in the page (only hidden by CSS), so Copy, Download and ZIP still use the original text.
  const previewText = new WeakMap(); // preview element -> the source it was drawn from
  function mdSource(pre) { return (pre.querySelector('code') || pre).textContent.replace(/\n$/, ''); }
  function previewEl(pre) {
    const box = SITE.blockBox(pre);
    return box ? box.querySelector(':scope > .dck-mdprev') : null;
  }
  function hasPreview(pre) { return !!previewEl(pre); }
  function mdOffered(pre) {
    if (!MD || settings.mdPreview === false) return false;
    const lang = SITE.blockLang(pre);
    if (lang !== 'markdown' && lang !== 'md') return false;
    return hasPreview(pre) || !SITE.blockBusy(pre); // not while the site is still writing the block
  }
  function drawPreview(wrap, text) {
    const node = MD.render(document, text);
    if (!node) return false;
    wrap.textContent = '';
    wrap.appendChild(node);
    previewText.set(wrap, text);
    return true;
  }
  function closePreview(pre) {
    const wrap = previewEl(pre);
    if (wrap) wrap.remove();
    const box = SITE.blockBox(pre);
    if (box) box.removeAttribute('data-dck-prev');
  }
  function togglePreview(pre) {
    if (hasPreview(pre)) { closePreview(pre); return; }
    const wrap = h('div', { class: 'dck-mdprev' });
    if (!drawPreview(wrap, mdSource(pre))) { toast('Too long to preview - use the source'); return; }
    pre.insertAdjacentElement('afterend', wrap);
    SITE.blockBox(pre).setAttribute('data-dck-prev', '');
  }
  // Keeps an open preview true to its block: redrawn if the text changed, closed if the feature was turned off.
  function syncPreview(pre) {
    const box = SITE.blockBox(pre);
    if (!box) return;
    const wrap = previewEl(pre);
    if (!wrap) { if (box.hasAttribute('data-dck-prev')) box.removeAttribute('data-dck-prev'); return; }
    if (!MD || settings.mdPreview === false || settings.codeTools === false) { closePreview(pre); return; }
    if (!box.hasAttribute('data-dck-prev')) box.setAttribute('data-dck-prev', '');
    const text = mdSource(pre);
    if (previewText.get(wrap) !== text && !drawPreview(wrap, text)) closePreview(pre);
  }

  // ----- the buttons themselves
  // What a block offers: [id, label, handler]
  function actionsFor(pre) {
    const folded = pre.hasAttribute('data-dck-collapsed');
    const inBasket = tools.basket.some((b) => b.el === pre);
    const list = [];
    const previewing = hasPreview(pre);
    if (mdOffered(pre)) list.push(['preview', previewing ? 'Source' : 'Preview', previewing ? 'code' : 'eye', () => { togglePreview(pre); syncAll(); }]);
    if (!previewing && (folded || lineCount(pre) > 3)) list.push(['collapse', folded ? 'Expand (' + lineCount(pre) + ' lines)' : 'Collapse', folded ? 'expand' : 'shrink', () => { const next = !pre.hasAttribute('data-dck-collapsed'); collapse.manual.set(pre, next); setCollapsed(pre, next); syncAll(); }]);
    list.push(['zip', inBasket ? 'Added' : '+ ZIP', inBasket ? 'check' : 'archive', () => toggleBasket(pre)]);
    return list;
  }

  // Sets the visible text of a cloned button without flattening its inner markup.
  function setLabel(btn, label) {
    const first = SITE.firstText(btn);
    if (!first) { btn.textContent = label; return; }
    if (first.nodeValue !== label) first.nodeValue = label;
    // any further text (e.g. a second span) is cleared so only the label remains
    SITE.textNodes(btn, (n) => n !== first && !!n.nodeValue.trim()).forEach((n) => { n.nodeValue = ''; });
  }

  // What the site's Copy button looks like right now (its markup without the text). Ours are copies of it, so when it
  // changes (e.g. it is dimmed while a reply streams, then switches to normal) the copies are rebuilt to match.
  const look = SITE.buttonAppearance;

  // Swaps the site's icon in our copy of the button for our own, at the same size, so the row stays evenly spaced.
  function setHeaderIcon(btn, name, src) {
    if (btn.getAttribute('data-dck-ic') === name) return;
    const theirs = src.querySelector('svg');
    const mine = btn.querySelector('svg');
    const size = theirs ? (parseFloat(theirs.getAttribute('width')) || theirs.getBoundingClientRect().width || 14) : 14;
    const ic = icon(name, Math.round(size) || 14);
    if (theirs && theirs.getAttribute('class')) ic.setAttribute('class', theirs.getAttribute('class'));
    ic.style.cssText = 'fill:none;stroke:currentColor;flex:none';
    if (mine) mine.replaceWith(ic); else btn.insertBefore(ic, btn.firstChild);
    btn.setAttribute('data-dck-ic', name);
  }

  function removeHeaderButtons(pre) {
    const box = pre.parentElement && pre.parentElement.parentElement;
    if (box) box.querySelectorAll('[data-dck-act]').forEach((n) => n.remove());
  }

  // Puts our buttons next to Copy / Download. Returns true when the block has a header to put them in.
  function syncHeader(pre) {
    const copy = SITE.copyButton(pre);
    if (!copy) return false;
    const row = copy.parentElement;
    const want = actionsFor(pre);
    const have = Array.from(row.querySelectorAll(':scope > [data-dck-act]'));
    const sig = look(copy);
    const same = have.length === want.length && have.every((n, i) => n.getAttribute('data-dck-act') === want[i][0] && n.getAttribute('data-dck-look') === sig);
    if (!same) {
      have.forEach((n) => n.remove());
      want.forEach((w) => {
        // Deep clone so the label keeps the site's own inner element and styling, then drop the icon.
        const b = copy.cloneNode(true);
        b.removeAttribute('id');
        b.querySelectorAll('[id]').forEach((n) => n.removeAttribute('id'));
        setLabel(b, w[1]);
        b.setAttribute('data-dck-act', w[0]);
        b.setAttribute('data-dck-look', sig);
        b.setAttribute('role', 'button');
        b.setAttribute('tabindex', '0');
        b.addEventListener('click', (e) => { e.preventDefault(); e.stopPropagation(); w[3](); });
        b.addEventListener('keydown', (e) => { if (e.key === 'Enter' || e.key === ' ') { e.preventDefault(); e.stopPropagation(); w[3](); } });
        row.insertBefore(b, copy);
      });
    }
    row.querySelectorAll(':scope > [data-dck-act]').forEach((n, i) => { setLabel(n, want[i][1]); setHeaderIcon(n, want[i][2], copy); });
    return true;
  }

  // Line numbers: the site renders one <span> per line directly inside the <pre>, so a CSS counter on those
  // spans numbers them without adding any text (nothing to copy or download by accident).
  function syncLines(pre) {
    const kids = pre.children;
    const ok = settings.lineNumbers && kids.length > 0 && Array.prototype.every.call(kids, (c) => c.tagName === 'SPAN');
    if (!ok) {
      if (pre.hasAttribute('data-dck-lines')) { pre.removeAttribute('data-dck-lines'); pre.style.removeProperty('--dck-digits'); }
      return;
    }
    const digits = String(kids.length).length;
    if (!pre.hasAttribute('data-dck-lines')) pre.setAttribute('data-dck-lines', '');
    if (pre.style.getPropertyValue('--dck-digits') !== String(digits)) pre.style.setProperty('--dck-digits', String(digits));
  }

  // Always collapse folds every block that has a collapse control (more than 3 lines); otherwise only blocks past the line limit.
  const COLLAPSE_MIN_LINES = 3;
  function collapseOn() { return !!(settings.collapseAlways || settings.collapseLong); }
  function collapseLimit() { return settings.collapseAlways ? COLLAPSE_MIN_LINES : Math.max(COLLAPSE_MIN_LINES, settings.collapseLines || 20); }

  // Whether the person can open a folded block again: it needs our Expand button, which lives in the site's header
  // (so not with Code block tools off, and not on a block that has no header).
  function canExpand(pre) { return settings.codeTools !== false && !!SITE.copyButton(pre); }

  // Sets every block's folded state from one rule: a manual choice if there is one, otherwise the collapse settings,
  // and never folded while the person could not open it again. Because the state is computed, not remembered, turning a
  // setting (or Code block tools) off releases the blocks it folded and turning it back on folds them again.
  function applyCollapse(pres = SITE.codeBlocks()) {
    const on = collapseOn();
    const limit = collapseLimit();
    pres.forEach((pre) => {
      let want = false;
      if (collapse.manual.has(pre)) want = collapse.manual.get(pre);
      else if (on) want = lineCount(pre) > limit;
      if (want && !canExpand(pre)) want = false;
      if (want !== pre.hasAttribute('data-dck-collapsed')) setCollapsed(pre, want);
    });
  }

  // The one pass over the page's code blocks: collapse state first, so the buttons then say the right thing.
  function syncAll(pres = SITE.codeBlocks()) {
    pres = pres.filter(pre => pre.isConnected);
    applyCollapse(pres);
    pres.forEach((pre) => {
      syncLines(pre);
      syncPreview(pre);
      if (settings.codeTools === false) removeHeaderButtons(pre); else syncHeader(pre);
    });
  }

  function batchBlocks(fn) {
    const pending = new Set();
    const flush = SITE.oncePerFrame(() => {
      const pres = [...pending].filter(pre => pre.isConnected);
      pending.clear();
      fn(pres);
    });
    return (pres) => { pres.forEach(pre => pending.add(pre)); flush(); };
  }
  const scheduleCodeScan = batchBlocks(syncAll);

  // ---------- Native Markdown tables ----------
  const tableControls = new Map();
  let tableGeneration = null;
  function generatingResponse() {
    return SITE.sendControl(getComposer(), true).state === 'stop' ? SITE.chatMessages().at(-1) : null;
  }

  function syncTables(tables = null) {
    for (const [table, controls] of tableControls) {
      if (settings.enabled && settings.tableTools !== false && table.isConnected && SITE.assistantResponse(table)) continue;
      controls.remove();
      tableControls.delete(table);
    }
    const generating = settings.enabled && settings.tableTools !== false ? generatingResponse() : null;
    if (tableGeneration !== generating) tables = null;
    tableGeneration = generating;
    if (!settings.enabled || settings.tableTools === false) return;
    for (const table of tables || SITE.assistantTables()) {
      if (!table.isConnected || !SITE.assistantResponse(table)) continue;
      let controls = tableControls.get(table);
      if (generating?.contains(table)) {
        controls?.remove();
        tableControls.delete(table);
        continue;
      }
      if (!table.rows.length) continue;
      if (!controls) {
        controls = TABLES.enhanceTable(table, {
          copy: async (text) => {
            try { await navigator.clipboard.writeText(text); toast('Table copied'); }
            catch (_) { toast('Could not copy table'); }
          },
          save: (text) => saveFile('table.csv', '\ufeff' + text, 'text/csv;charset=utf-8'),
        });
        tableControls.set(table, controls);
      }
      controls.sync(SITE.tableAnchor(table));
    }
  }
  const scheduleTableScan = batchBlocks(syncTables);

  // ---------- Optional follow-ups from an assistant's dck-followups fence ----------
  const followupBlocks = new Map();
  const followupCards = new Map();
  const usedFollowups = new Set();
  let followupPending = false;
  let stagedFollowup = null;

  document.addEventListener('input', (e) => {
    if (stagedFollowup && e.target === stagedFollowup.el && messageText(e.target.value) !== messageText(stagedFollowup.query)) stagedFollowup = null;
  }, true);

  async function submitFollowup(card, text) {
    if (!settings.enabled || settings.followupSuggestions === false || followupPending || usedFollowups.has(card.key) ||
        card.path !== location.pathname || !card.el.isConnected || !card.block.pre.isConnected ||
        SITE.assistantResponse(card.block.pre) !== card.block.response || card.block.pre.textContent !== card.block.text) return;
    const el = getComposer();
    if (!el || el.disabled || el.readOnly) { toast('Message box unavailable'); return; }
    if (SITE.sendControl(el, true).state === 'stop') { toast('Wait for DeepSeek to finish'); return; }
    if (el.value.trim()) { toast('Finish your draft before sending a suggestion'); return; }
    if (SITE.hasComposerAttachments(el)) { toast('Remove or send your attachments before using a suggestion'); return; }
    followupPending = true;
    setFollowupButtons();
    try {
      setNativeValue(el, text);
      stagedFollowup = { key: card.key, path: card.path, el, query: text };
      el.focus();
      const result = await sendWithConfirmation(el, { reviewOnContext: true });
      if (result === 'sent') {
        usedFollowups.add(card.key);
        if (stagedFollowup?.key === card.key) stagedFollowup = null;
      }
      if (result === 'review') toast('Context added - review it, then send');
      else if (result === 'unconfirmed') toast('Send not confirmed - check the chat before retrying');
      else if (result !== 'sent' && result !== 'cancelled') toast('Could not send automatically - your suggestion is in the message box');
    } finally {
      followupPending = false;
      setFollowupButtons();
    }
  }

  function setFollowupButtons() {
    for (const card of followupCards.values()) {
      const disabled = followupPending || usedFollowups.has(card.key);
      for (const button of card.el.querySelectorAll('button')) if (button.disabled !== disabled) button.disabled = disabled;
    }
  }

  function syncFollowups(pres = null) {
    const now = Date.now();
    const path = location.pathname;
    const on = settings.enabled && settings.followupSuggestions !== false;
    if (stagedFollowup && (stagedFollowup.path !== path || !stagedFollowup.el.isConnected)) stagedFollowup = null;
    const scan = on ? (pres || SITE.codeBlocks()) : [];
    for (const pre of scan) {
      if (SITE.blockLang(pre) !== 'dck-followups') continue;
      const response = SITE.assistantResponse(pre);
      if (!response || !pre.isConnected || followupBlocks.has(pre)) continue;
      followupBlocks.set(pre, { pre, response, box: pre.closest('.md-code-block') || pre, path });
    }
    const generating = followupBlocks.size ? generatingResponse() : null;
    const ready = new Map();
    for (const [pre, block] of followupBlocks) {
      if (!on || !pre.isConnected || SITE.assistantResponse(pre) !== block.response || SITE.blockLang(pre) !== 'dck-followups' || path !== block.path) {
        block.box.removeAttribute('data-dck-followups-src');
        followupBlocks.delete(pre);
        continue;
      }
      if (pre.textContent !== block.text) {
        block.text = pre.textContent;
        block.changed = now;
        block.items = null;
      }
      const busy = generating?.contains(pre) || SITE.blockBusy(pre) || now - block.changed < VIS_SETTLE;
      if (!busy && !block.items) block.items = parseFollowups(block.text);
      block.box.toggleAttribute('data-dck-followups-src', !!(busy || block.items?.length));
      if (busy || !block.items.length) continue;
      const previous = ready.get(block.response);
      if (!previous || (previous.pre.compareDocumentPosition(pre) & Node.DOCUMENT_POSITION_FOLLOWING)) ready.set(block.response, block);
    }
    if (settings.followupSuggestions === false) ready.clear();
    for (const [response, card] of followupCards) {
      if (ready.get(response) === card.block && card.items === card.block.items) continue;
      card.el.remove();
      followupCards.delete(response);
    }
    let nextMessages;
    const theme = ready.size && pageIsDark() ? 'dark' : 'light';
    for (const [response, block] of ready) {
      let card = followupCards.get(response);
      if (!card) {
        const key = JSON.stringify([SITE.responseIdentity(response, block.pre, path), block.items]);
        card = { key, path, block, items: block.items, el: h('div', { class: 'dck-followups', role: 'group', 'aria-label': 'Follow-up suggestions' }) };
        for (const item of block.items) {
          card.el.append(h('div', { class: 'dck-followup-row' },
            h('span', { class: 'dck-followup-label' }, item.label),
            h('button', { type: 'button', class: 'dck-followup-button', 'aria-label': item.label, title: item.query, onclick: () => submitFollowup(card, item.query) }, item.button)));
        }
        followupCards.set(response, card);
      }
      // Also check existing cards: a slow send can be confirmed by a later user bubble.
      if (!usedFollowups.has(card.key)) {
        if (!nextMessages) {
          const messages = SITE.chatMessages();
          nextMessages = new Map(messages.map((message, i) => [message, messages[i + 1]]));
        }
        const next = nextMessages.get(response.closest('.ds-message'));
        if (next && SITE.memoryUserMessages(next).some(({ text }) => block.items.some(item => messageText(item.query) === messageText(text)))) usedFollowups.add(card.key);
      }
      if (card.el.getAttribute('data-theme') !== theme) card.el.setAttribute('data-theme', theme);
      if (response.lastElementChild !== card.el) response.append(card.el);
    }
    setFollowupButtons();
  }
  const scheduleFollowupScan = batchBlocks(syncFollowups);

  // ---------- Visuals: charts and widgets drawn inline from ```chart and ```viz code blocks ----------
  // The model is asked (see the built-in Visuals prompt) to put a chart spec or a small HTML widget in a code block
  // with the language chart or viz. When the block is finished it is hidden and a card is drawn right after it.
  // Charts are plain SVG built by visuals.js. Widgets run in a sandboxed iframe with no network (see visuals.js).
  const vis = { list: [], sandbox: null, seq: 0, dark: null };
  const VIS_LANGS = { chart: 'chart', viz: 'viz', widget: 'viz', ask: 'ask', question: 'ask', questions: 'ask' };
  const VIS_SETTLE = 700; // ms a block must stay unchanged before it counts as finished

  function pageIsDark() {
    for (const el of [document.body, document.documentElement]) {
      if (!el) continue;
      const m = getComputedStyle(el).backgroundColor.match(/rgba?\(([^)]+)\)/);
      if (!m) continue;
      const p = m[1].split(',').map((x) => parseFloat(x));
      if (p.length > 3 && p[3] < 0.5) continue;
      return (0.2126 * p[0] + 0.7152 * p[1] + 0.0722 * p[2]) / 255 < 0.5;
    }
    return !!(window.matchMedia && matchMedia('(prefers-color-scheme: dark)').matches);
  }

  function visTheme(dark) {
    return dark
      ? { dark: true, text: '#eceef0', muted: '#9aa1a8', border: '#2c3035', surface: '#202327', accent: '#4d6bfe' }
      : { dark: false, text: '#15171a', muted: '#5b636b', border: '#e1e4e7', surface: '#f6f7f8', accent: '#3b57e6' };
  }

  // visOn: any of the card kinds is on. chartsOn: charts and widgets. kindOn: one kind.
  // Question forms are always drawn while Kit is on; only charts and widgets have a switch.
  function visOn() { return !!settings.enabled; }
  function chartsOn() { return !!(settings.enabled && settings.visualsEnabled !== false); }
  function kindOn(kind) { return kind === 'ask' ? true : settings.visualsEnabled !== false; }

  function visError(st, message) {
    st.error = message;
    renderVisStatus(st);
  }

  function sendVisError(st) {
    const el = getComposer();
    if (!el) { toast('Message box not found'); return; }
    const kind = st.kind === 'chart' ? 'chart' : st.kind === 'ask' ? 'question form' : 'interactive visual';
    const msg = 'The ' + kind + ' you made did not work: ' + (st.error || 'unknown error') + '\nPlease fix it and reply with the corrected ```' + st.kind + ' block.';
    setNativeValue(el, el.value && el.value.trim() ? el.value.replace(/\s+$/, '') + '\n\n' + msg : msg);
    el.focus();
    toast('Error added to your message');
    logEvent('Visual error sent to the message box');
  }

  function renderVisStatus(st) {
    st.status.textContent = '';
    if (!st.error) { st.status.style.display = 'none'; return; }
    st.status.style.display = '';
    st.status.append(
      h('span', { class: 'dck-viserr-text' }, (st.kind === 'ask' ? 'This question form hit a problem: ' : 'This visual hit a problem: ') + st.error),
      h('button', { type: 'button', class: 'dck-vbtn', onclick: () => sendVisError(st) }, 'Send error to DeepSeek'),
      h('button', { type: 'button', class: 'dck-vbtn', onclick: () => toggleVisCode(st, true) }, 'Show code'));
  }

  function toggleVisCode(st, on) {
    st.showCode = on === undefined ? !st.showCode : on;
    if (st.showCode) st.box.setAttribute('data-dck-vis-open', ''); else st.box.removeAttribute('data-dck-vis-open');
    st.codeBtn.textContent = st.showCode ? 'Hide code' : 'Code';
  }

  // The source checkout is intentionally SVG-only. The compiled build
  // attempts Vega directly and invokes the original renderer only on failure.
  function buildPreferredChart(spec) {
    const lite = globalThis.DCK_CHART_LITE;
    const compiled = (chrome.runtime?.getManifest?.()?.content_scripts || []).some(s => (s.js || []).includes('chart-runtime.js'));
    if (lite && (spec.advanced || compiled || globalThis.DCK_VEGA_RUNTIME)) return lite.buildChart(document,spec);
    const native = VIS.buildChart(document,spec);
    if (compiled) native.el.dataset.chartEngine='svg-fallback';
    return native;
  }

  function openVisFull(st) {
    const overlay = h('div', { class: 'dck-visfull', 'data-theme': st.card.getAttribute('data-theme') },
      h('div', { class: 'dck-visfull-bar' }, h('span', {}, st.kind === 'chart' ? 'Chart' : 'Interactive visual'), h('button', { type: 'button', class: 'dck-vbtn', 'aria-label': 'Close', onclick: () => overlay.remove() }, 'Close')));
    const body = h('div', { class: 'dck-visfull-body' });
    if (st.kind === 'chart' && st.spec) {
      const source = st.chart, spec = st.spec;
      const clone = () => globalThis.DCK_CHART_LITE?.cloneChart(document,spec,source);
      const ready = clone();
      if (ready) body.append(ready.el);
      else if (source?.ready) {
        body.append(h('div', {class:'dck-visph'}, 'Building chart…'));
        source.ready.then(() => {
          if (!body.isConnected) return;
          const copy = clone();
          if (copy) { body.textContent=''; body.append(copy.el); }
          else body.textContent='Chart is no longer available. Reopen the full-size view.';
        });
      } else body.append(buildPreferredChart(spec).el);
    } else if (st.kind === 'viz') {
      body.append(h('iframe', { sandbox: VIS.WIDGET_SANDBOX, referrerpolicy: 'no-referrer', title: 'Interactive visual', srcdoc: VIS.buildWidgetDocument(st.text, visTheme(vis.dark)), style: 'width:100%;height:100%;border:0;display:block;color-scheme:' + (vis.dark ? 'dark' : 'light') }));
    }
    overlay.append(body);
    overlay.addEventListener('keydown', (e) => { if (e.key === 'Escape') overlay.remove(); });
    overlay.setAttribute('tabindex', '-1');
    document.body.append(overlay);
    overlay.focus();
  }

  function downloadChart(st, kind) {
    const svg = st.card.querySelector('svg.dck-csvg');
    if (!svg) { toast('Chart is still rendering. Try again shortly.'); return; }
    const str = VIS.svgToString(svg, st.card);
    const base = (st.spec && st.spec.title ? st.spec.title : 'chart').toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-|-$/g, '') || 'chart';
    if (kind === 'svg') { saveFile(base + '.svg', str, 'image/svg+xml'); return; }
    const vb = svg.viewBox.baseVal;
    const scale = 2;
    const img = new Image();
    img.onload = () => {
      const c = document.createElement('canvas');
      c.width = vb.width * scale; c.height = vb.height * scale;
      c.getContext('2d').drawImage(img, 0, 0, c.width, c.height);
      c.toBlob((b) => { if (b) saveFile(base + '.png', b, 'image/png'); else toast('Could not make the image'); }, 'image/png');
    };
    img.onerror = () => toast('Could not make the image');
    img.src = 'data:image/svg+xml;charset=utf-8,' + encodeURIComponent(str.replace('<svg ', '<svg width="' + vb.width + '" height="' + vb.height + '" '));
  }

  function makeVisCard(pre, box, kind) {
    const st = { pre, box, kind, text: '', changed: Date.now(), rendered: '', showCode: false, error: '', spec: null, id: 'v' + (++vis.seq) + Math.random().toString(36).slice(2, 8), iframe: null };
    st.body = h('div', { class: 'dck-visbody' });
    st.status = h('div', { class: 'dck-viserr', style: 'display:none' });
    st.codeBtn = h('button', { type: 'button', class: 'dck-vbtn', onclick: () => toggleVisCode(st) }, 'Code');
    st.actions = h('div', { class: 'dck-visactions' });
    st.card = h('div', { class: 'dck-vis', 'data-kind': kind, 'data-theme': vis.dark ? 'dark' : 'light' },
      h('div', { class: 'dck-visbar' }, h('span', { class: 'dck-vislabel' }, kind === 'chart' ? 'Chart' : kind === 'ask' ? 'Questions' : 'Interactive'), st.actions),
      st.body, st.status);
    return st;
  }

  function fillVisActions(st) {
    st.actions.textContent = '';
    if (st.kind === 'chart' && st.spec && !st.chart?.error) {
      st.actions.append(
        h('button', { type: 'button', class: 'dck-vbtn', onclick: () => downloadChart(st, 'png') }, 'PNG'),
        h('button', { type: 'button', class: 'dck-vbtn', onclick: () => downloadChart(st, 'svg') }, 'SVG'));
    }
    if (st.kind === 'viz' && st.iframe) st.actions.append(h('button', {
      type: 'button', class: 'dck-vbtn', 'aria-label': 'Download widget HTML', title: 'Download model-generated widget HTML',
      onclick: () => saveFile('deepseek-widget.html', VIS.buildWidgetDownload(st.text, visTheme(vis.dark)), 'text/html;charset=utf-8'),
    }, 'HTML'));
    if (st.kind !== 'ask' && !st.chart?.error && (!st.error || st.rendered)) st.actions.append(h('button', { type: 'button', class: 'dck-vbtn', onclick: () => openVisFull(st) }, 'Full size'));
    st.actions.append(st.codeBtn);
  }

  function showVisPlaceholder(st) {
    if (st.shown === 'ph') return;
    st.shown = 'ph';
    st.body.textContent = '';
    st.error = ''; renderVisStatus(st);
    st.body.append(h('div', { class: 'dck-visph' }, h('span', { class: 'dck-visph-dot' }), st.kind === 'chart' ? 'Building chart...' : st.kind === 'ask' ? 'Preparing questions...' : 'Building interactive visual...'));
    st.actions.textContent = '';
    st.rendered = '';
  }

  // ----- question forms (```ask blocks): answers go into the message box, or are sent straight away if you chose that
  function askLabel() { return settings.askAutoSend ? 'Send answers' : 'Add to message'; }

  // Cache answers by card identity, and track immutable snapshots of inserted drafts.
  const askSent = new Map();
  const askPending = new Map();
  function askMarkSent(key, answers) {
    askSent.set(key, answers);
    vis.list.forEach(st => {
      if (st.kind === 'ask' && st.askKey === key && st.ask) {
        st.ask.setAnswers(answers);
        st.ask.markSent(true);
      }
    });
  }
  function askWatch(entry) {
    if (askPending.get(entry.key) === entry) return;
    askPending.set(entry.key, entry);
    logEvent('Question submission pending');
  }
  document.addEventListener('input', e => {
    const el = e.target;
    if (!(el instanceof HTMLTextAreaElement)) return;
    for (const [key, entry] of askPending) {
      if (entry.el !== el || el.value.includes(entry.text)) continue;
      if ([...sends].some(r => r.askEntries && r.askEntries.includes(entry))) continue;
      askPending.delete(key);
      logEvent('Question submission removed from draft');
      const st = vis.list.find(card => card.askKey === key);
      if (st && st.ask && !st.ask.isSent()) st.ask.note('Answers no longer in the message box');
    }
  }, true);

  function submitAsk(st, text) {
    const el = getComposer();
    if (!el) { toast('Message box not found'); st.ask.note('Message box not found'); return; }
    const form = st.ask;
    const entry = { key: st.askKey, path: location.pathname, el, text, answers: form.answers() };
    const cur = el.value || '';
    let next;
    if (st.added && cur.indexOf(st.added) >= 0) next = cur.replace(st.added, text); // answered again: replace our earlier answers
    else next = cur.trim() ? cur.replace(/\s+$/, '') + '\n\n' + text : text;
    setNativeValue(el, next);
    st.added = text;
    el.focus();
    try { el.setSelectionRange(next.length, next.length); } catch (e) { /* ignore */ }
    if (!settings.askAutoSend) {
      st.ask.note('Added to your message - press Enter to send');
      toast('Answers added - press Enter to send');
      logEvent('Answers added to the message box');
      askWatch(entry); // wait for a matching send intent
      return;
    }
    st.ask.lock(true);
    st.ask.note('Sending...');
    logEvent('Question submission: automatic');
    // Enter goes through the Kit's own handler (count, due context); a 'review' means it put that context in the box.
    sendWithConfirmation(el, { reviewOnContext: true }).then((result) => {
      // Failed automatic sends can still be completed manually using the original snapshot.
      if (result !== 'sent' && location.pathname === entry.path && el.isConnected && el.value.includes(entry.text)) askWatch(entry);
      if (result === 'sent') { askMarkSent(entry.key, entry.answers); logEvent('Answers sent'); }
      else if (result === 'review') { form.lock(false); form.note('Context added - review it, then press Enter to send'); askWatch(entry); }
      else if (result === 'cancelled') { form.lock(false); form.note('Not sent: the message or the chat changed - your answers are in the message box'); logEvent('Answers not sent: draft or chat changed'); }
      else if (result === 'unconfirmed') {
        form.lock(false);
        form.note('Enter was accepted but the send was not confirmed - check the chat before trying again');
        toast('Send not confirmed - check the chat before retrying');
        logEvent('Answers send not confirmed');
      }
      else { form.lock(false); form.note('Could not send - your answers are in the message box'); toast('Could not send automatically - press Enter to send'); logEvent('Answers not sent'); }
    });
  }

  function renderAskCard(st) {
    if (st.rendered === st.text) return; // the form keeps what you picked, so only a changed block redraws it
    st.rendered = st.text;
    st.shown = 'done';
    st.error = '';
    st.added = '';
    st.body.textContent = '';
    st.ask = null;
    const r = ASK ? ASK.parseAskSpec(st.text) : { ok: false, error: 'Question forms are not available.' };
    if (!r.ok) { st.body.append(h('div', { class: 'dck-visph' }, 'These questions could not be shown.')); visError(st, r.error); fillVisActions(st); return; }
    st.ask = ASK.buildAsk(document, r.spec, { submitLabel: askLabel(), onSubmit: (text) => submitAsk(st, text), onAgain: () => { askSent.delete(st.askKey); askPending.delete(st.askKey); st.added = ''; } });
    st.body.append(st.ask.el);
    if (askSent.has(st.askKey)) { st.ask.setAnswers(askSent.get(st.askKey)); st.ask.markSent(true); logEvent('Question answers restored after redraw'); }
    renderVisStatus(st);
    fillVisActions(st);
  }

  function renderVisCard(st) {
    if (st.kind === 'ask') { renderAskCard(st); return; }
    const key = st.text + '|' + (vis.dark ? 'd' : 'l');
    if (st.rendered === key) return;
    st.rendered = key;
    st.shown = 'done';
    st.error = '';
    st.body.textContent = '';
    st.spec = null;
    st.chart = null;
    st.iframe = null;
    if (st.kind === 'chart') {
      const r = globalThis.DCK_CHART_ADVANCED?.parse(st.text) || VIS.parseChartSpec(st.text);
      if (!r.ok) { st.body.append(h('div', { class: 'dck-visph' }, 'This chart could not be drawn.')); visError(st, r.error); fillVisActions(st); return; }
      st.spec = r.spec;
      st.chart = buildPreferredChart(r.spec);
      st.body.append(st.chart.el);
      const chart=st.chart;
      if (chart.ready) chart.ready.then(() => {
        if (st.chart!==chart || !st.card.isConnected || !chart.error) return;
        visError(st,chart.error); fillVisActions(st);
      });
    } else {
      const frame = h('iframe', { sandbox: VIS.WIDGET_SANDBOX, referrerpolicy: 'no-referrer', title: 'Interactive visual', class: 'dck-visframe', style: 'color-scheme:' + (vis.dark ? 'dark' : 'light') });
      frame.srcdoc = VIS.buildWidgetDocument(st.text, visTheme(vis.dark), st.id);
      st.iframe = frame;
      st.body.append(h('div', { class: 'dck-visresize' }, frame));
    }
    renderVisStatus(st);
    fillVisActions(st);
  }

  function dropVisCard(st) {
    st.card.remove();
    st.box.removeAttribute('data-dck-vis-src');
    st.box.removeAttribute('data-dck-vis-open');
  }

  function syncVisuals(pres = null) {
    const on = visOn();
    const dark = pageIsDark();
    const flipped = dark !== vis.dark;
    vis.dark = dark;
    if (!on) { vis.list.forEach(dropVisCard); vis.list = []; return; }
    vis.list = vis.list.filter((st) => { if (st.pre.isConnected && st.box.isConnected) return true; st.card.remove(); return false; });
    const now = Date.now();
    const scan = flipped || pres === null ? SITE.codeBlocks() : pres;
    scan.filter(pre => pre.isConnected).forEach((pre) => {
      let kind = VIS_LANGS[SITE.blockLang(pre)];
      if (kind && !kindOn(kind)) kind = null;
      let st = vis.list.find((x) => x.pre === pre);
      if (!kind) { if (st) { dropVisCard(st); vis.list = vis.list.filter((x) => x !== st); } return; }
      const box = SITE.blockBox(pre);
      if (st && st.kind !== kind) { dropVisCard(st); vis.list = vis.list.filter(x => x !== st); st = null; }
      if (!st) { st = makeVisCard(pre, box, kind); vis.list.push(st); }
      if (!st.card.isConnected || st.card.previousElementSibling !== box) box.after(st.card);
      if (!box.hasAttribute('data-dck-vis-src')) box.setAttribute('data-dck-vis-src', '');
      if (flipped) st.card.setAttribute('data-theme', dark ? 'dark' : 'light');
      const text = (pre.textContent || '').replace(/\n$/, '');
      if (text !== st.text) { st.text = text; st.changed = now; }
      if (kind === 'ask') {
        const key = JSON.stringify([SITE.questionBlockKey(pre, location.pathname), text]);
        if (st.askKey !== key) { st.askKey = key; st.rendered = ''; st.ask = null; }
      }
      const busy = SITE.blockBusy(pre) || now - st.changed < VIS_SETTLE || !text.trim();
      if (busy) showVisPlaceholder(st);
      else {
        try { renderVisCard(st); }
        catch (_) {
          st.body.textContent = '';
          st.ask = null; st.iframe = null; st.spec = null; st.shown = 'done';
          st.rendered = st.kind === 'ask' ? st.text : st.text + '|' + (vis.dark ? 'd' : 'l');
          visError(st, 'Invalid or unsupported visual data');
          fillVisActions(st);
        }
      }
    });
  }
  const scheduleVisScan = batchBlocks(syncVisuals);

  window.addEventListener('message', (e) => {
    const d = e.data;
    if (!d || typeof d !== 'object' || typeof d.type !== 'string' || !d.type.startsWith('DCK_VIS_')) return;
    const st = vis.list.find((x) => x.iframe && x.iframe.contentWindow === e.source && x.id === d.id);
    if (!st) return;
    if (d.type === 'DCK_VIS_HEIGHT' && Number.isFinite(d.height)) {
      st.iframe.parentElement.style.setProperty('--dck-widget-height', Math.max(60, Math.min(900, Math.round(d.height))) + 'px');
    } else if (d.type === 'DCK_VIS_ERROR') {
      st.error = String(d.message || 'Script error').slice(0, 300);
      renderVisStatus(st);
      logEvent('Visual error: ' + st.error.slice(0, 80));
    }
  });

  // Can a locked-down iframe run its scripts on this page at all? Its result shows in Diagnostics.
  function runSandboxProbe() {
    return new Promise((resolve) => {
      const frame = document.createElement('iframe');
      frame.setAttribute('sandbox', 'allow-scripts');
      frame.style.cssText = 'position:fixed;width:0;height:0;border:0;opacity:0;pointer-events:none';
      frame.setAttribute('aria-hidden', 'true');
      let done = false;
      const finish = (v) => { if (done) return; done = true; window.removeEventListener('message', onMsg); frame.remove(); vis.sandbox = v; resolve(v); };
      const onMsg = (e) => { if (e.source === frame.contentWindow && e.data && e.data.type === 'DCK_VIS_PROBE') finish('ok'); };
      window.addEventListener('message', onMsg);
      frame.srcdoc = VIS.buildWidgetDocument('<script>parent.postMessage({type:"DCK_VIS_PROBE"},"*")<\/script>', visTheme(true), 'probe');
      document.body.append(frame);
      setTimeout(() => finish('blocked'), 1500);
    });
  }


  // ---------- Draggable Kit button ----------
  const fabDrag = { active: false, moved: false, startX: 0, startY: 0, dx: 0, dy: 0 };

  function placeFab(fab) {
    fab = fab || document.getElementById('dck-fab');
    if (!fab) return;
    const hgt = fab.offsetHeight || 36;
    const top = Math.min(window.innerHeight - hgt - 8, Math.max(8, fabPos.y * window.innerHeight - hgt / 2));
    fab.classList.toggle('side-left', fabPos.side === 'left');
    fab.classList.toggle('side-right', fabPos.side !== 'left');
    fab.style.top = top + 'px';
    fab.style.left = ''; fab.style.right = '';
  }

  function saveFab() { storeSet({ dck_fab: fabPos }); }

  function resetFab() {
    fabPos = { side: FAB_DEFAULT.side, y: FAB_DEFAULT.y };
    placeFab(); saveFab();
  }

  function initFab(fab) {
    placeFab(fab);
    window.addEventListener('resize', () => placeFab());
    fab.addEventListener('pointerdown', (e) => {
      if (e.button !== 0) return;
      const r = fab.getBoundingClientRect();
      fabDrag.active = true; fabDrag.moved = false;
      fabDrag.startX = e.clientX; fabDrag.startY = e.clientY;
      fabDrag.dx = e.clientX - r.left; fabDrag.dy = e.clientY - r.top;
      try { fab.setPointerCapture(e.pointerId); } catch (err) { /* ignore */ }
    });
    fab.addEventListener('pointermove', (e) => {
      if (!fabDrag.active) return;
      if (!fabDrag.moved && Math.abs(e.clientX - fabDrag.startX) + Math.abs(e.clientY - fabDrag.startY) < 6) return;
      fabDrag.moved = true;
      fab.classList.add('dragging');
      fab.style.right = 'auto'; fab.style.left = Math.min(window.innerWidth - fab.offsetWidth, Math.max(0, e.clientX - fabDrag.dx)) + 'px';
      fab.style.top = Math.min(window.innerHeight - fab.offsetHeight, Math.max(0, e.clientY - fabDrag.dy)) + 'px';
    });
    const end = (e) => {
      if (!fabDrag.active) return;
      fabDrag.active = false;
      try { fab.releasePointerCapture(e.pointerId); } catch (err) { /* ignore */ }
      fab.classList.remove('dragging');
      if (!fabDrag.moved) return;
      const r = fab.getBoundingClientRect();
      fabPos = cleanFab({ side: r.left + r.width / 2 < window.innerWidth / 2 ? 'left' : 'right', y: (r.top + r.height / 2) / window.innerHeight });
      placeFab(fab); saveFab();
      setTimeout(() => { fabDrag.moved = false; }, 0); // a drag never counts as a click
    };
    fab.addEventListener('pointerup', end);
    fab.addEventListener('pointercancel', end);
  }

  function mount() {
    applyFold(); // apply as soon as the extension mounts (document_idle)
    if (document.getElementById('dck-fab')) return;
    const drawer = h('div', { id: 'dck-drawer' });
    ui.drawer = drawer;
    const fab = h('button', { id: 'dck-fab', type: 'button', title: 'Open Kit (drag to move)', onclick: () => {
      if (fabDrag.moved) { fabDrag.moved = false; return; }
      if (drawer.querySelector('.dck-item-overlay')) { drawer.classList.toggle('open'); return; }
      ui.preview = null; render(); drawer.classList.toggle('open');
    } }, 'Kit');
    document.body.append(fab, drawer);
    initFab(fab);
    render();
    startObserver();
    syncAll();
    syncVisuals();
    syncTables();
    syncFollowups();
    setTimeout(() => { if (chartsOn()) runSandboxProbe(); }, 1500);
    initThinkTracker();
    scheduleThinkTimerScan();
    listenForOtherTabs();
    applyFold();
    if (settings.showInjected === false) scheduleStrip([document.body]);
  }

  load().then(mount);
})();
