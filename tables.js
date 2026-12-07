/* DeepSeek Kit - controls for the page's existing Markdown table elements. */
(function () {
  'use strict';

  const text = cell => (cell.innerText ?? cell.textContent).trim();
  const cells = row => [...row.cells];
  const sameNodes = (a, b) => a.length === b.length && a.every((node, i) => node === b[i]);
  const collator = new Intl.Collator(undefined, { numeric: true, sensitivity: 'base' });

  function numberValue(text) {
    const normalized = text.replace(/^−/, '-');
    if (!/^[+-]?(?:(?:\d{1,3}(?:,\d{3})+|\d+)(?:\.\d*)?|\.\d+)(?:e[+-]?\d+)?%?$/i.test(normalized)) return null;
    const value = Number(normalized.replace(/[, %]/g, ''));
    return Number.isFinite(value) ? value / (normalized.endsWith('%') ? 100 : 1) : null;
  }

  function sortedRows(rows, column, direction) {
    const values = rows.map(row => text(row.cells[column]));
    const numbers = values.map(numberValue);
    const numeric = numbers.every((value, i) => value !== null || !values[i]);
    return rows.map((row, i) => ({ row, i })).sort((a, b) => {
      if (!values[a.i] || !values[b.i]) return Number(!values[a.i]) - Number(!values[b.i]) || a.i - b.i;
      const delta = numeric ? numbers[a.i] - numbers[b.i] : collator.compare(values[a.i], values[b.i]);
      return delta * direction || a.i - b.i;
    }).map(entry => entry.row);
  }

  function serializeTable(table, separator) {
    return [...table.rows].map(row => cells(row).map(cell => {
      let value = text(cell);
      // Spreadsheet apps can execute a formula even from a quoted CSV field.
      if (/^[=+@\-\uFF1D\uFF0B\uFF0D\uFF20]/.test(value) && numberValue(value) === null) value = "'" + value;
      return value.includes(separator) || /["\r\n]/.test(value) ? '"' + value.replace(/"/g, '""') + '"' : value;
    }).join(separator)).join(separator === ',' ? '\r\n' : '\n');
  }

  function enhanceTable(table, actions) {
    const doc = table.ownerDocument;
    const makeButton = (className, label, callback) => {
      const button = doc.createElement('button');
      button.type = 'button';
      button.className = className;
      button.addEventListener('click', callback);
      if (label) button.textContent = label;
      return button;
    };
    const toolbar = doc.createElement('div');
    toolbar.className = 'dck-table-actions';
    toolbar.append(
      makeButton('dck-vbtn', 'Copy table', () => actions.copy(serializeTable(table, '\t'))),
      makeButton('dck-vbtn', 'CSV', () => actions.save(serializeTable(table, ','))));
    toolbar.lastElementChild.setAttribute('aria-label', 'Download table as CSV');

    let body, headers = [], original = [], displayed = [];
    let column = -1, direction = 0;
    const buttons = new Map();

    function clearHeaders() {
      for (const [header, button] of buttons) {
        if (header === headers[column]) header.removeAttribute('aria-sort');
        button.remove();
      }
      buttons.clear();
    }

    function order(rows) {
      if (!sameNodes(rows, [...body.rows])) rows.forEach(row => body.append(row));
      displayed = rows;
    }

    function sort(index) {
      if (index === column) direction = direction === 1 ? -1 : 0;
      else direction = 1;
      headers[column]?.removeAttribute('aria-sort');
      column = direction ? index : -1;
      if (direction) headers[column].setAttribute('aria-sort', direction === 1 ? 'ascending' : 'descending');
      order(direction ? sortedRows(original, column, direction) : original);
    }

    function sync(anchor) {
      const nextBody = table.tBodies.length === 1 ? table.tBodies[0] : null;
      const rows = nextBody ? [...nextBody.rows] : [];
      const head = table.tHead?.rows;
      const nextHeaders = head?.length === 1 ? cells(head[0]) : [];
      const rectangular = rows.length > 1 && nextHeaders.length > 0 &&
        nextHeaders.every(cell => cell.tagName === 'TH' && cell.colSpan === 1 && cell.rowSpan === 1) &&
        rows.every(row => row.cells.length === nextHeaders.length && cells(row).every(cell => cell.colSpan === 1 && cell.rowSpan === 1));
      const sortableHeaders = rectangular ? nextHeaders : [];

      if (nextBody !== body || !sameNodes(rows, displayed) || !sameNodes(sortableHeaders, headers)) {
        // Reconcile a host update without treating the user's sort order as source order.
        if (nextBody === body && direction) {
          const live = new Set(rows);
          const known = new Set(displayed);
          if (sameNodes(displayed.filter(row => live.has(row)), rows.filter(row => known.has(row)))) {
            original = [...original.filter(row => live.has(row)), ...rows.filter(row => !known.has(row))];
            order(original);
          } else original = rows;
        } else original = rows;
        body = nextBody;
        displayed = [...(body?.rows || [])];
        clearHeaders();
        headers = sortableHeaders;
        column = -1;
        direction = 0;
      }

      headers.forEach((header, i) => {
        let button = buttons.get(header);
        if (!button) {
          button = makeButton('dck-table-sort', '', () => {
            sync(anchor);
            if (buttons.get(header) === button) sort(i);
          });
          buttons.set(header, button);
        }
        const label = 'Sort by ' + (text(header) || 'column ' + (i + 1));
        if (button.getAttribute('aria-label') !== label) button.setAttribute('aria-label', label);
        if (button.parentElement !== header) header.append(button);
      });
      if (toolbar.previousElementSibling !== anchor || !toolbar.isConnected) anchor.after(toolbar);
    }

    function remove() {
      if (direction && table.isConnected) {
        sync(toolbar.previousElementSibling || table);
        if (direction) order(original);
      }
      clearHeaders();
      toolbar.remove();
    }

    return { sync, remove };
  }

  const api = { enhanceTable, serializeTable };
  if (typeof module !== 'undefined' && module.exports) module.exports = api;
  else globalThis.DCK_TABLES = api;
})();
