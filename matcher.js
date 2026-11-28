/**
 * Arabic & ID normalization + watchlist matching utilities.
 */

const ARABIC_DIGITS = '٠١٢٣٤٥٦٧٨٩';

export function normalizeDigits(str = '') {
  return String(str).replace(/[٠-٩]/g, (d) => String(ARABIC_DIGITS.indexOf(d)));
}

export function normalizeId(str = '') {
  return normalizeDigits(str).replace(/[\s\-_]/g, '').trim();
}

export function normalizeArabic(str = '', normalizeLetters = true) {
  let s = normalizeDigits(String(str)).trim().toLowerCase();
  // Remove Arabic diacritics (tashkeel) and tatweel
  s = s.replace(/[\u064B-\u065F\u0670\u0640]/g, '');
  if (normalizeLetters) {
    s = s
      .replace(/[أإآٱ]/g, 'ا')
      .replace(/ة/g, 'ه')
      .replace(/ى/g, 'ي')
      .replace(/ؤ/g, 'و')
      .replace(/ئ/g, 'ي');
  }
  return s.replace(/\s+/g, ' ').trim();
}

/**
 * Matches extracted rows against the saved watchlist.
 * @param {Array<{id: string, name: string, result: string}>} rows
 * @param {Array<{uid: string, id: string, name: string, label: string}>} watchlist
 * @param {{normalizeArabic: boolean, partialMatch: boolean}} options
 */
export function matchRows(rows, watchlist, options = { normalizeArabic: true, partialMatch: true }) {
  const normList = watchlist.map((item) => ({
    raw: item,
    id: normalizeId(item.id || ''),
    name: normalizeArabic(item.name || '', options.normalizeArabic),
  }));

  return rows.map((row) => {
    const rowId = normalizeId(row.id || '');
    const rowName = normalizeArabic(row.name || '', options.normalizeArabic);

    let matchedItem = null;
    for (const w of normList) {
      if (w.id && rowId && (rowId === w.id || (options.partialMatch && rowId.includes(w.id)))) {
        matchedItem = w.raw;
        break;
      }
      if (w.name && rowName) {
        if (rowName === w.name || (options.partialMatch && rowName.includes(w.name))) {
          matchedItem = w.raw;
          break;
        }
      }
    }

    return {
      ...row,
      matchedBy: matchedItem,
    };
  });
}

/**
 * Filters rows by a live search query (ID or Name).
 */
export function filterByQuery(rows, query, normalizeLetters = true) {
  const qRaw = String(query || '').trim();
  if (!qRaw) return rows;

  const qId = normalizeId(qRaw);
  const qName = normalizeArabic(qRaw, normalizeLetters);

  return rows.filter((row) => {
    const rId = normalizeId(row.id || '');
    const rName = normalizeArabic(row.name || '', normalizeLetters);
    const rLabel = normalizeArabic(row.matchedBy?.label || '', normalizeLetters);
    return (qId && rId.includes(qId)) || rName.includes(qName) || rLabel.includes(qName);
  });
}
