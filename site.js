/* DeepSeek Kit - everything that knows what chat.deepseek.com's markup looks like lives here.
 * If the site changes, this is the one file to adjust. content.js only calls these finders.
 * Loaded after lib.js and before content.js; exposes globalThis.DCK_SITE (module.exports under Node). */
(function () {
  'use strict';

  const OURS = '#dck-drawer, #dck-picker, #dck-chips, #dck-zipchip, #dck-toast, #dck-fab, .dck-vis, .dck-visfull, .dck-followups, .dck-table-actions, .dck-table-sort';
  const RESPONSE = '.ds-message, [data-message-id], [data-message-author-role="assistant"], [data-message-role="assistant"], [data-role="assistant"]';

  function assistantResponse(node) {
    if (!node.closest('.ds-markdown') || node.closest(OURS + ', .dck-mdprev, .ds-think-content, .ds-message--user, .ds-user-message, [data-message-author-role="user"], [data-message-role="user"], [data-role="user"], [data-message-author-role="system"], [data-message-role="system"], [data-role="system"]')) return null;
    return node.closest(RESPONSE);
  }

  function assistantTables(root = document) {
    const tables = [...root.querySelectorAll('table')];
    if (root.matches?.('table')) tables.unshift(root);
    return tables.filter(table => assistantResponse(table) && !table.parentElement.closest('table'));
  }

  function affectedTables(records) {
    const tables = new Set();
    for (const record of records) {
      if (record.type !== 'childList') continue;
      const target = record.target;
      if (target.closest(OURS)) continue;
      const table = target.closest('table');
      if (table && assistantResponse(table)) tables.add(table);
      else for (const node of record.addedNodes) {
        if (node.nodeType === 1 && !node.closest(OURS)) assistantTables(node).forEach(table => tables.add(table));
      }
    }
    return [...tables];
  }

  // Keep actions outside the native scroll area when it contains just this table.
  function tableAnchor(table) {
    const scroll = table.closest('.ds-scroll-area');
    return scroll && assistantResponse(scroll) && scroll.querySelectorAll('table').length === 1 ? scroll : table;
  }
  // A reasoning ("Thought for N seconds") block is the element carrying this inline custom property.
  const BLOCK_SEL = '[style*="--collapsible-area-title-height"]';

  // ----- shared helpers

  // Runs fn at most once per animation frame, however often it is asked for.
  function oncePerFrame(fn) {
    let queued = false;
    return function () {
      if (queued) return;
      queued = true;
      requestAnimationFrame(() => { queued = false; fn(); });
    };
  }

  // Text nodes under root, in document order, that pass the optional filter.
  function textNodes(root, filter) {
    const out = [];
    const walker = root.ownerDocument.createTreeWalker(root, 4 /* NodeFilter.SHOW_TEXT */);
    let n;
    while ((n = walker.nextNode())) { if (!filter || filter(n)) out.push(n); }
    return out;
  }

  // Elements under root whose own visible text is exactly one of `texts`. Each hit is widened to the outermost
  // element that still holds only that text, stopping below `root`, so a label wrapped in spans gives its button.
  function findByText(root, texts, skip) {
    const hits = [];
    textNodes(root, (n) => texts.indexOf(n.nodeValue.trim()) >= 0).forEach((n) => {
      if (skip && skip(n)) return;
      const t = n.nodeValue.trim();
      let el = n.parentElement;
      if (!el) return;
      while (el.parentElement && el.parentElement !== root && el.parentElement.textContent.trim() === t) el = el.parentElement;
      hits.push(el);
    });
    return hits;
  }

  // The first text node of an element that has visible text, or null.
  function firstText(el) {
    return textNodes(el, (n) => !!n.nodeValue.trim())[0] || null;
  }

  // ----- the message box

  // The message box: of the visible textareas outside our own UI and dialogs, the lowest on screen (editing an earlier
  // message opens another textarea higher up). With no layout (or none visible) the first one is used.
  function composer(doc) {
    const d = doc || document;
    const all = Array.from(d.querySelectorAll('textarea')).filter((t) => !t.closest(OURS) && !t.closest('dialog, [role="dialog"], [aria-modal="true"]'));
    const shown = all.filter((t) => t.getClientRects().length > 0 && t.getBoundingClientRect().width > 0);
    const pool = shown.length ? shown : all;
    let best = null;
    pool.forEach((t) => { if (!best || t.getBoundingClientRect().bottom > best.getBoundingClientRect().bottom) best = t; });
    return best;
  }

  // Chat message containers, not composer mirrors or Kit-generated UI. A new matching message is
  // supporting evidence for a send across the new-chat URL transition.
  function chatMessages(doc) {
    const d = doc || document;
    return Array.from(d.querySelectorAll('.ds-message')).filter(m => !m.closest(OURS) &&
      !Array.from(m.querySelectorAll('textarea')).some(textarea => !textarea.closest(OURS)));
  }

  const NOT_SEND = /attach|upload|file|mic|voice|record|search|think|reason|model|stop|cancel|clear|emoji/i;
  const IS_SEND = /send|submit|\u53d1\u9001/i;
  const nameOf = (b) => [b.getAttribute('aria-label'), b.getAttribute('title'), b.getAttribute('data-testid'), b.getAttribute('name'), b.id].filter(Boolean).join(' ');

  // Captured from the live DeepSeek composer. Send and Stop share all container
  // classes; distinguish their SVG paths, without depending on hashed classes.
  const SEND_ICON = 'M8.3125 0.980206C8.66767 1.05312 8.97902 1.2042 9.2627 1.43235C9.48724 1.613 9.73029 1.85795 9.97949 2.10716L14.707 6.8347L13.293 8.24876L9 3.95579V15.0417H7V3.95579L2.70703 8.24876L1.29297 6.8347L6.02051 2.10716C6.26971 1.85795 6.51277 1.613 6.7373 1.43235C6.97662 1.23988 7.28445 1.04404 7.6875 0.980206C7.8973 0.947029 8.1031 0.955183 8.3125 0.980206Z';
  const STOP_ICON = 'M2 4.88C2 3.68009 2 3.08013 2.30557 2.65954C2.40426 2.52371 2.52371 2.40426 2.65954 2.30557C3.08013 2 3.68009 2 4.88 2H11.12C12.3199 2 12.9199 2 13.3405 2.30557C13.4763 2.40426 13.5957 2.52371 13.6944 2.65954C14 3.08013 14 3.68009 14 4.88V11.12C14 12.3199 14 12.9199 13.6944 13.3405C13.5957 13.4763 13.4763 13.5957 13.3405 13.6944C12.9199 14 12.3199 14 11.12 14H4.88C3.68009 14 3.08013 14 2.65954 13.6944C2.52371 13.5957 2.40426 13.4763 2.30557 13.3405C2 12.9199 2 12.3199 2 11.12V4.88Z';
  function composerAction(b) {
    if (!b.matches('.ds-button.ds-button--primary.ds-button--filled.ds-button--circle')) return '';
    const path = b.querySelector('svg[viewBox="0 0 16 16"] path');
    const d = path && (path.getAttribute('d') || '').replace(/\s+/g, '');
    if (d === SEND_ICON.replace(/\s+/g, '')) return 'send';
    if (d === STOP_ICON.replace(/\s+/g, '')) return 'stop';
    // Do not guess at an unknown primary circular action.
    return 'unknown';
  }

  // The send button for the message box. Candidates are the enabled icon buttons around the box that are not ours.
  // A button named like "send" or type=submit wins; buttons named like attach, voice, search and so on are never
  // chosen; otherwise the right-most one is taken (the send button sits at the right end of the toolbar).
  // strict: only a recognized Send icon, name or type=submit, never the right-most guess. Used to
  // decide whether a click was a send, where guessing wrong would act on an unrelated toolbar click.
  // Resolve the action and its confidence in one place, so Diagnostics and send
  // handling cannot disagree. A fallback is usable only by non-strict callers.
  function sendControl(el, strict) {
    let node = el, blocked = '';
    const result = (state, button = null, method = '') => ({ state, button, method });
    const enabled = b => b.getAttribute('aria-disabled') !== 'true' && !b.disabled && !b.hasAttribute('disabled') && !b.classList.contains('ds-button--disabled');
    const namedSend = b => !NOT_SEND.test(nameOf(b)) && (IS_SEND.test(nameOf(b)) || b.getAttribute('type') === 'submit');
    for (let i = 0; i < 6 && node && node.parentElement; i++) {
      node = node.parentElement;
      const all = Array.from(node.querySelectorAll('[role="button"], button')).filter(
        b => !b.closest(OURS) && b.querySelector('svg')
      );
      const known = all.filter(b => composerAction(b) === 'send');
      if (known.length) {
        const button = known.filter(enabled).at(-1);
        return button ? result('ready', button, 'icon') : result('disabled', null, 'icon');
      }
      if (all.some(b => composerAction(b) === 'stop')) return result('stop', null, 'icon');
      const named = all.filter(b => namedSend(b) && enabled(b));
      if (named.length) return result('ready', named.at(-1), 'label');
      if (all.some(b => composerAction(b) === 'unknown')) { blocked = 'unknown'; continue; }
      if (all.some(b => namedSend(b) && !enabled(b)) && !blocked) blocked = 'disabled';
      if (strict) continue;
      const rest = all.filter(b => enabled(b) && !NOT_SEND.test(nameOf(b)));
      if (!rest.length) continue;
      let best = rest[rest.length - 1];
      rest.forEach(b => { if (b.getBoundingClientRect().right > best.getBoundingClientRect().right + 1) best = b; });
      return result('fallback', best, 'position');
    }
    return result(blocked || 'missing');
  }

  function sendButton(el, strict) { return sendControl(el, strict).button; }


  // The rounded box that visually holds the message input (it wraps the textarea in padding and a toolbar).
  // Null when no such box is found.
  function composerBox(el) {
    const own = el.getBoundingClientRect();
    let best = null;
    let node = el.parentElement;
    for (let i = 0; i < 6 && node && node !== document.body; i++, node = node.parentElement) {
      const r = node.getBoundingClientRect();
      if (r.width > own.width + 200) break; // too wide to be the input box
      let radius = 0;
      try { radius = parseFloat(getComputedStyle(node).borderTopLeftRadius) || 0; } catch (e) { /* ignore */ }
      if (radius >= 8 && r.width >= own.width && r.height >= own.height) best = node;
    }
    return best;
  }

  // Inspect the composer and nearby attachment previews, never the chat history.
  // DeepSeek may keep files in React state after resetting its native file input.
  function hasComposerAttachments(el) {
    if (!el) return false;
    const preview = '[data-file-id], [data-attachment-id], [data-testid*="attachment-preview" i], [data-testid*="file-preview" i], [data-testid*="file-card" i], [class*="attachment-preview" i], [class*="attachment-card" i], [class*="attachment-item" i], [class*="file-preview" i], [class*="file-card" i], [class*="file-item" i], [class*="upload-item" i]';
    let node = el.parentElement;
    for (let i = 0; i < 6 && node && node !== el.ownerDocument.body; i++, node = node.parentElement) {
      if (node.querySelector('.ds-message, [data-message-id], [data-message-author-role], [data-message-role]')) break;
      if ([...node.querySelectorAll('input[type="file"]')].some(input => !input.closest(OURS) && input.files?.length)) return true;
      if ([...node.querySelectorAll(preview)].some(item => !item.closest(OURS) && !item.hidden && item.getAttribute('aria-hidden') !== 'true')) return true;
      if ([...node.querySelectorAll('button, [role="button"]')].some(button => !button.closest(OURS) && /(?:remove|delete|cancel|clear).*(?:file|attachment|upload)|(?:file|attachment|upload).*(?:remove|delete|cancel|clear)/i.test(nameOf(button)))) return true;
    }
    return false;
  }

  // The toolbar pills (DeepThink, Search) inside the box, in order.
  function toolbarPills(box) {
    if (!box) return [];
    return findByText(box, ['DeepThink', 'Search', '深度思考', '联网搜索', '搜索'], (n) => !!n.parentElement.closest('#dck-chips'))
      .filter((p) => p.parentElement && p.parentElement !== box);
  }

  // ----- code blocks

  // Track structural and styling attributes rather than raw HTML.
  function buttonAppearance(btn) {
    return JSON.stringify([btn, ...btn.querySelectorAll('*')].map(el => [el.tagName,
      ...['class', 'style', 'aria-disabled', 'disabled', 'width', 'height', 'viewBox'].map(k => el.getAttribute(k))]));
  }

  // The site's own "Copy" button for a block, found by its text. Null when the block has no header.
  function copyButton(pre) {
    let box = pre.parentElement;
    for (let i = 0; i < 4 && box && box !== document.body; i++, box = box.parentElement) {
      if (Array.from(box.querySelectorAll('pre')).filter((x) => !x.closest('.dck-mdprev')).length > 1) return null; // a Markdown preview's own code blocks do not count
      const hit = findByText(box, ['Copy', 'Copy code', '复制', '复制代码', '複製', 'Copier', 'Copiar', 'Kopieren', 'コピー', 'コードをコピー', '복사', '코드 복사'], (n) => pre.contains(n) || !!n.parentElement.closest('[data-dck-act]'))
        .find((btn) => btn.parentElement && !(pre.compareDocumentPosition(btn) & Node.DOCUMENT_POSITION_FOLLOWING));
      if (hit) return hit;
    }
    return null;
  }

  function codeBlocks(root = document) {
    const pres = Array.from(root.querySelectorAll('pre'));
    if (root.matches && root.matches('pre')) pres.unshift(root);
    return pres.filter(p => !p.closest(OURS + ', .dck-mdprev'));
  }

  // Scope observer processing to changed blocks and new subtrees.
  function affectedCodeBlocks(records) {
    const dirty = new Set();
    const own = OURS + ', [data-dck-act], .dck-mdprev';
    const element = n => n && (n.nodeType === 1 ? n : n.parentElement);
    const isOwn = n => { const el = element(n); return el && el.closest(own); };
    for (const r of records) {
      const target = element(r.target);
      if (!target || isOwn(target)) continue;
      if (r.type === 'childList') {
        const changed = [...r.addedNodes, ...r.removedNodes];
        if (changed.length && changed.every(isOwn)) continue;
        for (const n of r.addedNodes) {
          if (n.nodeType === 1 && !isOwn(n)) codeBlocks(n).forEach(p => dirty.add(p));
        }
      }
      const pre = target.closest('pre');
      if (pre && !pre.closest(own)) dirty.add(pre);
      const box = target.closest('.md-code-block');
      if (box) codeBlocks(box).forEach(p => dirty.add(p));
      else if (!pre && target !== document.body && target !== document.documentElement) {
        for (let el = target, i = 0; el && el !== document.body && i < 3; el = el.parentElement, i++) {
          const candidates = codeBlocks(el);
          if (candidates.length === 1) { dirty.add(candidates[0]); break; }
          if (candidates.length > 1) break;
        }
      }
    }
    return [...dirty].filter(p => p.isConnected);
  }

  // The element that holds the whole block (header and code); our cards go right after it.
  function blockBox(pre) {
    return pre.closest('.md-code-block') || pre.parentElement || pre;
  }

  // The language of a block, lower case: from the code element's class when the site sets one, otherwise the first word
  // of the header label. '' when unknown.
  function blockLang(pre) {
    const code = pre.querySelector('code');
    const m = (((code && code.className) || '') + ' ' + (pre.className || '')).match(/language-([\w+-]+)/);
    if (m) return m[1].toLowerCase();
    const box = pre.parentElement;
    const head = box && box.firstElementChild !== pre ? box.firstElementChild : pre.previousElementSibling;
    const first = head ? firstText(head) : null; // not textContent: our own header buttons would run into the label
    const word = first ? first.nodeValue.trim().split(/\s+/)[0] : '';
    return word.length && word.length <= 20 ? word.toLowerCase() : '';
  }

  // True while the site is still writing a block: its Copy button is dimmed or disabled until the reply finishes.
  function blockBusy(pre) {
    const copy = copyButton(pre);
    if (!copy) return false;
    if (copy.getAttribute('aria-disabled') === 'true' || copy.disabled) return true;
    try { return getComputedStyle(copy).cursor === 'not-allowed'; } catch (e) { return false; }
  }

  // ----- reasoning blocks

  function reasoningBlocks() {
    return Array.from(document.querySelectorAll(BLOCK_SEL)).filter((b) => !b.closest('#dck-drawer'));
  }

  // Is this element the header of a reasoning block? Returns the block or null.
  function blockOfHeader(el) {
    const block = el.parentElement;
    return block && el === block.firstElementChild && block.matches(BLOCK_SEL) ? block : null;
  }

  // Item keys are positions within one chat, so the chat's path is part of the key.
  function blockKey(block) {
    const item = block.closest('[data-virtual-list-item-key]');
    return item ? location.pathname + '#' + String(item.getAttribute('data-virtual-list-item-key')) : '';
  }

  // A block with a `.ds-think-content` child is open as far as the site knows.
  function blockIsOpen(block) { return !!block.querySelector(':scope > .ds-think-content'); }

  // The label inside a block's header ("Thinking" while it writes, "Thought for N seconds" once done), or null.
  function blockLabel(block) {
    const head = block.firstElementChild;
    const t = head ? firstText(head) : null; // not textContent: our own timer would run into the label
    return t ? t.parentElement : null;
  }

  // Is this block still being written? While it is, the label reads "Thinking" and carries a shimmer element whose
  // inline style says `animation-play-state: running`. A finished block reads "Thought for N seconds" with no shimmer.
  // The shimmer is the primary signal (it does not depend on the site's language); the text is the fallback.
  function blockLive(block) {
    const label = blockLabel(block);
    if (!label) return false;
    const text = (firstText(block.firstElementChild).nodeValue || '').trim();
    if (/^(Thought|已思考|思考完成)/i.test(text)) return false;
    const shimmer = label.querySelector('[style*="animation-play-state"]');
    if (shimmer) return !/paused/i.test(shimmer.getAttribute('style') || '');
    return /^(Thinking|思考中|正在思考)/i.test(text);
  }

  // How much reasoning text the block holds right now (open or folded, the text is in the page either way).
  function blockThoughtLength(block) {
    const body = block.querySelector(':scope > .ds-think-content');
    return body ? body.textContent.length : 0;
  }

  // ----- probe: what was found, hook by hook (for Diagnostics)
  function probe() {
    const el = composer();
    const box = el ? composerBox(el) : null;
    const pills = box ? toolbarPills(box) : [];
    const pres = codeBlocks();
    const headed = pres.filter((p) => !!copyButton(p)).length;
    const blocks = reasoningBlocks();
    const strictSend = sendControl(el, true);
    const fallback = sendControl(el, false);
    const control = strictSend.state === 'ready' || strictSend.state === 'stop' || strictSend.state === 'disabled' || strictSend.state === 'unknown' ? strictSend : fallback;
    return {
      composer: !!el,
      composerTag: el ? el.tagName.toLowerCase() : '',
      box: !!box,
      boxWidth: box ? Math.round(box.getBoundingClientRect().width) : 0,
      send: !!fallback.button,
      sendState: control.state,
      sendMethod: control.method,
      sendFallback: fallback.state === 'fallback',
      pills: pills.length,
      codeBlocks: pres.length,
      codeHeaders: headed,
      reasoning: blocks.length,
      reasoningOpen: blocks.filter(blockIsOpen).length,
      reasoningLive: blocks.filter(blockLive).length,
    };
  }

  // Use host identity when available, with a positional fallback for unkeyed markup.
  function responseIdentity(message, node, path) {
    const item = node.closest('[data-virtual-list-item-key]');
    const itemKey = item && item.getAttribute('data-virtual-list-item-key');
    const messageId = message && message.getAttribute('data-message-id');
    const messageIndex = message && !messageId ? Array.from((item || node.ownerDocument).querySelectorAll(RESPONSE)).indexOf(message) : -1;
    return [path, itemKey, messageId, messageIndex];
  }

  function questionBlockKey(pre, path) {
    const message = pre.closest(RESPONSE);
    const item = pre.closest('[data-virtual-list-item-key]');
    const root = message || item || pre.ownerDocument;
    return JSON.stringify([...responseIdentity(message, pre, path), codeBlocks(root).indexOf(pre)]);
  }

  function userMessageText(node) {
    const el = node && node.parentElement;
    if (!el || el.closest(OURS + ', textarea, .md-code-block, .ds-markdown, .ds-think-content, [class*="textarea__mirror"]')) return false;
    if (el.parentElement && el.parentElement.querySelector(':scope > textarea')) return false;
    const role = el.closest('[data-message-author-role], [data-message-role], [data-role]');
    if (role) {
      const author = role.getAttribute('data-message-author-role') || role.getAttribute('data-message-role') || role.getAttribute('data-role');
      if (author === 'assistant' || author === 'system') return false;
      if (author === 'user') return true;
    }
    if (el.closest('.ds-message--user, .ds-user-message, .fbb737a4')) return true;
    const message = el.closest('.ds-message');
    return !!message && !message.querySelector('.ds-markdown, .ds-think-content, textarea');
  }

  // User content may live in a separate bubble or alongside toolbar/branch labels.
  // Exclude assistant markdown and reasoning, and never match toolbar text as a user message.
  function memoryUserMessages(doc = document) {
    const sel = '.ds-message, .ds-message--user, .ds-user-message, .fbb737a4, [data-message-author-role="user"], [data-message-role="user"], [data-role="user"]';
    const nodes = [...doc.querySelectorAll(sel)];
    if (doc.matches?.(sel)) nodes.unshift(doc);
    return nodes.filter(el => !el.closest(OURS + ', .ds-markdown, .ds-think-content, textarea') && !el.querySelector('textarea')).map(el => {
      const explicit = el.matches('.ds-message--user, .ds-user-message, .fbb737a4, [data-message-author-role="user"], [data-message-role="user"], [data-role="user"]');
      const role = el.getAttribute('data-message-author-role') || el.getAttribute('data-message-role') || el.getAttribute('data-role');
      if (role === 'assistant' || role === 'system' || (!explicit && el.querySelector('.ds-markdown, .ds-think-content'))) return null;
      const pieces = textNodes(el, n => !!n.nodeValue.trim() && userMessageText(n) &&
        !n.parentElement.closest('button, [role="button"], [data-dck-act], svg, [aria-hidden="true"], [role="toolbar"]'));
      if (!pieces.length) return null;
      return { el, text: pieces.map(n=>n.nodeValue).join(''), fragments: pieces.map(n=>n.nodeValue) };
    }).filter(Boolean);
  }
  const api = { questionBlockKey, responseIdentity, assistantResponse, assistantTables, affectedTables, tableAnchor, hasComposerAttachments, userMessageText, memoryUserMessages, sendControl,
    BLOCK_SEL, oncePerFrame, textNodes, findByText, firstText, composer, chatMessages, sendButton, composerBox, toolbarPills,
    buttonAppearance, copyButton, codeBlocks, affectedCodeBlocks, blockBox, blockLang, blockBusy, reasoningBlocks, blockOfHeader, blockKey, blockIsOpen, blockLabel, blockLive, blockThoughtLength, probe,
  };
  if (typeof module !== 'undefined' && module.exports) module.exports = api;
  else globalThis.DCK_SITE = api;
})();
