import * as pdfjsLib from 'pdfjs-dist';
import { GateDutyDay, GateDutyMonthRecord } from '../types/gateDuty';

// Configure pdfjs worker for Vite dev & production bundles
let workerConfigured = false;
function ensurePdfWorkerConfigured() {
  if (workerConfigured) return;
  workerConfigured = true;
  try {
    pdfjsLib.GlobalWorkerOptions.workerSrc = new URL(
      'pdfjs-dist/build/pdf.worker.min.mjs',
      import.meta.url
    ).toString();
  } catch {
    // Fallback if bundler URL resolution is unavailable in non-browser test runtimes
  }
}

export interface PdfTextItem {
  str: string;
  x: number;
  y: number;
  width: number;
  height: number;
  page: number;
}

interface PdfRow {
  page: number;
  y: number;
  items: PdfTextItem[];
}

interface TextChunk {
  text: string;
  x: number;
  xEnd: number;
  xCenter: number;
  hasSignature: boolean;
}

interface DateAnchorMatch {
  month: number;
  day: number;
  dayOfWeek: string;
  x: number;
  xEnd: number;
  row: PdfRow;
}

const KOREAN_WEEKDAYS = ['일요일', '월요일', '화요일', '수요일', '목요일', '금요일', '토요일'];

const SCHEDULE_NOTE_KEYWORD_RE =
  /(기말고사|중간고사|지필평가|정기고사|모의고사|학력평가|수능|수능일|성탄절|크리스마스|방학식|개학식|종업식|졸업식|입학식|개교기념일|재량휴업|임시휴업|휴업일|대체공휴일|공휴일|어린이날|현충일|광복절|개천절|한글날|추석|설날|삼일절|부처님오신날|석가탄신일|근로자의날|선거일|현장체험|수학여행|체육대회|축제|단축수업|미실시|실시안함|교문지도\s*없음|휴일)/;

const NON_ROW_FOOTER_RE =
  /(유의사항|지도시간|근무시간|교문지도\s*시간|결재|학교장|교감|학생안전|생활안전|작성자|※)/;

export function normalizeKoreanDayOfWeek(
  rawDow: string | undefined,
  year: number,
  month: number,
  day: number
): string {
  const cleaned = String(rawDow || '').replace(/[()\s]/g, '').trim();
  if (/^[월화수목금토일]요일$/.test(cleaned)) {
    return cleaned;
  }
  if (/^[월화수목금토일]$/.test(cleaned)) {
    return `${cleaned}요일`;
  }
  const dt = new Date(year, month - 1, day);
  if (!Number.isNaN(dt.getTime())) {
    return KOREAN_WEEKDAYS[dt.getDay()] || '평일';
  }
  return '평일';
}

/**
 * Clean a gate duty teacher name from PDF cells:
 * - Removes "(서명)", "( 서명 )", "(인)" and surrounding spaces
 * - Collapses spaces inside Korean names (e.g. "박 건" -> "박건", "이 정 천" -> "이정천")
 * - Turns holiday/placeholder symbols ("․", "·", "-", "•", "∙", "ㆍ", ".", "~", etc.) into ""
 */
export function cleanGateDutyTeacherName(raw: string): string {
  if (!raw) return '';

  let s = String(raw)
    // Remove (서명) / ( 서 명 ) / (인) markers
    .replace(/\(\s*서\s*명\s*\)/g, '')
    .replace(/\(\s*인\s*\)/g, '')
    .replace(/\[\s*서\s*명\s*\]/g, '')
    // Also strip dangling unclosed "(서명" or "서명)" fragments from PDF splits
    .replace(/\(\s*서\s*명?$/g, '')
    .replace(/^서\s*명\s*\)/g, '')
    .trim();

  // Remove pure placeholder symbols for holidays / non-duty slots
  const strippedSymbols = s.replace(/[\s․·•∙ㆍ.,\-–—―~_/\\|:;'"`()[\]{}]+/g, '');
  if (!strippedSymbols) return '';
  if (/^(없음|해당없음|미배정|공백|휴무|휴일)$/.test(strippedSymbols)) return '';

  // Remove leading/trailing stray punctuation
  s = s.replace(/^[\s․·•∙ㆍ.,\-–—―~_/\\|:;]+|[\s․·•∙ㆍ.,\-–—―~_/\\|:;]+$/g, '').trim();
  if (!s) return '';

  // Collapse internal whitespace in Korean names (e.g. "박 건" -> "박건", "김 영 석" -> "김영석")
  if (/^[가-힣](?:\s+[가-힣]){1,4}(?:\s*[A-Za-z])?$/.test(s)) {
    s = s.replace(/\s+/g, '');
  } else {
    s = s.replace(/\s{2,}/g, ' ');
  }

  return s.trim();
}

/**
 * Clean note column text (e.g. "기말고사", "성탄절", "방학식"),
 * stripping holiday placeholder dots/dashes so empty notes stay "".
 */
export function cleanGateDutyNote(raw: string): string {
  if (!raw) return '';
  const cleaned = String(raw)
    .replace(/\(\s*서\s*명\s*\)/g, '')
    .replace(/\s{2,}/g, ' ')
    .trim();

  const strippedSymbols = cleaned.replace(/[\s․·•∙ㆍ.,\-–—―~_/\\|:;'"`]+/g, '');
  if (!strippedSymbols) return '';

  return cleaned.replace(/^[\s․·•∙ㆍ\-–—―~]+|[\s․·•∙ㆍ\-–—―~]+$/g, '').trim();
}

function median(values: number[]): number {
  if (values.length === 0) return 0;
  const sorted = [...values].sort((a, b) => a - b);
  const mid = Math.floor(sorted.length / 2);
  return sorted.length % 2 === 0 ? (sorted[mid - 1] + sorted[mid]) / 2 : sorted[mid];
}

export function extractYearMonthHint(
  fullText: string,
  fileName: string | undefined,
  defaultYear: number,
  defaultMonth: number
): { year: number; month: number; foundMonth: boolean } {
  const sources = [fullText, fileName || ''];
  let year = defaultYear;
  let month = defaultMonth;
  let foundYear = false;
  let foundMonth = false;

  for (const src of sources) {
    if (!src) continue;
    const ymKo = src.match(/(20\d{2})\s*(?:학년도|년)\s*(1[0-2]|0?[1-9])\s*월/);
    if (ymKo) {
      year = parseInt(ymKo[1], 10);
      month = parseInt(ymKo[2], 10);
      return { year, month, foundMonth: true };
    }
    if (!foundYear) {
      const yOnly = src.match(/(20\d{2})\s*(?:학년도|년)/);
      if (yOnly) {
        year = parseInt(yOnly[1], 10);
        foundYear = true;
      }
    }
    if (!foundMonth) {
      const mOnly = src.match(/(?<!\d)(1[0-2]|0?[1-9])\s*월\s*(?:교문|등교|지도|명단|일정)/);
      if (mOnly) {
        month = parseInt(mOnly[1], 10);
        foundMonth = true;
      }
    }
  }

  return { year, month, foundMonth };
}

function groupItemsIntoRows(items: PdfTextItem[]): PdfRow[] {
  if (items.length === 0) return [];
  const heights = items.map((i) => i.height).filter((h) => h > 0);
  const medH = heights.length > 0 ? median(heights) : 10;
  const yTol = Math.max(4.5, Math.min(9.5, medH * 0.55));

  const sorted = [...items].sort((a, b) => {
    if (a.page !== b.page) return a.page - b.page;
    if (Math.abs(b.y - a.y) > yTol) return b.y - a.y;
    return a.x - b.x;
  });

  const rows: PdfRow[] = [];
  for (const item of sorted) {
    const existing = rows.find(
      (r) => r.page === item.page && Math.abs(r.y - item.y) <= yTol
    );
    if (existing) {
      existing.items.push(item);
    } else {
      rows.push({ page: item.page, y: item.y, items: [item] });
    }
  }

  for (const row of rows) {
    row.items.sort((a, b) => a.x - b.x);
  }
  rows.sort((a, b) => (a.page !== b.page ? a.page - b.page : b.y - a.y));
  return rows;
}

/**
 * Find all MM/DD (요일) date anchors within a single row using character-to-item spans
 * so split tokens like ["12", "/", "01", "(화요일)"] are detected reliably.
 */
function findDateAnchorsInRow(row: PdfRow): DateAnchorMatch[] {
  const items = row.items;
  if (items.length === 0) return [];

  let joined = '';
  const charItemIdx: number[] = [];

  for (let i = 0; i < items.length; i++) {
    const cur = items[i];
    if (i > 0) {
      const prev = items[i - 1];
      const gap = cur.x - (prev.x + prev.width);
      if (gap > 1.5) {
        joined += ' ';
        charItemIdx.push(i - 1);
      }
    }
    for (let c = 0; c < cur.str.length; c++) {
      joined += cur.str[c];
      charItemIdx.push(i);
    }
  }

  const matches: DateAnchorMatch[] = [];
  // Match "12/01 (화요일)", "12/01(화)", "12/01", or "12.01(화요일)" / "12-01(화)"
  // Put two-digit alternatives BEFORE single-digit ones and assert (?!\d) so "12/17" never truncates to "12/1".
  const dateRe =
    /(?<![\d년])(1[0-2]|0?[1-9])\s*([\/.\-])\s*(3[01]|[12]\d|0?[1-9])(?!\d)(?:\s*\(\s*([월화수목금토일](?:요일)?)\s*\))?/g;

  let m: RegExpExecArray | null;
  while ((m = dateRe.exec(joined)) !== null) {
    const fullMatch = m[0];
    const sep = m[2];
    const dow = m[4] || '';
    const matchStart = m.index;
    const matchEnd = matchStart + fullMatch.length - 1;

    // Ignore document print timestamps like "2026.12.01" or "2026-12-01" unless followed by weekday
    const prefix = joined.slice(Math.max(0, matchStart - 6), matchStart);
    if (/20\d{2}\s*[.\-\/]\s*$/.test(prefix) && !dow) {
      continue;
    }
    // For "." or "-" separators without weekday, avoid false positives like "1.2" version numbers
    if ((sep === '.' || sep === '-') && !dow) {
      continue;
    }

    const month = parseInt(m[1], 10);
    const day = parseInt(m[3], 10);
    if (month < 1 || month > 12 || day < 1 || day > 31) continue;

    const firstItem = items[charItemIdx[matchStart]];
    const lastItem = items[charItemIdx[Math.min(matchEnd, charItemIdx.length - 1)]];
    if (!firstItem || !lastItem) continue;

    matches.push({
      month,
      day,
      dayOfWeek: dow,
      x: firstItem.x,
      xEnd: lastItem.x + Math.max(lastItem.width, 6),
      row,
    });
  }

  return matches;
}

/**
 * Merge horizontally adjacent PDF items in the non-date region of a row into logical cells.
 * Never merges across a "(서명)" / "(인)" boundary or wide inter-column gaps.
 */
function buildRowCellChunks(items: PdfTextItem[], medianCharHeight: number): TextChunk[] {
  if (items.length === 0) return [];
  const sorted = [...items].sort((a, b) => a.x - b.x);

  // Typical spacing within a single cell ("박" + "건" + "(서명)") is smaller than inter-column gap.
  const sameCellMaxGap = Math.max(12, Math.min(22, medianCharHeight * 1.65));

  const chunks: TextChunk[] = [];
  let current: { items: PdfTextItem[]; text: string; x: number; xEnd: number } | null = null;

  const isPlaceholderOnly = (txt: string) =>
    /^[\s․·•∙ㆍ.,\-–—―~]+$/.test(txt.trim());

  const endsWithSignature = (txt: string) =>
    /\(\s*서\s*명\s*\)\s*$/.test(txt) || /\(\s*인\s*\)\s*$/.test(txt);

  for (const item of sorted) {
    const str = item.str.trim();
    if (!str) continue;
    const itemEnd = item.x + Math.max(item.width, str.length * (item.height || medianCharHeight) * 0.5);

    if (!current) {
      current = { items: [item], text: str, x: item.x, xEnd: itemEnd };
      continue;
    }

    const gap = item.x - current.xEnd;
    const curHasSigEnd = endsWithSignature(current.text);
    const curIsPlaceholder = isPlaceholderOnly(current.text);
    const nextIsPlaceholder = isPlaceholderOnly(str);
    const nextIsSigPart = /^\(?\s*서\s*명\s*\)?$/.test(str) || /^\(?\s*인\s*\)?$/.test(str) || str === '(' || str === ')';

    const shouldMerge =
      !curHasSigEnd &&
      !(curIsPlaceholder && nextIsPlaceholder && gap > 6) &&
      !(curIsPlaceholder && !nextIsPlaceholder && gap > 6) &&
      !(!curIsPlaceholder && nextIsPlaceholder && gap > 6) &&
      (gap <= sameCellMaxGap || (nextIsSigPart && gap <= sameCellMaxGap * 1.45));

    if (shouldMerge) {
      current.text = gap > 1.5 ? `${current.text} ${str}` : `${current.text}${str}`;
      current.xEnd = Math.max(current.xEnd, itemEnd);
      current.items.push(item);
    } else {
      chunks.push({
        text: current.text.trim(),
        x: current.x,
        xEnd: current.xEnd,
        xCenter: (current.x + current.xEnd) / 2,
        hasSignature: /\(\s*서\s*명\s*\)|\(\s*인\s*\)/.test(current.text),
      });
      current = { items: [item], text: str, x: item.x, xEnd: itemEnd };
    }
  }

  if (current) {
    chunks.push({
      text: current.text.trim(),
      x: current.x,
      xEnd: current.xEnd,
      xCenter: (current.x + current.xEnd) / 2,
      hasSignature: /\(\s*서\s*명\s*\)|\(\s*인\s*\)/.test(current.text),
    });
  }

  // If a single chunk accidentally contains two "(서명)" entries (e.g. tight font metrics), split them cleanly
  const finalChunks: TextChunk[] = [];
  for (const ch of chunks) {
    const sigMatches = ch.text.match(/\(\s*서\s*명\s*\)/g);
    if (sigMatches && sigMatches.length >= 2) {
      const parts = ch.text
        .split(/(?<=\(\s*서\s*명\s*\))\s*/)
        .map((p) => p.trim())
        .filter(Boolean);
      const totalWidth = Math.max(ch.xEnd - ch.x, 1);
      const partWidth = totalWidth / parts.length;
      parts.forEach((p, idx) => {
        const px = ch.x + idx * partWidth;
        const pxEnd = px + partWidth;
        finalChunks.push({
          text: p,
          x: px,
          xEnd: pxEnd,
          xCenter: (px + pxEnd) / 2,
          hasSignature: /\(\s*서\s*명\s*\)|\(\s*인\s*\)/.test(p),
        });
      });
    } else {
      finalChunks.push(ch);
    }
  }

  return finalChunks;
}

/**
 * Parse a single half-block (either Left block 1~3주차 or Right block 4~5주차)
 * into GateDutyDay records using column X-coordinate geometry.
 */
function parseHalfBlock(
  halfItems: PdfTextItem[],
  resolvedYear: number
): GateDutyDay[] {
  if (halfItems.length === 0) return [];

  const heights = halfItems.map((i) => i.height).filter((h) => h > 0);
  const medH = heights.length > 0 ? median(heights) : 10;
  const rows = groupItemsIntoRows(halfItems);

  interface ExtractedDateRow {
    anchor: DateAnchorMatch;
    chunks: TextChunk[];
  }

  const dateRows: ExtractedDateRow[] = [];
  let headerNoteX: number | null = null;
  let headerNoteXCenter: number | null = null;

  for (const row of rows) {
    const rowText = row.items.map((i) => i.str).join(' ');
    const anchors = findDateAnchorsInRow(row);
    if (anchors.length > 0) {
      const anchor = anchors[0];
      // Items strictly to the right of the date token
      const rightItems = row.items.filter((i) => i.x >= anchor.xEnd - 2);
      const chunks = buildRowCellChunks(rightItems, medH);
      dateRows.push({ anchor, chunks });
    } else if (dateRows.length === 0 && /(일자|날짜|지도교사|교사|비고)/.test(rowText)) {
      // Detect table header X coordinate for "비고"
      const headerChunks = buildRowCellChunks(row.items, medH);
      for (const hc of headerChunks) {
        if (/(비\s*고|내\s*용|일\s*정|참\s*고|사\s*유)/.test(hc.text)) {
          headerNoteX = hc.x;
          headerNoteXCenter = hc.xCenter;
        }
      }
    }
  }

  if (dateRows.length === 0) return [];

  // Learn column X geometry across all rows in this half-block
  const col1Xs: number[] = [];
  const col1Ends: number[] = [];
  const col1Centers: number[] = [];
  const col2Xs: number[] = [];
  const col2Ends: number[] = [];
  const col2Centers: number[] = [];
  const noteXs: number[] = [];

  for (const dr of dateRows) {
    const sigChunks = dr.chunks.filter((c) => c.hasSignature);
    if (sigChunks.length >= 2) {
      col1Xs.push(sigChunks[0].x);
      col1Ends.push(sigChunks[0].xEnd);
      col1Centers.push(sigChunks[0].xCenter);
      col2Xs.push(sigChunks[1].x);
      col2Ends.push(sigChunks[1].xEnd);
      col2Centers.push(sigChunks[1].xCenter);
      if (dr.chunks.length > 2) {
        const trailing = dr.chunks.filter((c) => c.x > sigChunks[1].xEnd - 2);
        trailing.forEach((tc) => noteXs.push(tc.x));
      }
    } else if (dr.chunks.length >= 2 && !headerNoteX) {
      // Secondary signal when PDF has no "(서명)" labels
      const nonNote = dr.chunks.filter((c) => !SCHEDULE_NOTE_KEYWORD_RE.test(c.text));
      if (nonNote.length >= 2) {
        col1Xs.push(nonNote[0].x);
        col1Ends.push(nonNote[0].xEnd);
        col1Centers.push(nonNote[0].xCenter);
        col2Xs.push(nonNote[1].x);
        col2Ends.push(nonNote[1].xEnd);
        col2Centers.push(nonNote[1].xCenter);
      }
    }
  }

  const col1End = col1Ends.length > 0 ? median(col1Ends) : null;
  const col1Center = col1Centers.length > 0 ? median(col1Centers) : null;
  const col2Start = col2Xs.length > 0 ? median(col2Xs) : null;
  const col2End = col2Ends.length > 0 ? median(col2Ends) : null;
  const col2Center = col2Centers.length > 0 ? median(col2Centers) : null;

  const split12 =
    col1End !== null && col2Start !== null
      ? (col1End + col2Start) / 2
      : col1Center !== null && col2Center !== null
      ? (col1Center + col2Center) / 2
      : null;

  let split2Note: number | null = null;
  if (col2End !== null && headerNoteX !== null && headerNoteX > (col2Center ?? 0)) {
    split2Note = Math.min(headerNoteX - 4, (col2End + headerNoteX) / 2);
  } else if (col2End !== null && noteXs.length > 0) {
    split2Note = (col2End + Math.min(...noteXs)) / 2;
  } else if (headerNoteX !== null) {
    split2Note = headerNoteX - 8;
  } else if (col2End !== null && col1Center !== null && col2Center !== null) {
    split2Note = col2End + Math.max(10, (col2Center - col1Center) * 0.28);
  } else if (headerNoteXCenter !== null) {
    split2Note = headerNoteXCenter - 15;
  }

  const results: GateDutyDay[] = [];

  for (const dr of dateRows) {
    const { month, day, dayOfWeek } = dr.anchor;
    const col1Parts: string[] = [];
    const col2Parts: string[] = [];
    const noteParts: string[] = [];
    let col1HasSig = false;
    let col2HasSig = false;

    if (split12 !== null) {
      for (const ch of dr.chunks) {
        if (
          split2Note !== null &&
          !ch.hasSignature &&
          (ch.x >= split2Note - 2 || ch.xCenter >= split2Note + 4)
        ) {
          noteParts.push(ch.text);
        } else if (ch.xCenter >= split12) {
          col2Parts.push(ch.text);
          if (ch.hasSignature) col2HasSig = true;
        } else {
          col1Parts.push(ch.text);
          if (ch.hasSignature) col1HasSig = true;
        }
      }
    } else {
      // Fallback for tiny tables without enough rows to learn X splits
      dr.chunks.forEach((ch, idx) => {
        if (idx === 0) {
          col1Parts.push(ch.text);
          if (ch.hasSignature) col1HasSig = true;
        } else if (idx === 1) {
          col2Parts.push(ch.text);
          if (ch.hasSignature) col2HasSig = true;
        } else {
          noteParts.push(ch.text);
        }
      });
    }

    const rawCol1 = col1Parts.join(' ').trim();
    const rawCol2 = col2Parts.join(' ').trim();
    const rawNote = noteParts.join(' ').trim();

    let teacher1 = cleanGateDutyTeacherName(rawCol1);
    let teacher2 = cleanGateDutyTeacherName(rawCol2);
    let note = cleanGateDutyNote(rawNote);

    // Semantic guard: if a holiday/exam label (without "(서명)") landed in teacher columns, move it to note
    if (teacher1 && !col1HasSig && SCHEDULE_NOTE_KEYWORD_RE.test(rawCol1)) {
      note = note ? `${cleanGateDutyNote(rawCol1)} ${note}` : cleanGateDutyNote(rawCol1);
      teacher1 = '';
    }
    if (teacher2 && !col2HasSig && SCHEDULE_NOTE_KEYWORD_RE.test(rawCol2)) {
      note = note ? `${cleanGateDutyNote(rawCol2)} ${note}` : cleanGateDutyNote(rawCol2);
      teacher2 = '';
    }

    // Ignore stray footer text if accidentally captured in note
    if (note && NON_ROW_FOOTER_RE.test(note) && note.length > 18) {
      note = '';
    }

    const mPad = String(month).padStart(2, '0');
    const dPad = String(day).padStart(2, '0');
    const dateStr = `${resolvedYear}-${mPad}-${dPad}`;
    const normalizedDow = normalizeKoreanDayOfWeek(dayOfWeek, resolvedYear, month, day);

    results.push({
      id: dateStr,
      date: dateStr,
      month,
      day,
      dayOfWeek: normalizedDow,
      teachers: [teacher1, teacher2].filter(Boolean),
      note,
    });
  }

  return results;
}

/**
 * Pure coordinate-based parser from extracted PdfTextItem[] to GateDutyMonthRecord.
 * Handles left/right 2-column side-by-side layouts as well as single-column tables.
 */
export function parseGateDutyPdfItems(
  items: PdfTextItem[],
  defaultYear: number,
  defaultMonth: number,
  fileName?: string
): GateDutyMonthRecord {
  if (!items || items.length === 0) {
    throw new Error('PDF에서 텍스트를 추출하지 못했습니다. 스캔된 이미지 PDF인지 확인해 주세요.');
  }

  const fullText = items.map((i) => i.str).join(' ');
  const hint = extractYearMonthHint(fullText, fileName, defaultYear, defaultMonth);
  const resolvedYear = hint.year;

  // Group items by page first so each page computes its own Left/Right split X
  const pages = new Map<number, PdfTextItem[]>();
  for (const item of items) {
    if (!item.str || !item.str.trim()) continue;
    const list = pages.get(item.page) || [];
    list.push(item);
    pages.set(item.page, list);
  }

  const allDuties: GateDutyDay[] = [];

  for (const [, pageItems] of Array.from(pages.entries()).sort(([a], [b]) => a - b)) {
    const pageRows = groupItemsIntoRows(pageItems);
    const dateXs: number[] = [];
    const pairedRightXs: number[] = [];

    for (const row of pageRows) {
      const anchors = findDateAnchorsInRow(row);
      anchors.forEach((a) => dateXs.push(a.x));
      if (anchors.length >= 2 && anchors[1].x - anchors[0].x > 110) {
        pairedRightXs.push(anchors[1].x);
      }
    }

    if (dateXs.length === 0) continue;

    // Determine if this page has a left/right 2-column side-by-side structure
    let splitX: number | null = null;
    if (pairedRightXs.length > 0) {
      splitX = median(pairedRightXs) - 8;
    } else {
      const minX = Math.min(...dateXs);
      const maxX = Math.max(...dateXs);
      if (maxX - minX > 120) {
        const midX = (minX + maxX) / 2;
        const rightGroup = dateXs.filter((x) => x >= midX);
        if (rightGroup.length > 0) {
          splitX = Math.min(...rightGroup) - 8;
        }
      }
    }

    if (splitX !== null) {
      const leftItems = pageItems.filter((i) => i.x < splitX!);
      const rightItems = pageItems.filter((i) => i.x >= splitX!);
      allDuties.push(...parseHalfBlock(leftItems, resolvedYear));
      allDuties.push(...parseHalfBlock(rightItems, resolvedYear));
    } else {
      allDuties.push(...parseHalfBlock(pageItems, resolvedYear));
    }
  }

  if (allDuties.length === 0) {
    throw new Error('PDF에서 MM/DD 형식의 교문지도 날짜 일정을 찾지 못했습니다.');
  }

  // Determine dominant month from extracted rows
  const monthCounts = new Map<number, number>();
  for (const d of allDuties) {
    monthCounts.set(d.month, (monthCounts.get(d.month) || 0) + 1);
  }
  let resolvedMonth = hint.foundMonth ? hint.month : defaultMonth;
  let maxCount = 0;
  for (const [m, count] of monthCounts.entries()) {
    if (count > maxCount) {
      maxCount = count;
      resolvedMonth = m;
    }
  }

  // Deduplicate by date (prefer entry with more info) and sort ascending (01 -> 31)
  const byDate = new Map<string, GateDutyDay>();
  for (const duty of allDuties) {
    const existing = byDate.get(duty.date);
    if (!existing) {
      byDate.set(duty.date, duty);
    } else {
      const existingScore = existing.teachers.length * 2 + (existing.note ? 1 : 0);
      const nextScore = duty.teachers.length * 2 + (duty.note ? 1 : 0);
      if (nextScore > existingScore) {
        byDate.set(duty.date, duty);
      }
    }
  }

  const sortedDuties = Array.from(byDate.values()).sort((a, b) => a.date.localeCompare(b.date));
  const yearMonth = `${resolvedYear}-${String(resolvedMonth).padStart(2, '0')}`;

  return {
    yearMonth,
    year: resolvedYear,
    month: resolvedMonth,
    title: `${resolvedYear}년 ${resolvedMonth}월 교문지도`,
    updatedAt: new Date().toISOString(),
    duties: sortedDuties,
  };
}

/**
 * Extract text items with (X, Y) coordinates from a PDF File in the browser using pdfjs-dist
 * and parse them into a normalized GateDutyMonthRecord.
 */
export async function parseGateDutyPdf(
  file: File,
  defaultYear: number,
  defaultMonth: number
): Promise<GateDutyMonthRecord> {
  ensurePdfWorkerConfigured();

  const arrayBuffer = await file.arrayBuffer();
  const loadingTask = pdfjsLib.getDocument({
    data: new Uint8Array(arrayBuffer),
    useSystemFonts: true,
  });

  const pdf = await loadingTask.promise;
  const extractedItems: PdfTextItem[] = [];

  for (let pageNum = 1; pageNum <= pdf.numPages; pageNum++) {
    const page = await pdf.getPage(pageNum);
    const textContent = await page.getTextContent();

    for (const rawItem of textContent.items) {
      if (!('str' in rawItem)) continue;
      const str = rawItem.str;
      if (!str || !str.trim()) continue;

      const transform = rawItem.transform;
      const x = Array.isArray(transform) ? Number(transform[4]) || 0 : 0;
      const y = Array.isArray(transform) ? Number(transform[5]) || 0 : 0;
      const height =
        typeof rawItem.height === 'number' && rawItem.height > 0
          ? rawItem.height
          : Array.isArray(transform)
          ? Math.abs(Number(transform[3]) || 10)
          : 10;
      const width = typeof rawItem.width === 'number' && rawItem.width >= 0 ? rawItem.width : 0;

      extractedItems.push({
        str,
        x,
        y,
        width,
        height,
        page: pageNum,
      });
    }
  }

  try {
    await loadingTask.destroy();
  } catch {
    // Ignore cleanup warning
  }

  return parseGateDutyPdfItems(extractedItems, defaultYear, defaultMonth, file.name);
}
