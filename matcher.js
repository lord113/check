/**
 * Arabic & ID normalization + watchlist matching utilities.
 */
(function (global) {
  const ARABIC_DIGITS = '٠١٢٣٤٥٦٧٨٩';

  function normalizeDigits(str = '') {
    return String(str).replace(/[٠-٩]/g, (d) => String(ARABIC_DIGITS.indexOf(d)));
  }

  function normalizeId(str = '') {
    return normalizeDigits(str).replace(/[\s\-_]/g, '').trim();
  }

  function normalizeArabic(str = '', normalizeLetters = true) {
    let s = normalizeDigits(String(str)).trim().toLowerCase();
    s = s.replace(/[\u064B-\u065F\u0670\u0640]/g, '');
    if (normalizeLetters) {
      s = s
        .replace(/[أإآٱ]/g, 'ا')
        .replace(/[ةە]/g, 'ه')
        .replace(/ى/g, 'ي')
        .replace(/ؤ/g, 'و')
        .replace(/ئ/g, 'ي');
    }
    return s.replace(/\s+/g, ' ').trim();
  }

  function matchRows(rows, watchlist, options = { normalizeArabic: true, partialMatch: true }) {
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
        if (w.id && rowId && rowId !== '—') {
          // When both row and saved entry have an ID, match strictly by ID
          if (rowId === w.id) {
            matchedItem = w.raw;
            break;
          }
        } else if (w.name && rowName) {
          // Match by name when either the saved entry or the scanned row has no ID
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

  function filterByQuery(rows, query, normalizeLetters = true) {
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

  global.REMatcher = {
    normalizeDigits,
    normalizeId,
    normalizeArabic,
    matchRows,
    filterByQuery,
  };
})(window);
