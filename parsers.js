(function (global) {
  const { normalizeDigits } = global.REMatcher;

  function parseRawText(text) {
    const lines = normalizeDigits(text)
      .split(/\r?\n/)
      .map((l) => l.trim())
      .filter((l) => l.length > 2);

    const rows = [];
    for (const rawLine of lines) {
      const hasLongId = /\b\d{6,}\b/.test(rawLine);
      if (!hasLongId) {
        if (/^(id|name|grade|result|quiz|bonus|الاسم|الإلسم|الإسم|الدرجة|النتيجة|الكود|الرقم\s*الجامعي)/i.test(rawLine)) continue;
        if (/(الرقم\s*الجامعي|رقم\s*الجلوس|الإل?سم|الاسم|roll\s*no|bonus|mark|quiz\s*\d)/i.test(rawLine)) continue;
      }

      // Normalize decimal separators: 8٫5 or 8,5 or "8 . 5" -> 8.5
      const line = rawLine
        .replace(/(\d)\s*[٫,]\s*(\d)/g, '$1.$2')
        .replace(/(\d)\s+\.\s+(\d)/g, '$1.$2');

      const numMatches = [...line.matchAll(/\b\d+(?:\.\d+)?\b/g)].map((m) => m[0]);
      if (numMatches.length === 0) continue;

      let id = '';
      let result = '';

      // IDs are always integers (no decimal point) with >= 5 digits
      const intCandidates = numMatches.filter((n) => !n.includes('.') && n.length >= 5);
      if (intCandidates.length > 0) {
        id = [...intCandidates].sort((a, b) => b.length - a.length)[0];
        const remainingNums = numMatches.filter((n) => n !== id);
        if (remainingNums.length > 0) {
          result = remainingNums[remainingNums.length - 1];
        }
      } else if (numMatches.length >= 2) {
        id = numMatches[0];
        result = numMatches[numMatches.length - 1];
      } else {
        result = numMatches[0];
      }

      let name = line;
      if (id) name = name.replace(id, ' ');
      if (result) {
        const idx = name.lastIndexOf(result);
        if (idx !== -1) {
          name = name.slice(0, idx) + ' ' + name.slice(idx + result.length);
        }
      }
      name = name.replace(/[|،,;:\[\]()]+/g, ' ').replace(/\s+/g, ' ').trim();

      if (id || name) {
        rows.push({
          id: id || '—',
          name: name || 'بدون اسم',
          result: result || '—',
        });
      }
    }
    return rows;
  }

  async function parseExcelOrCsv(file) {
    if (!window.XLSX) {
      throw new Error('مكتبة Excel لم تُحمّل بعد، تأكد من الاتصال بالإنترنت وأعد المحاولة.');
    }
    const buffer = await file.arrayBuffer();
    const workbook = window.XLSX.read(buffer, { type: 'array' });
    const rows = [];

    for (const sheetName of workbook.SheetNames) {
      const sheet = workbook.Sheets[sheetName];
      const matrix = window.XLSX.utils.sheet_to_json(sheet, { header: 1, defval: '' });
      if (!matrix || matrix.length === 0) continue;

      let startIdx = 0;
      let idCol = -1;
      let nameCol = -1;
      let resCol = -1;

      const firstRow = matrix[0].map((c) => String(c).trim().toLowerCase());
      firstRow.forEach((cell, idx) => {
        if (/(^id$|roll|code|كود|رقم|جلوس)/i.test(cell)) idCol = idx;
        else if (/(name|اسم|الاسم|طالب)/i.test(cell)) nameCol = idx;
        else if (/(result|grade|score|mark|total|midterm|final|quiz|exam|degree|نتيجة|النتيجة|درجة|الدرجة|مجموع|تقدير|ميدتيرم)/i.test(cell)) resCol = idx;
      });

      if (idCol !== -1 && resCol === -1 && nameCol === -1 && firstRow.length === 2) {
        resCol = idCol === 0 ? 1 : 0;
      }

      if (idCol !== -1 || nameCol !== -1 || resCol !== -1) {
        startIdx = 1;
      }

      for (let i = startIdx; i < matrix.length; i++) {
        const cells = matrix[i].map((c) => normalizeDigits(String(c ?? '').trim())).filter(Boolean);
        if (cells.length === 0) continue;

        if (startIdx === 1 && (idCol !== -1 || nameCol !== -1)) {
          const raw = matrix[i];
          rows.push({
            id: idCol !== -1 ? normalizeDigits(String(raw[idCol] ?? '').trim()) || '—' : '—',
            name: nameCol !== -1 ? String(raw[nameCol] ?? '').trim() || 'بدون اسم' : 'بدون اسم',
            result: resCol !== -1 ? normalizeDigits(String(raw[resCol] ?? '').trim()) || '—' : '—',
          });
        } else {
          const parsed = parseRawText(cells.join('   '));
          rows.push(...parsed);
        }
      }
    }
    return rows;
  }

  async function parsePdf(file, onProgress, imageOcrFn) {
    onProgress?.('جاري تحميل قارئ PDF...', 10);
    const pdfjsLib = await import('https://cdn.jsdelivr.net/npm/pdfjs-dist@4.4.168/build/pdf.min.mjs');
    pdfjsLib.GlobalWorkerOptions.workerSrc =
      'https://cdn.jsdelivr.net/npm/pdfjs-dist@4.4.168/build/pdf.worker.min.mjs';

    const buffer = await file.arrayBuffer();
    const pdf = await pdfjsLib.getDocument({ data: buffer }).promise;
    const allRows = [];
    let totalTextChars = 0;

    for (let p = 1; p <= pdf.numPages; p++) {
      onProgress?.(`قراءة صفحة ${p} من ${pdf.numPages}...`, Math.round((p / pdf.numPages) * 60));
      const page = await pdf.getPage(p);
      const content = await page.getTextContent();

      const linesMap = [];
      for (const item of content.items) {
        const str = (item.str || '').trim();
        if (!str) continue;
        totalTextChars += str.length;
        const x = item.transform[4];
        const y = item.transform[5];
        let group = linesMap.find((g) => Math.abs(g.y - y) <= 4);
        if (!group) {
          group = { y, items: [] };
          linesMap.push(group);
        }
        group.items.push({ x, str, w: item.width || 0 });
      }

      linesMap.sort((a, b) => b.y - a.y);
      const pageLines = linesMap.map((g) => {
        const hasArabic = g.items.some((i) => /[\u0600-\u06FF]/.test(i.str));
        // First sort left-to-right to deduplicate fake-bold and merge split numeric/ASCII tokens
        g.items.sort((a, b) => a.x - b.x);
        const merged = [];
        for (const item of g.items) {
          const prev = merged[merged.length - 1];
          if (prev && prev.str === item.str && Math.abs(prev.x - item.x) < 3) continue;
          const prevEnd = prev ? prev.x + (prev.w || 0) : -999;
          const gap = item.x - prevEnd;
          // Merge adjacent digit/ASCII chunks that belong to the same ID or decimal number
          const bothNumLike = prev && /^[\d.,]+$/.test(prev.str) && /^[\d.,]+$/.test(item.str);
          if (prev && bothNumLike && gap >= -2 && gap < 10) {
            prev.str = prev.str + item.str;
            prev.w = (item.x + (item.w || 0)) - prev.x;
            continue;
          }
          merged.push({ ...item });
        }

        // Arabic PDFs store items visually left-to-right; sort right-to-left for Arabic lines
        merged.sort((a, b) => (hasArabic ? b.x - a.x : a.x - b.x));
        let joined = merged.map((i) => i.str).join(' ');
        if (hasArabic) {
          // Fix common Arabic PDF ligature inversions
          joined = joined
            .replace(/(^|\s)هللا(\s|$)/g, '$1الله$2')
            .replace(/(^|\s)عالء(\s|$)/g, '$1علاء$2')
            .replace(/(^|\s)بالل(\s|$)/g, '$1بلال$2')
            .replace(/الإلسم/g, 'الاسم');
          // Collapse exact repeated-half phrases (e.g. "ابراهيم فرج الله ابراهيم فرج الله")
          const words = joined.trim().split(/\s+/);
          if (words.length >= 4 && words.length % 2 === 0) {
            const half = words.length / 2;
            if (words.slice(0, half).join(' ') === words.slice(half).join(' ')) {
              joined = words.slice(0, half).join(' ');
            }
          }
        }
        return joined;
      });

      allRows.push(...parseRawText(pageLines.join('\n')));
    }

    if (totalTextChars < 25 && imageOcrFn) {
      onProgress?.('ملف PDF مصوّر — جاري التحويل للقراءة البصرية (OCR)...', 65);
      const ocrRows = [];
      for (let p = 1; p <= pdf.numPages; p++) {
        onProgress?.(`تحليل صورة صفحة ${p} من ${pdf.numPages}...`, 65 + Math.round((p / pdf.numPages) * 30));
        const page = await pdf.getPage(p);
        const viewport = page.getViewport({ scale: 2.0 });
        const canvas = document.createElement('canvas');
        canvas.width = viewport.width;
        canvas.height = viewport.height;
        const ctx = canvas.getContext('2d');
        await page.render({ canvasContext: ctx, viewport }).promise;

        const blob = await new Promise((res) => canvas.toBlob(res, 'image/png'));
        const imgFile = new File([blob], `page-${p}.png`, { type: 'image/png' });
        const pageRows = await imageOcrFn(imgFile);
        ocrRows.push(...pageRows);
      }
      return ocrRows;
    }

    return allRows;
  }

  function fileToBase64(file) {
    return new Promise((resolve, reject) => {
      const reader = new FileReader();
      reader.onload = () => {
        const result = String(reader.result || '');
        resolve(result.split(',')[1] || '');
      };
      reader.onerror = reject;
      reader.readAsDataURL(file);
    });
  }

  async function parseImageWithGemini(file, apiKey, onProgress) {
    onProgress?.('جاري إرسال الصورة لـ Gemini Vision...', 30);
    const base64 = await fileToBase64(file);
    const mimeType = file.type || 'image/png';

    const prompt = `Extract all student/person data rows from this image table.
Return ONLY a valid JSON array of objects, with no markdown fences and no extra text.
Each object must have exactly these 3 string fields:
- "id": the ID number / code (or "—" if missing)
- "name": the full name (keep Arabic spelling exact)
- "result": the grade / score / result (or "—" if missing)
Example: [{"id":"20257505915","name":"هنا محمد صالح حسن علي","result":"9"}]`;

    const url = `https://generativelanguage.googleapis.com/v1beta/models/gemini-2.5-flash:generateContent?key=${encodeURIComponent(apiKey)}`;
    const res = await fetch(url, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        contents: [
          {
            parts: [
              { text: prompt },
              { inline_data: { mime_type: mimeType, data: base64 } },
            ],
          },
        ],
        generationConfig: {
          temperature: 0,
          responseMimeType: 'application/json',
        },
      }),
    });

    if (!res.ok) {
      const errText = await res.text();
      throw new Error(`خطأ من Gemini API (${res.status}): ${errText.slice(0, 180)}`);
    }

    onProgress?.('جاري تحليل النتائج...', 85);
    const data = await res.json();
    const rawText = data?.candidates?.[0]?.content?.parts?.[0]?.text || '[]';
    const cleaned = rawText.replace(/```json|```/gi, '').trim();
    const parsed = JSON.parse(cleaned);
    if (!Array.isArray(parsed)) return [];

    return parsed.map((r) => ({
      id: normalizeDigits(String(r.id ?? '—')).trim() || '—',
      name: String(r.name ?? 'بدون اسم').trim() || 'بدون اسم',
      result: normalizeDigits(String(r.result ?? '—')).trim() || '—',
    }));
  }

  async function preprocessImageForOcr(file) {
    const img = await new Promise((resolve, reject) => {
      const url = URL.createObjectURL(file);
      const el = new Image();
      el.onload = () => {
        URL.revokeObjectURL(url);
        resolve(el);
      };
      el.onerror = (e) => {
        URL.revokeObjectURL(url);
        reject(e);
      };
      el.src = url;
    });

    const scale = img.width < 1200 ? 2 : 1;
    const canvas = document.createElement('canvas');
    canvas.width = img.width * scale;
    canvas.height = img.height * scale;
    const ctx = canvas.getContext('2d');
    ctx.filter = 'grayscale(100%) contrast(140%)';
    ctx.drawImage(img, 0, 0, canvas.width, canvas.height);

    return new Promise((resolve) => canvas.toBlob(resolve, 'image/png'));
  }

  async function parseImageWithTesseract(file, onProgress) {
    onProgress?.('جاري تجهيز الصورة للقراءة المحلية...', 15);
    if (!window.Tesseract) {
      await new Promise((resolve, reject) => {
        const s = document.createElement('script');
        s.src = 'https://cdn.jsdelivr.net/npm/tesseract.js@5/dist/tesseract.min.js';
        s.onload = resolve;
        s.onerror = () => reject(new Error('تعذر تحميل مكتبة OCR المحلية.'));
        document.head.appendChild(s);
      });
    }

    const processedBlob = await preprocessImageForOcr(file);
    onProgress?.('جاري قراءة النص من الصورة (قد يستغرق ثوانٍ)...', 30);

    const worker = await window.Tesseract.createWorker('ara+eng', 1, {
      logger: (m) => {
        if (m.status === 'recognizing text' && typeof m.progress === 'number') {
          onProgress?.('جاري استخراج النص...', 30 + Math.round(m.progress * 65));
        }
      },
    });

    try {
      const { data } = await worker.recognize(processedBlob);
      return parseRawText(data.text || '');
    } finally {
      await worker.terminate();
    }
  }

  /**
   * Fetch and parse a public/view-only Google Sheets link directly via CSV export.
   */
  async function parseGoogleSheetUrl(url, onProgress) {
    if (/drive\.google\.com\/drive\/folders\//i.test(String(url))) {
      throw new Error(
        'روابط مجلدات Google Drive لا يمكن سحبها مباشرة من المتصفح بسبب قيود Google. اضغط Download على المجلد في Drive ليُحمّل كملف ZIP ثم ارفع الـ ZIP هنا مباشرة (أو ارفع ملفات الـ PDF كلها معاً).'
      );
    }
    const match = String(url).match(/\/spreadsheets\/d\/([a-zA-Z0-9_-]+)/);
    if (!match) {
      throw new Error('الرابط غير صالح. تأكد إنه رابط Google Sheets مثل: docs.google.com/spreadsheets/d/...');
    }
    const sheetId = match[1];
    const gidMatch = String(url).match(/[?&#]gid=(\d+)/);
    const gid = gidMatch ? gidMatch[1] : '0';

    onProgress?.('جاري سحب البيانات من Google Sheets...', 35);
    const csvUrl = `https://docs.google.com/spreadsheets/d/${sheetId}/gviz/tq?tqx=out:csv&gid=${gid}`;
    const res = await fetch(csvUrl);
    if (!res.ok) {
      throw new Error('تعذر فتح الشيت. تأكد إن صلاحية الرابط "أي شخص لديه الرابط" أو نزّل الملف كـ Excel/CSV.');
    }
    const csvText = await res.text();
    if (csvText.trim().startsWith('<!DOCTYPE html') || csvText.includes('accounts.google.com')) {
      throw new Error('الشيت خاص ويتطلب تسجيل دخول. نزّله من File -> Download -> Excel (.xlsx) وارفعه هنا.');
    }

    const csvFile = new File([csvText], 'google-sheet.csv', { type: 'text/csv' });
    return await parseExcelOrCsv(csvFile);
  }

  /**
   * Extract supported files from a .zip archive using JSZip.
   */
  async function extractFilesFromZip(zipFile, onProgress) {
    onProgress?.('جاري فك ضغط ملف ZIP...', 10);
    if (!window.JSZip) {
      await new Promise((resolve, reject) => {
        const s = document.createElement('script');
        s.src = 'https://cdn.jsdelivr.net/npm/jszip@3.10.1/dist/jszip.min.js';
        s.onload = resolve;
        s.onerror = () => reject(new Error('تعذر تحميل مكتبة فك الضغط ZIP.'));
        document.head.appendChild(s);
      });
    }
    const zip = await window.JSZip.loadAsync(await zipFile.arrayBuffer());
    const extracted = [];
    const supportedRe = /\.(pdf|png|jpg|jpeg|webp|bmp|xlsx|xls|csv|txt)$/i;

    for (const [name, entry] of Object.entries(zip.files)) {
      if (entry.dir || !supportedRe.test(name) || name.startsWith('__MACOSX/')) continue;
      const blob = await entry.async('blob');
      const shortName = name.split('/').pop();
      const ext = (shortName.split('.').pop() || '').toLowerCase();
      const mimeMap = {
        pdf: 'application/pdf',
        png: 'image/png',
        jpg: 'image/jpeg',
        jpeg: 'image/jpeg',
        webp: 'image/webp',
        csv: 'text/csv',
        txt: 'text/plain',
      };
      extracted.push(new File([blob], shortName, { type: mimeMap[ext] || '' }));
    }
    return extracted;
  }

  global.REParsers = {
    parseRawText,
    parseExcelOrCsv,
    parsePdf,
    parseImageWithGemini,
    parseImageWithTesseract,
    parseGoogleSheetUrl,
    extractFilesFromZip,
  };
})(window);
