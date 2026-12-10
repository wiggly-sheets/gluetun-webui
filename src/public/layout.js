/* Gluetun Web UI - layout.js */
// Edit mode: persisted card order/size/visibility, drag reorder and edge-drag resize.

// ---- Edit Mode ----

const CARD_IDS = CARD_ORDER;
// Wide defaults live on the card modules (cards.js loads first); deriving the set
// here keeps a new wide card to a one-line change in cards.js.
const WIDE_CARDS = new Set(CARD_IDS.filter(cid => CARD_MODULES[cid]?.wide));
let editMode = false;
let dragSrcCard = null;
const dragBoundGrids = new WeakSet();

function layoutKey(instId) { return `gluetun_layout_${instId}`; }

function defaultLayout() {
  const sizes = {};
  CARD_IDS.forEach(cid => { sizes[cid] = WIDE_CARDS.has(cid) ? 4 : 1; });
  return { order: [...CARD_IDS], sizes, heights: {}, hidden: [] };
}

function sanitizeLayout(raw) {
  const valid = new Set(CARD_IDS);
  const order = [...new Set((Array.isArray(raw.order) ? raw.order : []).filter(cid => valid.has(cid)))];
  // Cards added since this layout was stored: append missing ids (in CARD_ORDER
  // order, which CARD_IDS aliases) after the stored order instead of stranding them.
  const placed = new Set(order);
  CARD_IDS.forEach(cid => { if (!placed.has(cid)) order.push(cid); });
  const hidden = [...new Set((Array.isArray(raw.hidden) ? raw.hidden : []).filter(cid => valid.has(cid)))];
  const sizes = {};
  const heights = {};
  const rawSizes = raw.sizes && typeof raw.sizes === 'object' && !Array.isArray(raw.sizes) ? raw.sizes : {};
  const rawHeights = raw.heights && typeof raw.heights === 'object' && !Array.isArray(raw.heights) ? raw.heights : {};
  CARD_IDS.forEach(cid => {
    const n = Number(rawSizes[cid]);
    sizes[cid] = Number.isFinite(n) && n > 0 ? Math.min(4, Math.max(1, Math.floor(n))) : (WIDE_CARDS.has(cid) ? 4 : 1);
    const h = Number(rawHeights[cid]);
    heights[cid] = Number.isFinite(h) && h > 0 ? Math.min(1200, Math.max(120, Math.round(h))) : null;
  });
  return { order, hidden, sizes, heights };
}

function loadLayout(instId) {
  try {
    const raw = JSON.parse(localStorage.getItem(layoutKey(instId)));
    if (raw && Array.isArray(raw.order)) return sanitizeLayout(raw);
  } catch (_) {}
  return defaultLayout();
}

function saveLayout(instId, layout) {
  try { localStorage.setItem(layoutKey(instId), JSON.stringify(layout)); } catch (_) {}
}

function applyLayout(instId) {
  const grid = document.getElementById(`i${instId}-grid`);
  if (!grid) return;
  const layout = loadLayout(instId);
  const cards = {};

  grid.querySelectorAll('.card[data-card-id]').forEach(c => {
    cards[c.dataset.cardId] = c;
  });

  // Reorder tracked cards, then pin cards outside the editable layout to the end
  layout.order.forEach(cid => {
    if (cards[cid]) grid.appendChild(cards[cid]);
  });
  grid.querySelectorAll('.card:not([data-card-id])').forEach(c => grid.appendChild(c));

  // Sizes
  CARD_IDS.forEach(cid => {
    const card = cards[cid];
    if (!card) return;
    const span = layout.sizes[cid] || 1;
    const numCols = getComputedStyle(grid).gridTemplateColumns.split(' ').length;
    card.style.gridColumn = span >= numCols ? '1 / -1' : `span ${span}`;
    card.style.height = layout.heights[cid] ? `${layout.heights[cid]}px` : '';
    // card-wide class is just for initial default, override with explicit span
    card.classList.toggle('card-wide', false);
  });

  // Hidden
  CARD_IDS.forEach(cid => {
    const card = cards[cid];
    if (!card) return;
    card.style.display = layout.hidden.includes(cid) ? 'none' : '';
  });

  applyLayoutUI(instId);
}

function applyLayoutUI(instId) {
  const layout = loadLayout(instId);
  document.querySelectorAll(`#i${instId}-grid .card[data-card-id]`).forEach(card => {
    const cid = card.dataset.cardId;
    // Drag
    card.draggable = editMode;
    // Resize handle (right edge)
    let rh = card.querySelector('.resize-handle');
    if (editMode) {
      if (!rh) {
        rh = document.createElement('div');
        rh.className = 'resize-handle';
        rh.title = 'Drag to resize';
        rh.addEventListener('mousedown', (e) => startResize(e, instId, cid));
        card.appendChild(rh);
      }
      rh.style.display = '';
    } else if (rh) {
      rh.style.display = 'none';
    }
  });

  // Drag events for reorder (delegated, attached once per grid)
  if (editMode) {
    const gridEl = document.getElementById(`i${instId}-grid`);
    if (gridEl && !dragBoundGrids.has(gridEl)) {
      dragBoundGrids.add(gridEl);
      gridEl.addEventListener('dragstart', onDragStart);
      gridEl.addEventListener('dragover', onDragOver);
      gridEl.addEventListener('drop', onDrop);
      gridEl.addEventListener('dragend', onDragEnd);
    }
  }

  // Update show/hide panel
  renderVisibilityPanel(instId);
}

// ---- Edge-drag resize ----

function startResize(e, instId, cid) {
  e.preventDefault();
  e.stopPropagation();
  const grid = document.getElementById(`i${instId}-grid`);
  if (!grid) return;
  const card = grid.querySelector(`[data-card-id="${cid}"]`);
  if (!card) return;

  const startX = e.clientX;
  const startY = e.clientY;
  const startHeight = card.getBoundingClientRect().height;
  const gridRect = grid.getBoundingClientRect();
  const parentRect = grid.parentElement.getBoundingClientRect();
  const numCols = getComputedStyle(grid).gridTemplateColumns.split(' ').length;
  const gap = parseFloat(getComputedStyle(grid).columnGap) || 0;
  const colWidth = (gridRect.width - gap * (numCols - 1)) / numCols;
  const startSpan = loadLayout(instId).sizes[cid] || 1;

  card.classList.add('resizing');
  document.body.style.cursor = 'nwse-resize';
  document.body.style.userSelect = 'none';

  // Create grid overlay
  const overlay = document.createElement('div');
  overlay.className = 'grid-overlay';
  overlay.style.cssText = `
    position:absolute; top:${gridRect.top - parentRect.top}px; left:${gridRect.left - parentRect.left}px;
    width:${gridRect.width}px; height:${gridRect.height}px;
    display:flex; pointer-events:none; z-index:10;
  `;
  for (let i = 0; i < numCols; i++) {
    const col = document.createElement('div');
    col.className = 'grid-col-guide';
    col.style.cssText = `flex:1; border-right:1px dashed rgba(74,222,128,0.3); transition: background 0.1s;`;
    overlay.appendChild(col);
  }
  grid.parentElement.style.position = 'relative';
  grid.parentElement.appendChild(overlay);

  let activeSpan = startSpan;
  let activeHeight = startHeight;

  function onMove(ev) {
    const delta = ev.clientX - startX;
    const spanDelta = Math.round(delta / colWidth);
    activeSpan = Math.max(1, Math.min(numCols, startSpan + spanDelta));
    card.style.gridColumn = activeSpan >= numCols ? '1 / -1' : `span ${activeSpan}`;
    activeHeight = Math.max(120, Math.round(startHeight + ev.clientY - startY));
    card.style.height = `${activeHeight}px`;
    // Highlight active columns in overlay
    overlay.querySelectorAll('.grid-col-guide').forEach((col, i) => {
      col.style.background = i < activeSpan ? 'rgba(74,222,128,0.08)' : '';
    });
  }

  function onUp() {
    document.removeEventListener('mousemove', onMove);
    document.removeEventListener('mouseup', onUp);
    window.removeEventListener('blur', onUp);
    document.body.style.cursor = '';
    document.body.style.userSelect = '';
    card.classList.remove('resizing');
    overlay.remove();

    const layout = loadLayout(instId);
    layout.sizes[cid] = activeSpan;
    layout.heights[cid] = activeHeight;
    saveLayout(instId, layout);
    applyLayout(instId);
  }

  document.addEventListener('mousemove', onMove);
  document.addEventListener('mouseup', onUp);
  window.addEventListener('blur', onUp);
}

function onDragStart(e) {
  if (e.target.closest('.resize-handle')) return;
  const card = e.target.closest('.card[data-card-id]');
  if (!card) return;
  dragSrcCard = card;
  card.classList.add('dragging');
  e.dataTransfer.effectAllowed = 'move';
  e.dataTransfer.setData('text/plain', card.dataset.cardId);
}

function onDragOver(e) {
  e.preventDefault();
  e.dataTransfer.dropEffect = 'move';
  const card = e.target.closest('.card[data-card-id]');
  if (card) card.classList.add('drag-over');
}

function onDrop(e) {
  e.preventDefault();
  const card = e.target.closest('.card[data-card-id]');
  if (!card) return;
  card.classList.remove('drag-over');
  const instId = card.closest('.dashboard-group')?.id?.replace('dashboard-', '');
  if (!instId || !dragSrcCard || dragSrcCard === card) return;
  if (dragSrcCard.closest('.dashboard-group') !== card.closest('.dashboard-group')) return;
  const layout = loadLayout(instId);
  const fromId = dragSrcCard.dataset.cardId;
  const toId = card.dataset.cardId;
  const fromIdx = layout.order.indexOf(fromId);
  const toIdx = layout.order.indexOf(toId);
  if (fromIdx === -1 || toIdx === -1) return;
  layout.order.splice(fromIdx, 1);
  layout.order.splice(toIdx, 0, fromId);
  saveLayout(instId, layout);
  applyLayout(instId);
}

function onDragEnd(e) {
  const card = e.target.closest('.card[data-card-id]');
  if (card) card.classList.remove('dragging');
  document.querySelectorAll('.drag-over').forEach(el => el.classList.remove('drag-over'));
  dragSrcCard = null;
}

function renderVisibilityPanel(instId) {
  let panel = document.getElementById(`i${instId}-visibility-panel`);
  if (!panel) {
    panel = document.createElement('div');
    panel.id = `i${instId}-visibility-panel`;
    panel.className = 'visibility-panel';
    const group = document.getElementById(`dashboard-${instId}`);
    if (group) group.insertBefore(panel, group.querySelector('.dashboard-grid'));
  }
  if (!editMode) { panel.style.display = 'none'; return; }
  panel.style.display = '';
  const layout = loadLayout(instId);
  const labels = Object.fromEntries(Object.entries(CARD_MODULES).map(([cid, m]) => [cid, m.label]));
  panel.innerHTML = CARD_IDS.map(cid => {
    const vis = !layout.hidden.includes(cid);
    return `<label class="vis-toggle"><input type="checkbox" data-vis-cid="${cid}" ${vis ? 'checked' : ''}> ${labels[cid]}</label>`;
  }).join('') + `<button class="reset-layout-btn" title="Reset to default layout">↺ Reset</button>`;
  panel.querySelectorAll('input[type="checkbox"]').forEach(cb => {
    cb.addEventListener('change', () => {
      const layout = loadLayout(instId);
      const cid = cb.dataset.visCid;
      if (cb.checked) {
        layout.hidden = layout.hidden.filter(h => h !== cid);
      } else {
        if (!layout.hidden.includes(cid)) layout.hidden.push(cid);
      }
      saveLayout(instId, layout);
      applyLayout(instId);
    });
  });
  panel.querySelector('.reset-layout-btn')?.addEventListener('click', () => {
    saveLayout(instId, defaultLayout());
    applyLayout(instId);
    showToast('Layout reset to defaults', 'success');
  });
}

function toggleEditMode() {
  editMode = !editMode;
  const btn = $('edit-toggle');
  btn.classList.toggle('active', editMode);
  btn.setAttribute('aria-pressed', String(editMode));
  btn.innerHTML = editMode ? '&#10003; Done' : '&#9998; Edit';
  document.querySelectorAll('.dashboard-group').forEach(group => {
    const instId = group.id.replace('dashboard-', '');
    applyLayout(instId);
    const panel = document.getElementById(`i${instId}-visibility-panel`);
    if (panel) panel.style.display = editMode ? '' : 'none';
  });
}