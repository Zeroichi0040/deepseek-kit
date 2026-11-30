# Experimental persistent memory

This is an opt-in experiment on top of v0.22.0. No new permissions, dependencies, API requests or background chats.

## Try it

1. Open Kit → Memory. Keep Use memory on. Under Experimental memory, type a local profile name and unlock it. The name is a user-selected namespace, not authenticated account identity. Unlock again after reload, and lock before changing accounts.
2. Send a normal message stating an enduring preference or project decision. The Kit adds a memory protocol to its usual context prefix. A cooperating model may return a fenced dck-memory JSON block.
3. When generation ends, valid proposals appear as inline cards with Approve and Dismiss. Use Memory → Review proposals to edit scope/value before approving. Manual review is the default. Enable Automatically save memories in the active profile to opt in to automatic upserts from new, confirmed sends.
4. Open a new conversation in the same tab and ask about the saved subject. Use Preview to inspect the context. Core notes are prioritized; relevant notes and archived excerpts use bounded BM25-style retrieval. Recall is limited to 800 estimated tokens, separate from the manual-note budget, plus a fixed protocol instruction.
5. To recall historical chat content, open a conversation and click Archive visible messages after generation ends. Only loaded message excerpts are captured, not full history, code blocks in assistant replies or reasoning. No automatic bulk history traversal. Open Archived excerpts to search/delete and follow source links.
6. Edit/delete saved notes, delete individual excerpts, export a profile, or delete the entire profile. Lock to stop experimental context injection. Existing manual notes still follow their own settings.

## Limits and safety

- Local chrome.storage.local profiles, max 8 profiles, 100 notes and 80 excerpts each. Older archive excerpts are replaced at the limit. Web Locks serialize writes across tabs; writes fail closed if unavailable.
- Model proposals are untrusted, strict JSON, capped and require approval by default. Auto-save is per profile, off by default, and only considers a settled upsert in the latest assistant reply following a confirmed send carrying the memory protocol. It does not auto-save historical replies on navigation or delete proposals. Auto-save is tied to a fresh confirmed send and a short post-generation window; regenerated or edited older replies ordinarily require manual review. If the host's DOM does not provide sufficient evidence, manual review remains available. The Kit matches the rendered user text separately from toolbar labels and supports new-chat route transitions; Diagnostics → Recent events records the auto-save tracking stages without logging memory contents. AI suggestions can still be inaccurate or sensitive. Undo for saved upserts is available in the same unlocked tab session only, and refuses to overwrite a newer revision. Reviewed proposals stay reviewed after undo. Recalled historical text is marked as untrusted data; prompt injection is not eliminated by labeling alone.
- Profile separation is manual, not a security boundary. Existing manual notes and original DeepSeek chats are separate. Locking or deleting local memory does not erase previously transmitted messages. Deleting a note does not delete related excerpts or original conversations.
- The profile is not included in the ordinary settings backup; export it separately (JSON for inspection/backup, import not implemented). No automated consolidation, semantic embeddings, background model, complete history import or guaranteed extraction. Explicit archive capture and proposal review are intentional for the first experiment.
- Test with non-sensitive examples. Real-site behavior depends on DeepSeek's DOM and model compliance.
