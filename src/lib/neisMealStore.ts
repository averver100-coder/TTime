import { doc, getDoc, setDoc } from 'firebase/firestore';
import { db } from './firebase';
import { MealDay, MealMonthRecord } from '../types/meal';

export const NEIS_CONFIG_STORAGE_KEY = 'ssamtime_neis_meal_config_v1';
export const NEIS_CONFIG_FIRESTORE_DOC = 'neisMealConfig';

export interface NeisMealConfig {
  officeCode: string;   // 시도교육청 코드 (예: B10)
  schoolCode: string;   // 표준학교코드 (예: 7010916)
  schoolName: string;   // 학교명 (예: 상일미디어고등학교)
  apiKey: string;       // NEIS Open API 인증키 (선택)
  configured?: boolean; // 사용자가 최초 1회 이상 설정을 저장했는지 여부
  updatedAt?: string;
}

export interface NeisMealRow {
  MLSV_YMD: string;
  MMEAL_SC_CODE?: string;
  MMEAL_SC_NM?: string;
  DDISH_NM: string;
  CAL_INFO?: string;
  ORPLC_INFO?: string;
  SCHUL_NM?: string;
}

export interface NeisSchoolSearchResult {
  officeCode: string;
  officeName: string;
  schoolCode: string;
  schoolName: string;
  address: string;
}

export const EDUCATION_OFFICE_CODES: ReadonlyArray<{ code: string; name: string }> = [
  { code: 'B10', name: '서울특별시교육청' },
  { code: 'C10', name: '부산광역시교육청' },
  { code: 'D10', name: '대구광역시교육청' },
  { code: 'E10', name: '인천광역시교육청' },
  { code: 'F10', name: '광주광역시교육청' },
  { code: 'G10', name: '대전광역시교육청' },
  { code: 'H10', name: '울산광역시교육청' },
  { code: 'I10', name: '세종특별자치시교육청' },
  { code: 'J10', name: '경기도교육청' },
  { code: 'K10', name: '강원특별자치도교육청' },
  { code: 'M10', name: '충청북도교육청' },
  { code: 'N10', name: '충청남도교육청' },
  { code: 'P10', name: '전북특별자치도교육청' },
  { code: 'Q10', name: '전라남도교육청' },
  { code: 'R10', name: '경상북도교육청' },
  { code: 'S10', name: '경상남도교육청' },
  { code: 'T10', name: '제주특별자치도교육청' },
];

export const DEFAULT_NEIS_MEAL_CONFIG: NeisMealConfig = {
  officeCode: 'B10',
  schoolCode: '7010916',
  schoolName: '상일미디어고등학교',
  apiKey: '',
  configured: false,
};

function normalizeNeisConfig(raw: Partial<NeisMealConfig> | null | undefined): NeisMealConfig {
  return {
    officeCode: String(raw?.officeCode || DEFAULT_NEIS_MEAL_CONFIG.officeCode).trim().toUpperCase(),
    schoolCode: String(raw?.schoolCode || DEFAULT_NEIS_MEAL_CONFIG.schoolCode).trim(),
    schoolName: String(raw?.schoolName || DEFAULT_NEIS_MEAL_CONFIG.schoolName).trim(),
    apiKey: String(raw?.apiKey || '').trim(),
    configured: Boolean(raw?.configured),
    updatedAt: raw?.updatedAt ? String(raw.updatedAt) : undefined,
  };
}

/**
 * Synchronously read cached NEIS settings from localStorage
 */
export function getCachedNeisConfig(): NeisMealConfig {
  if (typeof window === 'undefined') {
    return { ...DEFAULT_NEIS_MEAL_CONFIG };
  }
  try {
    const raw = localStorage.getItem(NEIS_CONFIG_STORAGE_KEY);
    if (raw) {
      const parsed = JSON.parse(raw) as Partial<NeisMealConfig>;
      return normalizeNeisConfig({ ...parsed, configured: parsed.configured ?? true });
    }
  } catch (err) {
    console.warn('[NEIS] Failed reading cached config:', err);
  }
  return { ...DEFAULT_NEIS_MEAL_CONFIG };
}

/**
 * Fetch NEIS settings from Firestore (admin/neisMealConfig) with localStorage fallback
 */
export async function fetchNeisConfig(): Promise<NeisMealConfig> {
  const localConfig = getCachedNeisConfig();
  try {
    const configRef = doc(db, 'admin', NEIS_CONFIG_FIRESTORE_DOC);
    const snap = await getDoc(configRef);
    if (snap.exists()) {
      const data = snap.data() as Partial<NeisMealConfig>;
      const merged = normalizeNeisConfig({
        ...data,
        configured: data.configured ?? true,
      });
      if (typeof window !== 'undefined') {
        try {
          localStorage.setItem(NEIS_CONFIG_STORAGE_KEY, JSON.stringify(merged));
        } catch {}
      }
      return merged;
    }
  } catch (err) {
    console.warn('[NEIS] Failed fetching config from Firestore (using localStorage):', err);
  }
  return localConfig;
}

/**
 * Save NEIS settings to both localStorage and Firestore (admin/neisMealConfig)
 */
export async function saveNeisConfig(config: NeisMealConfig): Promise<{ saved: NeisMealConfig; cloudSynced: boolean }> {
  const normalized = normalizeNeisConfig({
    ...config,
    configured: true,
    updatedAt: new Date().toISOString(),
  });

  if (typeof window !== 'undefined') {
    try {
      localStorage.setItem(NEIS_CONFIG_STORAGE_KEY, JSON.stringify(normalized));
    } catch (err) {
      console.warn('[NEIS] Failed saving config to localStorage:', err);
    }
  }

  let cloudSynced = false;
  try {
    const configRef = doc(db, 'admin', NEIS_CONFIG_FIRESTORE_DOC);
    await setDoc(configRef, normalized, { merge: true });
    cloudSynced = true;
  } catch (err) {
    console.warn('[NEIS] Failed syncing config to Firestore:', err);
  }

  return { saved: normalized, cloudSynced };
}

/**
 * Clean a single NEIS dish name:
 * - Removes allergy number annotations in parentheses/brackets e.g. "(1.5.6.15)", "(1.2.)", "[5.6]"
 * - Removes trailing bare allergy numbers e.g. "1.2.5.6."
 * - Removes decorative school symbols used in NEIS e.g. "$", "*", "@", "#", "★", "•"
 */
export function cleanNeisDishName(rawDish: string): string {
  if (!rawDish) return '';

  let cleaned = rawDish
    // Remove HTML tags if any remain
    .replace(/<[^>]+>/g, '')
    // Remove allergy number parentheses like (1.5.6.15), (1,5,6), (2.)
    .replace(/\s*\(\s*[\d.,\s/]+\s*\)\s*/g, ' ')
    // Remove any remaining parenthesized allergy/origin tags with digits like (수입산/5.6) or (1.2)
    .replace(/\s*\([^()]*\d[^()]*\)\s*/g, ' ')
    // Remove bracketed tags like [완제품] or [1.5.6]
    .replace(/\s*\[[^\]]*\]\s*/g, ' ')
    .replace(/\s*\{[^}]*\}\s*/g, ' ')
    // Remove empty parentheses left after stripping
    .replace(/\(\s*\)/g, '')
    // Remove NEIS decorative symbols such as $, *, @, #, ★, ☆, ♥, •, ·, ※
    .replace(/[$*@#★☆♥♡※▲△◆◇■□●○•·]+/g, '')
    // Remove trailing bare allergy numbers e.g. "돈코츠라멘 1.2.5.6."
    .replace(/(?:\s+\d+(?:[.,]\d+)*\.?)+$/g, '')
    .replace(/[.,]+$/g, '')
    // Remove leading/trailing dashes or whitespace
    .replace(/^[\s\-–—]+|[\s\-–—]+$/g, '')
    .replace(/\s{2,}/g, ' ')
    .trim();

  // Fix NEIS-truncated unclosed opening parentheses (e.g. "햄버거(데리버거" -> "햄버거(데리버거)")
  const openCount = (cleaned.match(/\(/g) || []).length;
  const closeCount = (cleaned.match(/\)/g) || []).length;
  if (openCount > closeCount && cleaned.endsWith('(')) {
    cleaned = cleaned.slice(0, -1).trim();
  } else if (openCount === closeCount + 1 && /\([^()]+$/.test(cleaned)) {
    cleaned = `${cleaned})`;
  }

  return cleaned;
}

/**
 * Extract integer kcal string from NEIS CAL_INFO (e.g. "743.2 Kcal" -> "743 kcal")
 */
export function extractNeisCalories(calInfo?: string): string | undefined {
  if (!calInfo) return undefined;
  const match = String(calInfo).match(/(\d+(?:\.\d+)?)/);
  if (!match) return undefined;
  const num = parseFloat(match[1]);
  if (!Number.isFinite(num) || num <= 0) return undefined;
  return `${Math.round(num)} kcal`;
}

/**
 * Convert raw NEIS mealServiceDietInfo rows into a clean MealMonthRecord,
 * preserving user-entered notes (e.g. "기말고사") from existingMeals.
 */
export function parseNeisMealsToRecord(
  rows: NeisMealRow[],
  year: number,
  month: number,
  existingMeals: MealDay[] = []
): MealMonthRecord {
  const dayNamesKo = ['일요일', '월요일', '화요일', '수요일', '목요일', '금요일', '토요일'];
  const padMonth = String(month).padStart(2, '0');
  const yearMonth = `${year}-${padMonth}`;

  // Index existing meals by date so user-entered notes are strictly preserved
  const existingByDate = new Map<string, MealDay>();
  for (const meal of existingMeals) {
    if (meal?.date) {
      existingByDate.set(meal.date, meal);
    }
  }

  const mergedByDate = new Map<string, MealDay>();

  for (const row of rows) {
    const ymd = String(row.MLSV_YMD || '').trim();
    if (!/^\d{8}$/.test(ymd)) continue;

    const rYear = parseInt(ymd.slice(0, 4), 10);
    const rMonth = parseInt(ymd.slice(4, 6), 10);
    const rDay = parseInt(ymd.slice(6, 8), 10);
    if (rYear !== year || rMonth !== month || rDay < 1 || rDay > 31) continue;

    const padDay = String(rDay).padStart(2, '0');
    const dateStr = `${year}-${padMonth}-${padDay}`;
    const dt = new Date(year, month - 1, rDay);
    const dayOfWeek = dayNamesKo[dt.getDay()] || '평일';

    const menuItems = String(row.DDISH_NM || '')
      .split(/<br\s*\/?>|\r?\n/gi)
      .map(part => cleanNeisDishName(part))
      .filter(dish => dish.length > 0);

    const calories = extractNeisCalories(row.CAL_INFO);
    const existing = existingByDate.get(dateStr);
    const preservedNote = existing?.note?.trim() || undefined;

    mergedByDate.set(dateStr, {
      id: dateStr,
      date: dateStr,
      month,
      day: rDay,
      dayOfWeek,
      menuItems,
      ...(calories ? { calories } : {}),
      ...(preservedNote ? { note: preservedNote } : {}),
    });
  }

  // Also preserve any existing non-meal dates that have a user-entered note (e.g. 기말고사, 재량휴업일)
  for (const [dateStr, existing] of existingByDate.entries()) {
    if (!mergedByDate.has(dateStr) && existing.note && existing.note.trim().length > 0) {
      mergedByDate.set(dateStr, {
        ...existing,
        note: existing.note.trim(),
      });
    }
  }

  const sortedMeals = Array.from(mergedByDate.values()).sort((a, b) => a.day - b.day);

  return {
    yearMonth,
    year,
    month,
    title: `${year}년 ${month}월 식단표`,
    updatedAt: new Date().toISOString(),
    meals: sortedMeals,
  };
}

/**
 * Fetch monthly meals from NEIS Open API via backend proxy (CORS-safe & full-month even without key),
 * falling back to direct NEIS API call if proxy is unavailable.
 */
export async function fetchMonthlyMealsFromNeis(
  year: number,
  month: number,
  config: NeisMealConfig,
  existingMeals: MealDay[] = []
): Promise<{ record: MealMonthRecord; fetchedDayCount: number; preservedNoteCount: number; usedApiKey: boolean }> {
  const officeCode = config.officeCode.trim().toUpperCase();
  const schoolCode = config.schoolCode.trim();
  const apiKey = (config.apiKey || '').trim();

  if (!/^[A-Z]\d{2}$/.test(officeCode)) {
    throw new Error('시도교육청 코드를 올바르게 입력해 주세요. (예: 서울특별시교육청 B10)');
  }
  if (!/^\d{5,10}$/.test(schoolCode)) {
    throw new Error('표준학교코드를 올바르게 입력해 주세요. (예: 상일미디어고등학교 7010916)');
  }

  let rows: NeisMealRow[] = [];
  let usedApiKey = Boolean(apiKey);
  let proxySucceeded = false;

  // 1. Primary path: Express backend proxy (/api/neis/meals) — avoids browser CORS and handles sample chunking
  try {
    const controller = new AbortController();
    const timeoutId = setTimeout(() => controller.abort(), 15000);
    const res = await fetch('/api/neis/meals', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        officeCode,
        schoolCode,
        year,
        month,
        apiKey,
      }),
      signal: controller.signal,
    });
    clearTimeout(timeoutId);

    const json = await res.json().catch(() => null);
    if (!res.ok) {
      throw new Error(json?.error || `NEIS 식단 조회 실패 (HTTP ${res.status})`);
    }
    if (json && json.success && Array.isArray(json.rows)) {
      rows = json.rows as NeisMealRow[];
      usedApiKey = Boolean(json.usedApiKey);
      proxySucceeded = true;
    }
  } catch (proxyErr: any) {
    // Only fall back to direct fetch if it was a network/404 error, not a validation/NEIS API error
    const isHardApiError =
      proxyErr instanceof Error &&
      (proxyErr.message.includes('NEIS API 오류') || proxyErr.message.includes('올바른'));
    if (isHardApiError) {
      throw proxyErr;
    }
    console.warn('[NEIS] Proxy unavailable, attempting direct NEIS fetch:', proxyErr?.message || proxyErr);
  }

  // 2. Fallback path: direct browser request to NEIS Open API
  if (!proxySucceeded) {
    const padMonth = String(month).padStart(2, '0');
    const lastDay = new Date(year, month, 0).getDate();
    const fromYmd = `${year}${padMonth}01`;
    const toYmd = `${year}${padMonth}${String(lastDay).padStart(2, '0')}`;

    const directUrl = new URL('https://open.neis.go.kr/hub/mealServiceDietInfo');
    directUrl.searchParams.set('Type', 'json');
    directUrl.searchParams.set('pIndex', '1');
    directUrl.searchParams.set('pSize', '100');
    directUrl.searchParams.set('ATPT_OFCDC_SC_CODE', officeCode);
    directUrl.searchParams.set('SD_SCHUL_CODE', schoolCode);
    directUrl.searchParams.set('MMEAL_SC_CODE', '2');
    directUrl.searchParams.set('MLSV_FROM_YMD', fromYmd);
    directUrl.searchParams.set('MLSV_TO_YMD', toYmd);
    if (apiKey) {
      directUrl.searchParams.set('KEY', apiKey);
    }

    const res = await fetch(directUrl.toString());
    if (!res.ok) {
      throw new Error(`NEIS API 응답 오류 (HTTP ${res.status})`);
    }
    const data: any = await res.json();
    if (data?.RESULT && data.RESULT.CODE !== 'INFO-200') {
      throw new Error(`NEIS API 오류 (${data.RESULT.CODE}): ${data.RESULT.MESSAGE || '설정을 확인해 주세요.'}`);
    }
    rows = Array.isArray(data?.mealServiceDietInfo?.[1]?.row) ? data.mealServiceDietInfo[1].row : [];
  }

  const record = parseNeisMealsToRecord(rows, year, month, existingMeals);
  const existingNoteDates = new Set(
    existingMeals.filter(m => m.note && m.note.trim().length > 0).map(m => m.date)
  );
  const preservedNoteCount = record.meals.filter(m => existingNoteDates.has(m.date) && m.note).length;

  return {
    record,
    fetchedDayCount: rows.length,
    preservedNoteCount,
    usedApiKey,
  };
}

/**
 * Search schools via NEIS schoolInfo proxy to look up ATPT_OFCDC_SC_CODE & SD_SCHUL_CODE
 */
export async function searchNeisSchools(query: string, officeCode?: string): Promise<NeisSchoolSearchResult[]> {
  const trimmed = query.trim();
  if (trimmed.length < 2) return [];

  const params = new URLSearchParams({ q: trimmed });
  if (officeCode && /^[A-Z]\d{2}$/.test(officeCode.trim().toUpperCase())) {
    params.set('officeCode', officeCode.trim().toUpperCase());
  }

  const res = await fetch(`/api/neis/school-search?${params.toString()}`);
  if (!res.ok) {
    const errJson = await res.json().catch(() => null);
    throw new Error(errJson?.error || '학교 검색에 실패했습니다.');
  }
  const data = await res.json();
  return Array.isArray(data?.schools) ? data.schools : [];
}
