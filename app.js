(function () {
  const { matchRows, filterByQuery, normalizeDigits } = window.REMatcher;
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
const STORAGE_SETTINGS = 're_settings_v1';

// State
let watchlist = loadJson(STORAGE_WATCHLIST, []);
let settings = loadJson(STORAGE_SETTINGS, {
  geminiKey: '',
  ocrMode: 'auto',
  normalizeArabic: true,
  partialMatch: true,
});
let extractedRows = [];
let currentFilter = 'matched'; // 'matched' | 'all'
let currentFileMeta = '';
let deferredInstallPrompt = null;

// DOM Elements
const $ = (id) => document.getElementById(id);
const savedCountBadge = $('savedCountBadge');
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
const matchedCountEl = $('matchedCount');
const allCountEl = $('allCount');
const fileMetaText = $('fileMetaText');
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
document.querySelectorAll('.nav-btn').forEach((btn) => {
  btn.addEventListener('click', () => {
    const target = btn.dataset.tab;
    document.querySelectorAll('.nav-btn').forEach((b) => b.classList.toggle('active', b === btn));
    document.querySelectorAll('.tab-panel').forEach((p) => {
      p.classList.toggle('active', p.id === `tab-${target}`);
    });
  });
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
      return `
        <div class="result-card ${isSaved ? 'is-saved' : ''}">
          <div class="result-info">
            <div class="result-name">${escapeHtml(displayName)}</div>
            <div class="result-id">ID: ${escapeHtml(row.id)}</div>
            ${labelHtml}
          </div>
          <div class="result-score-box">
            <span class="result-score-label">النتيجة</span>
            <span class="result-score-val">${escapeHtml(row.result)}</span>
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

searchInput.addEventListener('input', () => renderResults());

copyResultsBtn.addEventListener('click', async () => {
  const { visible } = getMatchedAndFiltered();
  if (visible.length === 0) {
    showToast('لا توجد نتائج لنسخها');
    return;
  }
  const text = visible
    .map((r) => {
      const saved = r.matchedBy?.name || r.matchedBy?.label || '';
      const name = (!r.name || r.name === 'بدون اسم') && saved ? saved : r.name;
      return `${name} | ${r.id} | النتيجة: ${r.result}`;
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

    const allRows = [];
    for (let i = 0; i < queue.length; i++) {
      const f = queue[i];
      const prefix = queue.length > 1 ? `[${i + 1}/${queue.length}] ${f.name}: ` : '';
      const rows = await parseSingleFile(f, (txt, pct) => {
        const overall = Math.round(((i + (pct || 0) / 100) / queue.length) * 100);
        setProgress(true, `${prefix}${txt}`, overall);
      });
      allRows.push(...rows);
    }

    extractedRows = allRows;
    currentFileMeta =
      queue.length === 1
        ? `${queue[0].name} • ${allRows.length} سجل`
        : `${queue.length} ملفات • ${allRows.length} سجل`;

    currentFilter = watchlist.length > 0 ? 'matched' : 'all';

    if (allRows.length === 0) {
      showAlert(
        'warning',
        'لم يتم العثور على صفوف بيانات واضحة. لو كانت صور أو PDF مصوّر، جرّب إضافة مفتاح Gemini المجاني في الإعدادات للحصول على دقة عالية.'
      );
    } else if (watchlist.length > 0) {
      const { matchedOnly } = getMatchedAndFiltered();
      if (matchedOnly.length === 0) {
        showAlert('info', `تم استخراج ${allRows.length} سجل، لكن لم يطابق أي منها القائمة المحفوظة. اضغط "الكل" للبحث يدوياً.`);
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
  extractedRows = parseRawText(text);
  currentFileMeta = `رسالة نصية • ${extractedRows.length} سجل`;
  currentFilter = watchlist.length > 0 ? 'matched' : 'all';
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
      extractedRows = parseRawText(text);
      currentFileMeta = `نص ملصوق • ${extractedRows.length} سجل`;
      currentFilter = watchlist.length > 0 ? 'matched' : 'all';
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
    extractedRows = rows;
    currentFileMeta = `Google Sheets • ${rows.length} سجل`;
    currentFilter = watchlist.length > 0 ? 'matched' : 'all';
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
initSettings();
})();
