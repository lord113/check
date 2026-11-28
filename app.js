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
let loadedSources = []; // [{ title, rows }]
let appendMode = false;
let currentFilter = 'matched'; // 'matched' | 'all' | 'stats'
let currentFileMeta = '';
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
  localStorage.setItem(key, JSON.stringify(value));
}

function escapeHtml(str) {
  return String(str ?? '')
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;');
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

function showAlert(type, msg) {
  if (!msg) {
    statusAlert.className = 'alert hidden';
    statusAlert.textContent = '';
    return;
  }
  statusAlert.className = `alert ${type}`;
  statusAlert.textContent = msg;
}

// Navigation
function switchTab(target) {
  openDirBtn.classList.toggle('active', target === 'directory');
  document.querySelectorAll('.nav-btn').forEach((b) => b.classList.toggle('active', b.dataset.tab === target));
  document.querySelectorAll('.tab-panel').forEach((p) => {
    p.classList.toggle('active', p.id === `tab-${target}`);
  });
}

document.querySelectorAll('.nav-btn').forEach((btn) => {
  btn.addEventListener('click', () => switchTab(btn.dataset.tab));
});

openDirBtn.addEventListener('click', () => {
  renderDirectory();
  switchTab('directory');
});

// Student Directory (Auto-learned ID -> Name, separate from Favorites)
function learnDirectoryFromRows(rows) {
  let added = 0;
  for (const r of rows) {
    const nid = normalizeId(r.id || '');
    const name = String(r.name || '').trim();
    if (!nid || nid === '—' || nid.length < 4 || !name || name === 'بدون اسم') continue;
    // Only add new IDs; do not overwrite existing entries
    if (!directory[nid]) {
      directory[nid] = { id: r.id, name };
      added++;
    }
  }
  if (added > 0) {
    saveJson(STORAGE_DIRECTORY, directory);
    renderDirectory();
  }
}

function enrichRowsWithDirectory(rows) {
  return rows.map((r) => {
    const nid = normalizeId(r.id || '');
    const hasName = r.name && r.name !== 'بدون اسم';
    if (!hasName && nid && directory[nid]?.name) {
      return { ...r, name: directory[nid].name };
    }
    return r;
  });
}

function mergeSources(sources) {
  if (sources.length === 0) return [];
  if (sources.length === 1) return sources[0].rows;

  const map = new Map();
  for (let sIdx = 0; sIdx < sources.length; sIdx++) {
    const src = sources[sIdx];
    for (const r of src.rows) {
      const nid = normalizeId(r.id || '');
      const key = nid && nid !== '—' ? `id:${nid}` : `name:${r.name}`;
      if (!map.has(key)) {
        map.set(key, {
          id: r.id,
          name: r.name,
          breakdown: [],
        });
      }
      const entry = map.get(key);
      if ((!entry.name || entry.name === 'بدون اسم') && r.name && r.name !== 'بدون اسم') {
        entry.name = r.name;
      }
      if ((!entry.id || entry.id === '—') && r.id && r.id !== '—') {
        entry.id = r.id;
      }
      entry.breakdown[sIdx] = { title: src.title, result: r.result };
    }
  }

  return [...map.values()].map((entry) => {
    let sum = 0;
    let hasNum = false;
    const fullBreakdown = sources.map((src, idx) => {
      const item = entry.breakdown[idx] || { title: src.title, result: '—' };
      const clean = normalizeDigits(String(item.result ?? '')).trim();
      if (/^\d+(?:\.\d+)?$/.test(clean)) {
        sum += parseFloat(clean);
        hasNum = true;
      }
      return item;
    });
    const totalStr = hasNum ? (Number.isInteger(sum) ? String(sum) : Number(sum.toFixed(2)).toString()) : '—';
    return {
      id: entry.id,
      name: entry.name,
      result: totalStr,
      breakdown: fullBreakdown,
    };
  });
}

function refreshMergedResults() {
  const merged = mergeSources(loadedSources);
  extractedRows = enrichRowsWithDirectory(merged);
  customMaxGrade = null;
  currentFileMeta =
    loadedSources.length === 1
      ? `${loadedSources[0].title} • ${extractedRows.length} سجل`
      : `${loadedSources.length} ملفات مدمجة • ${extractedRows.length} سجل`;
  currentFilter = watchlist.length > 0 ? 'matched' : 'all';
}

function applyExtractedRows(rows, meta) {
  learnDirectoryFromRows(rows);
  const title = (meta || 'ملف').split(' • ')[0];
  if (!appendMode) {
    loadedSources = [];
  }
  appendMode = false;
  loadedSources.push({ title, rows });
  refreshMergedResults();
}

function renderDirectory() {
  const entries = Object.values(directory).sort((a, b) => a.name.localeCompare(b.name, 'ar'));
  dirCountBadge.textContent = String(entries.length);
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
        <button type="button" class="btn btn-sm ${inFav ? 'btn-primary' : 'btn-outline'}" data-dir-fav="${escapeHtml(item.id)}">
          ${inFav ? '⭐ مفضل' : '☆ أضف'}
        </button>
      </div>
    `;
    })
    .join('') + (filtered.length > 200 ? `<div class="empty-state">يظهر أول 200 من ${filtered.length} — استخدم البحث للوصول السريع.</div>` : '');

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
  savedCountBadge.textContent = `${watchlist.length} محفوظ`;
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
  const id = normalizeDigits(newIdInput.value).trim();
  const name = newNameInput.value.trim();
  const label = newLabelInput.value.trim();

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
  saveJson(STORAGE_WATCHLIST, watchlist);
  newIdInput.value = '';
  newNameInput.value = '';
  newLabelInput.value = '';
  renderWatchlist();
  renderResults();
  showToast('تمت الإضافة للقائمة المحفوظة ✅');
});

bulkAddBtn.addEventListener('click', () => {
  const lines = bulkInput.value
    .split(/\r?\n/)
    .map((l) => l.trim())
    .filter(Boolean);
  if (lines.length === 0) return;

  let added = 0;
  for (const line of lines) {
    const clean = normalizeDigits(line);
    const isNumeric = /^\d{4,}$/.test(clean.replace(/\s+/g, ''));
    watchlist.unshift({
      uid: crypto.randomUUID ? crypto.randomUUID() : String(Date.now() + Math.random() + added),
      id: isNumeric ? clean.replace(/\s+/g, '') : '',
      name: isNumeric ? '' : line,
      label: '',
    });
    added++;
  }
  bulkInput.value = '';
  saveJson(STORAGE_WATCHLIST, watchlist);
  renderWatchlist();
  renderResults();
  showToast(`تمت إضافة ${added} عنصر ✅`);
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
    const data = JSON.parse(await file.text());
    if (!Array.isArray(data)) throw new Error('صيغة غير صالحة');
    watchlist = data;
    saveJson(STORAGE_WATCHLIST, watchlist);
    renderWatchlist();
    renderResults();
    showToast('تم استيراد القائمة بنجاح ✅');
  } catch (err) {
    showToast('فشل استيراد الملف');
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

function renderResults() {
  if (extractedRows.length === 0) {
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

  if (loadedSources.length > 1) {
    sourcesBar.classList.remove('hidden');
    sourcesBar.innerHTML = loadedSources
      .map(
        (s, idx) => `
        <span class="source-chip">
          <span>📄 ${escapeHtml(s.title)} (${s.rows.length})</span>
          <button type="button" data-remove-src="${idx}" title="إزالة">✕</button>
        </span>`
      )
      .join('');
    sourcesBar.querySelectorAll('[data-remove-src]').forEach((btn) => {
      btn.addEventListener('click', () => {
        const idx = Number(btn.dataset.removeSrc);
        loadedSources.splice(idx, 1);
        if (loadedSources.length === 0) {
          extractedRows = [];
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

  function getDisplayName(row) {
    const saved = row.matchedBy?.name || row.matchedBy?.label || '';
    if ((!row.name || row.name === 'بدون اسم') && saved) return saved;
    return row.name || 'بدون اسم';
  }

  const allStats = computeStats(withMatches);
  const maxPossible = allStats ? allStats.maxPossible : null;

  resultsList.innerHTML = visible
    .map((row) => {
      const isSaved = Boolean(row.matchedBy);
      const displayName = getDisplayName(row);
      const badgeText = row.matchedBy?.label || (row.matchedBy?.id && row.matchedBy?.name ? row.matchedBy.name : '');
      const labelHtml = badgeText
        ? `<span class="result-label">⭐ ${escapeHtml(badgeText)}</span>`
        : isSaved
          ? `<span class="result-label">⭐ محفوظ</span>`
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
      const scoreTitle = row.breakdown ? 'المجموع' : 'النتيجة';
      return `
        <div class="result-card ${isSaved ? 'is-saved' : ''}">
          <div class="result-info">
            <div class="result-name">${escapeHtml(displayName)}</div>
            <div class="result-id">ID: ${escapeHtml(row.id)}</div>
            ${labelHtml}
            ${breakdownHtml}
          </div>
          <div class="result-score-box">
            <span class="result-score-label">${scoreTitle}</span>
            <span class="result-score-val">${escapeHtml(row.result)}</span>
            ${evalHtml}
          </div>
        </div>
      `;
    })
    .join('');
}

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

function computeStats(rows) {
  const nums = [];
  for (const r of rows) {
    const clean = normalizeDigits(String(r.result ?? '')).trim();
    if (/^\d+(?:\.\d+)?$/.test(clean)) {
      nums.push(parseFloat(clean));
    }
  }
  if (nums.length === 0) return null;

  const maxFound = Math.max(...nums);
  const minFound = Math.min(...nums);
  const maxPossible = customMaxGrade && customMaxGrade > 0 ? customMaxGrade : detectMaxGrade(maxFound);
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

  const maxFreqCount = Math.max(...freqList.map((f) => f.count));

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
            <div class="dist-bar-fill ${t.cls}" style="width:${pct}%"></div>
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
            <div class="dist-bar-fill tier-vgood" style="width:${barW}%"></div>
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

      <div class="stats-card">
        <h3>📊 نسب التقديرات</h3>
        ${tiersHtml}
      </div>

      <div class="stats-card">
        <h3>🔢 عدد كل درجة (من الأعلى للأقل)</h3>
        <div class="grade-freq-list">${freqHtml}</div>
      </div>
    </div>
  `;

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
      `📊 إحصائيات المادة (${stats.total} طالب | من ${stats.maxPossible})`,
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
    showToast('تم نسخ الإحصائيات للحافظة 📋');
    return;
  }

  const { visible } = getMatchedAndFiltered();
  if (visible.length === 0) {
    showToast('لا توجد نتائج لنسخها');
    return;
  }
  const stats = computeStats(extractedRows);
  const maxPossible = stats ? stats.maxPossible : null;
  const text = visible
    .map((r) => {
      const saved = r.matchedBy?.name || r.matchedBy?.label || '';
      const name = (!r.name || r.name === 'بدون اسم') && saved ? saved : r.name;
      const ev = getGradeEval(r.result, maxPossible);
      const evText = ev ? ` (${ev.pct.toFixed(1)}% - ${ev.tier})` : '';
      return `${name} | ${r.id} | النتيجة: ${r.result}${evText}`;
    })
    .join('\n');
  await navigator.clipboard.writeText(text);
  showToast('تم نسخ النتائج للحافظة 📋');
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
  onProgress?.(`قراءة نص: ${file.name}...`, 50);
  return parseRawText(await file.text());
}

// Multi-file & ZIP Processing
async function handleFiles(fileList) {
  const inputFiles = Array.from(fileList || []);
  if (inputFiles.length === 0) return;

  showAlert('', '');
  setProgress(true, 'جاري تجهيز الملفات...', 5);

  try {
    const queue = [];
    for (const f of inputFiles) {
      if (/\.zip$/i.test(f.name) || f.type === 'application/zip' || f.type === 'application/x-zip-compressed') {
        const inner = await extractFilesFromZip(f, (txt, pct) => setProgress(true, txt, pct));
        queue.push(...inner);
      } else {
        queue.push(f);
      }
    }

    if (queue.length === 0) {
      showAlert('warning', 'لم يتم العثور على ملفات مدعومة (PDF، صور، Excel) داخل الأرشيف.');
      return;
    }

    let totalCount = 0;
    for (let i = 0; i < queue.length; i++) {
      const f = queue[i];
      const prefix = queue.length > 1 ? `[${i + 1}/${queue.length}] ${f.name}: ` : '';
      const rows = await parseSingleFile(f, (txt, pct) => {
        const overall = Math.round(((i + (pct || 0) / 100) / queue.length) * 100);
        setProgress(true, `${prefix}${txt}`, overall);
      });
      if (i > 0) appendMode = true;
      applyExtractedRows(rows, `${f.name} • ${rows.length} سجل`);
      totalCount += rows.length;
    }

    if (totalCount === 0) {
      showAlert(
        'warning',
        'لم يتم العثور على صفوف بيانات واضحة. لو كانت صور أو PDF مصوّر، جرّب إضافة مفتاح Gemini المجاني في الإعدادات للحصول على دقة عالية.'
      );
    } else if (watchlist.length > 0) {
      const { matchedOnly } = getMatchedAndFiltered();
      if (matchedOnly.length === 0) {
        showAlert('info', `تم استخراج ${totalCount} سجل، لكن لم يطابق أي منها القائمة المحفوظة. اضغط "الكل" للبحث يدوياً.`);
      }
    }

    renderResults();
  } catch (err) {
    console.error(err);
    showAlert('error', err.message || 'حدث خطأ أثناء معالجة الملفات.');
  } finally {
    setProgress(false);
  }
}

function handleFile(file) {
  if (file) handleFiles([file]);
}

// Upload Events
pickFileBtn.addEventListener('click', () => fileInput.click());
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
  const msgRows = parseRawText(text);
  applyExtractedRows(msgRows, `رسالة نصية • ${msgRows.length} سجل`);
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
      const clipRows = parseRawText(text);
      applyExtractedRows(clipRows, `نص ملصوق • ${clipRows.length} سجل`);
      renderResults();
      return;
    }
    showToast('الحافظة لا تحتوي على صورة أو نص');
  } catch {
    showToast('استخدم Ctrl+V للصق الصورة مباشرة');
  }
});

// Google Sheets Link Import
async function handleSheetUrl() {
  const url = sheetUrlInput.value.trim();
  if (!url) {
    showToast('الصق رابط Google Sheets أولاً');
    return;
  }
  showAlert('', '');
  setProgress(true, 'جاري الاتصال بـ Google Sheets...', 15);
  try {
    const rows = await parseGoogleSheetUrl(url, (txt, pct) => setProgress(true, txt, pct));
    applyExtractedRows(rows, `Google Sheets • ${rows.length} سجل`);
    if (rows.length === 0) {
      showAlert('warning', 'لم يتم العثور على بيانات في الشيت.');
    }
    renderResults();
  } catch (err) {
    console.error(err);
    showAlert('error', err.message || 'تعذر جلب البيانات من الرابط.');
  } finally {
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
    const payload = {
      version: 1,
      exportedAt: new Date().toISOString(),
      watchlist,
      directory,
      settings,
    };
    const blob = new Blob([JSON.stringify(payload, null, 2)], { type: 'application/json' });
    const url = URL.createObjectURL(blob);
    const a = document.createElement('a');
    a.href = url;
    a.download = 'results-extractor-backup.json';
    a.click();
    URL.revokeObjectURL(url);
    showToast('تم حفظ النسخة الاحتياطية 💾');
  });

  restoreAllBtn?.addEventListener('click', () => restoreAllInput?.click());
  restoreAllInput?.addEventListener('change', async (e) => {
    const file = e.target.files?.[0];
    if (!file) return;
    try {
      const data = JSON.parse(await file.text());
      if (Array.isArray(data.watchlist)) {
        watchlist = data.watchlist;
        saveJson(STORAGE_WATCHLIST, watchlist);
      }
      if (data.directory && typeof data.directory === 'object') {
        directory = data.directory;
        saveJson(STORAGE_DIRECTORY, directory);
      }
      if (data.settings && typeof data.settings === 'object') {
        settings = { ...settings, ...data.settings };
        saveJson(STORAGE_SETTINGS, settings);
        geminiKeyInput.value = settings.geminiKey || '';
        ocrModeSelect.value = settings.ocrMode || 'auto';
        normalizeArabicChk.checked = settings.normalizeArabic !== false;
        partialMatchChk.checked = settings.partialMatch !== false;
      }
      renderWatchlist();
      renderDirectory();
      renderResults();
      showToast('تمت استعادة جميع البيانات بنجاح ✅');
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
    customMaxGrade = null;
    settings = { geminiKey: '', ocrMode: 'auto', normalizeArabic: true, partialMatch: true };
    geminiKeyInput.value = '';
    ocrModeSelect.value = 'auto';
    normalizeArabicChk.checked = true;
    partialMatchChk.checked = true;
    renderWatchlist();
    renderDirectory();
    renderResults();
    showToast('تم حذف جميع البيانات بنجاح 🗑️');
  });
}

// PWA Install & Service Worker
window.addEventListener('beforeinstallprompt', (e) => {
  e.preventDefault();
  deferredInstallPrompt = e;
  installPwaBtn.classList.remove('hidden');
});

installPwaBtn.addEventListener('click', async () => {
  if (!deferredInstallPrompt) return;
  deferredInstallPrompt.prompt();
  await deferredInstallPrompt.userChoice;
  deferredInstallPrompt = null;
  installPwaBtn.classList.add('hidden');
});

if ('serviceWorker' in navigator && location.protocol !== 'file:') {
  navigator.serviceWorker.register('./sw.js').catch(() => {});
}

// Init
renderWatchlist();
renderDirectory();
initSettings();
})();
