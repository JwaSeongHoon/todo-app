(() => {
  'use strict';

  const STORAGE_KEY = 'todo-app:data';
  const UNREADABLE_KEY = 'todo-app:unreadable-backup';
  const DATA_VERSION = 1;
  const PRIORITY_RANK = { high: 0, normal: 1, low: 2 };
  const PRIORITY_LABEL = { high: '높음', normal: '보통', low: '낮음' };

  const EMPTY_TEXT = {
    all: '할 일이 없습니다',
    today: '오늘 할 일이 없습니다',
    upcoming: '예정된 할 일이 없습니다',
    done: '완료한 항목이 없습니다',
  };

  const UNDO_MS = 5000;

  // editing: 지금 고치고 있는 항목과 칸. { id, field: 'title' | 'due' } 또는 null.
  const state = { items: [], view: 'all', editing: null };

  // 가장 최근에 삭제한 1건. 실행 취소가 표시되는 동안만 보관한다.
  let lastDeleted = null;
  let undoTimer = null;

  // 항목 id → { el, sig }. 내용이 바뀌지 않은 행은 DOM 요소를 그대로 재사용한다.
  const rowCache = new Map();

  // 마지막으로 화면을 그린 날짜. 날짜가 바뀌면 "오늘"·"지남" 표시를 다시 계산한다.
  let renderedDay = '';

  const els = {
    form: document.getElementById('add-form'),
    title: document.getElementById('new-title'),
    due: document.getElementById('new-due'),
    notice: document.getElementById('notice'),
    list: document.getElementById('list'),
    empty: document.getElementById('empty'),
    tabs: Array.from(document.querySelectorAll('#tabs .tab')),
    toast: document.getElementById('toast'),
    toastText: document.getElementById('toast-text'),
    undo: document.getElementById('undo'),
    exportButton: document.getElementById('export'),
    importButton: document.getElementById('import'),
    importFile: document.getElementById('import-file'),
    clearDone: document.getElementById('clear-done'),
  };

  // ---------- 날짜 ----------

  function dateStr(d) {
    const m = String(d.getMonth() + 1).padStart(2, '0');
    const day = String(d.getDate()).padStart(2, '0');
    return `${d.getFullYear()}-${m}-${day}`;
  }

  function todayStr() {
    return dateStr(new Date());
  }

  function tomorrowStr() {
    const d = new Date();
    d.setDate(d.getDate() + 1);
    return dateStr(d);
  }

  function isValidDateStr(s) {
    if (typeof s !== 'string' || !/^\d{4}-\d{2}-\d{2}$/.test(s)) return false;
    const [y, m, d] = s.split('-').map(Number);
    const dt = new Date(y, m - 1, d);
    return dt.getFullYear() === y && dt.getMonth() === m - 1 && dt.getDate() === d;
  }

  function isIsoTime(s) {
    return typeof s === 'string' && s !== '' && !Number.isNaN(Date.parse(s));
  }

  function formatDue(due, today) {
    const [y, m, d] = due.split('-').map(Number);
    const yearPrefix = due.slice(0, 4) === today.slice(0, 4) ? '' : `${y}/`;
    return `${yearPrefix}${m}/${d}`;
  }

  function isOverdue(item, today) {
    return !item.done && item.dueDate !== null && item.dueDate < today;
  }

  function dueLabel(item, today, tomorrow) {
    if (!item.dueDate) return '';
    if (item.dueDate === today) return '오늘';
    if (item.dueDate === tomorrow) return '내일';
    const text = formatDue(item.dueDate, today);
    return isOverdue(item, today) ? `${text} (지남)` : text;
  }

  // ---------- 저장 ----------

  // 형식이 맞으면 정리된 항목 배열을, 아니면 null을 돌려준다.
  function validateData(data) {
    if (!data || typeof data !== 'object' || Array.isArray(data)) return null;
    if (!Number.isInteger(data.version) || data.version < 1 || data.version > DATA_VERSION) return null;
    if (!Array.isArray(data.items)) return null;

    const seen = new Set();
    const items = [];
    for (const raw of data.items) {
      if (!raw || typeof raw !== 'object') return null;
      if (typeof raw.id !== 'string' || raw.id === '' || seen.has(raw.id)) return null;
      if (typeof raw.title !== 'string' || raw.title.trim() === '') return null;
      if (typeof raw.done !== 'boolean') return null;
      if (raw.dueDate !== null && !isValidDateStr(raw.dueDate)) return null;
      if (typeof raw.priority !== 'string' || !Object.hasOwn(PRIORITY_RANK, raw.priority)) return null;
      if (!isIsoTime(raw.createdAt)) return null;
      if (raw.completedAt !== null && !isIsoTime(raw.completedAt)) return null;
      seen.add(raw.id);
      items.push({
        id: raw.id,
        title: raw.title.trim(),
        done: raw.done,
        dueDate: raw.dueDate,
        priority: raw.priority,
        createdAt: raw.createdAt,
        completedAt: raw.done ? raw.completedAt || raw.createdAt : null,
      });
    }
    return items;
  }

  function serialize(indent) {
    return JSON.stringify({ version: DATA_VERSION, items: state.items }, null, indent);
  }

  function load() {
    let raw;
    try {
      raw = localStorage.getItem(STORAGE_KEY);
    } catch {
      showNotice('이 브라우저에서는 저장소를 쓸 수 없어 변경 내용이 저장되지 않습니다.');
      return;
    }
    if (raw === null) return;

    let items = null;
    try {
      items = validateData(JSON.parse(raw));
    } catch {
      items = null;
    }
    if (items === null) {
      // 읽지 못한 원본은 덮어쓰기 전에 따로 보관해 둔다.
      try {
        localStorage.setItem(UNREADABLE_KEY, raw);
      } catch {
        /* 보관 실패는 무시한다 */
      }
      showNotice('저장된 데이터를 읽을 수 없어 빈 목록으로 시작합니다.');
      return;
    }
    state.items = items;
  }

  function save() {
    try {
      localStorage.setItem(STORAGE_KEY, serialize());
    } catch {
      showNotice('저장하지 못했습니다. 브라우저 저장 공간을 확인해 주세요.');
    }
  }

  function showNotice(message) {
    els.notice.textContent = message;
    els.notice.hidden = false;
  }

  function clearNotice() {
    els.notice.hidden = true;
    els.notice.textContent = '';
  }

  // ---------- 데이터 변경 ----------

  function newId() {
    if (typeof crypto !== 'undefined' && typeof crypto.randomUUID === 'function') {
      return crypto.randomUUID();
    }
    return `${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 10)}`;
  }

  function findItem(id) {
    return state.items.find((it) => it.id === id);
  }

  function commit() {
    clearNotice();
    save();
    render();
  }

  function addItem(title, dueDate) {
    state.items.push({
      id: newId(),
      title,
      done: false,
      dueDate,
      priority: 'normal',
      createdAt: new Date().toISOString(),
      completedAt: null,
    });
    commit();
  }

  function toggleItem(id) {
    const item = findItem(id);
    if (!item) return;
    item.done = !item.done;
    item.completedAt = item.done ? new Date().toISOString() : null;
    commit();
  }

  function setPriority(id, priority) {
    const item = findItem(id);
    if (!item || !Object.hasOwn(PRIORITY_RANK, priority)) return;
    item.priority = priority;
    commit();
  }

  function removeItem(id) {
    const index = state.items.findIndex((it) => it.id === id);
    if (index === -1) return;
    const [item] = state.items.splice(index, 1);
    if (state.editing && state.editing.id === id) state.editing = null;
    commit();

    lastDeleted = { item, index };
    els.toastText.textContent = `삭제했습니다: ${item.title}`;
    els.toast.hidden = false;
    clearTimeout(undoTimer);
    undoTimer = setTimeout(clearUndo, UNDO_MS);
  }

  function clearUndo() {
    clearTimeout(undoTimer);
    undoTimer = null;
    lastDeleted = null;
    els.toast.hidden = true;
  }

  function undoDelete() {
    if (!lastDeleted) return;
    const { item, index } = lastDeleted;
    const focusWasOnUndo = document.activeElement === els.undo;
    clearUndo();
    if (findItem(item.id)) return;
    state.items.splice(Math.min(index, state.items.length), 0, item);
    commit();
    if (focusWasOnUndo) els.title.focus();
  }

  function clearDoneItems() {
    const count = state.items.filter((it) => it.done).length;
    if (count === 0) return;
    if (!window.confirm(`완료한 항목 ${count}개를 삭제합니다. 되돌릴 수 없습니다. 계속할까요?`)) return;
    state.items = state.items.filter((it) => !it.done);
    if (state.editing && !findItem(state.editing.id)) state.editing = null;
    commit();
  }

  // ---------- 내보내기 / 가져오기 ----------

  function exportData() {
    const blob = new Blob([serialize(2)], { type: 'application/json' });
    const url = URL.createObjectURL(blob);
    const link = document.createElement('a');
    link.href = url;
    link.download = `todo-backup-${todayStr()}.json`;
    document.body.append(link);
    link.click();
    link.remove();
    setTimeout(() => URL.revokeObjectURL(url), 1000);
  }

  // 파일이 올바른지 먼저 확인하고, 올바를 때만 덮어쓸지 묻는다.
  async function importData(file) {
    let items = null;
    try {
      items = validateData(JSON.parse(await file.text()));
    } catch {
      items = null;
    }
    if (items === null) {
      showNotice(`가져올 수 없는 파일입니다: ${file.name}. 이 앱에서 내보낸 JSON 파일을 선택해 주세요. 현재 데이터는 그대로입니다.`);
      return;
    }
    const message = `현재 할 일 ${state.items.length}개를 지우고 파일의 ${items.length}개로 바꿉니다. 계속할까요?`;
    if (!window.confirm(message)) return;
    state.items = items;
    state.editing = null;
    clearUndo();
    commit();
  }

  // ---------- 수정 ----------

  function isEditing(id, field) {
    return state.editing !== null && state.editing.id === id && state.editing.field === field;
  }

  // withPicker: 마우스로 마감일을 열었을 때만 달력 팝업을 함께 띄운다.
  function startEdit(id, field, withPicker) {
    if (!findItem(id)) return;
    state.editing = { id, field };
    render();
    const cached = rowCache.get(id);
    const editor = cached ? cached.el.querySelector('.title-edit, .due-edit') : null;
    if (!editor) return;
    editor.focus();
    if (field === 'title') {
      editor.select();
    } else if (withPicker && typeof editor.showPicker === 'function') {
      try {
        editor.showPicker();
      } catch {
        /* 달력을 자동으로 열 수 없으면 직접 입력하면 된다 */
      }
    }
  }

  // keep가 false면(Esc) 입력한 내용을 버린다. 빈 제목은 무시하고 원래 제목을 남긴다.
  function finishTitleEdit(id, value, keep) {
    if (!isEditing(id, 'title')) return;
    state.editing = null;
    const item = findItem(id);
    const title = value.trim();
    if (keep && item && title !== '' && title !== item.title) {
      item.title = title;
      clearNotice();
      save();
    }
    render();
  }

  function setDueDate(id, dueDate) {
    const item = findItem(id);
    if (!item || item.dueDate === dueDate) return;
    item.dueDate = dueDate;
    clearNotice();
    save();
  }

  function finishDueEdit(id) {
    if (!isEditing(id, 'due')) return;
    state.editing = null;
    render();
  }

  // ---------- 화면 ----------

  // 미완료: 마감일 빠른 순 → 우선순위 높은 순 → 먼저 만든 순. 마감일 없는 항목은 맨 뒤.
  // 정렬이 안정적이므로 끝까지 같으면 만든 순서(배열 순서)가 유지된다.
  function compareOpen(a, b) {
    if (a.dueDate !== b.dueDate) {
      if (a.dueDate === null) return 1;
      if (b.dueDate === null) return -1;
      return a.dueDate < b.dueDate ? -1 : 1;
    }
    return PRIORITY_RANK[a.priority] - PRIORITY_RANK[b.priority];
  }

  // 완료: 최근에 완료한 순.
  function compareDone(a, b) {
    return Date.parse(b.completedAt) - Date.parse(a.completedAt);
  }

  // 보기별 표시 대상. "오늘"에는 기한이 지난 항목도 들어간다.
  function computeViews(today) {
    const open = state.items.filter((it) => !it.done).sort(compareOpen);
    return {
      all: open,
      today: open.filter((it) => it.dueDate !== null && it.dueDate <= today),
      upcoming: open.filter((it) => it.dueDate !== null && it.dueDate > today),
      done: state.items.filter((it) => it.done).sort(compareDone),
    };
  }

  function renderTabs(views) {
    for (const tab of els.tabs) {
      const view = tab.dataset.view;
      tab.setAttribute('aria-pressed', String(view === state.view));
      tab.querySelector('.count').textContent = String(views[view].length);
    }
  }

  function setView(view) {
    if (!Object.hasOwn(EMPTY_TEXT, view) || view === state.view) return;
    state.view = view;
    render();
  }

  function rowSignature(item, today, tomorrow) {
    return JSON.stringify([
      item.title,
      item.done,
      item.priority,
      dueLabel(item, today, tomorrow),
      isOverdue(item, today),
      state.editing !== null && state.editing.id === item.id ? state.editing.field : null,
    ]);
  }

  function buildTitle(item) {
    if (!isEditing(item.id, 'title')) {
      const button = document.createElement('button');
      button.type = 'button';
      button.className = 'title';
      button.dataset.kind = 'title';
      button.textContent = item.title;
      button.title = '클릭해서 수정';
      button.addEventListener('click', () => startEdit(item.id, 'title'));
      return button;
    }

    // 폼으로 감싸 Enter 처리를 브라우저에 맡긴다. 한글 조합 중 Enter도 올바르게 처리된다.
    const form = document.createElement('form');
    form.className = 'title-form';
    const input = document.createElement('input');
    input.type = 'text';
    input.className = 'title-edit';
    input.dataset.kind = 'title';
    input.value = item.title;
    input.autocomplete = 'off';
    input.setAttribute('aria-label', '제목 수정');
    form.addEventListener('submit', (event) => {
      event.preventDefault();
      finishTitleEdit(item.id, input.value, true);
    });
    input.addEventListener('keydown', (event) => {
      if (event.key === 'Escape') {
        event.preventDefault();
        finishTitleEdit(item.id, input.value, false);
      }
    });
    input.addEventListener('blur', () => finishTitleEdit(item.id, input.value, true));
    form.append(input);
    return form;
  }

  function buildDue(item, today, tomorrow) {
    if (!isEditing(item.id, 'due')) {
      const label = dueLabel(item, today, tomorrow);
      const button = document.createElement('button');
      button.type = 'button';
      button.className = 'due' + (label === '' ? ' empty' : '');
      button.dataset.kind = 'due';
      // 마감일이 없으면 평소에는 비어 보이고, 마우스를 올리거나 Tab으로 이동했을 때만 나타난다.
      button.textContent = label === '' ? '날짜 추가' : label;
      button.setAttribute('aria-label', `마감일 ${label === '' ? '없음' : label}, 눌러서 변경: ${item.title}`);
      // event.detail이 0이면 키보드로 누른 것이다.
      button.addEventListener('click', (event) => startEdit(item.id, 'due', event.detail > 0));
      return button;
    }

    const original = item.dueDate;
    const input = document.createElement('input');
    input.type = 'date';
    input.className = 'due-edit';
    input.dataset.kind = 'due';
    input.value = item.dueDate || '';
    input.setAttribute('aria-label', '마감일 변경');
    // 값은 바뀔 때마다 저장한다. 달력에서 고른 경우(키 입력 없이 값이 바뀜)는 바로 편집을 마치고,
    // 키보드로 입력하는 중이면 Enter를 누르거나 다른 곳으로 이동할 때 마친다.
    let typed = false;
    input.addEventListener('change', () => {
      if (input.value === '' || isValidDateStr(input.value)) setDueDate(item.id, input.value || null);
      if (!typed) finishDueEdit(item.id);
    });
    input.addEventListener('keydown', (event) => {
      if (event.key !== 'Enter' && event.key !== 'Escape') typed = true;
      if (event.key === 'Enter') {
        event.preventDefault();
        finishDueEdit(item.id);
      } else if (event.key === 'Escape') {
        event.preventDefault();
        setDueDate(item.id, original);
        finishDueEdit(item.id);
      }
    });
    input.addEventListener('blur', () => finishDueEdit(item.id));
    return input;
  }

  function buildRow(item, today, tomorrow) {
    const li = document.createElement('li');
    li.className = 'item' + (item.done ? ' done' : '') + (isOverdue(item, today) ? ' overdue' : '');
    li.dataset.id = item.id;

    const dot = document.createElement('span');
    dot.className = 'prio-dot' + (item.priority === 'normal' ? '' : ` ${item.priority}`);
    dot.setAttribute('aria-hidden', 'true');

    const prio = document.createElement('select');
    prio.className = 'prio';
    prio.dataset.kind = 'prio';
    prio.setAttribute('aria-label', `우선순위: ${item.title}`);
    for (const value of Object.keys(PRIORITY_RANK)) {
      const option = document.createElement('option');
      option.value = value;
      option.textContent = PRIORITY_LABEL[value];
      prio.append(option);
    }
    prio.value = item.priority;
    prio.addEventListener('change', () => setPriority(item.id, prio.value));

    const check = document.createElement('input');
    check.type = 'checkbox';
    check.className = 'check';
    check.checked = item.done;
    check.dataset.kind = 'check';
    check.setAttribute('aria-label', `완료: ${item.title}`);
    check.addEventListener('change', () => toggleItem(item.id));

    const title = buildTitle(item);
    const due = buildDue(item, today, tomorrow);

    const del = document.createElement('button');
    del.type = 'button';
    del.className = 'delete';
    del.textContent = '✕';
    del.dataset.kind = 'delete';
    del.setAttribute('aria-label', `삭제: ${item.title}`);
    del.addEventListener('click', () => removeItem(item.id));

    li.append(check, dot, title, prio, due, del);
    return li;
  }

  // 다시 그리기 전에 목록 안 어디에 포커스가 있었는지 기억한다.
  function captureFocus() {
    const active = document.activeElement;
    if (!active || !els.list.contains(active) || !active.dataset.kind) return null;
    const row = active.closest('.item');
    if (!row) return null;
    return {
      kind: active.dataset.kind,
      id: row.dataset.id,
      index: Array.from(els.list.children).indexOf(row),
    };
  }

  // 같은 항목의 같은 컨트롤로, 항목이 사라졌으면 그 자리의 다음 항목으로 포커스를 돌려준다.
  function restoreFocus(focus) {
    if (!focus) return;
    const rows = Array.from(els.list.children);
    let row = rows.find((r) => r.dataset.id === focus.id);
    if (!row && rows.length > 0) row = rows[Math.min(focus.index, rows.length - 1)];
    const target = row ? row.querySelector(`[data-kind="${focus.kind}"]`) : null;
    if (target) {
      if (document.activeElement !== target) target.focus();
    } else {
      els.title.focus();
    }
  }

  function render() {
    const today = todayStr();
    const tomorrow = tomorrowStr();
    renderedDay = today;
    const focus = captureFocus();
    const views = computeViews(today);
    const items = views[state.view];
    renderTabs(views);

    const keep = new Set();
    const rows = items.map((item) => {
      keep.add(item.id);
      const sig = rowSignature(item, today, tomorrow);
      let cached = rowCache.get(item.id);
      if (!cached || cached.sig !== sig) {
        cached = { el: buildRow(item, today, tomorrow), sig };
        rowCache.set(item.id, cached);
      }
      return cached.el;
    });
    for (const id of Array.from(rowCache.keys())) {
      if (!keep.has(id)) rowCache.delete(id);
    }

    // 빠질 행을 먼저 지운 뒤 자리가 바뀐 행만 옮긴다. 그대로인 행은 건드리지 않아야
    // 수정 중에 다른 행을 클릭했을 때 그 클릭이 사라지지 않는다.
    const wanted = new Set(rows);
    for (const child of Array.from(els.list.children)) {
      if (!wanted.has(child)) child.remove();
    }
    rows.forEach((el, i) => {
      if (els.list.children[i] !== el) els.list.insertBefore(el, els.list.children[i] || null);
    });

    els.clearDone.disabled = views.done.length === 0;
    els.empty.textContent = EMPTY_TEXT[state.view];
    els.empty.hidden = rows.length > 0;
    restoreFocus(focus);
  }

  // ---------- 시작 ----------

  els.form.addEventListener('submit', (event) => {
    event.preventDefault();
    const title = els.title.value.trim();
    if (title === '') {
      els.title.value = '';
      els.title.focus();
      return;
    }
    const due = isValidDateStr(els.due.value) ? els.due.value : null;
    addItem(title, due);
    els.title.value = '';
    els.due.value = '';
    els.title.focus();
  });

  for (const tab of els.tabs) {
    tab.addEventListener('click', () => setView(tab.dataset.view));
  }

  els.undo.addEventListener('click', undoDelete);
  els.clearDone.addEventListener('click', clearDoneItems);
  els.exportButton.addEventListener('click', exportData);
  els.importButton.addEventListener('click', () => els.importFile.click());
  els.importFile.addEventListener('change', async () => {
    const file = els.importFile.files[0];
    els.importFile.value = '';
    if (file) await importData(file);
  });

  // 글자를 입력하는 중이 아닐 때 Ctrl+Z로도 삭제를 되돌린다.
  document.addEventListener('keydown', (event) => {
    if (!lastDeleted || event.shiftKey || !(event.ctrlKey || event.metaKey)) return;
    if (event.key.toLowerCase() !== 'z') return;
    const tag = event.target && event.target.tagName;
    if (tag === 'INPUT' && event.target.type !== 'checkbox') return;
    if (tag === 'TEXTAREA' || tag === 'SELECT') return;
    event.preventDefault();
    undoDelete();
  });

  // 앱을 열어 둔 채 날짜가 바뀌었으면 다시 그린다.
  function refreshIfDayChanged() {
    if (state.editing === null && todayStr() !== renderedDay) render();
  }
  window.addEventListener('focus', refreshIfDayChanged);
  document.addEventListener('visibilitychange', () => {
    if (!document.hidden) refreshIfDayChanged();
  });
  setInterval(refreshIfDayChanged, 60 * 1000);

  load();
  render();
  els.title.focus();
})();
