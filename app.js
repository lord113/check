(function () {
  const { matchRows, filterByQuery, normalizeDigits, normalizeId } = window.REMatcher;
  const {
    parseExcelOrCsv,
    parsePdf,
    parseImageWithGemini,
    parseImageWithTesseract,
    parseRawText,
    parseGoogleSheetUrl,
    extractFilesFromZip,
    normalizeParsedOutput,
    cleanStudentName,
    sanitizeDirectoryEntry,
    isCorruptedNameString,
  } = window.REParsers;

const STORAGE_WATCHLIST = 're_watchlist_v1';
const STORAGE_DIRECTORY = 're_directory_v1';
const STORAGE_SETTINGS = 're_settings_v1';

// State
let watchlist = loadJson(STORAGE_WATCHLIST, []);
let directory = loadJson(STORAGE_DIRECTORY, {});
let settings = loadJson(STORAGE_SETTINGS, {
  geminiKey: '',
  ocrMode: 'auto',
  normalizeArabic: true,
  partialMatch: true,
});
let extractedRows = [];
let extractedColumns = []; // [{ key, label, maxMark, isTotal, computed? }]
let loadedSources = []; // [{ title, columns, rows, maxPossible }]
let appendMode = false;
let currentFilter = 'matched'; // 'matched' | 'all' | 'stats'
let viewMode = 'auto'; // 'auto' | 'table' | 'cards'
let columnLabelOverrides = {};
let currentFileMeta = '';
let detectedMaxGrade = null;
let customMaxGrade = null;
let deferredInstallPrompt = null;

// DOM Elements
const $ = (id) => document.getElementById(id);
const savedCountBadge = $('savedCountBadge');
const openDirBtn = $('openDirBtn');
const dirCountBadge = $('dirCountBadge');
const dirTotalCount = $('dirTotalCount');
const dirSearchInput = $('dirSearchInput');
const directoryList = $('directoryList');
const exportDirBtn = $('exportDirBtn');
const clearDirBtn = $('clearDirBtn');
const fileInput = $('fileInput');
const dropZone = $('dropZone');
const pickFileBtn = $('pickFileBtn');
const pasteBtn = $('pasteBtn');
const sheetUrlInput = $('sheetUrlInput');
const fetchLinkBtn = $('fetchLinkBtn');
const messageTextInput = $('messageTextInput');
const parseMessageBtn = $('parseMessageBtn');
const progressBox = $('progressBox');
const progressText = $('progressText');
const progressPercent = $('progressPercent');
const progressBar = $('progressBar');
const statusAlert = $('statusAlert');
const resultsSection = $('resultsSection');
const searchInput = $('searchInput');
const filterMatchedBtn = $('filterMatchedBtn');
const filterAllBtn = $('filterAllBtn');
const filterStatsBtn = $('filterStatsBtn');
const matchedCountEl = $('matchedCount');
const allCountEl = $('allCount');
const fileMetaText = $('fileMetaText');
const viewToggleGroup = $('viewToggleGroup');
const viewTableBtn = $('viewTableBtn');
const viewCardsBtn = $('viewCardsBtn');
const addMoreFileBtn = $('addMoreFileBtn');
const sourcesBar = $('sourcesBar');
const copyResultsBtn = $('copyResultsBtn');
const resultsList = $('resultsList');

// Watchlist DOM
const addSavedForm = $('addSavedForm');
const newIdInput = $('newIdInput');
const newNameInput = $('newNameInput');
const newLabelInput = $('newLabelInput');
const bulkInput = $('bulkInput');
const bulkAddBtn = $('bulkAddBtn');
const savedList = $('savedList');
const savedListCount = $('savedListCount');
const exportWatchlistBtn = $('exportWatchlistBtn');
const importWatchlistBtn = $('importWatchlistBtn');
const importWatchlistInput = $('importWatchlistInput');

// Settings DOM
const geminiKeyInput = $('geminiKeyInput');
const toggleKeyVisBtn = $('toggleKeyVisBtn');
const ocrModeSelect = $('ocrModeSelect');
const normalizeArabicChk = $('normalizeArabicChk');
const partialMatchChk = $('partialMatchChk');
const installPwaBtn = $('installPwaBtn');
const toastEl = $('toast');

const MAX_JSON_IMPORT_BYTES = 10 * 1024 * 1024;
const MAX_BATCH_FILES = 100;
const MAX_TEXT_FILE_BYTES = 15 * 1024 * 1024;
const FORBIDDEN_OBJ_KEYS = new Set(['__proto__', 'constructor', 'prototype']);

function clampStr(v, maxLen) {
  return String(v ?? '').trim().slice(0, maxLen);
}

function validateWatchlistData(raw) {
  if (!Array.isArray(raw)) throw new Error('صيغة القائمة غير صالحة.');
  return raw
    .slice(0, 2000)
    .filter((item) => item && typeof item === 'object' && !Array.isArray(item))
    .map((item, idx) => {
      const id = normalizeDigits(clampStr(item.id, 40));
      const name = clampStr(item.name, 120);
      const label = clampStr(item.label, 60);
      const uid = clampStr(item.uid, 64) || `w_${Date.now()}_${idx}`;
      return { uid, id, name, label };
    })
    .filter((item) => item.id || item.name);
}

function validateDirectoryData(raw) {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) {
    throw new Error('صيغة دليل الطلاب غير صالحة.');
  }
  const clean = Object.create(null);
  let count = 0;
  for (const [k, val] of Object.entries(raw)) {
    if (count >= 10000) break;
    if (FORBIDDEN_OBJ_KEYS.has(k) || !val || typeof val !== 'object' || Array.isArray(val)) continue;
    const entry = sanitizeDirectoryEntry(val.id || k, val.name);
    if (!entry) continue;
    const safeKey = normalizeId(entry.id);
    if (!safeKey || FORBIDDEN_OBJ_KEYS.has(safeKey)) continue;
    clean[safeKey] = entry;
    count++;
  }
  return Object.assign({}, clean);
}

function sanitizeStoredDirectory() {
  if (!directory || typeof directory !== 'object' || Array.isArray(directory)) {
    directory = {};
    saveJson(STORAGE_DIRECTORY, directory);
    return;
  }
  const beforeCount = Object.keys(directory).length;
  const cleaned = validateDirectoryData(directory);
  const afterCount = Object.keys(cleaned).length;
  const changed =
    beforeCount !== afterCount ||
    Object.keys(cleaned).some(
      (k) => !directory[k] || directory[k].name !== cleaned[k].name || directory[k].id !== cleaned[k].id
    );
  directory = cleaned;
  if (changed) {
    saveJson(STORAGE_DIRECTORY, directory);
  }
}

function validateSettingsData(raw, currentSettings) {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return currentSettings;
  const allowedModes = new Set(['auto', 'gemini', 'tesseract']);
  return {
    // Preserve existing local API key; never overwrite with untrusted/absent backup key
    geminiKey: currentSettings.geminiKey || '',
    ocrMode: allowedModes.has(raw.ocrMode) ? raw.ocrMode : currentSettings.ocrMode || 'auto',
    normalizeArabic: typeof raw.normalizeArabic === 'boolean' ? raw.normalizeArabic : currentSettings.normalizeArabic !== false,
    partialMatch: typeof raw.partialMatch === 'boolean' ? raw.partialMatch : currentSettings.partialMatch !== false,
  };
}

// Neutralize spreadsheet formula injection (=, +, @, or leading - with non-digit) when copying TSV
function sanitizeTsvCell(val) {
  const s = String(val ?? '').replace(/[\t\r\n]+/g, ' ').trim();
  if (/^[=+@]/.test(s) || /^-[^\d.]/.test(s)) {
    return `'${s}`;
  }
  return s;
}

// Helpers
function loadJson(key, fallback) {
  try {
    const raw = localStorage.getItem(key);
    return raw ? JSON.parse(raw) : fallback;
  } catch {
    return fallback;
  }
}

function saveJson(key, value) {
  try {
    localStorage.setItem(key, JSON.stringify(value));
  } catch {
    showToast('مساحة التخزين المحلي ممتلئة');
  }
}

function escapeHtml(str) {
  return String(str ?? '')
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&#39;');
}

let toastTimer = null;
function showToast(msg) {
  toastEl.textContent = msg;
  toastEl.classList.remove('hidden');
  clearTimeout(toastTimer);
  toastTimer = setTimeout(() => toastEl.classList.add('hidden'), 2600);
}

function setProgress(active, text = '', percent = 0) {
  if (!active) {
    progressBox.classList.add('hidden');
    return;
  }
  progressBox.classList.remove('hidden');
  progressText.textContent = text;
  progressPercent.textContent = percent ? `${percent}%` : '';
  progressBar.style.width = `${Math.min(100, Math.max(0, percent))}%`;
}

function showAlert(type, msg, actionLink = null) {
  if (!msg) {
    statusAlert.className = 'alert hidden';
    statusAlert.textContent = '';
    return;
  }
  statusAlert.className = `alert ${type}`;
  statusAlert.textContent = '';

  const p = document.createElement('div');
  p.textContent = msg;
  statusAlert.appendChild(p);

  // Allowlist safe HTTPS Google Drive download link only (never arbitrary URLs!)
  if (
    actionLink &&
    typeof actionLink.url === 'string' &&
    actionLink.url.startsWith('https://drive.usercontent.google.com/download?')
  ) {
    const a = document.createElement('a');
    a.href = actionLink.url;
    a.target = '_blank';
    a.rel = 'noopener noreferrer';
    a.className = 'btn btn-sm btn-primary alert-action-btn';
    a.textContent = actionLink.label || 'تحميل الملف مباشرة من Google Drive';
    statusAlert.appendChild(a);
  }
}

// Reusable inline SVG vector icons (Lucide-style, zero structural emojis)
const SVG_PATHS = {
  star: '<polygon points="12 2 15.09 8.26 22 9.27 17 14.14 18.18 21.02 12 17.77 5.82 21.02 7 14.14 2 9.27 8.91 8.26 12 2"/>',
  starFilled: '<polygon points="12 2 15.09 8.26 22 9.27 17 14.14 18.18 21.02 12 17.77 5.82 21.02 7 14.14 2 9.27 8.91 8.26 12 2" fill="currentColor"/>',
  file: '<path d="M14 2H6a2 2 0 0 0-2 2v16a2 2 0 0 0 2 2h12a2 2 0 0 0 2-2V8Z"/><path d="M14 2v6h6"/>',
  checkCircle: '<path d="M22 11.08V12a10 10 0 1 1-5.93-9.14"/><polyline points="22 4 12 14.01 9 11.01"/>',
  edit: '<path d="M17 3a2.85 2.83 0 1 1 4 4L7.5 20.5 2 22l1.5-5.5Z"/>',
  chart: '<path d="M3 3v18h18"/><rect width="4" height="7" x="7" y="10" rx="1"/><rect width="4" height="12" x="15" y="5" rx="1"/>',
  layers: '<polygon points="12 2 2 7 12 12 22 7 12 2"/><polyline points="2 17 12 22 22 17"/><polyline points="2 12 12 17 22 12"/>',
  hash: '<line x1="4" y1="9" x2="20" y2="9"/><line x1="4" y1="15" x2="20" y2="15"/><line x1="10" y1="3" x2="8" y2="21"/><line x1="16" y1="3" x2="14" y2="21"/>',
  upload: '<path d="M21 15v4a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2v-4"/><polyline points="17 8 12 3 7 8"/><line x1="12" y1="3" x2="12" y2="15"/>',
  clipboard: '<rect width="8" height="4" x="8" y="2" rx="1" ry="1"/><path d="M16 4h2a2 2 0 0 1 2 2v14a2 2 0 0 1-2 2H6a2 2 0 0 1-2-2V6a2 2 0 0 1 2-2h2"/>',
  table: '<rect width="18" height="18" x="3" y="3" rx="2"/><path d="M3 9h18M3 15h18M9 3v18"/>',
  cards: '<rect width="18" height="7" x="3" y="3" rx="2"/><rect width="18" height="7" x="3" y="14" rx="2"/>',
  trash: '<path d="M3 6h18"/><path d="M19 6v14c0 1-1 2-2 2H7c-1 0-2-1-2-2V6"/><path d="M8 6V4c0-1 1-2 2-2h4c1 0 2 1 2 2v2"/>',
  chevronLeft: '<polyline points="15 18 9 12 15 6"/>',
  chevronRight: '<polyline points="9 18 15 12 9 6"/>',
};

function iconSvg(name, extraCls = 'ui-icon-sm') {
  return `<svg class="ui-icon ${extraCls}" viewBox="0 0 24 24" aria-hidden="true">${SVG_PATHS[name] || ''}</svg>`;
}

// Navigation
function switchTab(target) {
  document.querySelectorAll('.nav-btn').forEach((b) => b.classList.toggle('active', b.dataset.tab === target));
  document.querySelectorAll('.tab-panel').forEach((p) => {
    p.classList.toggle('active', p.id === `tab-${target}`);
  });
  if (target === 'directory') {
    renderDirectory();
  }
}

document.querySelectorAll('.nav-btn').forEach((btn) => {
  btn.addEventListener('click', () => switchTab(btn.dataset.tab));
});

// Student Directory (Auto-learned ID -> Name, strictly validated, separate from Favorites)
function learnDirectoryFromRows(rows) {
  let changed = 0;
  for (const r of rows) {
    const valid = sanitizeDirectoryEntry(r.id, r.name);
    if (!valid) continue;
    const nid = normalizeId(valid.id);
    if (!nid || FORBIDDEN_OBJ_KEYS.has(nid)) continue;

    const existing = directory[nid];
    const existingValid = existing ? sanitizeDirectoryEntry(existing.id, existing.name) : null;
    const newHasMoreWords = existingValid && valid.name.split(/\s+/).length > existingValid.name.split(/\s+/).length;

    if (!existingValid || newHasMoreWords) {
      directory[nid] = valid;
      changed++;
    }
  }
  if (changed > 0) {
    saveJson(STORAGE_DIRECTORY, directory);
    renderDirectory();
  }
}

function isInvalidOrGarbledName(name) {
  if (!name || name === 'بدون اسم') return true;
  return typeof isCorruptedNameString === 'function' && isCorruptedNameString(name);
}

function enrichRowsWithDirectory(rows) {
  return rows.map((r) => {
    const nid = normalizeId(r.id || '');
    if (isInvalidOrGarbledName(r.name)) {
      if (nid && directory[nid]?.name) {
        return { ...r, name: directory[nid].name };
      }
      if (r.name !== 'بدون اسم') {
        return { ...r, name: 'بدون اسم' };
      }
    }
    return r;
  });
}

function cleanSourceTitle(title = '') {
  return String(title)
    .replace(/\.(pdf|xlsx|xls|csv|png|jpg|jpeg|webp|bmp|txt)$/i, '')
    .trim() || 'ملف';
}

function formatNumVal(n) {
  return Number.isInteger(n) ? String(n) : Number(n.toFixed(2)).toString();
}

function isNumericVal(val) {
  return /^\d+(?:\.\d+)?$/.test(normalizeDigits(String(val ?? '')).trim());
}

function mergeSources(sources) {
  if (sources.length === 0) return { columns: [], rows: [], maxPossible: null };

  if (sources.length === 1) {
    const src = sources[0];
    const cols = (src.columns || []).map((c) => ({
      ...c,
      label: columnLabelOverrides[c.key] || c.label,
    }));
    const compCols = cols.filter((c) => !c.isTotal);
    const rows = (src.rows || []).map((r) => {
      const scores = r.scores ? { ...r.scores } : {};
      if (cols.length === 1 && !scores[cols[0].key]) {
        scores[cols[0].key] = r.result;
      }
      const breakdown =
        compCols.length >= 2
          ? compCols.map((c) => ({
              key: c.key,
              title: c.label,
              result: scores[c.key] ?? '—',
            }))
          : null;
      return {
        ...r,
        scores,
        breakdown,
      };
    });
    return { columns: cols, rows, maxPossible: src.maxPossible || null };
  }

  // Multi-file merge: keep every component column across all files in upload order, then compute grand Total
  const unifiedComponents = [];
  const usedLabels = new Set();

  for (let sIdx = 0; sIdx < sources.length; sIdx++) {
    const src = sources[sIdx];
    const srcTitle = cleanSourceTitle(src.title);
    const srcCompCols = (src.columns || []).filter((c) => !c.isTotal);

    if (srcCompCols.length <= 1) {
      const onlyCol = srcCompCols[0];
      const hasMeaningfulColLabel = onlyCol && onlyCol.label && !/^درجة(\s*\d+)?$|^الدرجة$/.test(onlyCol.label.trim());
      let label = hasMeaningfulColLabel ? onlyCol.label : srcTitle;
      if (usedLabels.has(label)) label = `${srcTitle} (${sIdx + 1})`;
      usedLabels.add(label);
      const key = `mcol_${unifiedComponents.length}`;
      unifiedComponents.push({
        key,
        label: columnLabelOverrides[key] || label,
        maxMark: onlyCol?.maxMark || src.maxPossible || null,
        isTotal: false,
        sIdx,
        srcColKey: onlyCol?.key || null,
      });
    } else {
      for (const c of srcCompCols) {
        let label = c.label;
        if (usedLabels.has(label)) label = `${srcTitle} - ${c.label}`;
        usedLabels.add(label);
        const key = `mcol_${unifiedComponents.length}`;
        unifiedComponents.push({
          key,
          label: columnLabelOverrides[key] || label,
          maxMark: c.maxMark || null,
          isTotal: false,
          sIdx,
          srcColKey: c.key,
        });
      }
    }
  }

  const map = new Map();
  for (let sIdx = 0; sIdx < sources.length; sIdx++) {
    const src = sources[sIdx];
    const srcMappings = unifiedComponents.filter((u) => u.sIdx === sIdx);

    for (const r of src.rows || []) {
      const nid = normalizeId(r.id || '');
      const key = nid && nid !== '—' ? `id:${nid}` : `name:${r.name}`;
      if (!map.has(key)) {
        map.set(key, {
          id: r.id,
          name: r.name,
          scores: {},
        });
      }
      const entry = map.get(key);
      if ((!entry.name || entry.name === 'بدون اسم') && r.name && r.name !== 'بدون اسم') {
        entry.name = r.name;
      }
      if ((!entry.id || entry.id === '—') && r.id && r.id !== '—') {
        entry.id = r.id;
      }
      for (const m of srcMappings) {
        const val = m.srcColKey && r.scores && r.scores[m.srcColKey] !== undefined ? r.scores[m.srcColKey] : r.result;
        entry.scores[m.key] = val ?? '—';
      }
    }
  }

  const allHaveMax = unifiedComponents.length > 0 && unifiedComponents.every((c) => typeof c.maxMark === 'number' && c.maxMark > 0);
  const totalMaxMark = allHaveMax ? unifiedComponents.reduce((acc, c) => acc + c.maxMark, 0) : null;
  const totalLabel =
    columnLabelOverrides.total ||
    (totalMaxMark ? `المجموع (${formatNumVal(totalMaxMark)})` : 'المجموع');

  const finalColumns = [
    ...unifiedComponents.map(({ key, label, maxMark }) => ({ key, label, maxMark, isTotal: false })),
    { key: 'total', label: totalLabel, maxMark: totalMaxMark, isTotal: true, computed: true },
  ];

  const rows = [...map.values()].map((entry) => {
    let sum = 0;
    let hasNum = false;
    const scores = {};
    const breakdown = unifiedComponents.map((c) => {
      const val = entry.scores[c.key] ?? '—';
      scores[c.key] = val;
      const clean = normalizeDigits(String(val)).trim();
      if (/^\d+(?:\.\d+)?$/.test(clean)) {
        sum += parseFloat(clean);
        hasNum = true;
      }
      return { key: c.key, title: c.label, result: val };
    });

    const totalStr = hasNum ? formatNumVal(sum) : '—';
    scores.total = totalStr;

    return {
      id: entry.id,
      name: entry.name,
      scores,
      result: totalStr,
      breakdown,
    };
  });

  return { columns: finalColumns, rows, maxPossible: totalMaxMark };
}

function refreshMergedResults() {
  const merged = mergeSources(loadedSources);
  extractedColumns = merged.columns || [];
  extractedRows = enrichRowsWithDirectory(merged.rows || []);
  detectedMaxGrade = merged.maxPossible || null;
  customMaxGrade = null;

  const compCount = extractedColumns.filter((c) => !c.isTotal).length;
  const colsHint = compCount >= 2 ? ` • ${compCount} بنود درجات` : '';
  currentFileMeta =
    loadedSources.length === 1
      ? `${loadedSources[0].title} • ${extractedRows.length} سجل${colsHint}`
      : `${loadedSources.length} ملفات مدمجة • ${extractedRows.length} سجل${colsHint}`;
  currentFilter = watchlist.length > 0 ? 'matched' : 'all';
}

function applyExtractedRows(parsedOutput, meta) {
  const title = (meta || 'ملف').split(' • ')[0];
  const normalized = normalizeParsedOutput(parsedOutput, cleanSourceTitle(title));
  learnDirectoryFromRows(normalized.rows);

  if (!appendMode) {
    loadedSources = [];
    columnLabelOverrides = {};
    viewMode = 'auto';
  }
  appendMode = false;
  loadedSources.push({
    title,
    columns: normalized.columns,
    rows: normalized.rows,
    maxPossible: normalized.maxPossible || null,
  });
  refreshMergedResults();
}

function renderDirectory() {
  const entries = Object.values(directory).sort((a, b) => a.name.localeCompare(b.name, 'ar'));
  dirCountBadge.textContent = String(entries.length);
  dirCountBadge.classList.toggle('hidden', entries.length === 0);
  dirTotalCount.textContent = String(entries.length);

  if (entries.length === 0) {
    directoryList.innerHTML =
      '<div class="empty-state">الدليل فارغ حالياً. ارفع أي ملف يحتوي على ID والاسم ليتم حفظهم هنا تلقائياً.</div>';
    return;
  }

  const filtered = filterByQuery(entries, dirSearchInput.value, settings.normalizeArabic);
  if (filtered.length === 0) {
    directoryList.innerHTML = '<div class="empty-state">لا توجد نتائج مطابقة في الدليل.</div>';
    return;
  }

  const savedIds = new Set(watchlist.map((w) => normalizeId(w.id || '')).filter(Boolean));

  directoryList.innerHTML = filtered
    .slice(0, 200)
    .map((item) => {
      const nid = normalizeId(item.id || '');
      const inFav = savedIds.has(nid);
      return `
      <div class="saved-item">
        <div class="saved-item-info">
          <div class="saved-item-main">${escapeHtml(item.name)}</div>
          <div class="saved-item-sub">ID: ${escapeHtml(item.id)}</div>
        </div>
        <div class="mini-actions">
          <button type="button" class="btn btn-sm ${inFav ? 'btn-primary' : 'btn-outline'}" data-dir-fav="${escapeHtml(item.id)}">
            ${inFav ? `${iconSvg('starFilled')}<span>مفضل</span>` : `${iconSvg('star')}<span>أضف</span>`}
          </button>
          <button type="button" class="btn-danger-icon" data-dir-del="${escapeHtml(nid)}" aria-label="حذف ${escapeHtml(item.name)}" title="حذف من الدليل">
            ${iconSvg('trash')}
          </button>
        </div>
      </div>
    `;
    })
    .join('') + (filtered.length > 200 ? `<div class="empty-state">يظهر أول 200 من ${filtered.length} — استخدم البحث للوصول السريع.</div>` : '');

  directoryList.querySelectorAll('[data-dir-del]').forEach((btn) => {
    btn.addEventListener('click', () => {
      const nid = btn.dataset.dirDel;
      if (nid && Object.prototype.hasOwnProperty.call(directory, nid)) {
        delete directory[nid];
        saveJson(STORAGE_DIRECTORY, directory);
        renderDirectory();
        showToast('تم الحذف من الدليل');
      }
    });
  });

  directoryList.querySelectorAll('[data-dir-fav]').forEach((btn) => {
    btn.addEventListener('click', () => {
      const rawId = btn.dataset.dirFav;
      const nid = normalizeId(rawId);
      const existingIdx = watchlist.findIndex((w) => normalizeId(w.id || '') === nid);
      if (existingIdx !== -1) {
        watchlist.splice(existingIdx, 1);
        showToast('تمت الإزالة من المفضلة');
      } else {
        const entry = directory[nid] || { id: rawId, name: '' };
        watchlist.unshift({
          uid: crypto.randomUUID ? crypto.randomUUID() : String(Date.now() + Math.random()),
          id: entry.id,
          name: entry.name,
          label: '',
        });
        showToast('تمت الإضافة للمفضلة ⭐');
      }
      saveJson(STORAGE_WATCHLIST, watchlist);
      renderWatchlist();
      renderDirectory();
      renderResults();
    });
  });
}

dirSearchInput.addEventListener('input', () => renderDirectory());

exportDirBtn.addEventListener('click', () => {
  const blob = new Blob([JSON.stringify(directory, null, 2)], { type: 'application/json' });
  const url = URL.createObjectURL(blob);
  const a = document.createElement('a');
  a.href = url;
  a.download = 'students-directory.json';
  a.click();
  URL.revokeObjectURL(url);
});

clearDirBtn.addEventListener('click', () => {
  if (!confirm('هل تريد مسح كل بيانات دليل الطلاب المحفوظة؟')) return;
  directory = {};
  saveJson(STORAGE_DIRECTORY, directory);
  renderDirectory();
  showToast('تم مسح الدليل');
});

// Watchlist Rendering & Actions
function renderWatchlist() {
  savedCountBadge.textContent = String(watchlist.length);
  savedCountBadge.classList.toggle('hidden', watchlist.length === 0);
  savedListCount.textContent = String(watchlist.length);

  if (watchlist.length === 0) {
    savedList.innerHTML = '<div class="empty-state">لا توجد عناصر محفوظة بعد. أضف ID أو اسماً من الأعلى.</div>';
    return;
  }

  savedList.innerHTML = watchlist
    .map((item) => {
      const main = escapeHtml(item.name || item.id);
      const subParts = [];
      if (item.name && item.id) subParts.push(`ID: ${escapeHtml(item.id)}`);
      if (item.label) subParts.push(`ملاحظة: ${escapeHtml(item.label)}`);
      return `
        <div class="saved-item">
          <div class="saved-item-info">
            <div class="saved-item-main">${main}</div>
            ${subParts.length ? `<div class="saved-item-sub">${subParts.join(' • ')}</div>` : ''}
          </div>
          <button type="button" class="btn-danger-icon" data-del="${escapeHtml(item.uid)}">حذف</button>
        </div>
      `;
    })
    .join('');

  savedList.querySelectorAll('[data-del]').forEach((btn) => {
    btn.addEventListener('click', () => {
      const uid = btn.dataset.del;
      watchlist = watchlist.filter((w) => w.uid !== uid);
      saveJson(STORAGE_WATCHLIST, watchlist);
      renderWatchlist();
      renderResults();
      showToast('تم الحذف');
    });
  });
}

addSavedForm.addEventListener('submit', (e) => {
  e.preventDefault();
  const id = normalizeDigits(clampStr(newIdInput.value, 40));
  const name = clampStr(newNameInput.value, 120);
  const label = clampStr(newLabelInput.value, 60);

  if (!id && !name) {
    showToast('اكتب ID أو اسم على الأقل');
    return;
  }

  watchlist.unshift({
    uid: crypto.randomUUID ? crypto.randomUUID() : String(Date.now() + Math.random()),
    id,
    name,
    label,
  });
  watchlist = watchlist.slice(0, 2000);
  saveJson(STORAGE_WATCHLIST, watchlist);
  newIdInput.value = '';
  newNameInput.value = '';
  newLabelInput.value = '';
  renderWatchlist();
  renderResults();
  showToast('تمت الإضافة للقائمة المحفوظة');
});

bulkAddBtn.addEventListener('click', () => {
  const lines = bulkInput.value
    .split(/\r?\n/)
    .map((l) => l.trim())
    .filter(Boolean)
    .slice(0, 500);
  if (lines.length === 0) return;

  let added = 0;
  for (const line of lines) {
    const clean = normalizeDigits(clampStr(line, 120));
    const isNumeric = /^\d{4,40}$/.test(clean.replace(/\s+/g, ''));
    watchlist.unshift({
      uid: crypto.randomUUID ? crypto.randomUUID() : String(Date.now() + Math.random() + added),
      id: isNumeric ? clean.replace(/\s+/g, '') : '',
      name: isNumeric ? '' : clampStr(line, 120),
      label: '',
    });
    added++;
  }
  watchlist = watchlist.slice(0, 2000);
  bulkInput.value = '';
  saveJson(STORAGE_WATCHLIST, watchlist);
  renderWatchlist();
  renderResults();
  showToast(`تمت إضافة ${added} عنصر`);
});

exportWatchlistBtn.addEventListener('click', () => {
  const blob = new Blob([JSON.stringify(watchlist, null, 2)], { type: 'application/json' });
  const url = URL.createObjectURL(blob);
  const a = document.createElement('a');
  a.href = url;
  a.download = 'watchlist.json';
  a.click();
  URL.revokeObjectURL(url);
});

importWatchlistBtn.addEventListener('click', () => importWatchlistInput.click());
importWatchlistInput.addEventListener('change', async (e) => {
  const file = e.target.files?.[0];
  if (!file) return;
  try {
    if (file.size > MAX_JSON_IMPORT_BYTES) {
      throw new Error('حجم الملف كبير جداً (الحد الأقصى 2 ميجابايت).');
    }
    const data = JSON.parse(await file.text());
    watchlist = validateWatchlistData(data);
    saveJson(STORAGE_WATCHLIST, watchlist);
    renderWatchlist();
    renderResults();
    showToast('تم استيراد القائمة بنجاح');
  } catch {
    showToast('فشل استيراد الملف أو صيغته غير صالحة');
  }
  e.target.value = '';
});

// Results Rendering
function getMatchedAndFiltered() {
  const withMatches = matchRows(extractedRows, watchlist, {
    normalizeArabic: settings.normalizeArabic,
    partialMatch: settings.partialMatch,
  });
  const matchedOnly = withMatches.filter((r) => r.matchedBy);
  const baseList = currentFilter === 'matched' ? matchedOnly : withMatches;
  const visible = filterByQuery(baseList, searchInput.value, settings.normalizeArabic);
  return { withMatches, matchedOnly, visible };
}

function getEffectiveViewMode() {
  if (viewMode === 'table' || viewMode === 'cards') return viewMode;
  return extractedColumns.length >= 2 ? 'table' : 'cards';
}

function getDisplayName(row) {
  const saved = row.matchedBy?.name || row.matchedBy?.label || '';
  if (isInvalidOrGarbledName(row.name)) {
    return saved || 'بدون اسم';
  }
  return row.name || saved || 'بدون اسم';
}

function renderTableView(visible) {
  const isEn = checkLang === 'en';
  const cols =
    extractedColumns.length > 0
      ? extractedColumns
      : [{ key: 'col_0', label: isEn ? 'Grade' : 'الدرجة', maxMark: null, isTotal: false }];
  const hasComputedTotal = cols.some((c) => c.isTotal && c.computed);

  const idHead = isEn ? 'Student ID' : 'الرقم الجامعي';
  const nameHead = isEn ? 'Name' : 'الإسم';
  const avgLabel = isEn ? 'Average' : 'المتوسط';

  const headerCells = [
    `<th>${idHead}</th>`,
    `<th>${nameHead}</th>`,
    ...cols.map((c) => {
      const cls = c.isTotal ? 'col-grade-head col-total-head' : 'col-grade-head';
      const titleHint = isEn ? 'Click to rename column' : 'اضغط لتعديل اسم العمود';
      return `<th class="${cls}" data-rename-col="${escapeHtml(c.key)}" title="${titleHint}"><span class="th-editable-inner"><span>${escapeHtml(c.label)}</span>${iconSvg('edit', 'th-edit-icon')}</span></th>`;
    }),
  ].join('');

  const bodyRows = visible
    .map((row) => {
      const isSaved = Boolean(row.matchedBy);
      const displayName = getDisplayName(row);
      const badgeText =
        row.matchedBy?.label || (row.matchedBy?.id && row.matchedBy?.name ? row.matchedBy.name : '');
      const savedTag = isSaved
        ? `<span class="table-saved-tag">${iconSvg('starFilled')}${badgeText ? `<span>${escapeHtml(badgeText)}</span>` : ''}</span>`
        : '';

      const scoreCells = cols
        .map((c) => {
          const val = c.isTotal
            ? row.result ?? '—'
            : (row.scores && row.scores[c.key] !== undefined ? row.scores[c.key] : row.result ?? '—');
          if (c.isTotal) {
            return `<td class="col-total">${escapeHtml(val)}</td>`;
          }
          const extraCls = val === 'غ' ? ' is-absent' : val === '—' ? ' is-empty' : '';
          return `<td class="col-score${extraCls}">${escapeHtml(val)}</td>`;
        })
        .join('');

      return `
        <tr class="${isSaved ? 'is-saved' : ''}">
          <td class="col-id">${escapeHtml(row.id)}</td>
          <td class="col-name">
            <div class="table-name-cell">
              <span>${escapeHtml(displayName)}</span>
              ${savedTag}
            </div>
          </td>
          ${scoreCells}
        </tr>
      `;
    })
    .join('');

  // Optional footer row with per-column averages when >= 2 rows are displayed
  let footerHtml = '';
  if (visible.length >= 2) {
    const avgCells = cols
      .map((c) => {
        const vals = visible
          .map((r) =>
            c.isTotal
              ? r.result
              : r.scores && r.scores[c.key] !== undefined
                ? r.scores[c.key]
                : r.result
          )
          .filter((v) => isNumericVal(v))
          .map((v) => parseFloat(normalizeDigits(String(v)).trim()));
        const avgStr = vals.length > 0 ? formatNumVal(vals.reduce((a, b) => a + b, 0) / vals.length) : '—';
        return `<td class="${c.isTotal ? 'col-total' : 'col-score'}">${avgStr}</td>`;
      })
      .join('');

    footerHtml = `
      <tfoot>
        <tr>
          <td colspan="2">${avgLabel} (${visible.length})</td>
          ${avgCells}
        </tr>
      </tfoot>
    `;
  }

  const autoBadge = hasComputedTotal
    ? `<span class="table-auto-badge">${iconSvg('checkCircle')}<span>${isEn ? 'Total auto-calculated' : 'تم جمع الدرجات وحساب المجموع تلقائياً'}</span></span>`
    : '';
  const renameHint = `<span class="table-hint-inline">${iconSvg('edit')}<span>${isEn ? 'Tap any column header to rename' : 'اضغط على عنوان أي عمود لتعديل اسمه'}</span></span>`;
  const scrollControls = isEn
    ? `
    <div class="table-scroll-controls hidden" id="tableScrollControls">
      <button type="button" class="btn btn-sm btn-outline table-scroll-btn" data-table-scroll="left" title="Scroll left">${iconSvg('chevronLeft')}<span>Left</span></button>
      <button type="button" class="btn btn-sm btn-outline table-scroll-btn" data-table-scroll="right" title="Scroll right"><span>Right</span>${iconSvg('chevronRight')}</button>
    </div>
  `
    : `
    <div class="table-scroll-controls hidden" id="tableScrollControls">
      <button type="button" class="btn btn-sm btn-outline table-scroll-btn" data-table-scroll="right" title="تمرير لليمين">${iconSvg('chevronRight')}<span>يمين</span></button>
      <button type="button" class="btn btn-sm btn-outline table-scroll-btn" data-table-scroll="left" title="تمرير لليسار"><span>يسار</span>${iconSvg('chevronLeft')}</button>
    </div>
  `;

  resultsList.innerHTML = `
    <div class="table-info-bar">
      <div class="table-info-left">
        ${autoBadge}
        ${renameHint}
      </div>
      ${scrollControls}
    </div>
    <div class="table-top-scroll hidden" id="tableTopScroll" aria-hidden="true">
      <div class="table-top-scroll-inner" id="tableTopScrollInner"></div>
    </div>
    <div class="grades-table-wrap" id="gradesTableWrap">
      <table class="grades-table" id="gradesTableEl">
        <thead>
          <tr>${headerCells}</tr>
        </thead>
        <tbody>${bodyRows}</tbody>
        ${footerHtml}
      </table>
    </div>
  `;

  // Sync top horizontal scrollbar + quick left/right buttons + Shift+Wheel horizontal scroll
  const tableWrap = $('gradesTableWrap');
  const tableEl = $('gradesTableEl');
  const topScroll = $('tableTopScroll');
  const topScrollInner = $('tableTopScrollInner');
  const scrollCtrlBox = $('tableScrollControls');

  if (tableWrap && tableEl && topScroll && topScrollInner) {
    const syncTopMetrics = () => {
      const hasOverflow = tableWrap.scrollWidth > tableWrap.clientWidth + 4;
      topScroll.classList.toggle('hidden', !hasOverflow);
      scrollCtrlBox?.classList.toggle('hidden', !hasOverflow);
      if (hasOverflow) {
        topScrollInner.style.width = `${tableEl.scrollWidth}px`;
        topScroll.scrollLeft = tableWrap.scrollLeft;
      }
    };

    let syncingFromWrap = false;
    let syncingFromTop = false;
    tableWrap.addEventListener('scroll', () => {
      if (syncingFromTop) return;
      syncingFromWrap = true;
      topScroll.scrollLeft = tableWrap.scrollLeft;
      syncingFromWrap = false;
    });
    topScroll.addEventListener('scroll', () => {
      if (syncingFromWrap) return;
      syncingFromTop = true;
      tableWrap.scrollLeft = topScroll.scrollLeft;
      syncingFromTop = false;
    });

    // Shift + MouseWheel scrolls horizontally while mouse is anywhere on the table
    tableWrap.addEventListener(
      'wheel',
      (e) => {
        if (e.shiftKey && Math.abs(e.deltaY) > 0 && tableWrap.scrollWidth > tableWrap.clientWidth + 4) {
          e.preventDefault();
          tableWrap.scrollLeft += e.deltaY;
        }
      },
      { passive: false }
    );

    resultsList.querySelectorAll('[data-table-scroll]').forEach((btn) => {
      btn.addEventListener('click', () => {
        const dir = btn.dataset.tableScroll;
        const step = Math.max(220, Math.round(tableWrap.clientWidth * 0.55));
        const delta = dir === 'left' ? -step : step;
        if (typeof tableWrap.scrollBy === 'function') {
          tableWrap.scrollBy({ left: delta, behavior: 'smooth' });
        } else {
          tableWrap.scrollLeft += delta;
        }
      });
    });

    if (typeof ResizeObserver === 'function') {
      const ro = new ResizeObserver(syncTopMetrics);
      ro.observe(tableWrap);
      ro.observe(tableEl);
    }

    if (typeof requestAnimationFrame === 'function') {
      requestAnimationFrame(syncTopMetrics);
    } else {
      syncTopMetrics();
    }
  }

  resultsList.querySelectorAll('[data-rename-col]').forEach((th) => {
    th.addEventListener('click', () => {
      const key = th.dataset.renameCol;
      const col = extractedColumns.find((c) => c.key === key);
      const currentName = col ? col.label : th.textContent.trim();
      const promptMsg = isEn ? 'Enter new column name:' : 'اكتب الاسم الجديد للعمود:';
      const next = prompt(promptMsg, currentName);
      const safeNext = clampStr(next, 60);
      if (safeNext && !FORBIDDEN_OBJ_KEYS.has(key)) {
        columnLabelOverrides[key] = safeNext;
        refreshMergedResults();
        renderResults();
      }
    });
  });
}

function renderResults() {
  const hasRows = extractedRows.length > 0;
  dropZone.classList.toggle('has-results', hasRows);
  if (!hasRows) {
    resultsSection.classList.add('hidden');
    return;
  }
  resultsSection.classList.remove('hidden');

  const { withMatches, matchedOnly, visible } = getMatchedAndFiltered();
  matchedCountEl.textContent = String(matchedOnly.length);
  allCountEl.textContent = String(withMatches.length);
  fileMetaText.textContent = currentFileMeta;

  filterMatchedBtn.classList.toggle('active', currentFilter === 'matched');
  filterAllBtn.classList.toggle('active', currentFilter === 'all');
  filterStatsBtn.classList.toggle('active', currentFilter === 'stats');

  const effectiveView = getEffectiveViewMode();
  if (viewToggleGroup) {
    viewToggleGroup.classList.toggle('hidden', currentFilter === 'stats');
  }
  viewTableBtn?.classList.toggle('active', effectiveView === 'table');
  viewCardsBtn?.classList.toggle('active', effectiveView === 'cards');

  if (loadedSources.length > 1) {
    sourcesBar.classList.remove('hidden');
    sourcesBar.innerHTML = loadedSources
      .map(
        (s, idx) => `
        <span class="source-chip">
          ${iconSvg('file')}
          <span>${escapeHtml(s.title)} (${s.rows.length})</span>
          <button type="button" data-remove-src="${idx}" aria-label="إزالة ${escapeHtml(s.title)}" title="إزالة">✕</button>
        </span>`
      )
      .join('');
    sourcesBar.querySelectorAll('[data-remove-src]').forEach((btn) => {
      btn.addEventListener('click', () => {
        const idx = Number(btn.dataset.removeSrc);
        loadedSources.splice(idx, 1);
        if (loadedSources.length === 0) {
          extractedRows = [];
          extractedColumns = [];
          detectedMaxGrade = null;
        } else {
          refreshMergedResults();
        }
        renderResults();
      });
    });
  } else {
    sourcesBar.classList.add('hidden');
    sourcesBar.innerHTML = '';
  }

  if (currentFilter === 'stats') {
    renderStats(withMatches);
    return;
  }

  if (visible.length === 0) {
    const emptyMsg =
      currentFilter === 'matched' && watchlist.length === 0
        ? 'لم تضف أي IDs أو أسماء في "المحفوظين" بعد. اضغط على "الكل" لعرض جميع البيانات المستخرجة.'
        : 'لا توجد نتائج مطابقة.';
    resultsList.innerHTML = `<div class="empty-state">${emptyMsg}</div>`;
    return;
  }

  if (effectiveView === 'table') {
    renderTableView(visible);
    return;
  }

  const allStats = computeStats(withMatches);
  const maxPossible = allStats ? allStats.maxPossible : null;

  resultsList.innerHTML = visible
    .map((row) => {
      const isSaved = Boolean(row.matchedBy);
      const displayName = getDisplayName(row);
      const badgeText = row.matchedBy?.label || (row.matchedBy?.id && row.matchedBy?.name ? row.matchedBy.name : '');
      const labelHtml = badgeText
        ? `<span class="result-label">${iconSvg('starFilled')}<span>${escapeHtml(badgeText)}</span></span>`
        : isSaved
          ? `<span class="result-label">${iconSvg('starFilled')}<span>محفوظ</span></span>`
          : '';
      const evalInfo = getGradeEval(row.result, maxPossible);
      const evalHtml = evalInfo
        ? `<span class="result-grade-meta ${evalInfo.cls}">${evalInfo.pct.toFixed(1)}% • ${evalInfo.tier}</span>`
        : '';
      const breakdownHtml = row.breakdown
        ? `<div class="multi-scores-row">${row.breakdown
            .map((b) => `<span class="mini-score-pill">${escapeHtml(b.title)}: <strong>${escapeHtml(b.result)}</strong></span>`)
            .join('')}</div>`
        : '';
      const totalCol = extractedColumns.find((c) => c.isTotal);
      const scoreTitle = row.breakdown ? (totalCol?.label || 'المجموع') : (extractedColumns[0]?.label || 'النتيجة');
      return `
        <div class="result-card ${isSaved ? 'is-saved' : ''}">
          <div class="result-info">
            <div class="result-name">${escapeHtml(displayName)}</div>
            <div class="result-id">ID: ${escapeHtml(row.id)}</div>
            ${labelHtml}
            ${breakdownHtml}
          </div>
          <div class="result-score-box">
            <span class="result-score-label">${escapeHtml(scoreTitle)}</span>
            <span class="result-score-val">${escapeHtml(row.result)}</span>
            ${evalHtml}
          </div>
        </div>
      `;
    })
    .join('');
}

viewTableBtn?.addEventListener('click', () => {
  viewMode = 'table';
  renderResults();
});

viewCardsBtn?.addEventListener('click', () => {
  viewMode = 'cards';
  renderResults();
});

filterMatchedBtn.addEventListener('click', () => {
  currentFilter = 'matched';
  renderResults();
});

filterAllBtn.addEventListener('click', () => {
  currentFilter = 'all';
  renderResults();
});

filterStatsBtn.addEventListener('click', () => {
  currentFilter = 'stats';
  renderResults();
});

function detectMaxGrade(maxVal) {
  const standards = [10, 15, 20, 25, 30, 40, 50, 60, 70, 80, 100];
  for (const s of standards) {
    if (maxVal <= s) return s;
  }
  return Math.ceil(maxVal);
}

function getGradeEval(resultStr, maxPossible) {
  if (!maxPossible) return null;
  const clean = normalizeDigits(String(resultStr ?? '')).trim();
  if (!/^\d+(?:\.\d+)?$/.test(clean)) return null;
  const val = parseFloat(clean);
  const pct = (val / maxPossible) * 100;
  if (pct >= 85) return { pct, tier: 'امتياز', cls: 'tier-excellent' };
  if (pct >= 75) return { pct, tier: 'جيد جداً', cls: 'tier-vgood' };
  if (pct >= 65) return { pct, tier: 'جيد', cls: 'tier-good' };
  if (pct >= 50) return { pct, tier: 'مقبول', cls: 'tier-pass' };
  return { pct, tier: 'ضعيف', cls: 'tier-weak' };
}

function arrMax(arr) {
  let m = -Infinity;
  for (let i = 0; i < arr.length; i++) {
    if (arr[i] > m) m = arr[i];
  }
  return m;
}

function arrMin(arr) {
  let m = Infinity;
  for (let i = 0; i < arr.length; i++) {
    if (arr[i] < m) m = arr[i];
  }
  return m;
}

function getComponentColumnStats(rows) {
  const compCols = extractedColumns.filter((c) => !c.isTotal);
  const activeCols = [];
  const ungradedCols = [];

  for (const c of compCols) {
    const cVals = rows
      .map((r) => (r.scores ? r.scores[c.key] : null))
      .filter((v) => isNumericVal(v))
      .map((v) => parseFloat(normalizeDigits(String(v)).trim()));

    if (cVals.length === 0) {
      ungradedCols.push(c);
      continue;
    }

    const cMax = arrMax(cVals);
    const cMin = arrMin(cVals);
    // Exclude columns with no grades entered yet (all 0s) or non-grade giant numbers
    if (cMax <= 0 || cMax > 500) {
      ungradedCols.push(c);
      continue;
    }

    const cAvg = cVals.reduce((a, b) => a + b, 0) / cVals.length;
    activeCols.push({ col: c, avg: cAvg, max: cMax, min: cMin, count: cVals.length });
  }

  return { compCols, activeCols, ungradedCols };
}

function computeStats(rows) {
  const nums = [];
  for (const r of rows) {
    const clean = normalizeDigits(String(r.result ?? '')).trim();
    if (/^\d+(?:\.\d+)?$/.test(clean)) {
      nums.push(parseFloat(clean));
    }
  }
  if (nums.length === 0) return null;

  const maxFound = arrMax(nums);
  const minFound = arrMin(nums);
  const { activeCols, ungradedCols } = getComponentColumnStats(rows);

  let autoMax = detectedMaxGrade && detectedMaxGrade >= maxFound ? detectedMaxGrade : detectMaxGrade(maxFound);
  // If some columns are ungraded yet (e.g. "تحريري نهائي" all 0s) and header max is inflated (e.g. 100 vs 50),
  // compute autoMax from the active graded components so percentages & tiers reflect actual performance!
  if (ungradedCols.length > 0 && maxFound > 0 && autoMax >= maxFound * 1.4) {
    const allActiveHaveMax = activeCols.length > 0 && activeCols.every((a) => typeof a.col.maxMark === 'number' && a.col.maxMark > 0);
    const activeSumMax = allActiveHaveMax ? activeCols.reduce((s, a) => s + a.col.maxMark, 0) : null;
    autoMax = activeSumMax && activeSumMax >= maxFound ? activeSumMax : detectMaxGrade(maxFound);
  }

  const maxPossible = customMaxGrade && customMaxGrade > 0 ? customMaxGrade : autoMax;
  const total = nums.length;
  const sum = nums.reduce((a, b) => a + b, 0);
  const avg = sum / total;
  const avgPct = (avg / maxPossible) * 100;

  const countsMap = new Map();
  const tiers = {
    excellent: 0, // >= 85%
    vgood: 0,     // 75% - <85%
    good: 0,      // 65% - <75%
    pass: 0,      // 50% - <65%
    weak: 0,      // < 50%
  };

  for (const val of nums) {
    countsMap.set(val, (countsMap.get(val) || 0) + 1);
    const pct = (val / maxPossible) * 100;
    if (pct >= 85) tiers.excellent++;
    else if (pct >= 75) tiers.vgood++;
    else if (pct >= 65) tiers.good++;
    else if (pct >= 50) tiers.pass++;
    else tiers.weak++;
  }

  const freqList = [...countsMap.entries()]
    .sort((a, b) => b[0] - a[0])
    .map(([grade, count]) => ({
      grade,
      count,
      pct: (count / total) * 100,
    }));

  let maxFreqCount = 0;
  for (const f of freqList) {
    if (f.count > maxFreqCount) maxFreqCount = f.count;
  }

  return { total, maxFound, minFound, maxPossible, avg, avgPct, tiers, freqList, maxFreqCount };
}

function renderStats(rows) {
  const stats = computeStats(rows);
  if (!stats) {
    resultsList.innerHTML = '<div class="empty-state">لا توجد درجات رقمية صالحة لحساب الإحصائيات.</div>';
    return;
  }

  const fmt = (n) => (Number.isInteger(n) ? String(n) : Number(n.toFixed(2)).toString());
  const gMax = fmt(stats.maxPossible);
  const g85 = fmt(stats.maxPossible * 0.85);
  const g75 = fmt(stats.maxPossible * 0.75);
  const g65 = fmt(stats.maxPossible * 0.65);
  const g50 = fmt(stats.maxPossible * 0.5);

  const tierItems = [
    { label: `امتياز (85%+ • من ${g85} إلى ${gMax})`, count: stats.tiers.excellent, cls: 'tier-excellent' },
    { label: `جيد جداً (75%-84% • من ${g75} لأقل من ${g85})`, count: stats.tiers.vgood, cls: 'tier-vgood' },
    { label: `جيد (65%-74% • من ${g65} لأقل من ${g75})`, count: stats.tiers.good, cls: 'tier-good' },
    { label: `مقبول (50%-64% • من ${g50} لأقل من ${g65})`, count: stats.tiers.pass, cls: 'tier-pass' },
    { label: `ضعيف (<50% • أقل من ${g50})`, count: stats.tiers.weak, cls: 'tier-weak' },
  ];

  const tiersHtml = tierItems
    .map((t) => {
      const pct = ((t.count / stats.total) * 100).toFixed(1);
      return `
        <div class="dist-row">
          <div class="dist-head">
            <span>${t.label}</span>
            <span><strong>${t.count}</strong> (${pct}%)</span>
          </div>
          <div class="dist-bar-bg">
            <div class="dist-bar-fill ${t.cls}" data-bar-w="${pct}"></div>
          </div>
        </div>
      `;
    })
    .join('');

  const freqHtml = stats.freqList
    .map((f, idx) => {
      const barW = Math.round((f.count / stats.maxFreqCount) * 100);
      const matchingStudents = rows
        .filter((r) => {
          const clean = normalizeDigits(String(r.result ?? '')).trim();
          return /^\d+(?:\.\d+)?$/.test(clean) && parseFloat(clean) === f.grade;
        })
        .map((r) => ({
          name:
            (!r.name || r.name === 'بدون اسم') && (r.matchedBy?.name || r.matchedBy?.label)
              ? r.matchedBy?.name || r.matchedBy?.label
              : r.name || 'بدون اسم',
          id: r.id,
        }))
        .sort((a, b) => a.name.localeCompare(b.name, 'ar'));

      const studentsRowsHtml = matchingStudents
        .map(
          (s, sIdx) => `
          <div class="grade-student-row">
            <span>${sIdx + 1}. ${escapeHtml(s.name)}</span>
            <span class="grade-student-id">${escapeHtml(s.id)}</span>
          </div>`
        )
        .join('');

      return `
        <div class="grade-freq-item">
          <div class="grade-pill">${f.grade}</div>
          <div class="dist-bar-bg">
            <div class="dist-bar-fill tier-vgood" data-bar-w="${barW}"></div>
          </div>
          <div class="grade-count">${f.count} (${f.pct.toFixed(1)}%)</div>
          <button type="button" class="btn btn-sm btn-outline" data-grade-toggle="gbox-${idx}">عرض</button>
        </div>
        <div id="gbox-${idx}" class="grade-students-box hidden">
          ${studentsRowsHtml}
        </div>
      `;
    })
    .join('');

  const { activeCols, ungradedCols } = getComponentColumnStats(rows);
  const colBreakdownCardHtml =
    activeCols.length >= 2 || (activeCols.length >= 1 && ungradedCols.length > 0)
      ? (() => {
          const boxes = activeCols
            .map(({ col: c, avg: cAvg, max: cMax, min: cMin }) => {
              const sub = c.maxMark
                ? `من ${fmt(c.maxMark)} • أعلى ${fmt(cMax)}`
                : `أعلى ${fmt(cMax)} / أقل ${fmt(cMin)}`;
              return `
                <div class="col-stat-box">
                  <div class="col-stat-name">${escapeHtml(c.label)}</div>
                  <div class="col-stat-val">${cAvg.toFixed(2)}</div>
                  <div class="col-stat-sub">${sub}</div>
                </div>
              `;
            })
            .join('');
          const skippedNote =
            ungradedCols.length > 0
              ? `<p class="col-stats-note">بنود لم تُرصد درجاتها بعد (مستبعدة من الإحصائيات): ${ungradedCols.map((u) => escapeHtml(u.label)).join('، ')}</p>`
              : '';
          return boxes
            ? `<div class="stats-card"><h3>${iconSvg('layers')}<span>متوسط كل بند</span></h3><div class="col-stats-grid">${boxes}</div>${skippedNote}</div>`
            : '';
        })()
      : '';

  resultsList.innerHTML = `
    <div class="stats-wrap">
      <div class="stats-max-row">
        <span>الدرجة النهائية للمادة (من كام؟):</span>
        <input type="number" id="maxGradeInput" value="${stats.maxPossible}" min="1" step="0.5" />
      </div>

      <div class="stats-summary-grid">
        <div class="stat-kpi highlight">
          <div class="stat-kpi-val">${stats.avgPct.toFixed(1)}%</div>
          <div class="stat-kpi-lbl">متوسط نسبة التفوق في المادة (${stats.avg.toFixed(2)} من ${stats.maxPossible})</div>
        </div>
        <div class="stat-kpi">
          <div class="stat-kpi-val">${stats.total}</div>
          <div class="stat-kpi-lbl">إجمالي الطلاب</div>
        </div>
        <div class="stat-kpi">
          <div class="stat-kpi-val">${stats.maxFound} / ${stats.minFound}</div>
          <div class="stat-kpi-lbl">أعلى / أقل درجة</div>
        </div>
      </div>

      ${colBreakdownCardHtml}

      <div class="stats-card">
        <h3>${iconSvg('chart')}<span>نسب التقديرات</span></h3>
        ${tiersHtml}
      </div>

      <div class="stats-card">
        <h3>${iconSvg('hash')}<span>عدد كل درجة (من الأعلى للأقل)</span></h3>
        <div class="grade-freq-list">${freqHtml}</div>
      </div>
    </div>
  `;

  resultsList.querySelectorAll('[data-bar-w]').forEach((bar) => {
    const w = Math.min(100, Math.max(0, parseFloat(bar.dataset.barW) || 0));
    bar.style.width = `${w}%`;
  });

  const maxInput = $('maxGradeInput');
  maxInput?.addEventListener('change', () => {
    const val = parseFloat(maxInput.value);
    customMaxGrade = val > 0 ? val : null;
    renderStats(rows);
  });

  resultsList.querySelectorAll('[data-grade-toggle]').forEach((btn) => {
    btn.addEventListener('click', () => {
      const box = $(btn.dataset.gradeToggle);
      if (!box) return;
      const isHidden = box.classList.toggle('hidden');
      btn.textContent = isHidden ? 'عرض' : 'إخفاء';
    });
  });
}

addMoreFileBtn.addEventListener('click', () => {
  appendMode = true;
  fileInput.click();
});

searchInput.addEventListener('input', () => renderResults());

copyResultsBtn.addEventListener('click', async () => {
  if (currentFilter === 'stats') {
    const stats = computeStats(extractedRows);
    if (!stats) {
      showToast('لا توجد إحصائيات لنسخها');
      return;
    }
    const lines = [
      `إحصائيات المادة (${stats.total} طالب | من ${stats.maxPossible})`,
      `متوسط التفوق: ${stats.avgPct.toFixed(1)}% (${stats.avg.toFixed(2)} / ${stats.maxPossible})`,
      `امتياز: ${stats.tiers.excellent} (${((stats.tiers.excellent / stats.total) * 100).toFixed(1)}%)`,
      `جيد جداً: ${stats.tiers.vgood} (${((stats.tiers.vgood / stats.total) * 100).toFixed(1)}%)`,
      `جيد: ${stats.tiers.good} (${((stats.tiers.good / stats.total) * 100).toFixed(1)}%)`,
      `مقبول: ${stats.tiers.pass} (${((stats.tiers.pass / stats.total) * 100).toFixed(1)}%)`,
      `ضعيف: ${stats.tiers.weak} (${((stats.tiers.weak / stats.total) * 100).toFixed(1)}%)`,
      `--- توزيع الدرجات ---`,
      ...stats.freqList.map((f) => `الدرجة ${f.grade}: ${f.count} طالب`),
    ];
    await navigator.clipboard.writeText(lines.join('\n'));
    showToast('تم نسخ الإحصائيات للحافظة');
    return;
  }

  const { visible } = getMatchedAndFiltered();
  if (visible.length === 0) {
    showToast('لا توجد نتائج لنسخها');
    return;
  }

  let text = '';
  if (extractedColumns.length >= 2 || getEffectiveViewMode() === 'table') {
    const cols =
      extractedColumns.length > 0
        ? extractedColumns
        : [{ key: 'col_0', label: 'الدرجة', isTotal: false }];
    const header = ['الرقم الجامعي', 'الإسم', ...cols.map((c) => sanitizeTsvCell(c.label))].join('\t');
    const lines = visible.map((r) => {
      const name = getDisplayName(r);
      const vals = cols.map((c) =>
        c.isTotal ? (r.result ?? '—') : (r.scores && r.scores[c.key] !== undefined ? r.scores[c.key] : r.result ?? '—')
      );
      return [r.id, name, ...vals].map(sanitizeTsvCell).join('\t');
    });
    text = [header, ...lines].join('\n');
  } else {
    const stats = computeStats(extractedRows);
    const maxPossible = stats ? stats.maxPossible : null;
    text = visible
      .map((r) => {
        const name = getDisplayName(r);
        const ev = getGradeEval(r.result, maxPossible);
        const evText = ev ? ` (${ev.pct.toFixed(1)}% - ${ev.tier})` : '';
        return `${name} | ${r.id} | النتيجة: ${r.result}${evText}`;
      })
      .join('\n');
  }
  await navigator.clipboard.writeText(text);
  showToast('تم نسخ النتائج للحافظة');
});

// Image OCR Dispatcher
async function parseImageSmart(file, onProgress) {
  const hasKey = Boolean(settings.geminiKey?.trim());
  const mode = settings.ocrMode || 'auto';

  if (mode === 'gemini' || (mode === 'auto' && hasKey)) {
    if (!hasKey) {
      throw new Error('وضع Gemini محدد ولكن لم يتم إدخال مفتاح API في الإعدادات.');
    }
    return await parseImageWithGemini(file, settings.geminiKey.trim(), onProgress);
  }
  return await parseImageWithTesseract(file, onProgress);
}

// File Processing
async function parseSingleFile(file, onProgress) {
  const ext = (file.name.split('.').pop() || '').toLowerCase();
  if (file.type.startsWith('image/') || ['png', 'jpg', 'jpeg', 'webp', 'bmp'].includes(ext)) {
    return await parseImageSmart(file, onProgress);
  }
  if (file.type === 'application/pdf' || ext === 'pdf') {
    return await parsePdf(
      file,
      onProgress,
      (imgFile) => parseImageSmart(imgFile, onProgress)
    );
  }
  if (['xlsx', 'xls', 'csv'].includes(ext)) {
    onProgress?.(`قراءة Excel/CSV: ${file.name}...`, 45);
    return await parseExcelOrCsv(file);
  }
  if (typeof file.size === 'number' && file.size > MAX_TEXT_FILE_BYTES) {
    throw new Error('حجم الملف النصي يتجاوز الحد المسموح (2 ميجابايت).');
  }
  onProgress?.(`قراءة نص: ${file.name}...`, 50);
  return parseRawText(await file.text());
}

// Multi-file & ZIP Processing (fault-isolated per file so 1 bad file never ruins the rest!)
async function handleFiles(fileList) {
  const allSelected = Array.from(fileList || []);
  const inputFiles = allSelected.slice(0, MAX_BATCH_FILES);
  if (inputFiles.length === 0) return;

  const wasAppendMode = appendMode;
  showAlert('', '');
  setProgress(true, 'جاري تجهيز الملفات...', 5);

  const failedFiles = [];
  let hasGarbledFontPdf = false;
  let succeededFiles = 0;
  let totalCount = 0;

  try {
    const queue = [];
    for (const f of inputFiles) {
      if (queue.length >= MAX_BATCH_FILES) break;
      if (/\.zip$/i.test(f.name) || f.type === 'application/zip' || f.type === 'application/x-zip-compressed') {
        try {
          const inner = await extractFilesFromZip(f, (txt, pct) => setProgress(true, txt, pct));
          for (const item of inner) {
            if (queue.length >= MAX_BATCH_FILES) break;
            queue.push(item);
          }
        } catch (zipErr) {
          console.error(zipErr);
          failedFiles.push({ name: f.name, reason: zipErr?.message || 'تعذر فك ضغط الأرشيف' });
        }
      } else {
        queue.push(f);
      }
    }

    if (queue.length === 0) {
      if (failedFiles.length > 0) {
        showAlert('error', failedFiles.map((x) => `${x.name}: ${x.reason}`).join(' • '));
      } else {
        showAlert('warning', 'لم يتم العثور على ملفات مدعومة (PDF، صور، Excel) داخل الأرشيف.');
      }
      return;
    }

    for (let i = 0; i < queue.length; i++) {
      const f = queue[i];
      const prefix = queue.length > 1 ? `[${i + 1}/${queue.length}] ${f.name}: ` : '';
      try {
        const parsed = await parseSingleFile(f, (txt, pct) => {
          const overall = Math.round(((i + (pct || 0) / 100) / queue.length) * 100);
          setProgress(true, `${prefix}${txt}`, overall);
        });
        const norm = normalizeParsedOutput(parsed, cleanSourceTitle(f.name));
        if (norm.garbledFontDetected) hasGarbledFontPdf = true;
        if (succeededFiles > 0 || wasAppendMode) appendMode = true;
        applyExtractedRows(norm, `${f.name} • ${norm.rows.length} سجل`);
        succeededFiles++;
        totalCount += norm.rows.length;
      } catch (fileErr) {
        console.error(`Failed processing "${f.name}":`, fileErr);
        failedFiles.push({ name: f.name, reason: fileErr?.message || 'حدث خطأ أثناء معالجة الملف.' });
      }
    }

    if (succeededFiles > 0) {
      renderResults();
    }

    if (succeededFiles === 0 && failedFiles.length > 0) {
      showAlert('error', failedFiles.map((x) => `${x.name}: ${x.reason}`).join(' • '));
    } else if (failedFiles.length > 0) {
      const failSummary = failedFiles.slice(0, 3).map((x) => `${x.name} (${x.reason})`).join('، ');
      showAlert('warning', `تمت معالجة ${succeededFiles} ملف بنجاح، وتعذر قراءة ${failedFiles.length} ملف: ${failSummary}`);
    } else if (totalCount === 0) {
      showAlert(
        'warning',
        'لم يتم العثور على صفوف بيانات واضحة. لو كانت صور أو PDF مصوّر، جرّب إضافة مفتاح Gemini المجاني في الإعدادات للحصول على دقة عالية.'
      );
    } else if (hasGarbledFontPdf) {
      showAlert(
        'info',
        'يحتوي هذا الـ PDF على خطوط عربية بترميز غير قياسي — تم استخراج الأرقام والدرجات بدقة واستعادة الأسماء تلقائياً من الدليل والمحفوظين. يمكنك الضغط على عنوان أي عمود لتسميته.'
      );
    } else if (watchlist.length > 0) {
      const { matchedOnly } = getMatchedAndFiltered();
      if (matchedOnly.length === 0) {
        showAlert('info', `تم استخراج ${totalCount} سجل، لكن لم يطابق أي منها القائمة المحفوظة. اضغط "الكل" للبحث يدوياً.`);
      }
    }
  } catch (err) {
    console.error(err);
    showAlert('error', err.message || 'حدث خطأ أثناء معالجة الملفات.');
  } finally {
    appendMode = false;
    setProgress(false);
  }
}

function handleFile(file) {
  if (file) handleFiles([file]);
}

// Upload Events (label[for="fileInput"] triggers fileInput natively on mobile & desktop)
fileInput.addEventListener('change', (e) => {
  if (e.target.files?.length) handleFiles(e.target.files);
  e.target.value = '';
});

dropZone.addEventListener('dragover', (e) => {
  e.preventDefault();
  dropZone.classList.add('dragover');
});
dropZone.addEventListener('dragleave', () => dropZone.classList.remove('dragover'));
dropZone.addEventListener('drop', (e) => {
  e.preventDefault();
  dropZone.classList.remove('dragover');
  if (e.dataTransfer?.files?.length) handleFiles(e.dataTransfer.files);
});

parseMessageBtn.addEventListener('click', () => {
  const text = messageTextInput.value.trim();
  if (!text) {
    showToast('الصق نص الرسالة أولاً');
    return;
  }
  showAlert('', '');
  const msgRes = normalizeParsedOutput(parseRawText(text), 'الدرجة');
  applyExtractedRows(msgRes, `رسالة نصية • ${msgRes.rows.length} سجل`);
  if (extractedRows.length === 0) {
    showAlert('warning', 'لم يتم التعرف على أرقام أو درجات في الرسالة.');
  }
  renderResults();
});

// Paste (Ctrl+V or Paste Button)
window.addEventListener('paste', (e) => {
  const items = e.clipboardData?.items;
  if (!items) return;
  for (const item of items) {
    if (item.type.startsWith('image/')) {
      const file = item.getAsFile();
      if (file) {
        handleFile(new File([file], 'pasted-image.png', { type: file.type }));
        return;
      }
    }
  }
});

pasteBtn.addEventListener('click', async () => {
  try {
    if (navigator.clipboard?.read) {
      const items = await navigator.clipboard.read();
      for (const item of items) {
        const imgType = item.types.find((t) => t.startsWith('image/'));
        if (imgType) {
          const blob = await item.getType(imgType);
          handleFile(new File([blob], 'clipboard.png', { type: imgType }));
          return;
        }
      }
    }
    const text = await navigator.clipboard.readText();
    if (text?.trim()) {
      const clipRes = normalizeParsedOutput(parseRawText(text), 'الدرجة');
      applyExtractedRows(clipRes, `نص ملصوق • ${clipRes.rows.length} سجل`);
      renderResults();
      return;
    }
    showToast('الحافظة لا تحتوي على صورة أو نص');
  } catch {
    showToast('استخدم Ctrl+V للصق الصورة مباشرة');
  }
});

// Google Drive & Google Sheets Link Import
async function handleSheetUrl() {
  const url = sheetUrlInput.value.trim();
  if (!url) {
    showToast('الصق رابط Google Drive أو Google Sheets أولاً');
    return;
  }
  showAlert('', '');
  setProgress(true, 'جاري جلب الملف من الرابط...', 15);
  try {
    const parsed = await parseGoogleSheetUrl(url, (txt, pct) => setProgress(true, txt, pct));
    if (parsed && parsed.kind === 'file' && parsed.file) {
      setProgress(false);
      await handleFiles([parsed.file]);
      return;
    }
    const norm = normalizeParsedOutput(parsed, 'Google Sheets');
    applyExtractedRows(norm, `Google Sheets • ${norm.rows.length} سجل`);
    if (norm.rows.length === 0) {
      showAlert('warning', 'لم يتم العثور على بيانات في الشيت.');
    }
    renderResults();
  } catch (err) {
    console.error(err);
    if (err && err.driveDownloadUrl) {
      showAlert('warning', err.message, {
        url: err.driveDownloadUrl,
        label: checkLang === 'en' ? 'Download file directly from Google Drive' : 'تحميل الملف مباشرة من Google Drive',
      });
    } else {
      showAlert('error', err.message || 'تعذر جلب البيانات من الرابط.');
    }
  } finally {
    appendMode = false;
    setProgress(false);
  }
}

fetchLinkBtn.addEventListener('click', handleSheetUrl);
sheetUrlInput.addEventListener('keydown', (e) => {
  if (e.key === 'Enter') {
    e.preventDefault();
    handleSheetUrl();
  }
});

// Settings
function initSettings() {
  geminiKeyInput.value = settings.geminiKey || '';
  ocrModeSelect.value = settings.ocrMode || 'auto';
  normalizeArabicChk.checked = settings.normalizeArabic !== false;
  partialMatchChk.checked = settings.partialMatch !== false;

  const saveSettings = () => {
    settings = {
      geminiKey: geminiKeyInput.value.trim(),
      ocrMode: ocrModeSelect.value,
      normalizeArabic: normalizeArabicChk.checked,
      partialMatch: partialMatchChk.checked,
    };
    saveJson(STORAGE_SETTINGS, settings);
    renderResults();
  };

  geminiKeyInput.addEventListener('input', saveSettings);
  ocrModeSelect.addEventListener('change', saveSettings);
  normalizeArabicChk.addEventListener('change', saveSettings);
  partialMatchChk.addEventListener('change', saveSettings);

  toggleKeyVisBtn.addEventListener('click', () => {
    geminiKeyInput.type = geminiKeyInput.type === 'password' ? 'text' : 'password';
  });

  const backupAllBtn = $('backupAllBtn');
  const restoreAllBtn = $('restoreAllBtn');
  const restoreAllInput = $('restoreAllInput');

  backupAllBtn?.addEventListener('click', () => {
    // Never include API key secrets in exported backup files
    const { geminiKey: _excludedSecret, ...safeSettings } = settings;
    const payload = {
      version: 2,
      exportedAt: new Date().toISOString(),
      watchlist,
      directory,
      settings: safeSettings,
    };
    const blob = new Blob([JSON.stringify(payload, null, 2)], { type: 'application/json' });
    const url = URL.createObjectURL(blob);
    const a = document.createElement('a');
    a.href = url;
    a.download = 'results-extractor-backup.json';
    a.click();
    URL.revokeObjectURL(url);
    showToast('تم حفظ النسخة الاحتياطية (بدون مفتاح API لحمايته)');
  });

  restoreAllBtn?.addEventListener('click', () => restoreAllInput?.click());
  restoreAllInput?.addEventListener('change', async (e) => {
    const file = e.target.files?.[0];
    if (!file) return;
    try {
      if (file.size > MAX_JSON_IMPORT_BYTES) {
        throw new Error('حجم الملف كبير جداً.');
      }
      const data = JSON.parse(await file.text());
      if (!data || typeof data !== 'object' || Array.isArray(data)) {
        throw new Error('صيغة غير صالحة.');
      }
      if (Array.isArray(data.watchlist)) {
        watchlist = validateWatchlistData(data.watchlist);
        saveJson(STORAGE_WATCHLIST, watchlist);
      }
      if (data.directory && typeof data.directory === 'object') {
        directory = validateDirectoryData(data.directory);
        saveJson(STORAGE_DIRECTORY, directory);
      }
      if (data.settings && typeof data.settings === 'object') {
        settings = validateSettingsData(data.settings, settings);
        saveJson(STORAGE_SETTINGS, settings);
        geminiKeyInput.value = settings.geminiKey || '';
        ocrModeSelect.value = settings.ocrMode || 'auto';
        normalizeArabicChk.checked = settings.normalizeArabic !== false;
        partialMatchChk.checked = settings.partialMatch !== false;
      }
      renderWatchlist();
      renderDirectory();
      renderResults();
      showToast('تمت استعادة البيانات بنجاح');
    } catch {
      showToast('ملف النسخة الاحتياطية غير صالح');
    }
    e.target.value = '';
  });

  const resetAllDataBtn = $('resetAllDataBtn');
  resetAllDataBtn?.addEventListener('click', () => {
    if (!confirm('هل أنت متأكد من حذف جميع البيانات (المفضلة، دليل الطلاب، والإعدادات)؟')) return;
    localStorage.removeItem(STORAGE_WATCHLIST);
    localStorage.removeItem(STORAGE_DIRECTORY);
    localStorage.removeItem(STORAGE_SETTINGS);
    watchlist = [];
    directory = {};
    extractedRows = [];
    extractedColumns = [];
    loadedSources = [];
    columnLabelOverrides = {};
    detectedMaxGrade = null;
    customMaxGrade = null;
    settings = { geminiKey: '', ocrMode: 'auto', normalizeArabic: true, partialMatch: true };
    geminiKeyInput.value = '';
    ocrModeSelect.value = 'auto';
    normalizeArabicChk.checked = true;
    partialMatchChk.checked = true;
    renderWatchlist();
    renderDirectory();
    renderResults();
    showToast('تم حذف جميع البيانات بنجاح');
  });
}

// Theme Toggle (Dark / Light)
const THEME_KEY = 'gradescan_theme_v1';
let currentTheme = localStorage.getItem(THEME_KEY) || 'dark';
function applyTheme(theme) {
  currentTheme = theme === 'light' ? 'light' : 'dark';
  document.documentElement.setAttribute('data-theme', currentTheme);
  const meta = $('themeColorMeta');
  if (meta) meta.setAttribute('content', currentTheme === 'light' ? '#FFFFFF' : '#070B14');
  localStorage.setItem(THEME_KEY, currentTheme);
}
$('themeToggleBtn')?.addEventListener('click', () => {
  applyTheme(currentTheme === 'dark' ? 'light' : 'dark');
});
applyTheme(currentTheme);

// PWA Install & Service Worker
window.addEventListener('beforeinstallprompt', (e) => {
  e.preventDefault();
  deferredInstallPrompt = e;
  installPwaBtn.classList.remove('hidden');
  $('installPwaCard')?.classList.remove('hidden');
});

installPwaBtn.addEventListener('click', async () => {
  if (!deferredInstallPrompt) return;
  deferredInstallPrompt.prompt();
  await deferredInstallPrompt.userChoice;
  deferredInstallPrompt = null;
  installPwaBtn.classList.add('hidden');
  $('installPwaCard')?.classList.add('hidden');
});

if ('serviceWorker' in navigator && location.protocol !== 'file:') {
  navigator.serviceWorker.register('./sw.js').catch(() => {});
}

// Language Toggle (AR / EN)
const CHECK_LANG_KEY = 'check_app_lang';
let checkLang = localStorage.getItem(CHECK_LANG_KEY) || 'ar';
function applyCheckLang() {
  const isEn = checkLang === 'en';
  document.documentElement.lang = isEn ? 'en' : 'ar';
  document.documentElement.dir = isEn ? 'ltr' : 'rtl';
  const btn = $('langToggleBtn');
  if (btn) btn.textContent = isEn ? 'عربي' : 'EN';
  const h1 = document.querySelector('.header-brand h1');
  const sub = document.querySelector('.header-brand .subtitle');
  if (h1) h1.textContent = isEn ? 'GradeScan' : 'مستخرج النتائج';
  if (sub) sub.textContent = isEn ? 'Scan PDF, image, or Excel grade sheets instantly' : 'ارفع صورة أو PDF أو Excel واطّلع على نتائجك فوراً';
  const upH2 = document.querySelector('#dropZone h2');
  if (upH2) upH2.textContent = isEn ? 'Upload Grade Sheets or Images' : 'ارفع صورة أو ملفات النتائج';
  const pick = $('pickFileBtn');
  if (pick) pick.innerHTML = `${iconSvg('upload', '')}<span>${isEn ? 'Choose Files or Images' : 'اختر ملفات أو صور'}</span>`;
  const paste = $('pasteBtn');
  if (paste) paste.innerHTML = `${iconSvg('clipboard', '')}<span>${isEn ? 'Paste from Clipboard' : 'لصق من الحافظة'}</span>`;
  if (sheetUrlInput) sheetUrlInput.placeholder = isEn ? 'Or paste a Google Drive or Google Sheets link...' : 'أو الصق رابط Google Drive أو Google Sheets هنا...';
  if (viewTableBtn) viewTableBtn.innerHTML = `${iconSvg('table')}<span>${isEn ? 'Table' : 'جدول'}</span>`;
  if (viewCardsBtn) viewCardsBtn.innerHTML = `${iconSvg('cards')}<span>${isEn ? 'Cards' : 'بطاقات'}</span>`;

  const navLabels = {
    scan: isEn ? 'Scan' : 'استخراج',
    saved: isEn ? 'Saved' : 'المحفوظين',
    directory: isEn ? 'Directory' : 'الدليل',
    settings: isEn ? 'Settings' : 'الإعدادات',
  };
  document.querySelectorAll('.nav-btn').forEach((nb) => {
    const lbl = nb.querySelector('.nav-label');
    if (lbl && navLabels[nb.dataset.tab]) lbl.textContent = navLabels[nb.dataset.tab];
  });

  if (extractedRows.length > 0) renderResults();
}
$('langToggleBtn')?.addEventListener('click', () => {
  checkLang = checkLang === 'ar' ? 'en' : 'ar';
  localStorage.setItem(CHECK_LANG_KEY, checkLang);
  applyCheckLang();
});
applyCheckLang();

// Init
sanitizeStoredDirectory();
renderWatchlist();
renderDirectory();
initSettings();
})();
