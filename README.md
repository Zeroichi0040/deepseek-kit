# DeepSeek Kit

A local-first toolkit for **DeepSeek Chat**. Add reusable prompts, lightweight memory, slash snippets, richer code blocks, interactive questions, follow-up suggestions, native table controls, and inline visuals to `chat.deepseek.com`.

DeepSeek Kit is an independent, community-made browser extension. It is not affiliated with or endorsed by DeepSeek.

> **Current version:** 0.25.1.1
>
> **Compatibility:** Chrome and Chromium-based browsers (including Edge and Brave), Chrome 105+

## What it adds

| Area | What you get |
| --- | --- |
| **Prompts** | A built-in baseline prompt plus as many custom prompts as you want. Schedule each for the first message, every *N* messages, or every message. |
| **Memory** | Active notes are included with the first message of each new chat. Group notes by category and optionally enable automatic memory saving. |
| **Snippets** | Reusable text with slash-command autocomplete. Type `/` in the composer to search, navigate, and insert a snippet. |
| **Context controls** | See what will be added to your next message, preview it, or insert it immediately. Choose whether inserted context stays visible for review or is hidden and sent automatically. |
| **Code blocks** | Collapse long blocks (or every block), show line numbers, preview Markdown, and collect multiple code blocks into a ZIP. |
| **Question forms** | Turn model-generated `ask` blocks into forms with single-choice, multiple-choice, and free-text questions. |
| **Follow-up suggestions** | Accept an optional next-step offer below the reply. |
| **Tables** | Sort native Markdown tables, copy the visible rows, and download CSV. |
| **Charts and widgets** | Render JSON charts as SVG, resize inline widgets, and download self-contained HTML. |
| **Composer helpers** | Continue numbered and bulleted lists with Shift+Enter. Optionally fold DeepSeek's reasoning blocks. |
| **Settings and backup** | Diagnostics, import/export, and settings that sync between open tabs through local extension storage. |

## Install

There is no build step for the standard native-SVG checkout.

### Experimental Vega-Lite build (this branch only)

From a clean checkout with Node.js 22+ and npm, run:

```sh
npm ci
npm run build:charts
npx playwright install chromium
npm run test:charts
```

Load **`dist/vega-lite`** as the unpacked extension (not the repository root) to enable the bundled Vega-Lite engine. For comparative QA, stable main reports **0.24.4**, this experimental source checkout reports **0.25.1.1** (native SVG only), and the built Vega-Lite extension reports **0.25.1.2**. The built extension is named **DeepSeek Kit (Vega-Lite)**. Verify the version in the Kit panel, then check `data-chart-engine=vega-lite` on each candidate card to rule out fallback. The version identifies the distribution, not the exact commit. The root remains usable without a build and uses the native renderer. Rebuild after pulling changes.

The existing `chart` JSON schema, all six chart types, chart source, full-size view, and SVG/PNG export are retained. The compiled build renders Vega-Lite directly; only a failed compilation invokes the native SVG fallback. The chart card supplies a shared Kit tooltip and the SVG includes its exportable legend. The adapter translates validated Kit data into a controlled Vega-Lite specification; raw Vega/Vega-Lite programs and external URLs are not accepted. Runtime requests are blocked, and the expression interpreter avoids dynamic evaluation. The generated SVG is static with Kit hover panels; interactive Vega selections and model-supplied transforms are not enabled. The compiled build additionally supports the five bounded advanced chart types below. Package installation requires network access, but rendering does not.

Advanced charts use the existing `chart` fence with the following data-only objects (optional title, subtitle, xTitle, yTitle and unit are supported):

| Type | Example data |
| --- | --- |
| `heatmap` | `{"type":"heatmap","cells":[["Mon","AM",4],["Tue","AM",8]]}` |
| `histogram` | `{"type":"histogram","values":[1,2,2,3,4],"bins":4}` |
| `boxplot` | `{"type":"boxplot","groups":[{"name":"A","values":[1,2,3,4,9]}]}` |
| `regression` | `{"type":"regression","points":[[1,3],[2,4],[3,6]]}` |
| `band` | `{"type":"band","points":[[1,2,3,4],[2,3,4,6]]}` (x, lower, value, upper) |

Heatmaps reject duplicate cells and cap each axis at 30 categories. Histograms use equal-width bins (1–40) with the rightmost bin inclusive. Box plots use interpolated quartiles and Tukey 1.5-IQR whiskers with separate outliers. Regression computes a centered, scaled least-squares fit and renders it as a Vega-Lite line; a band displays supplied bounds, not computed confidence intervals. Each advanced chart has at most 500 observations total. If the runtime is absent or fails, advanced charts display an explicit error and retain their source; only legacy chart types have native SVG fallback. Advanced syntax is advertised by the built-in Visuals prompt only when the runtime is loaded. Raw Vega/Vega-Lite specs remain unsupported.


1. Download the repository (or clone it).
2. Open `chrome://extensions` in Chrome, Edge, or Brave.
3. Turn on **Developer mode**.
4. Select **Load unpacked** and choose the repository folder.
5. Open [DeepSeek Chat](https://chat.deepseek.com/). A **Kit** tab appears along the right edge of the page.

To update an existing installation, pull or download the latest files, then click the extension's **Reload** button on the extensions page. Reload the DeepSeek tab too.

The Kit tab can be dragged to either side of the page. It remembers its position; **Settings → Messages → Reset** restores the default position.

## Using the Kit

Open the **Kit** tab to access four main areas:

### Prompts

The built-in **Default** prompt gives DeepSeek general response guidance. You can disable it, edit it, change its schedule, or restore the original text.

Use **New prompt** to add custom prompts under **General** or a custom category. Drag the handle before or after another prompt, or onto a category header, to organize the list without changing injection order. Each prompt has its own enabled switch and schedule:

- **First message** — once at the start of a chat.
- **Every N messages** — at the interval you choose.
- **Every message** — each time you send a message.

Prompts that are due are combined in the same context block. **Insert now** ignores schedules, while **Preview** shows what would be inserted.

### Memory

**Use memory** includes active notes and automatic memory instructions on the first message of each new chat, independent of the Default prompt. **Insert now** can explicitly refresh them in an existing chat. Notes are not repeated on ordinary follow-up messages.

Create or edit a note with a title, memory text and category. Categories are collapsible, and search matches titles, values and categories. Previously disabled notes stay inactive until explicitly restored in their editor. All other legacy notes use the first-message schedule. A large-memory warning is shown rather than silently dropping notes.

DeepSeek can propose one or multiple changes in inline memory cards. A JSON array is displayed as a compact grouped card with individual and bulk approval/dismissal controls. Separate single-operation blocks are also supported. Up to ten operations per reply are allowed; malformed arrays and conflicting targets are rejected. Eligible auto-saves are committed together after the reply settles. **Automatically save memories** is optional and off by default; it saves eligible new memories and updates to automatically created active notes. Changes to manual or inactive notes and deletions require approval. Undo is available in the current tab and will not overwrite a newer edit.

Memories are stored locally by the extension and shared across DeepSeek accounts in that browser profile. The model receives title/value pairs under `Memories:` with stable IDs for updates. Titles preserve the meaning of short values; IDs are editing references, not memory content. No conversation archive or semantic recall is included.

### Snippets

Use **New snippet** to open the editor. Organize snippets into collapsible custom categories; searching still finds snippets in collapsed categories.

Snippets are reusable pieces of text. Type `/` in the DeepSeek message box to open the picker. Keep typing to filter, use **Up/Down** to move, and press **Enter** or **Tab** to insert. **Esc** closes the picker.

A new installation has no snippets. Add your own in the Snippets tab.

Snippets support variables. Click a variable chip in the editor to insert it at the cursor.

### Settings

Settings are grouped into sections that open one at a time. They include message behavior, code-block tools, variables, diagnostics, and backup.

**Reset all** clears every setting, prompt, note and snippet.

## In the chat

### Context chips

A compact row near the message box shows which prompts and memories are due, along with whether context is **Visible** or **Hidden**. Hover over it for the approximate token count.

If the DeepSeek toolbar cannot be found or the composer is too narrow, the row falls back to a position above the message box. You can hide it with **Settings → Messages → Chips in the toolbar**.

### Visible and Hidden context

This setting controls what happens when you send a message that is due to receive context.

- **Visible:** Kit inserts the context into the message box. Review or edit it, then press Enter yourself.
- **Hidden (default):** Kit attaches the context, hides the inserted block in the chat view, and submits the message for you.

Hidden mode is more automated, and it is the default on a new install. Kit dispatches Enter first. If the page does not handle that keypress, Kit can try the send button once as a fallback. If the page handles Enter, Kit waits for the composer to clear and does not click Send again just because the acknowledgement is slow. If submission still cannot be confirmed, it asks you to check the chat before trying again. The full text, including context, remains present when editing the sent message.

Switch to Visible mode if you want to inspect every prompt and memory before sending.

### List continuation

List continuation is on by default. You can turn it off in **Settings → Messages → Continue lists with Shift+Enter**. While it is on, Shift+Enter continues a list as you type:

- `1. ` becomes `2. `
- `- `, `* `, and `+ ` continue as bullets
- `> ` continues as a quote line
- Indentation is preserved
- Shift+Enter on an empty list item removes its marker

It only applies when the cursor is at the end of a list line. It does not change Enter behavior or operate inside code fences. Ctrl+Z undoes the change.

### Reasoning blocks

**Settings → Messages → Collapse reasoning** folds DeepSeek's reasoning blocks to their headers, both while the model is thinking and after the response finishes. Click a folded header to open it.

The Kit adds a live clock after the "Thinking" label while the model is still thinking, such as `23s` or `86s` (seconds only, like DeepSeek's own label). It counts from the moment the Kit sees the block start thinking, makes no requests, and disappears when DeepSeek writes its own "Thought for N seconds". If you refresh the page in the middle of a thought, that block gets no clock, because the real start time is unknown. The clock stays visible when the block is folded.

Kit uses CSS to fold the content rather than clicking DeepSeek's own collapse control. This avoids changing the page's internal open/closed state and helps preserve the block's measured height in DeepSeek's virtualized chat list. Blocks opened by you stay open while the page remains loaded; a refresh folds them again.

This feature depends on DeepSeek's current page markup. If that markup changes, the selector may need updating.

## Code blocks

Kit adds its own controls to code-block headers. Turn them off under **Settings → Code blocks**.

- **Collapse / Expand:** Long blocks start collapsed (20 lines by default; change the limit under **Settings → Code blocks → Lines before collapsing**). Turn on **Always collapse** to fold every block of more than 3 lines instead; while it is on, **Collapse long blocks** and its line limit are greyed out. Blocks you collapse or expand yourself keep that state while the page is loaded, whatever the collapse settings say. With **Code block tools** off nothing is collapsed, because the Expand button lives in the code block header; turning the tools back on applies the collapse settings again.
- **Line numbers:** Optional CSS line numbers that do not affect selection, copying, or downloading.
- **Markdown preview:** Blocks tagged `markdown` or `md` get a rendered preview. Switch between **Preview** and **Source**.
- **+ ZIP:** Collect code blocks and download them together. Kit uses a `// file: filename.ext` comment near the top of a block when available; otherwise it assigns a name such as `snippet-1.ext`. The built-in Default prompt asks DeepSeek to put such a comment at the top of each file when a reply has several files (it is sent with the first message of a chat; if you edited the Default prompt, add the line yourself). The comment stays in the downloaded file, which is why JSON and other formats without comments are left out. Duplicate names receive a numeric suffix.

The Markdown preview builds DOM elements directly rather than parsing source as HTML. Raw HTML is shown as text, images are represented by placeholders, and only HTTP, HTTPS, and mailto links are retained. The original source remains available for copying, downloading, and ZIP collection.

DeepSeek already provides its own code execution and preview controls, so Kit does not add another code runner.

## Interactive questions

When DeepSeek needs you to make a choice, it can return a fenced code block tagged `ask`. Kit turns supported JSON in that block into a form.

Supported question types:

- **Single choice**
- **Multiple choice**
- **Free text**

Choice questions include an **Other** field by default. A question can mark one option as recommended; the badge is informational and never preselects an answer.

For multi-question forms, questions appear one at a time with a counter and navigation arrows. Only the active question is mounted; answers are retained across navigation. There is no fixed question count or text-length cap. Blocks above 262,144 characters or choice pages above 1,000 options are rejected with an explicit error rather than truncated. Selecting a single-choice answer advances to the next question. After submission, the form becomes read-only; choose **Answer again** to edit it.

Answers are submitted straight away by default. To have them added to the message box for you to review and send yourself, turn off **Settings → Messages → Send answers straight away**. If first-message context is still due, Hidden mode attaches it and sends; in Visible mode Kit inserts that context first and lets you review it as usual.

The built-in **Questions** prompt encourages forms when several related decisions are needed or when a meaningful choice benefits from options. Simple clarifications stay in prose. You can edit or switch off the prompt in **Prompts**.

## Follow-up suggestions

DeepSeek can put one to three follow-up offers in a `dck-followups` fence. Each object has a `label` (visible offer), `query` (the full message to send), and optional `button`. If the button text is missing, invalid, or longer than 24 characters, Kit displays **Yes** and keeps the original query. Earlier arrays of strings still work. Kit prefers one useful next step and displays each offer as a separate row below the reply.

Clicking a button sends its query through the normal composer; hovering over it reveals the query. Kit protects existing drafts and recognized pending file attachments. In Visible mode, due context still requires review before you send. A cancelled or failed send does not permanently consume the suggestion.

Turn this off under **Settings → Messages → Follow-up suggestions**. Kit includes the instruction with first-message context. In an existing conversation, use **Insert now** to introduce it. When switched off, the original fenced source remains visible. Kit rebuilds follow-up rows from the conversation after a refresh and recognizes a matching next user message when that message is available in the page.

## Markdown tables

Use a column's sort button to cycle through ascending, descending and original order. Sorting supports rectangular Markdown tables with a single header row. **Copy table** copies tab-separated cells and **CSV** downloads comma-separated cells, both in the current display order. Formula-like values are escaped for spreadsheets. Sorting resets when the page reloads or DeepSeek replaces the table. Turn the controls off under **Settings → Messages → Markdown table tools** to restore the original table order and remove Kit's controls.

## Charts and interactive widgets

The built-in **Default** and **Visuals** prompts encourage DeepSeek to use a chart when data patterns matter, a widget when changing inputs helps explain something, and prose for straightforward answers. Kit renders finished `chart` and `viz` fences as cards. Existing prompt customizations are preserved.

### Charts: `chart`

A chart block contains one JSON object. Supported types are `bar`, `line`, `area`, `scatter`, `pie`, and `donut`.

Example:

```chart
{
  "type": "bar",
  "title": "Monthly signups",
  "labels": ["Jan", "Feb", "Mar"],
  "series": [
    { "name": "Signups", "values": [12, 19, 15] }
  ],
  "unit": "users"
}
```

Charts are drawn as SVG by Kit and support hover details, legends, a full-size view, and PNG/SVG export. Chart labels and titles are treated as text, not markup.

### Widgets: `viz`

A widget block contains a self-contained HTML snippet (HTML, CSS, and JavaScript) for a small interactive demo, calculator, or diagram.

Widgets run in an opaque-origin iframe with scripts enabled but without same-origin access. The Content Security Policy blocks fetch/XHR-style connections and external resource loads; the iframe sandbox blocks popups and navigation to the host page. **Important limitation:** browsers still allow a document to navigate its own iframe, and there is no portable CSP directive that forbids this. Treat generated widget code as untrusted: the sandbox isolates it from the DeepSeek page, but it is not a guarantee of zero outbound navigation.

The sandbox provides a small set of ready-made classes, including `v-card`, `v-title`, `v-btn`, `v-btn-outline`, `v-row`, `v-control-group`, `v-label`, and `v-stat`. Keep the background transparent and size content to itself; viewport-height sizing is not supported.

Drag the lower-right corner to resize an inline widget or choose **Full size** to open a larger view. Choose **HTML** to save a standalone file with Kit's widget styles and script-only iframe sandbox. Open it in a browser to run the generated code. Treat the downloaded file as untrusted and leave the sandbox in place when sharing it.

If a chart or widget fails, its card explains the error. **Send error to DeepSeek** puts the error into your message box; it does not send it automatically. **Code** shows the original block.

Under **Settings → Visuals**, you can separately enable rendering and the built-in Visuals prompt. **Settings → Diagnostics** includes a sandbox check. If isolated frames cannot run on the current page, charts can still work even when widgets cannot.

## Variables

Variables can be used in prompts, memory values, and snippets.

| Variable | Expands to |
| --- | --- |
| `{{date}}` | Local date in YYYY-MM-DD format |
| `{{time}}` | Local time in 24-hour format |
| `{{datetime}}` | Local date and time |
| `{{weekday}}` | Local weekday |
| `{{timezone}}` | Local time zone identifier |
| `{{message_number}}` | Approximate message number in the current chat |
| `{{selection}}` | Text currently selected on the page |

Unknown variables are left unchanged.

## Storage and privacy

DeepSeek Kit stores its own settings and content locally:

- It uses the browser's `chrome.storage.local` API for settings, prompts, memories, snippets, and related state.
- The extension's core code does not initiate network requests or patch `fetch` or XHR.
- It does not send your prompts, memories, snippets, or widget content to a Kit-operated server.
- It requests the browser's `storage` permission; it does not request broad access to unrelated websites.

**Widget security caveat:** `viz` widgets execute model-generated JavaScript in an isolated iframe. The iframe's Content Security Policy blocks fetch/XHR-style connections and external resource loads; its sandbox blocks forms, popups, and navigation out of the iframe. However, browsers allow the widget to navigate its own iframe to another URL. A widget cannot read the surrounding DeepSeek page, but it could send information already embedded in its generated code by putting that information in the destination URL. Treat widget code as untrusted. When you cannot inspect it first, disable widget rendering under **Settings → Visuals**; do not run widgets containing sensitive information.

The extension runs on the DeepSeek Chat page and interacts with that page's message box and interface. **Visible mode leaves sending to you. Hidden mode can submit messages on your behalf.** As with any browser extension that modifies a third-party website, use it at your own discretion.

## New installs and upgrades

A new installation starts with the Default prompt and no snippets or notes.

Existing installations keep their own prompts, memories, snippets, and code-block settings when updated. Settings are migrated as needed; your own content is never replaced.

Data from the 0.3 and 0.4 settings formats is migrated automatically. Existing active notes stay active; previously disabled notes stay inactive. Legacy per-note schedules and token budgets are no longer used.

If the extension is open in multiple DeepSeek tabs, independent prompt and snippet edits carry across tabs. If another tab changes or deletes the item you are editing, Kit keeps your draft open. Copy anything you want to keep, then cancel and reopen the current item if it still exists.

If a settings or note save fails, keep that tab open. Make another save in the same tab to retry the pending edits before reloading. If storage is full, you can shorten or remove an item as part of that retry.

## Known limitations

DeepSeek Kit is an independent project and is not yet guaranteed to work with every change to DeepSeek Chat.

- It relies on DeepSeek's page structure to find the composer, toolbar, send button, code-block headers, and reasoning blocks.
- If DeepSeek changes its markup, some features may stop working until the relevant selectors or finders are updated. **Settings → Diagnostics** helps identify which page elements Kit can no longer find.
- Hidden mode depends on the site's composer and send behavior. If submission cannot be confirmed, Kit reports the problem rather than repeatedly sending.
- The message number is approximate for chats that existed before Kit began tracking them.
- The extension has not been exhaustively tested against every live DeepSeek interface variant.

## Development

The extension is plain JavaScript and CSS. It has no runtime dependencies, bundler, or build step.

### Run the tests

Install the dependencies and Chromium, then run the full suite:

```sh
npm ci
npx playwright install chromium
npm test
```

`npm test` runs the unit tests and real-Chromium end-to-end tests. It fails when Playwright or Chromium is missing; browser coverage is never silently skipped. Use `npm run test:unit` when you intentionally want to run only the unit tests, or `npm run test:e2e` to run the browser integration tests directly.

The suite covers pure logic, DeepSeek page finders, UI behavior, question forms, Markdown rendering, chart rendering, follow-up streaming and regeneration, table sorting and export, offline widget playback, hardening, and refresh behavior.

### Project structure

| File | Responsibility |
| --- | --- |
| `manifest.json` | Manifest V3 configuration and content-script loading order |
| `content.js` | Extension runtime, panel UI, storage, context insertion, and feature coordination |
| `lib.js` | Pure logic: settings migration, schedules, variables, first-message memory selection, snippets, and ZIP creation |
| `site.js` | DeepSeek-specific DOM finders and diagnostics probes |
| `tables.js` | Native Markdown table sorting and export |
| `ask.js` | Parsing and rendering interactive question forms |
| `markdown.js` | Safe Markdown preview renderer |
| `visuals.js` | SVG chart renderer and isolated widget document |
| `content.css` | Extension interface and page-level styles |
| `tests/` | Unit, UI, hardening, refresh, and browser integration tests |

---

DeepSeek Kit is an independent open-source project. DeepSeek and related product names are trademarks of their respective owners.


