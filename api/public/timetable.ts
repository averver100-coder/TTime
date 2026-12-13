import fs from 'node:fs';
import path from 'node:path';
import { createRequire } from 'node:module';
import type { IncomingMessage, ServerResponse } from 'node:http';

const require = createRequire(import.meta.url);

type PublicWeekdayKey = 'Mon' | 'Tue' | 'Wed' | 'Thu' | 'Fri';

interface ApiRequest extends IncomingMessage {
  query?: Record<string, string | string[] | undefined>;
}

interface ApiResponse extends ServerResponse {
  status?: (code: number) => ApiResponse;
  json?: (body: unknown) => ApiResponse | void;
  send?: (body: unknown) => ApiResponse | void;
}

interface PublicNormalizedClassId {
  grade: number;
  classNum: number;
  classId: string;   // e.g. "1-1", "2-5", "3-11"
  classCode: string; // e.g. "101", "205", "311"
}

interface PublicNormalizedDay {
  dayKey: PublicWeekdayKey | null;
  dayKo: '월' | '화' | '수' | '목' | '금' | '토' | '일';
}

interface PublicTeacherMeta {
  name: string;
  subject: string;
  homeroom: string;
  timetable: Record<string, Record<string, string>>;
}

interface PublicClassRecord {
  classCode: string;
  grade: number;
  classNum: number;
  timetable: Record<string, Record<string, string>>;
}

interface FirebaseRestConfig {
  projectId: string;
  apiKey: string;
  databaseId: string;
}

const PUBLIC_CLASS_CACHE_TTL_MS = 60 * 1000;        // 60 seconds per class
const PUBLIC_TEACHERS_CACHE_TTL_MS = 5 * 60 * 1000; // 5 minutes for teacher subject map
const PUBLIC_FIRESTORE_TIMEOUT_MS = 3500;

const publicClassCache = new Map<string, { data: PublicClassRecord | null; expiresAt: number }>();
const publicClassInFlight = new Map<string, Promise<PublicClassRecord | null>>();

let publicTeachersCache: { teachers: PublicTeacherMeta[]; expiresAt: number } | null = null;
let publicTeachersInFlight: Promise<PublicTeacherMeta[]> | null = null;

function readJsonAsset<T>(relativeFromRoot: string, staticLoader: () => unknown): T | null {
  try {
    const loaded = staticLoader();
    if (loaded) return loaded as T;
  } catch {
    // Fallback to filesystem lookup below
  }

  const candidatePaths = [
    path.join(process.cwd(), relativeFromRoot),
    path.resolve(process.cwd(), relativeFromRoot),
  ];

  for (const filePath of candidatePaths) {
    try {
      if (fs.existsSync(filePath)) {
        return JSON.parse(fs.readFileSync(filePath, 'utf-8')) as T;
      }
    } catch {
      // Try next path
    }
  }

  return null;
}

function getFirebaseRestConfig(): FirebaseRestConfig | null {
  const fileConfig = readJsonAsset<Record<string, unknown>>(
    'firebase-applet-config.json',
    () => require('../../firebase-applet-config.json')
  );

  const projectId = String(
    process.env.FIREBASE_PROJECT_ID || fileConfig?.projectId || ''
  ).trim();
  const apiKey = String(
    process.env.FIREBASE_API_KEY || fileConfig?.apiKey || ''
  ).trim();
  const databaseId = String(
    process.env.FIREBASE_DATABASE_ID || fileConfig?.firestoreDatabaseId || '(default)'
  ).trim();

  if (!projectId || !apiKey) return null;
  return { projectId, apiKey, databaseId };
}

function decodeFirestoreValue(val: any): any {
  if (!val || typeof val !== 'object') return undefined;
  if ('stringValue' in val) return String(val.stringValue);
  if ('integerValue' in val) return Number(val.integerValue);
  if ('doubleValue' in val) return Number(val.doubleValue);
  if ('booleanValue' in val) return Boolean(val.booleanValue);
  if ('nullValue' in val) return null;
  if ('timestampValue' in val) return String(val.timestampValue);
  if ('arrayValue' in val) {
    const arr = Array.isArray(val.arrayValue?.values) ? val.arrayValue.values : [];
    return arr.map((item: any) => decodeFirestoreValue(item));
  }
  if ('mapValue' in val) {
    const out: Record<string, any> = {};
    const fields = val.mapValue?.fields || {};
    for (const [k, v] of Object.entries(fields)) {
      out[k] = decodeFirestoreValue(v);
    }
    return out;
  }
  return undefined;
}

function decodeFirestoreFields(fields: Record<string, any> | undefined): Record<string, any> {
  const out: Record<string, any> = {};
  if (!fields || typeof fields !== 'object') return out;
  for (const [key, value] of Object.entries(fields)) {
    out[key] = decodeFirestoreValue(value);
  }
  return out;
}

function safeParseTimetableMap(raw: unknown): Record<string, Record<string, string>> {
  if (!raw) return {};
  if (typeof raw === 'string') {
    try {
      const parsed = JSON.parse(raw);
      return parsed && typeof parsed === 'object' ? parsed : {};
    } catch {
      return {};
    }
  }
  if (typeof raw === 'object') {
    return raw as Record<string, Record<string, string>>;
  }
  return {};
}

function normalizePublicClassId(raw: unknown): PublicNormalizedClassId | null {
  if (typeof raw !== 'string') return null;
  const trimmed = raw.trim();
  if (!trimmed || trimmed.length > 32) return null;

  const compact = trimmed.replace(/\s+/g, '');

  // 1. "1-1", "2-5", "3-11", "1-01", "1-1반"
  let match = compact.match(/^(\d)-0?(\d{1,2})반?$/);
  // 2. "1학년1반", "1학년 1반", "1학년1", "3학년11반"
  if (!match) {
    match = compact.match(/^(\d)학년0?(\d{1,2})반?$/);
  }
  // 3. 3-digit classCode: "101", "205", "311", "101반"
  if (!match) {
    match = compact.match(/^(\d)(\d{2})반?$/);
  }

  if (!match) return null;

  const grade = parseInt(match[1], 10);
  const classNum = parseInt(match[2], 10);
  if (!Number.isInteger(grade) || grade < 1 || grade > 6) return null;
  if (!Number.isInteger(classNum) || classNum < 1 || classNum > 30) return null;

  return {
    grade,
    classNum,
    classId: `${grade}-${classNum}`,
    classCode: `${grade}${String(classNum).padStart(2, '0')}`,
  };
}

function getKstTodayNormalizedDay(): PublicNormalizedDay {
  const weekdayShort = new Intl.DateTimeFormat('en-US', {
    timeZone: 'Asia/Seoul',
    weekday: 'short',
  }).format(new Date());

  switch (weekdayShort) {
    case 'Mon': return { dayKey: 'Mon', dayKo: '월' };
    case 'Tue': return { dayKey: 'Tue', dayKo: '화' };
    case 'Wed': return { dayKey: 'Wed', dayKo: '수' };
    case 'Thu': return { dayKey: 'Thu', dayKo: '목' };
    case 'Fri': return { dayKey: 'Fri', dayKo: '금' };
    case 'Sat': return { dayKey: null, dayKo: '토' };
    default: return { dayKey: null, dayKo: '일' };
  }
}

function normalizePublicDayOrKstFallback(raw: unknown): PublicNormalizedDay {
  if (typeof raw !== 'string') {
    return getKstTodayNormalizedDay();
  }
  const trimmed = raw.trim();
  if (!trimmed || trimmed.length > 16) {
    return getKstTodayNormalizedDay();
  }

  const lower = trimmed.toLowerCase();
  if (lower === '월' || lower === '월요일' || lower === 'mon' || lower === 'monday') {
    return { dayKey: 'Mon', dayKo: '월' };
  }
  if (lower === '화' || lower === '화요일' || lower === 'tue' || lower === 'tuesday') {
    return { dayKey: 'Tue', dayKo: '화' };
  }
  if (lower === '수' || lower === '수요일' || lower === 'wed' || lower === 'wednesday') {
    return { dayKey: 'Wed', dayKo: '수' };
  }
  if (lower === '목' || lower === '목요일' || lower === 'thu' || lower === 'thursday') {
    return { dayKey: 'Thu', dayKo: '목' };
  }
  if (lower === '금' || lower === '금요일' || lower === 'fri' || lower === 'friday') {
    return { dayKey: 'Fri', dayKo: '금' };
  }
  if (lower === '토' || lower === '토요일' || lower === 'sat' || lower === 'saturday') {
    return { dayKey: null, dayKo: '토' };
  }
  if (lower === '일' || lower === '일요일' || lower === 'sun' || lower === 'sunday') {
    return { dayKey: null, dayKo: '일' };
  }

  // Fallback to KST today for unrecognized/invalid values (e.g. numbers)
  return getKstTodayNormalizedDay();
}

function loadLocalDefaultClasses(): PublicClassRecord[] {
  const parsed = readJsonAsset<unknown[]>(
    'src/data/defaultClassTimetables.json',
    () => require('../../src/data/defaultClassTimetables.json')
  );
  if (!Array.isArray(parsed)) return [];
  return parsed
    .filter((c: any) => c && typeof c.classCode === 'string')
    .map((c: any) => ({
      classCode: String(c.classCode),
      grade: Number(c.grade) || parseInt(String(c.classCode).charAt(0), 10) || 1,
      classNum: Number(c.classNum) || parseInt(String(c.classCode).substring(1), 10) || 1,
      timetable: safeParseTimetableMap(c.timetable),
    }));
}

function loadLocalDefaultTeachers(): PublicTeacherMeta[] {
  const parsed = readJsonAsset<unknown[]>(
    'src/data/defaultTeachers.json',
    () => require('../../src/data/defaultTeachers.json')
  );
  if (!Array.isArray(parsed)) return [];
  return parsed
    .filter((t: any) => t && typeof t.name === 'string')
    .map((t: any) => ({
      name: String(t.name).trim(),
      subject: typeof t.subject === 'string' ? t.subject.trim() : '',
      homeroom: typeof t.homeroom === 'string' ? t.homeroom.trim() : '',
      timetable: safeParseTimetableMap(t.timetable),
    }));
}

async function fetchPublicClassRecord(classCode: string): Promise<PublicClassRecord | null> {
  const now = Date.now();
  const cached = publicClassCache.get(classCode);
  if (cached && cached.expiresAt > now) {
    return cached.data;
  }

  const existingReq = publicClassInFlight.get(classCode);
  if (existingReq) {
    return existingReq;
  }

  const promise = (async (): Promise<PublicClassRecord | null> => {
    let record: PublicClassRecord | null = null;
    const cfg = getFirebaseRestConfig();

    // 1. Primary source: Firestore cloud database (classes/{classCode})
    if (cfg) {
      try {
        const url = `https://firestore.googleapis.com/v1/projects/${encodeURIComponent(cfg.projectId)}/databases/${encodeURIComponent(cfg.databaseId)}/documents/classes/${encodeURIComponent(classCode)}?key=${encodeURIComponent(cfg.apiKey)}`;
        const response = await fetch(url, {
          method: 'GET',
          signal: AbortSignal.timeout(PUBLIC_FIRESTORE_TIMEOUT_MS),
        });
        if (response.ok) {
          const docJson: any = await response.json();
          if (docJson?.fields) {
            const data = decodeFirestoreFields(docJson.fields);
            const resolvedCode = String(data.classCode || classCode);
            record = {
              classCode: resolvedCode,
              grade: Number(data.grade) || parseInt(resolvedCode.charAt(0), 10) || 1,
              classNum: Number(data.classNum) || parseInt(resolvedCode.substring(1), 10) || 1,
              timetable: safeParseTimetableMap(data.timetable),
            };
          }
        }
      } catch (err: any) {
        console.warn(`[PublicTimetable] Firestore class(${classCode}) read fallback:`, err?.message || err);
      }
    }

    // 2. Fallback source: bundled/local defaultClassTimetables.json
    if (!record) {
      const localClasses = loadLocalDefaultClasses();
      record = localClasses.find((c) => c.classCode === classCode) || null;
    }

    publicClassCache.set(classCode, {
      data: record,
      expiresAt: Date.now() + PUBLIC_CLASS_CACHE_TTL_MS,
    });
    return record;
  })().finally(() => {
    publicClassInFlight.delete(classCode);
  });

  publicClassInFlight.set(classCode, promise);
  return promise;
}

async function fetchPublicTeachersList(): Promise<PublicTeacherMeta[]> {
  const now = Date.now();
  if (publicTeachersCache && publicTeachersCache.expiresAt > now) {
    return publicTeachersCache.teachers;
  }

  if (publicTeachersInFlight) {
    return publicTeachersInFlight;
  }

  const promise = (async (): Promise<PublicTeacherMeta[]> => {
    const teacherMap = new Map<string, PublicTeacherMeta>();

    // 1. Baseline from bundled/local defaultTeachers.json
    for (const t of loadLocalDefaultTeachers()) {
      if (t.name) teacherMap.set(t.name, t);
    }

    // 2. Overlay live data from Firestore cloud database (:runQuery works reliably on Enterprise Edition)
    const cfg = getFirebaseRestConfig();
    if (cfg) {
      try {
        const url = `https://firestore.googleapis.com/v1/projects/${encodeURIComponent(cfg.projectId)}/databases/${encodeURIComponent(cfg.databaseId)}/documents:runQuery?key=${encodeURIComponent(cfg.apiKey)}`;
        const response = await fetch(url, {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({
            structuredQuery: {
              from: [{ collectionId: 'teachers' }],
            },
          }),
          signal: AbortSignal.timeout(PUBLIC_FIRESTORE_TIMEOUT_MS),
        });

        if (response.ok) {
          const rows: any = await response.json();
          if (Array.isArray(rows)) {
            for (const row of rows) {
              const docObj = row?.document;
              if (!docObj?.fields) continue;
              const docId = typeof docObj.name === 'string' ? docObj.name.split('/').pop() || '' : '';
              const data = decodeFirestoreFields(docObj.fields);
              const name = String(data.name || docId).trim();
              if (!name) continue;
              const prev = teacherMap.get(name);
              teacherMap.set(name, {
                name,
                subject: typeof data.subject === 'string' && data.subject.trim()
                  ? data.subject.trim()
                  : (prev?.subject || ''),
                homeroom: typeof data.homeroom === 'string'
                  ? data.homeroom.trim()
                  : (prev?.homeroom || ''),
                timetable: safeParseTimetableMap(data.timetable),
              });
            }
          }
        }
      } catch (err: any) {
        console.warn('[PublicTimetable] Firestore teachers read fallback:', err?.message || err);
      }
    }

    const teachers = Array.from(teacherMap.values());
    publicTeachersCache = {
      teachers,
      expiresAt: Date.now() + PUBLIC_TEACHERS_CACHE_TTL_MS,
    };
    return teachers;
  })().finally(() => {
    publicTeachersInFlight = null;
  });

  publicTeachersInFlight = promise;
  return promise;
}

function teacherRoomMatchesClass(roomValue: string | undefined, cls: PublicNormalizedClassId): boolean {
  if (!roomValue) return false;
  const compact = String(roomValue).trim().replace(/\s+/g, '');
  return (
    compact === cls.classCode ||
    compact === cls.classId ||
    compact === `${cls.grade}학년${cls.classNum}반` ||
    compact.includes(cls.classCode)
  );
}

function resolvePeriodSubjectAndTeacher(
  rawCell: string,
  dayKey: PublicWeekdayKey,
  periodNum: number,
  cls: PublicNormalizedClassId,
  teachers: PublicTeacherMeta[],
  teacherByName: Map<string, PublicTeacherMeta>,
  homeroomTeacher: PublicTeacherMeta | undefined
): { subject: string; teacher: string } {
  const cell = rawCell.trim();

  // Friday 6th period is HR (학급자치활동) unless the teacher explicitly teaches a regular class then
  if (dayKey === 'Fri' && periodNum === 6) {
    if (cell.toUpperCase() === 'HR') {
      return { subject: 'HR', teacher: homeroomTeacher?.name || '' };
    }
    const matchedTeacher = teacherByName.get(cell);
    const teachesRegularClass = matchedTeacher
      ? teacherRoomMatchesClass(matchedTeacher.timetable?.Fri?.[String(periodNum)], cls)
      : false;
    if (!teachesRegularClass) {
      return { subject: 'HR', teacher: cell };
    }
  }

  // Split possible co-teaching entries (e.g. "이선애, 김가영" or "김성주/이규현")
  const tokens = cell
    .split(/[,/·]+/)
    .map((s) => s.trim())
    .filter(Boolean);

  const subjects: string[] = [];
  let matchedAnyTeacher = false;

  for (const token of tokens) {
    let matched: PublicTeacherMeta | undefined = teacherByName.get(token);

    // Handle shared-name suffixes like "오유진" -> "오유진A" / "오유진B" using that slot's timetable
    if (!matched) {
      const prefixMatches = teachers.filter(
        (t) => t.name.startsWith(token) && t.name.length <= token.length + 2
      );
      if (prefixMatches.length > 0) {
        matched =
          prefixMatches.find((t) => teacherRoomMatchesClass(t.timetable?.[dayKey]?.[String(periodNum)], cls)) ||
          prefixMatches[0];
      }
    }

    // Handle trailing suffix in class cell like "유상원B" -> "유상원"
    if (!matched && /[A-Za-z]$/.test(token)) {
      matched = teacherByName.get(token.replace(/[A-Za-z]+$/, '').trim());
    }

    if (matched) {
      matchedAnyTeacher = true;
      if (matched.subject && !subjects.includes(matched.subject)) {
        subjects.push(matched.subject);
      }
    }
  }

  if (matchedAnyTeacher) {
    return {
      subject: subjects.join(', '),
      teacher: cell,
    };
  }

  // Non-teacher literal label (e.g. "자습", "창체", "동아리")
  return {
    subject: cell,
    teacher: '',
  };
}

function getQueryParam(req: ApiRequest, key: string): string | undefined {
  if (req.query && key in req.query) {
    const val = req.query[key];
    return Array.isArray(val) ? val[0] : val;
  }
  if (req.url) {
    try {
      const parsed = new URL(req.url, 'http://localhost');
      const val = parsed.searchParams.get(key);
      return val === null ? undefined : val;
    } catch {
      return undefined;
    }
  }
  return undefined;
}

function sendJson(res: ApiResponse, statusCode: number, payload: unknown): void {
  if (typeof res.status === 'function' && typeof res.json === 'function') {
    res.status(statusCode).json(payload);
    return;
  }
  res.statusCode = statusCode;
  res.setHeader('Content-Type', 'application/json; charset=utf-8');
  res.end(JSON.stringify(payload));
}

function setPublicTimetableCorsHeaders(res: ApiResponse): void {
  res.setHeader('Access-Control-Allow-Origin', '*');
  res.setHeader('Access-Control-Allow-Methods', 'GET, OPTIONS');
  res.setHeader('Access-Control-Allow-Headers', 'Content-Type');
  res.setHeader('Access-Control-Max-Age', '86400');
}

export default async function handler(req: ApiRequest, res: ApiResponse): Promise<void> {
  setPublicTimetableCorsHeaders(res);
  res.setHeader('X-Robots-Tag', 'noindex, nofollow, noarchive, nosnippet');

  if (req.method === 'OPTIONS') {
    res.statusCode = 204;
    res.end();
    return;
  }

  if (req.method && req.method !== 'GET') {
    sendJson(res, 405, {
      ok: false,
      error: 'GET 요청만 지원합니다.',
    });
    return;
  }

  res.setHeader('Cache-Control', 'public, s-maxage=60, stale-while-revalidate=300');

  try {
    const normalizedClass = normalizePublicClassId(getQueryParam(req, 'classId'));
    if (!normalizedClass) {
      sendJson(res, 400, {
        ok: false,
        error: '유효한 학급 코드(classId)를 입력해 주세요. (예: 1-1, 2-5, 3-11, 1학년 1반)',
      });
      return;
    }

    const normalizedDay = normalizePublicDayOrKstFallback(getQueryParam(req, 'day'));

    // Weekend (Saturday / Sunday): return valid empty schedule
    if (!normalizedDay.dayKey) {
      sendJson(res, 200, {
        ok: true,
        classId: normalizedClass.classId,
        day: normalizedDay.dayKo,
        periods: [],
      });
      return;
    }

    const [classRecord, teachers] = await Promise.all([
      fetchPublicClassRecord(normalizedClass.classCode),
      fetchPublicTeachersList(),
    ]);

    if (!classRecord) {
      sendJson(res, 404, {
        ok: false,
        error: `${normalizedClass.classId} 학급의 시간표 정보를 찾을 수 없습니다.`,
      });
      return;
    }

    const teacherByName = new Map<string, PublicTeacherMeta>();
    for (const t of teachers) {
      teacherByName.set(t.name, t);
    }

    const homeroomTeacher = teachers.find(
      (t) =>
        t.homeroom === normalizedClass.classCode ||
        t.homeroom === normalizedClass.classId ||
        t.homeroom === `${normalizedClass.grade}학년 ${normalizedClass.classNum}반`
    );

    const daySchedule = classRecord.timetable?.[normalizedDay.dayKey] || {};
    const periodsList: Array<{ period: number; subject: string; teacher: string }> = [];

    for (let p = 1; p <= 7; p++) {
      const rawCell = String(daySchedule[String(p)] ?? daySchedule[p as unknown as string] ?? '').trim();
      if (!rawCell) continue;

      const { subject, teacher } = resolvePeriodSubjectAndTeacher(
        rawCell,
        normalizedDay.dayKey,
        p,
        normalizedClass,
        teachers,
        teacherByName,
        homeroomTeacher
      );

      // Strict allowlist projection: only period, subject, teacher (no PII/metadata)
      periodsList.push({
        period: p,
        subject,
        teacher,
      });
    }

    sendJson(res, 200, {
      ok: true,
      classId: normalizedClass.classId,
      day: normalizedDay.dayKo,
      periods: periodsList,
    });
  } catch (err: any) {
    console.error('[PublicTimetable Vercel] Error serving timetable:', err?.message || err);
    sendJson(res, 500, {
      ok: false,
      error: '시간표 데이터를 조회하는 중 오류가 발생했습니다.',
    });
  }
}
