import { doc, getDoc, setDoc } from 'firebase/firestore';
import { db } from './firebase';
import { LunchDutyDay, LunchDutyMonthRecord } from '../types/lunchDuty';
import defaultLunchData from '../data/defaultLunchDuties.json';
import { getKSTDate } from './gateDutyStore';
import * as XLSX from 'xlsx';
import { triggerAutoBackup } from './backupStore';

export function getDefaultLunchDuties(): LunchDutyMonthRecord {
  return defaultLunchData as LunchDutyMonthRecord;
}

const LUNCH_CACHE_TTL_MS = 5 * 60 * 1000; // 5분 메모리 캐시 TTL

interface CachedLunchRecord {
  record: LunchDutyMonthRecord;
  cachedAt: number; // 0 = localStorage/default에서 복원된 stale 캐시(백그라운드 재검증 필요)
}

const lunchMemoryCache = new Map<string, CachedLunchRecord>();
const lunchInFlightRequests = new Map<string, Promise<LunchDutyMonthRecord>>();

function getLunchCacheKey(yearMonth: string): string {
  return `ssamtime_swr_lunch_${yearMonth}`;
}

function getLegacyLunchCacheKey(yearMonth: string): string {
  return `lunchDuty_${yearMonth}`;
}

function readLunchLocalCache(yearMonth: string): LunchDutyMonthRecord | null {
  if (typeof window === 'undefined') return null;
  try {
    const raw =
      localStorage.getItem(getLunchCacheKey(yearMonth)) ||
      localStorage.getItem(getLegacyLunchCacheKey(yearMonth));
    if (!raw) return null;
    const parsed = JSON.parse(raw);
    if (parsed && Array.isArray(parsed.duties)) {
      return parsed as LunchDutyMonthRecord;
    }
  } catch {
    // Ignore storage/parse errors
  }
  return null;
}

function writeLunchCache(yearMonth: string, record: LunchDutyMonthRecord, cachedAt: number): void {
  lunchMemoryCache.set(yearMonth, { record, cachedAt });
  if (typeof window === 'undefined') return;
  try {
    localStorage.setItem(getLunchCacheKey(yearMonth), JSON.stringify(record));
  } catch {
    // Ignore storage quota errors
  }
}

/**
 * Synchronously retrieve cached Lunch Duties (memory -> localStorage -> bundled default)
 * for instant SWR rendering without waiting for network roundtrips.
 */
export function getCachedLunchDutyMonth(targetYearMonth?: string): LunchDutyMonthRecord | null {
  const kst = getKSTDate();
  const yearMonth = targetYearMonth || kst.yearMonth;

  const mem = lunchMemoryCache.get(yearMonth);
  if (mem) {
    return mem.record;
  }

  const stored = readLunchLocalCache(yearMonth);
  if (stored) {
    lunchMemoryCache.set(yearMonth, { record: stored, cachedAt: 0 });
    return stored;
  }

  if (defaultLunchData && defaultLunchData.yearMonth === yearMonth) {
    return JSON.parse(JSON.stringify(defaultLunchData)) as LunchDutyMonthRecord;
  }

  return null;
}

/**
 * Fetch Lunch Duties for a specific year-month (e.g. "2026-09")
 * Uses unified SWR cache, in-flight deduplication, parallel API/Firestore lookup,
 * and safe timeout cleanup without unhandled promise rejections.
 */
export async function fetchLunchDutyMonth(targetYearMonth?: string): Promise<LunchDutyMonthRecord> {
  const kst = getKSTDate();
  const yearMonth = targetYearMonth || kst.yearMonth;

  // 1. Return immediately if fresh in-memory cache exists
  const mem = lunchMemoryCache.get(yearMonth);
  if (mem && mem.cachedAt > 0 && Date.now() - mem.cachedAt < LUNCH_CACHE_TTL_MS) {
    return mem.record;
  }

  // 2. Deduplicate concurrent requests for the same yearMonth
  const existingRequest = lunchInFlightRequests.get(yearMonth);
  if (existingRequest) {
    return existingRequest;
  }

  const requestPromise = (async (): Promise<LunchDutyMonthRecord> => {
    let record: LunchDutyMonthRecord | null = getCachedLunchDutyMonth(yearMonth);

    // 3. Query local Express API and Firestore in parallel (cuts max blocking time in half)
    const apiTask = (async (): Promise<LunchDutyMonthRecord | null> => {
      const controller = typeof AbortController !== 'undefined' ? new AbortController() : null;
      const apiTimeoutId = setTimeout(() => controller?.abort(), 2000);
      try {
        const res = await fetch(`/api/lunch-duties?month=${encodeURIComponent(yearMonth)}`, {
          signal: controller?.signal,
        }).catch(() => null);
        if (res && res.ok) {
          const data = await res.json().catch(() => null);
          if (data && Array.isArray(data.duties) && data.duties.length > 0) {
            return data as LunchDutyMonthRecord;
          }
        }
      } catch (err) {
        console.warn('Failed to fetch lunch duties from local API (offline / shadow zone):', err);
      } finally {
        clearTimeout(apiTimeoutId);
      }
      return null;
    })();

    const firestoreTask = (async (): Promise<LunchDutyMonthRecord | null> => {
      let fsTimeoutId: ReturnType<typeof setTimeout> | null = null;
      const firestorePromise = (async (): Promise<LunchDutyMonthRecord | null> => {
        const docRef = doc(db, 'lunchDuties', yearMonth);
        const snap = await getDoc(docRef);
        if (snap.exists()) {
          const cloudData = snap.data() as LunchDutyMonthRecord;
          if (cloudData && Array.isArray(cloudData.duties)) {
            return cloudData;
          }
        }
        return null;
      })();

      // Swallow late rejections if timeout wins the race (prevents unhandled rejection)
      firestorePromise.catch(() => {});

      const timeoutPromise = new Promise<null>((_, reject) => {
        fsTimeoutId = setTimeout(() => reject(new Error('Firestore timeout')), 2500);
      });

      try {
        return await Promise.race([firestorePromise, timeoutPromise]);
      } catch (err) {
        console.warn('Failed to fetch lunch duties from Firestore (serving cached SWR state):', err);
        return null;
      } finally {
        if (fsTimeoutId !== null) {
          clearTimeout(fsTimeoutId);
        }
      }
    })();

    const [apiRecord, cloudRecord] = await Promise.all([apiTask, firestoreTask]);

    // Preserve exact priority: default/cache < local API < authoritative Firestore
    if (apiRecord) {
      record = apiRecord;
    }
    if (cloudRecord) {
      record = cloudRecord;
    }

    // Fallback if nothing found
    if (!record) {
      if (defaultLunchData && defaultLunchData.yearMonth === yearMonth) {
        record = JSON.parse(JSON.stringify(defaultLunchData)) as LunchDutyMonthRecord;
      } else {
        const [y, m] = yearMonth.split('-').map(Number);
        record = {
          yearMonth,
          year: y || kst.year,
          month: m || kst.month,
          title: `${y || kst.year}년 ${m || kst.month}월 급식감독`,
          updatedAt: new Date().toISOString(),
          duties: [],
        };
      }
    }

    // Save to unified memory + localStorage SWR cache
    writeLunchCache(yearMonth, record, Date.now());
    return record;
  })();

  lunchInFlightRequests.set(yearMonth, requestPromise);

  try {
    return await requestPromise;
  } finally {
    if (lunchInFlightRequests.get(yearMonth) === requestPromise) {
      lunchInFlightRequests.delete(yearMonth);
    }
  }
}

/**
 * Save / Update Lunch Duties
 */
export async function saveLunchDutyMonth(record: LunchDutyMonthRecord): Promise<void> {
  record.updatedAt = new Date().toISOString();

  // 1. Save to local Express API
  try {
    await fetch('/api/lunch-duties', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(record),
    });
  } catch (err) {
    console.warn('Failed to save lunch duties to local API:', err);
  }

  // 2. Save to Firestore
  try {
    const docRef = doc(db, 'lunchDuties', record.yearMonth);
    await setDoc(docRef, record);
  } catch (err) {
    console.error('Failed to save lunch duty to Firestore:', err);
  }

  // 3. Update unified memory + localStorage SWR cache immediately
  writeLunchCache(record.yearMonth, record, Date.now());

  triggerAutoBackup(`급식감독 일정 수정 (${record.yearMonth})`);
}

/**
 * Parse Excel file content into LunchDutyMonthRecord
 */
export function parseLunchDutyExcel(workbook: XLSX.WorkBook, defaultYear: number = 2026, defaultMonth: number = 9): LunchDutyMonthRecord {
  const sheetName = workbook.SheetNames[0];
  const sheet = workbook.Sheets[sheetName];
  if (!sheet) {
    throw new Error('시트를 읽을 수 없습니다.');
  }

  const rawRows: any[][] = XLSX.utils.sheet_to_json(sheet, { header: 1, defval: '' });
  if (!rawRows || rawRows.length === 0) {
    throw new Error('데이터가 비어 있습니다.');
  }

  // Find header row
  let headerIndex = -1;
  let dateCol = 0;
  let generalCol = -1;
  let grade3Col = -1;
  let grade2Col = -1;
  let grade1Col = -1;
  let noteCol = -1;
  const genericTeacherCols: number[] = [];

  for (let r = 0; r < Math.min(rawRows.length, 10); r++) {
    const row = rawRows[r].map(c => String(c).trim());
    const dIdx = row.findIndex(c => c.includes('일자') || c.includes('날짜') || c.includes('일시'));
    if (dIdx !== -1) {
      headerIndex = r;
      dateCol = dIdx;

      for (let c = 0; c < row.length; c++) {
        const val = row[c];
        if (c === dIdx) continue;
        if (val.includes('총괄')) {
          generalCol = c;
        } else if (val.includes('3학년') || val === '3' || val.includes('3학')) {
          grade3Col = c;
        } else if (val.includes('2학년') || val === '2' || val.includes('2학')) {
          grade2Col = c;
        } else if (val.includes('1학년') || val === '1' || val.includes('1학')) {
          grade1Col = c;
        } else if (val.includes('비고') || val.includes('메모') || val.includes('참고')) {
          noteCol = c;
        } else if (val.includes('교사') || val.includes('선생님') || val.includes('지도') || val.includes('감독')) {
          genericTeacherCols.push(c);
        }
      }
      break;
    }
  }

  // Fallbacks if specific columns were not found by text
  if (generalCol === -1 && genericTeacherCols.length > 0) generalCol = genericTeacherCols[0];
  if (grade3Col === -1 && genericTeacherCols.length > 1) grade3Col = genericTeacherCols[1];
  if (grade2Col === -1 && genericTeacherCols.length > 2) grade2Col = genericTeacherCols[2];
  if (grade1Col === -1 && genericTeacherCols.length > 3) grade1Col = genericTeacherCols[3];

  // If still not identified, fallback to standard column indices: 0=일자, 1=총괄, 2=3학년, 3=2학년, 4=1학년, 5=비고
  if (generalCol === -1 && dateCol !== 1) generalCol = 1;
  if (grade3Col === -1 && dateCol !== 2) grade3Col = 2;
  if (grade2Col === -1 && dateCol !== 3) grade2Col = 3;
  if (grade1Col === -1 && dateCol !== 4) grade1Col = 4;
  if (noteCol === -1 && dateCol !== 5) noteCol = 5;

  const startIndex = headerIndex >= 0 ? headerIndex + 1 : 0;
  const duties: LunchDutyDay[] = [];
  let detectedYear = defaultYear;
  let detectedMonth = defaultMonth;

  for (let r = startIndex; r < rawRows.length; r++) {
    const row = rawRows[r];
    if (!row || row.length === 0) continue;

    const rawDate = String(row[dateCol] || '').trim();
    if (!rawDate) continue;

    let m = detectedMonth;
    let d = 0;
    let dow = '';

    // Day of week in parenthesis e.g. "(화요일)" or "(화)"
    const dowMatch = rawDate.match(/\((.*?)\)/);
    if (dowMatch) {
      dow = dowMatch[1].trim();
      if (!dow.endsWith('요일')) dow = `${dow}요일`;
    }

    // Clean date string
    const cleanDateStr = rawDate.replace(/\(.*?\)/g, '').trim();
    const slashParts = cleanDateStr.split(/[\/\-\.\s년월일]/).filter(Boolean).map(s => s.trim());

    if (slashParts.length >= 3) {
      const p0 = parseInt(slashParts[0], 10);
      const p1 = parseInt(slashParts[1], 10);
      const p2 = parseInt(slashParts[2], 10);
      if (p0 > 2000) {
        detectedYear = p0;
        m = p1;
        d = p2;
      } else {
        m = p0;
        d = p1;
      }
    } else if (slashParts.length === 2) {
      m = parseInt(slashParts[0], 10) || detectedMonth;
      d = parseInt(slashParts[1], 10) || 0;
    } else if (slashParts.length === 1) {
      const num = parseInt(slashParts[0], 10);
      if (num > 0 && num <= 31) d = num;
    }

    if (d <= 0 || d > 31) continue;

    detectedMonth = m;

    // Calculate dayOfWeek if missing
    if (!dow) {
      const weekDays = ['일요일', '월요일', '화요일', '수요일', '목요일', '금요일', '토요일'];
      const dt = new Date(detectedYear, m - 1, d);
      dow = weekDays[dt.getDay()];
    }

    const mPad = String(m).padStart(2, '0');
    const dPad = String(d).padStart(2, '0');
    const isoDate = `${detectedYear}-${mPad}-${dPad}`;

    const generalTeacher = generalCol >= 0 ? String(row[generalCol] || '').trim() : '';
    const grade3Teacher = grade3Col >= 0 ? String(row[grade3Col] || '').trim() : '';
    const grade2Teacher = grade2Col >= 0 ? String(row[grade2Col] || '').trim() : '';
    const grade1Teacher = grade1Col >= 0 ? String(row[grade1Col] || '').trim() : '';
    const note = noteCol >= 0 ? String(row[noteCol] || '').trim() : '';

    const teachersList = [generalTeacher, grade3Teacher, grade2Teacher, grade1Teacher].filter(Boolean);

    duties.push({
      id: isoDate,
      date: isoDate,
      month: m,
      day: d,
      dayOfWeek: dow,
      generalTeacher,
      grade3Teacher,
      grade2Teacher,
      grade1Teacher,
      teachers: teachersList,
      note,
    });
  }

  // Sort by date
  duties.sort((a, b) => a.date.localeCompare(b.date));

  const yearMonth = `${detectedYear}-${String(detectedMonth).padStart(2, '0')}`;
  return {
    yearMonth,
    year: detectedYear,
    month: detectedMonth,
    title: `${detectedYear}년 ${detectedMonth}월 급식감독`,
    updatedAt: new Date().toISOString(),
    duties,
  };
}

/**
 * Generate Excel Template for Lunch Duty
 */
export function exportLunchDutyToExcel(record: LunchDutyMonthRecord, filename?: string) {
  const wb = XLSX.utils.book_new();

  const headers = ['일자 및 요일', '총괄지도', '3학년', '2학년', '1학년', '비고'];
  const rows: (string | number)[][] = [headers];

  record.duties.forEach(d => {
    const mPad = String(d.month).padStart(2, '0');
    const dPad = String(d.day).padStart(2, '0');
    const dateLabel = `${mPad}월 ${dPad}일(${d.dayOfWeek || ''})`;
    const hasRoleFields =
      d.generalTeacher !== undefined ||
      d.grade3Teacher !== undefined ||
      d.grade2Teacher !== undefined ||
      d.grade1Teacher !== undefined;
    const g = hasRoleFields ? (d.generalTeacher || '') : (d.teachers?.[0] || '');
    const g3 = hasRoleFields ? (d.grade3Teacher || '') : (d.teachers?.[1] || '');
    const g2 = hasRoleFields ? (d.grade2Teacher || '') : (d.teachers?.[2] || '');
    const g1 = hasRoleFields ? (d.grade1Teacher || '') : (d.teachers?.[3] || '');
    rows.push([dateLabel, g, g3, g2, g1, d.note || '']);
  });

  const ws = XLSX.utils.aoa_to_sheet(rows);
  ws['!cols'] = [{ wch: 18 }, { wch: 14 }, { wch: 14 }, { wch: 14 }, { wch: 14 }, { wch: 20 }];
  XLSX.utils.book_append_sheet(wb, ws, `${record.month}월_급식감독`);

  const downloadName = filename || `상일미디어고등학교_${record.year}년_${record.month}월_급식감독.xlsx`;
  XLSX.writeFile(wb, downloadName);
}

/**
 * Download blank template Excel for Lunch Duty
 */
export function downloadLunchDutyTemplateExcel(year: number = 2026, month: number = 9) {
  const wb = XLSX.utils.book_new();
  const headers = ['일자 및 요일', '총괄지도', '3학년', '2학년', '1학년', '비고'];
  const sampleRows: (string | number)[][] = [headers];

  const daysInMonth = new Date(year, month, 0).getDate();
  const weekDayNames = ['일요일', '월요일', '화요일', '수요일', '목요일', '금요일', '토요일'];

  for (let d = 1; d <= daysInMonth; d++) {
    const dt = new Date(year, month - 1, d);
    const dayOfWeek = dt.getDay();
    // Exclude weekends by default for school lunch duties
    if (dayOfWeek === 0 || dayOfWeek === 6) continue;

    const dPad = String(d).padStart(2, '0');
    const dow = weekDayNames[dayOfWeek];
    sampleRows.push([`${month}월 ${dPad}일(${dow})`, '', '', '', '', '']);
  }

  const ws = XLSX.utils.aoa_to_sheet(sampleRows);
  ws['!cols'] = [{ wch: 18 }, { wch: 14 }, { wch: 14 }, { wch: 14 }, { wch: 14 }, { wch: 20 }];
  XLSX.utils.book_append_sheet(wb, ws, `${month}월_급식감독_양식`);

  XLSX.writeFile(wb, `급식감독_업로드_양식_${year}년_${month}월.xlsx`);
}
