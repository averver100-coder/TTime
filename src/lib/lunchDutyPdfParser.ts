import * as pdfjsLib from 'pdfjs-dist';
import { LunchDutyDay, LunchDutyMonthRecord } from '../types/lunchDuty';
import {
  cleanGateDutyTeacherName,
  cleanGateDutyNote,
  normalizeKoreanDayOfWeek,
  type PdfTextItem,
} from './gateDutyPdfParser';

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
    // Fallback if bundler URL resolution is unavailable in non-browser runtimes
  }
}

interface PdfRow {
  page: number;
  y: number;
  items: PdfTextItem[];
}

type LunchRoleKey = 'grade3' | 'grade2' | 'grade1' | 'general';

const WEEKDAY_NAMES = ['월요일', '화요일', '수요일', '목요일', '금요일'] as const;

const LUNCH_SCHEDULE_NOTE_RE =
  /(기말고사|중간고사|지필평가|정기고사|모의고사|학력평가|수능|수능일|성탄절|크리스마스|방학식|개학식|종업식|졸업식|입학식|개교기념일|재량휴업|임시휴업|휴업일|대체공휴일|공휴일|어린이날|현충일|광복절|개천절|한글날|추석|설날|삼일절|부처님오신날|석가탄신일|근로자의날|선거일|현장체험|수학여행|체육대회|축제|단축수업|미실시|실시안함|급식\s*없음|급식\s*미실시|휴일|방학|보충수업|자율휴업)/;

const FOOTER_NOISE_RE =
  /(유의사항|지도시간|근무시간|급식지도\s*유의|협조사항|결재란|학생안전부|생활안전부|작성자\s*:|※)/;

function median(values: number[]): number {
  if (values.length === 0) return 0;
  const sorted = [...values].sort((a, b) => a - b);
  const mid = Math.floor(sorted.length / 2);
  return sorted.length % 2 === 0 ? (sorted[mid - 1] + sorted[mid]) / 2 : sorted[mid];
}

export function cleanLunchDutyTeacherName(raw: string): string {
  return cleanGateDutyTeacherName(raw);
}

export function extractLunchYearMonthHint(
  fullText: string,
  fileName: string | undefined,
  defaultYear: number,
  defaultMonth: number
): { year: number; month: number; foundYear: boolean; foundMonth: boolean } {
  const sources = [fullText, fileName || ''];
  let year = defaultYear;
  let month = defaultMonth;
  let foundYear = false;
  let foundMonth = false;

  for (const src of sources) {
    if (!src) continue;
    // Matches "2026학년도 12월", "2026년 12월", "2026_12월", "2026-12월", "2026. 12월"
    const ymMatch = src.match(/(20\d{2})\s*(?:학년도|년|[_\-.])\s*(1[0-2]|0?[1-9])\s*월/);
    if (ymMatch) {
      return {
        year: parseInt(ymMatch[1], 10),
        month: parseInt(ymMatch[2], 10),
        foundYear: true,
        foundMonth: true,
      };
    }
    if (!foundYear) {
      const yMatch = src.match(/(20\d{2})\s*(?:학년도|년|[_\-.])/);
      if (yMatch) {
        year = parseInt(yMatch[1], 10);
        foundYear = true;
      }
    }
    if (!foundMonth) {
      const mMatch = src.match(/(?<!\d)(1[0-2]|0?[1-9])\s*월\s*(?:급식|중식|감독|지도|배정|명단)/);
      if (mMatch) {
        month = parseInt(mMatch[1], 10);
        foundMonth = true;
      }
    }
  }

  return { year, month, foundYear, foundMonth };
}

function getItemCenterX(item: PdfTextItem, fallbackCharW: number): number {
  const w = item.width > 0 ? item.width : Math.max(item.str.trim().length * fallbackCharW, 6);
  return item.x + w / 2;
}

function getItemEndX(item: PdfTextItem, fallbackCharW: number): number {
  const w = item.width > 0 ? item.width : Math.max(item.str.trim().length * fallbackCharW, 6);
  return item.x + w;
}

function groupItemsIntoRows(items: PdfTextItem[], yTolerance?: number): PdfRow[] {
  if (items.length === 0) return [];
  const heights = items.map((i) => i.height).filter((h) => h > 0);
  const medH = heights.length > 0 ? median(heights) : 10;
  const yTol = yTolerance ?? Math.max(4, Math.min(8.5, medH * 0.5));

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

function joinRowItems(items: PdfTextItem[], fallbackCharW: number): string {
  const sorted = [...items].sort((a, b) => a.x - b.x);
  let out = '';
  for (let i = 0; i < sorted.length; i++) {
    const cur = sorted[i];
    const txt = cur.str.trim();
    if (!txt) continue;
    if (out.length > 0) {
      const prev = sorted[i - 1];
      const gap = cur.x - getItemEndX(prev, fallbackCharW);
      out += gap > 1.5 ? ` ${txt}` : txt;
    } else {
      out = txt;
    }
  }
  return out.trim();
}

function detectWeekdayHeaderColumns(
  rows: PdfRow[],
  fallbackCharW: number
): {
  headerY: number;
  colCenters: [number, number, number, number, number];
  colBounds: Array<{ minX: number; maxX: number }>;
  monLeftBound: number;
} | null {
  const weekdayPatterns = [
    /^월(?:요일)?$/,
    /^화(?:요일)?$/,
    /^수(?:요일)?$/,
    /^목(?:요일)?$/,
    /^금(?:요일)?$/,
  ];

  for (const row of rows) {
    // Merge closely spaced characters on header row (e.g. "월" "요" "일" -> "월요일")
    const merged: Array<{ text: string; x: number; xEnd: number; xCenter: number }> = [];
    for (const item of row.items) {
      const s = item.str.trim();
      if (!s) continue;
      const xEnd = getItemEndX(item, fallbackCharW);
      const last = merged[merged.length - 1];
      if (last && item.x - last.xEnd <= 14) {
        last.text = `${last.text}${s}`;
        last.xEnd = Math.max(last.xEnd, xEnd);
        last.xCenter = (last.x + last.xEnd) / 2;
      } else {
        merged.push({ text: s, x: item.x, xEnd, xCenter: (item.x + xEnd) / 2 });
      }
    }

    const found: Array<number | null> = [null, null, null, null, null];
    let labelHeaderEndX: number | null = null;

    for (const cell of merged) {
      const compact = cell.text.replace(/\s+/g, '');
      if (/(감독\s*시간|시간|구분|요일)/.test(compact) && !/^[월화수목금]요일$/.test(compact)) {
        labelHeaderEndX = cell.xEnd;
      }
      for (let d = 0; d < 5; d++) {
        if (found[d] === null && weekdayPatterns[d].test(compact)) {
          found[d] = cell.xCenter;
        }
      }
    }

    const foundIndices = found
      .map((val, idx) => (val !== null ? idx : -1))
      .filter((idx) => idx !== -1);

    if (foundIndices.length >= 3) {
      // Interpolate any missing weekday center linearly
      const firstIdx = foundIndices[0];
      const lastIdx = foundIndices[foundIndices.length - 1];
      const step =
        lastIdx > firstIdx
          ? ((found[lastIdx] as number) - (found[firstIdx] as number)) / (lastIdx - firstIdx)
          : 90;

      const colCenters = [0, 1, 2, 3, 4].map((idx) => {
        if (found[idx] !== null) return found[idx] as number;
        return (found[firstIdx] as number) + (idx - firstIdx) * step;
      }) as [number, number, number, number, number];

      // Strictly increasing sanity check
      if (colCenters[4] <= colCenters[0]) continue;

      const defaultMonLeft = colCenters[0] - step * 0.5;
      const monLeftBound =
        labelHeaderEndX !== null && labelHeaderEndX < colCenters[0] - 8
          ? Math.min(
              colCenters[0] - step * 0.32,
              Math.max(labelHeaderEndX + 2, (labelHeaderEndX + (colCenters[0] - step * 0.25)) / 2)
            )
          : defaultMonLeft;

      const colBounds: Array<{ minX: number; maxX: number }> = [];
      for (let d = 0; d < 5; d++) {
        const minX = d === 0 ? monLeftBound : (colCenters[d - 1] + colCenters[d]) / 2;
        const maxX = d === 4 ? Infinity : (colCenters[d] + colCenters[d + 1]) / 2;
        colBounds.push({ minX, maxX });
      }

      return {
        headerY: row.y,
        colCenters,
        colBounds,
        monLeftBound,
      };
    }
  }

  return null;
}

/**
 * Parse a cell text on a candidate week date-header row to extract day number (1..31)
 * and any inline note written beside the day number (e.g. "25 성탄절" or "12/25(성탄절)").
 */
function parseCalendarDayNumberCell(
  cellText: string,
  expectedMonth: number
): { day: number; inlineNote: string } | null {
  const cleaned = cellText.trim();
  if (!cleaned) return null;

  // Reject time ranges like "12:20~12:40" or signature strings
  if (/\d{1,2}\s*:\s*\d{2}/.test(cleaned) || /\(\s*서\s*명\s*\)/.test(cleaned)) {
    return null;
  }

  // Case 1: Pure day number like "1", "01", "15", "31일"
  const pureMatch = cleaned.match(/^(3[01]|[12]\d|0?[1-9])\s*일?$/);
  if (pureMatch) {
    return { day: parseInt(pureMatch[1], 10), inlineNote: '' };
  }

  // Case 2: Month/Day like "12/01", "12.1", "12월 1일"
  const mdMatch = cleaned.match(
    /^(1[0-2]|0?[1-9])\s*(?:[\/.\-]|월\s*)\s*(3[01]|[12]\d|0?[1-9])\s*일?(?:\s*\([월화수목금토일](?:요일)?\))?(.*)$/
  );
  if (mdMatch) {
    const m = parseInt(mdMatch[1], 10);
    const d = parseInt(mdMatch[2], 10);
    if (m === expectedMonth) {
      return { day: d, inlineNote: cleanGateDutyNote(mdMatch[3] || '') };
    }
  }

  // Case 3: Day number followed by short holiday/event label on the same header strip e.g. "25 성탄절" or "31 (방학식)"
  const dayWithNote = cleaned.match(/^(3[01]|[12]\d|0?[1-9])\s*일?\s+(.+)$/);
  if (dayWithNote) {
    const rest = dayWithNote[2].trim();
    if (LUNCH_SCHEDULE_NOTE_RE.test(rest) || /^\([^)]+\)$/.test(rest)) {
      const strippedNote = rest.replace(/^\((.*)\)$/, '$1').trim();
      return {
        day: parseInt(dayWithNote[1], 10),
        inlineNote: cleanGateDutyNote(strippedNote),
      };
    }
  }

  return null;
}

function classifyRoleLabel(text: string): LunchRoleKey | null {
  const compact = text.replace(/\s+/g, '');
  if (!compact) return null;

  // 1) 12:20~12:40 -> 3학년
  if (/12\s*:\s*20|12\s*:\s*2[0-5]\s*[~\-–∼]/.test(compact) || compact.includes('3학년')) {
    return 'grade3';
  }
  // 2) 12:40~13:00 -> 2학년
  if (/12\s*:\s*40|12\s*:\s*4[0-5]\s*[~\-–∼]/.test(compact) || compact.includes('2학년')) {
    return 'grade2';
  }
  // 3) 13:00~13:20 -> 1학년
  if (/13\s*:\s*00|1\s*:\s*00\s*[~\-–∼]/.test(compact) || compact.includes('1학년')) {
    return 'grade1';
  }
  // 4) 총괄지도 -> 총괄지도
  if (compact.includes('총괄')) {
    return 'general';
  }
  return null;
}

/**
 * Pure coordinate-based parser from extracted PdfTextItem[] to LunchDutyMonthRecord.
 * Parses 5-column (월~금) weekly calendar lunch-duty schedules with 4 time-slot rows per week.
 */
export function parseLunchDutyPdfItems(
  items: PdfTextItem[],
  defaultYear: number,
  defaultMonth: number,
  fileName?: string
): LunchDutyMonthRecord {
  if (!items || items.length === 0) {
    throw new Error('PDF에서 텍스트를 추출하지 못했습니다. 스캔된 이미지 PDF인지 확인해 주세요.');
  }

  const fullText = items.map((i) => i.str).join(' ');
  const hint = extractLunchYearMonthHint(fullText, fileName, defaultYear, defaultMonth);
  const resolvedYear = hint.year;
  const resolvedMonth = hint.month;
  const daysInMonth = new Date(resolvedYear, resolvedMonth, 0).getDate();

  const pages = new Map<number, PdfTextItem[]>();
  for (const item of items) {
    if (!item.str || !item.str.trim()) continue;
    const list = pages.get(item.page) || [];
    list.push(item);
    pages.set(item.page, list);
  }

  const dutyByDate = new Map<string, LunchDutyDay>();
  let lastHeaderLayout: {
    colBounds: Array<{ minX: number; maxX: number }>;
    monLeftBound: number;
  } | null = null;

  for (const [, pageItems] of Array.from(pages.entries()).sort(([a], [b]) => a - b)) {
    const heights = pageItems.map((i) => i.height).filter((h) => h > 0);
    const medH = heights.length > 0 ? median(heights) : 10;
    const fallbackCharW = Math.max(4, medH * 0.55);

    const rows = groupItemsIntoRows(pageItems);
    const detectedHeader = detectWeekdayHeaderColumns(rows, fallbackCharW);
    if (detectedHeader) {
      lastHeaderLayout = {
        colBounds: detectedHeader.colBounds,
        monLeftBound: detectedHeader.monLeftBound,
      };
    }

    const activeLayout = detectedHeader
      ? {
          headerY: detectedHeader.headerY,
          colBounds: detectedHeader.colBounds,
          monLeftBound: detectedHeader.monLeftBound,
        }
      : lastHeaderLayout
      ? {
          headerY: Infinity,
          colBounds: lastHeaderLayout.colBounds,
          monLeftBound: lastHeaderLayout.monLeftBound,
        }
      : null;

    if (!activeLayout) continue;

    const { headerY, colBounds, monLeftBound } = activeLayout;
    const bodyRows = rows.filter((r) => r.y < headerY - 4);

    // 1. Identify week date-header rows (each contains 1..5 valid calendar dates aligned with Mon..Fri)
    interface WeekDateRow {
      y: number;
      daysByCol: Map<number, { day: number; inlineNote: string }>;
    }

    const weekDateRows: WeekDateRow[] = [];

    for (const row of bodyRows) {
      // Skip rows that clearly belong to teacher-signature or time-slot label rows
      const leftText = joinRowItems(
        row.items.filter((i) => getItemCenterX(i, fallbackCharW) < monLeftBound),
        fallbackCharW
      );
      if (classifyRoleLabel(leftText)) continue;

      const rowFullText = row.items.map((i) => i.str).join(' ');
      if (/\(\s*서\s*명\s*\)/.test(rowFullText)) continue;

      const daysByCol = new Map<number, { day: number; inlineNote: string }>();

      for (let d = 0; d < 5; d++) {
        const colItems = row.items.filter((i) => {
          const cx = getItemCenterX(i, fallbackCharW);
          return cx >= colBounds[d].minX && cx < colBounds[d].maxX;
        });
        if (colItems.length === 0) continue;

        const cellText = joinRowItems(colItems, fallbackCharW);
        const parsedDay = parseCalendarDayNumberCell(cellText, resolvedMonth);
        if (!parsedDay) continue;
        if (parsedDay.day < 1 || parsedDay.day > daysInMonth) continue;

        // Cross-check weekday against actual calendar for (resolvedYear, resolvedMonth)
        const actualDow = new Date(resolvedYear, resolvedMonth - 1, parsedDay.day).getDay();
        const expectedDow = d + 1; // 1=Mon .. 5=Fri
        if (actualDow !== expectedDow) continue;

        daysByCol.set(d, parsedDay);
      }

      if (daysByCol.size > 0) {
        // Check progressive day consistency across columns in the same week row
        const entries = Array.from(daysByCol.entries()).sort(([a], [b]) => a - b);
        let consistent = true;
        for (let k = 1; k < entries.length; k++) {
          const [colA, infoA] = entries[k - 1];
          const [colB, infoB] = entries[k];
          if (infoB.day - infoA.day !== colB - colA) {
            consistent = false;
            break;
          }
        }
        if (consistent) {
          weekDateRows.push({ y: row.y, daysByCol });
        }
      }
    }

    if (weekDateRows.length === 0) continue;

    // Sort weeks top-to-bottom (higher Y first) and ensure chronological week ordering
    weekDateRows.sort((a, b) => b.y - a.y);

    // Estimate typical week vertical height for the last week's lower boundary
    const weekSpacings: number[] = [];
    for (let w = 0; w < weekDateRows.length - 1; w++) {
      const diff = weekDateRows[w].y - weekDateRows[w + 1].y;
      if (diff > 25) weekSpacings.push(diff);
    }
    const typicalWeekHeight = weekSpacings.length > 0 ? median(weekSpacings) : 115;
    const dateRowMargin = Math.max(5, medH * 0.65);

    // 2. Parse each week band independently
    for (let w = 0; w < weekDateRows.length; w++) {
      const week = weekDateRows[w];
      const contentTopY = week.y - dateRowMargin;
      const contentBottomY =
        w + 1 < weekDateRows.length
          ? weekDateRows[w + 1].y + dateRowMargin
          : week.y - typicalWeekHeight;

      const weekItems = pageItems.filter(
        (i) => i.y <= contentTopY && i.y >= contentBottomY
      );

      // Extract left-column role row Y-anchors within this week band
      const leftItems = weekItems.filter(
        (i) => getItemCenterX(i, fallbackCharW) < monLeftBound
      );
      const leftRows = groupItemsIntoRows(leftItems, Math.max(5, medH * 0.6));

      const roleAnchors: Partial<Record<LunchRoleKey, number>> = {};
      for (const lr of leftRows) {
        const label = joinRowItems(lr.items, fallbackCharW);
        const role = classifyRoleLabel(label);
        if (role && roleAnchors[role] === undefined) {
          roleAnchors[role] = lr.y;
        }
      }

      // Build ordered 4-row Y anchors (using detected labels, interpolating any missing one)
      const bandTop = contentTopY;
      const bandBottom =
        leftRows.length > 0
          ? Math.min(contentBottomY, Math.min(...leftRows.map((r) => r.y)) - medH * 0.8)
          : contentBottomY;
      const bandSpan = Math.max(bandTop - bandBottom, 40);

      const fallbackRoleY: Record<LunchRoleKey, number> = {
        grade3: bandTop - bandSpan * 0.14,
        grade2: bandTop - bandSpan * 0.38,
        grade1: bandTop - bandSpan * 0.63,
        general: bandTop - bandSpan * 0.86,
      };

      const resolvedRoleY: Record<LunchRoleKey, number> = {
        grade3: roleAnchors.grade3 ?? fallbackRoleY.grade3,
        grade2: roleAnchors.grade2 ?? fallbackRoleY.grade2,
        grade1: roleAnchors.grade1 ?? fallbackRoleY.grade1,
        general: roleAnchors.general ?? fallbackRoleY.general,
      };

      const roleEntries: Array<{ role: LunchRoleKey; y: number }> = [
        { role: 'grade3', y: resolvedRoleY.grade3 },
        { role: 'grade2', y: resolvedRoleY.grade2 },
        { role: 'grade1', y: resolvedRoleY.grade1 },
        { role: 'general', y: resolvedRoleY.general },
      ];

      // On the last week of a page, clamp bottom boundary just below 총괄지도 row to skip table footnotes
      let effectiveBottomY = contentBottomY;
      if (w === weekDateRows.length - 1 && roleAnchors.general !== undefined) {
        const estimatedRowStep =
          roleAnchors.grade3 !== undefined && roleAnchors.grade3 > roleAnchors.general
            ? (roleAnchors.grade3 - roleAnchors.general) / 3
            : Math.max(16, medH * 1.8);
        effectiveBottomY = Math.max(contentBottomY, roleAnchors.general - estimatedRowStep * 0.85);
      }

      // 3. Extract each day cell in this week
      for (const [colIdx, dayInfo] of week.daysByCol.entries()) {
        const cellItems = weekItems.filter((i) => {
          if (i.y < effectiveBottomY) return false;
          const cx = getItemCenterX(i, fallbackCharW);
          return cx >= colBounds[colIdx].minX && cx < colBounds[colIdx].maxX;
        });

        const cellRows = groupItemsIntoRows(cellItems, Math.max(4, medH * 0.55));
        const cellLines = cellRows
          .map((cr) => ({
            y: cr.y,
            text: joinRowItems(cr.items, fallbackCharW),
          }))
          .filter((cl) => {
            if (!cl.text) return false;
            if (/\(\s*서\s*명\s*\)|\(\s*인\s*\)/.test(cl.text)) return true;
            return !FOOTER_NOISE_RE.test(cl.text);
          });

        const combinedText = cellLines.map((l) => l.text).join(' ').trim();
        const hasAnySignature = /\(\s*서\s*명\s*\)|\(\s*인\s*\)/.test(combinedText);

        let generalTeacher = '';
        let grade3Teacher = '';
        let grade2Teacher = '';
        let grade1Teacher = '';
        let note = dayInfo.inlineNote || '';

        // Holiday / Academic schedule cell detection (e.g. 기말고사, 방학식, 개교기념일, 성탄절)
        const isWholeCellScheduleNote =
          combinedText.length > 0 &&
          !hasAnySignature &&
          LUNCH_SCHEDULE_NOTE_RE.test(combinedText);

        if (isWholeCellScheduleNote) {
          const cleanedNote = cleanGateDutyNote(combinedText);
          note = note && cleanedNote && !cleanedNote.includes(note)
            ? `${note} ${cleanedNote}`
            : cleanedNote || note;
        } else if (cellLines.length > 0) {
          // Map each line inside the day cell to the nearest of the 4 time-slot role rows
          const buckets: Record<LunchRoleKey, string[]> = {
            grade3: [],
            grade2: [],
            grade1: [],
            general: [],
          };

          for (const line of cellLines) {
            let bestRole: LunchRoleKey = 'grade3';
            let bestDist = Infinity;
            for (const entry of roleEntries) {
              const dist = Math.abs(line.y - entry.y);
              if (dist < bestDist) {
                bestDist = dist;
                bestRole = entry.role;
              }
            }
            buckets[bestRole].push(line.text);
          }

          const rawG3 = buckets.grade3.join(' ').trim();
          const rawG2 = buckets.grade2.join(' ').trim();
          const rawG1 = buckets.grade1.join(' ').trim();
          const rawGen = buckets.general.join(' ').trim();

          grade3Teacher = cleanLunchDutyTeacherName(rawG3);
          grade2Teacher = cleanLunchDutyTeacherName(rawG2);
          grade1Teacher = cleanLunchDutyTeacherName(rawG1);
          generalTeacher = cleanLunchDutyTeacherName(rawGen);

          // Guard against stray academic schedule labels inside a single slot
          const extraNotes: string[] = [];
          const checkSlotForNote = (
            rawVal: string,
            cleanedVal: string,
            setter: (v: string) => void
          ) => {
            if (
              cleanedVal &&
              !/\(\s*서\s*명\s*\)|\(\s*인\s*\)/.test(rawVal) &&
              LUNCH_SCHEDULE_NOTE_RE.test(rawVal)
            ) {
              const n = cleanGateDutyNote(rawVal);
              if (n && !extraNotes.includes(n)) extraNotes.push(n);
              setter('');
            }
          };

          checkSlotForNote(rawGen, generalTeacher, (v) => { generalTeacher = v; });
          checkSlotForNote(rawG3, grade3Teacher, (v) => { grade3Teacher = v; });
          checkSlotForNote(rawG2, grade2Teacher, (v) => { grade2Teacher = v; });
          checkSlotForNote(rawG1, grade1Teacher, (v) => { grade1Teacher = v; });

          if (extraNotes.length > 0) {
            const joinedExtra = extraNotes.join(' ');
            note = note ? `${note} ${joinedExtra}` : joinedExtra;
          }
        }

        const mPad = String(resolvedMonth).padStart(2, '0');
        const dPad = String(dayInfo.day).padStart(2, '0');
        const dateStr = `${resolvedYear}-${mPad}-${dPad}`;
        const dayOfWeek = normalizeKoreanDayOfWeek(
          WEEKDAY_NAMES[colIdx],
          resolvedYear,
          resolvedMonth,
          dayInfo.day
        );

        const teachers = [generalTeacher, grade3Teacher, grade2Teacher, grade1Teacher].filter(Boolean);

        const candidate: LunchDutyDay = {
          id: dateStr,
          date: dateStr,
          month: resolvedMonth,
          day: dayInfo.day,
          dayOfWeek,
          generalTeacher,
          grade3Teacher,
          grade2Teacher,
          grade1Teacher,
          teachers,
          note,
        };

        const prev = dutyByDate.get(dateStr);
        if (!prev) {
          dutyByDate.set(dateStr, candidate);
        } else {
          const prevScore = prev.teachers.length * 2 + (prev.note ? 1 : 0);
          const nextScore = candidate.teachers.length * 2 + (candidate.note ? 1 : 0);
          if (nextScore > prevScore) {
            dutyByDate.set(dateStr, candidate);
          }
        }
      }
    }
  }

  if (dutyByDate.size === 0) {
    throw new Error(
      'PDF에서 달력형 급식감독 일정을 찾지 못했습니다. (월~금 요일 헤더와 일자 표를 확인해 주세요)'
    );
  }

  const sortedDuties = Array.from(dutyByDate.values()).sort((a, b) =>
    a.date.localeCompare(b.date)
  );
  const yearMonth = `${resolvedYear}-${String(resolvedMonth).padStart(2, '0')}`;

  return {
    yearMonth,
    year: resolvedYear,
    month: resolvedMonth,
    title: `${resolvedYear}년 ${resolvedMonth}월 급식감독`,
    updatedAt: new Date().toISOString(),
    duties: sortedDuties,
  };
}

/**
 * Extract text items with (X, Y) coordinates from a calendar-layout Lunch Duty PDF File
 * in the browser via pdfjs-dist and parse them into a normalized LunchDutyMonthRecord.
 */
export async function parseLunchDutyPdf(
  file: File,
  defaultYear: number,
  defaultMonth: number
): Promise<LunchDutyMonthRecord> {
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

  return parseLunchDutyPdfItems(extractedItems, defaultYear, defaultMonth, file.name);
}
