import fs from 'node:fs';
import path from 'node:path';
import { createRequire } from 'node:module';
import type { IncomingMessage, ServerResponse } from 'node:http';

const require = createRequire(import.meta.url);

interface ApiRequest extends IncomingMessage {
  query?: Record<string, string | string[] | undefined>;
}

interface ApiResponse extends ServerResponse {
  status?: (code: number) => ApiResponse;
  json?: (body: unknown) => ApiResponse | void;
  send?: (body: unknown) => ApiResponse | void;
}

interface PublicTeacherDirectoryEntry {
  name: string;
  subject: string;
  homeroom: string;
}

interface PublicTeachersDirectoryPayload {
  updatedAt: string;
  teachers: PublicTeacherDirectoryEntry[];
}

interface FirebaseRestConfig {
  projectId: string;
  apiKey: string;
  databaseId: string;
}

const PUBLIC_TEACHERS_CACHE_TTL_MS = 5 * 60 * 1000; // 5 minutes
const PUBLIC_FIRESTORE_TIMEOUT_MS = 3500;

let publicDirectoryCache: { payload: PublicTeachersDirectoryPayload; expiresAt: number } | null = null;
let publicDirectoryInFlight: Promise<PublicTeachersDirectoryPayload> | null = null;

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

function getDefaultTeachersMtimeIso(): string | null {
  const candidatePaths = [
    path.join(process.cwd(), 'src/data/defaultTeachers.json'),
    path.resolve(process.cwd(), 'src/data/defaultTeachers.json'),
  ];

  for (const filePath of candidatePaths) {
    try {
      if (fs.existsSync(filePath)) {
        return fs.statSync(filePath).mtime.toISOString();
      }
    } catch {
      // Ignore stat failures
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

function normalizeHomeroom(raw: unknown): string {
  if (typeof raw !== 'string') return '';
  const compact = raw.trim().replace(/\s+/g, '');
  if (!compact) return '';

  let match = compact.match(/^(\d)-0?(\d{1,2})반?$/);
  if (!match) {
    match = compact.match(/^(\d)학년0?(\d{1,2})반?$/);
  }
  if (!match) {
    match = compact.match(/^(\d)(\d{2})반?$/);
  }

  if (match) {
    const grade = parseInt(match[1], 10);
    const classNum = parseInt(match[2], 10);
    if (grade >= 1 && grade <= 6 && classNum >= 1 && classNum <= 30) {
      return `${grade}-${classNum}`;
    }
  }

  return raw.trim();
}

function loadLocalDefaultTeachers(): PublicTeacherDirectoryEntry[] {
  const parsed = readJsonAsset<unknown[]>(
    'src/data/defaultTeachers.json',
    () => require('../../src/data/defaultTeachers.json')
  );
  if (!Array.isArray(parsed)) return [];
  return parsed
    .filter((t: any) => t && typeof t.name === 'string' && t.name.trim())
    .map((t: any) => ({
      name: String(t.name).trim(),
      subject: typeof t.subject === 'string' ? t.subject.trim() : '',
      homeroom: normalizeHomeroom(t.homeroom),
    }));
}

async function fetchPublicTeachersDirectory(): Promise<PublicTeachersDirectoryPayload> {
  const now = Date.now();
  if (publicDirectoryCache && publicDirectoryCache.expiresAt > now) {
    return publicDirectoryCache.payload;
  }

  if (publicDirectoryInFlight) {
    return publicDirectoryInFlight;
  }

  const promise = (async (): Promise<PublicTeachersDirectoryPayload> => {
    const teacherMap = new Map<string, PublicTeacherDirectoryEntry>();
    let latestUpdatedMs = 0;

    // 1. Baseline from bundled/local defaultTeachers.json
    for (const t of loadLocalDefaultTeachers()) {
      teacherMap.set(t.name, t);
    }

    const fileMtimeIso = getDefaultTeachersMtimeIso();
    if (fileMtimeIso) {
      const mtimeMs = Date.parse(fileMtimeIso);
      if (!Number.isNaN(mtimeMs) && mtimeMs > latestUpdatedMs) {
        latestUpdatedMs = mtimeMs;
      }
    }

    // 2. Overlay live data from Firestore cloud database (strict allowlist: name, subject, homeroom)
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
              select: {
                fields: [
                  { fieldPath: 'name' },
                  { fieldPath: 'subject' },
                  { fieldPath: 'homeroom' },
                ],
              },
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
                subject:
                  typeof data.subject === 'string' && data.subject.trim()
                    ? data.subject.trim()
                    : (prev?.subject || ''),
                homeroom:
                  typeof data.homeroom === 'string'
                    ? normalizeHomeroom(data.homeroom)
                    : (prev?.homeroom || ''),
              });

              if (typeof docObj.updateTime === 'string') {
                const parsedMs = Date.parse(docObj.updateTime);
                if (!Number.isNaN(parsedMs) && parsedMs > latestUpdatedMs) {
                  latestUpdatedMs = parsedMs;
                }
              }
            }
          }
        }
      } catch (err: any) {
        console.warn('[PublicTeachers] Firestore teachers read fallback:', err?.message || err);
      }
    }

    const teachers = Array.from(teacherMap.values())
      .map((t) => ({
        name: t.name,
        subject: t.subject,
        homeroom: t.homeroom,
      }))
      .sort((a, b) => a.name.localeCompare(b.name, 'ko-KR'));

    const payload: PublicTeachersDirectoryPayload = {
      updatedAt: latestUpdatedMs > 0 ? new Date(latestUpdatedMs).toISOString() : new Date().toISOString(),
      teachers,
    };

    publicDirectoryCache = {
      payload,
      expiresAt: Date.now() + PUBLIC_TEACHERS_CACHE_TTL_MS,
    };
    return payload;
  })().finally(() => {
    publicDirectoryInFlight = null;
  });

  publicDirectoryInFlight = promise;
  return promise;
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

function setPublicCorsHeaders(res: ApiResponse): void {
  res.setHeader('Access-Control-Allow-Origin', '*');
  res.setHeader('Access-Control-Allow-Methods', 'GET, OPTIONS');
  res.setHeader('Access-Control-Allow-Headers', 'Content-Type');
  res.setHeader('Access-Control-Max-Age', '86400');
}

export default async function handler(req: ApiRequest, res: ApiResponse): Promise<void> {
  setPublicCorsHeaders(res);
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

  res.setHeader('Cache-Control', 'public, s-maxage=300, stale-while-revalidate=600');

  try {
    const payload = await fetchPublicTeachersDirectory();
    sendJson(res, 200, payload);
  } catch (err: any) {
    console.error('[PublicTeachers Vercel] Error serving teachers:', err?.message || err);
    sendJson(res, 500, {
      ok: false,
      error: '교사 목록 데이터를 조회하는 중 오류가 발생했습니다.',
    });
  }
}
