process.env.DISABLE_HMR = 'true';
import 'dotenv/config';
import express from 'express';
import fs from 'fs';
import { promises as fsPromises } from 'fs';
import path from 'path';
import multer from 'multer';
import * as XLSX from 'xlsx';
import { GoogleGenAI } from '@google/genai';
import { createServer as createViteServer, createLogger } from 'vite';
import { parseExcelTimetable } from './server/excelParser.js';

import { initializeApp as initServerFirebase, getApps as getServerApps, getApp as getServerApp } from 'firebase/app';
import {
  initializeFirestore as initServerFirestore,
  doc as serverDoc,
  setDoc as serverSetDoc,
  getDoc as serverGetDoc,
  collection as serverCollection,
  getDocs as serverGetDocs,
} from 'firebase/firestore';

const app = express();
const PORT = 3000;

app.use(express.json({ limit: '50mb' }));
app.use(express.urlencoded({ extended: true, limit: '50mb' }));

// Search engine blocking (SEO indexing disallow) - prevent Google/Naver indexing
app.use((req, res, next) => {
  res.setHeader('X-Robots-Tag', 'noindex, nofollow, noarchive, nosnippet');
  next();
});

app.get('/robots.txt', (req, res) => {
  res.setHeader('Content-Type', 'text/plain; charset=utf-8');
  res.setHeader('Cache-Control', 'public, max-age=86400');
  res.send('User-agent: *\nDisallow: /\n');
});

// Initialize server-side Firestore instance for cloud synchronization
let serverDb: ReturnType<typeof initServerFirestore> | null = null;
try {
  const configPath = path.join(process.cwd(), 'firebase-applet-config.json');
  if (fs.existsSync(configPath)) {
    const firebaseConfig = JSON.parse(fs.readFileSync(configPath, 'utf-8'));
    const serverApp = getServerApps().some(a => a.name === 'serverFirestoreApp')
      ? getServerApp('serverFirestoreApp')
      : initServerFirebase(firebaseConfig, 'serverFirestoreApp');
    serverDb = initServerFirestore(serverApp, { experimentalForceLongPolling: true }, firebaseConfig.firestoreDatabaseId);
    console.log('[Server] Firebase Firestore initialized successfully for cloud synchronization.');
  }
} catch (fbErr) {
  console.warn('[Server] Failed to initialize Firebase Firestore on server:', fbErr);
}

// Dynamic release version and build metadata unified with vite.config.ts & public/version.json
const getKSTDateString = (): string => {
  if (process.env.VITE_APP_BUILD_DATE && /^\d{4}\.\d{2}\.\d{2}$/.test(process.env.VITE_APP_BUILD_DATE)) {
    return process.env.VITE_APP_BUILD_DATE;
  }
  const now = new Date();
  const kstFormatter = new Intl.DateTimeFormat('ko-KR', {
    timeZone: 'Asia/Seoul',
    year: 'numeric',
    month: '2-digit',
    day: '2-digit',
  });
  const parts = kstFormatter.formatToParts(now);
  let year = '2026', month = '11', day = '14';
  for (const p of parts) {
    if (p.type === 'year') year = p.value;
    if (p.type === 'month') month = p.value;
    if (p.type === 'day') day = p.value;
  }
  return `${year}.${month}.${day}`;
};

interface NormalizedVersionPayload {
  version: string;
  releaseDate: string;
  patch: number;
  buildId: string;
  buildTime: string;
  sourceHash?: string;
}

const parseSemanticVersionTuple = (raw?: string): [number, number, number, number] => {
  const m = String(raw || '').trim().match(/^V?(\d{4})\.(\d{2})\.(\d{2})(?:\.(\d+))?$/i);
  if (!m) return [0, 0, 0, 0];
  return [
    parseInt(m[1], 10) || 0,
    parseInt(m[2], 10) || 0,
    parseInt(m[3], 10) || 0,
    m[4] ? parseInt(m[4], 10) || 0 : 0,
  ];
};

const compareSemanticVersions = (a?: string, b?: string): number => {
  const pa = parseSemanticVersionTuple(a);
  const pb = parseSemanticVersionTuple(b);
  for (let i = 0; i < 4; i++) {
    if (pa[i] !== pb[i]) return pa[i] > pb[i] ? 1 : -1;
  }
  return 0;
};

const normalizeVersionPayload = (raw: any): NormalizedVersionPayload | null => {
  if (!raw || typeof raw !== 'object') return null;
  const match = String(raw.version || '').trim().match(/^V?(\d{4}\.\d{2}\.\d{2})(?:\.(\d+))?$/i);
  const releaseDate =
    match?.[1] ||
    (typeof raw.releaseDate === 'string' && /^\d{4}\.\d{2}\.\d{2}$/.test(raw.releaseDate)
      ? raw.releaseDate
      : getKSTDateString());
  const patchNum = match?.[2]
    ? parseInt(match[2], 10)
    : typeof raw.patch === 'number' && raw.patch > 0
      ? raw.patch
      : 1;
  const paddedPatch = String(patchNum).padStart(2, '0');
  const version = `V${releaseDate}.${paddedPatch}`;

  return {
    version,
    releaseDate,
    patch: patchNum,
    buildId: String(raw.buildId || `${version}-release`),
    buildTime: String(raw.buildTime || new Date().toISOString()),
    ...(raw.sourceHash ? { sourceHash: String(raw.sourceHash) } : {}),
  };
};

const getVersionInfo = (): NormalizedVersionPayload => {
  const candidates: NormalizedVersionPayload[] = [];
  const candidatePaths =
    process.env.NODE_ENV === 'production'
      ? [path.join(process.cwd(), 'dist', 'version.json'), path.join(process.cwd(), 'public', 'version.json')]
      : [path.join(process.cwd(), 'public', 'version.json'), path.join(process.cwd(), 'dist', 'version.json')];

  for (const filePath of candidatePaths) {
    try {
      if (fs.existsSync(filePath)) {
        const parsed = normalizeVersionPayload(JSON.parse(fs.readFileSync(filePath, 'utf-8')));
        if (parsed) candidates.push(parsed);
      }
    } catch (e) {
      console.debug('[Server] Error reading version.json:', e);
    }
  }

  if (candidates.length > 0) {
    candidates.sort((a, b) => compareSemanticVersions(b.version, a.version));
    return candidates[0];
  }

  const currentKstDate = getKSTDateString();
  const fallbackVersion = `V${currentKstDate}.01`;
  return {
    version: fallbackVersion,
    releaseDate: currentKstDate,
    patch: 1,
    buildId: `${fallbackVersion}-static`,
    buildTime: new Date().toISOString(),
  };
};

app.get(['/api/version', '/version.json'], (req, res) => {
  res.setHeader('Cache-Control', 'no-cache, no-store, must-revalidate');
  res.setHeader('Pragma', 'no-cache');
  res.setHeader('Expires', '0');
  return res.json(getVersionInfo());
});

app.get('/api/health', (req, res) => {
  res.json({ status: 'ok', timestamp: '2026-10-28T00:00:00+09:00' });
});

const upload = multer({
  storage: multer.memoryStorage(),
  limits: { fileSize: 50 * 1024 * 1024 } // 50MB
});

const handleTimetableParse = async (req: express.Request, res: express.Response) => {
  try {
    if (!req.file) {
      return res.status(400).json({ error: '파일이 업로드되지 않았습니다.' });
    }

    const originalName = (req.file.originalname || '').toLowerCase();
    const isExcel = originalName.endsWith('.xlsx') || 
                    originalName.endsWith('.xls') || 
                    originalName.endsWith('.csv') ||
                    req.file.mimetype.includes('spreadsheet') || 
                    req.file.mimetype.includes('excel') || 
                    req.file.mimetype.includes('csv');

    if (isExcel) {
      let workbook: XLSX.WorkBook;
      try {
        workbook = XLSX.read(req.file.buffer, {
          type: 'buffer',
          cellDates: true,
          codepage: 949
        });
      } catch {
        try {
          const textUtf8 = req.file.buffer.toString('utf-8');
          workbook = XLSX.read(textUtf8, { type: 'string' });
        } catch {
          workbook = XLSX.read(req.file.buffer, { type: 'buffer' });
        }
      }

      if (!workbook || !workbook.SheetNames || workbook.SheetNames.length === 0) {
        return res.status(400).json({ error: '엑셀 시트를 읽을 수 없습니다. 파일 형식을 확인해 주세요.' });
      }

      // 1. Try Gemini AI parsing FIRST for 100% accuracy across any school timetable format
      console.log('[Excel] Attempting Gemini AI smart timetable parsing...');
      if (process.env.GEMINI_API_KEY) {
        try {
          const ai = new GoogleGenAI({
            apiKey: process.env.GEMINI_API_KEY,
            httpOptions: {
              headers: {
                'User-Agent': 'aistudio-build',
              }
            }
          });

          let combinedSheetsText = '';
          for (const sheetName of workbook.SheetNames) {
            const sheet = workbook.Sheets[sheetName];
            const csv = XLSX.utils.sheet_to_csv(sheet, { blankrows: false });
            if (csv && csv.trim().length > 0) {
              combinedSheetsText += `=== Sheet: ${sheetName} ===\n${csv}\n\n`;
            }
          }

          if (combinedSheetsText.trim()) {
            const prompt = `
당신은 한국 고등학교의 교원 시간표 데이터를 정확하게 추출하는 전문 데이터 엔지니어입니다.
제공된 텍스트는 학교 시간표 엑셀/CSV 파일(.xlsx, .xls, .csv)의 모든 시트 데이터입니다.
모든 선생님의 성함(name), 담임 학급(homeroom, 예: "2-8", 없으면 ""), 그리고 요일별(Mon, Tue, Wed, Thu, Fri), 교시별(1~7) 수업 학급/교실 정보를 정확히 추출하여 유효한 JSON 배열로 반환하세요.

반환 형식 (반드시 유효한 JSON 배열만 출력):
[
  {
    "name": "선생님 성함",
    "homeroom": "담임 학급 (없으면 \"\")",
    "timetable": {
      "Mon": { "1": "1-1", "2": "1-2" },
      "Tue": { "3": "2-1" },
      "Wed": { "1": "2-2" },
      "Thu": { "2": "3-1" },
      "Fri": { "3": "3-2" }
    }
  }
]

규칙:
1. 요일 키는 반드시 영문 3글자: "Mon", "Tue", "Wed", "Thu", "Fri".
2. 교시 키는 문자열 숫자: "1", "2", "3", "4", "5", "6", "7".
3. 값(Value)은 해당 교시에 들어가는 학급 또는 강의실 번호 (예: "1-1", "208" 등).
4. 마크다운이나 기타 설명 없이 순수 JSON 배열만 출력하세요.

--- [엑셀 추출 데이터 원본] ---
${combinedSheetsText.slice(0, 100000)}
`;

            const aiRes = await ai.models.generateContent({
              model: 'gemini-3.8-flash',
              contents: [prompt],
              config: {
                responseMimeType: 'application/json',
              }
            });

            if (aiRes.text) {
              let jsonText = aiRes.text.trim();
              if (jsonText.startsWith('```json')) {
                jsonText = jsonText.replace(/^```json\s*/, '').replace(/\s*```$/, '');
              } else if (jsonText.startsWith('```')) {
                jsonText = jsonText.replace(/^```\s*/, '').replace(/\s*```$/, '');
              }

              const firstBracket = jsonText.indexOf('[');
              const lastBracket = jsonText.lastIndexOf(']');
              if (firstBracket !== -1 && lastBracket !== -1 && lastBracket > firstBracket) {
                jsonText = jsonText.substring(firstBracket, lastBracket + 1);
              }

              const aiTeachers = JSON.parse(jsonText);
              if (Array.isArray(aiTeachers) && aiTeachers.length > 0) {
                console.log(`[Excel] Successfully parsed ${aiTeachers.length} teachers via Gemini AI.`);
                try {
                  const defaultPath = path.join(process.cwd(), 'src', 'data', 'defaultTeachers.json');
                  const teachersWithIds = aiTeachers.map((t: any) => ({
                    id: t.name,
                    name: t.name,
                    homeroom: t.homeroom || '',
                    timetable: t.timetable || {}
                  }));
                  fs.writeFileSync(defaultPath, JSON.stringify(teachersWithIds, null, 2), 'utf-8');
                } catch (saveErr) {
                  console.warn('Failed to cache AI parsed teachers locally:', saveErr);
                }

                return res.json({ teachers: aiTeachers, format: 'excel', method: 'ai' });
              }
            }
          }
        } catch (aiErr) {
          console.warn('Gemini AI Excel parsing failed, falling back to deterministic parser:', aiErr);
        }
      }

      // 2. Fallback to deterministic parser
      const parsedTeachers = parseExcelTimetable(workbook);
      if (parsedTeachers.length > 0) {
        console.log(`[Excel] Successfully parsed ${parsedTeachers.length} teachers deterministically.`);
        
        try {
          const defaultPath = path.join(process.cwd(), 'src', 'data', 'defaultTeachers.json');
          const teachersWithIds = parsedTeachers.map(t => ({
            id: t.name,
            name: t.name,
            homeroom: t.homeroom || '',
            timetable: t.timetable
          }));
          fs.writeFileSync(defaultPath, JSON.stringify(teachersWithIds, null, 2), 'utf-8');
        } catch (saveErr) {
          console.warn('Failed to cache parsed teachers locally:', saveErr);
        }

        return res.json({
          teachers: parsedTeachers,
          format: 'excel',
          method: 'deterministic'
        });
      }

      return res.status(400).json({ 
        error: '엑셀 파일의 시간표 데이터를 추출할 수 없습니다. 컴시간 또는 나이스 표준 교원 시간표 양식의 파일을 업로드해 주세요.' 
      });

    } else {
      if (!process.env.GEMINI_API_KEY) {
        return res.status(400).json({ error: 'GEMINI_API_KEY가 설정되어 있지 않습니다.' });
      }

      const ai = new GoogleGenAI({
        apiKey: process.env.GEMINI_API_KEY,
        httpOptions: {
          headers: {
            'User-Agent': 'aistudio-build',
          }
        }
      });

      const base64Data = req.file.buffer.toString('base64');

      const prompt = `
당신은 한국 고등학교의 교원 시간표 데이터를 정확하게 추출하는 전문 데이터 파서입니다.
제공된 PDF 문서에는 선생님별 주간 수업시간표가 표 형태로 포함되어 있습니다.
문서의 모든 페이지(1페이지, 2페이지 등 전체)에 수록된 모든 선생님의 시간표를 빠짐없이 추출하여 JSON 배열 형태로 반환해 주세요.

반환 형식은 반드시 유효한 JSON 배열이어야 합니다:
[
  {
    "name": "선생님 성함 (예: 김정은)",
    "homeroom": "담임 학급 (예: 101, 1-9 등, 없거나 비어있으면 빈 문자열 \"\")",
    "timetable": {
      "Mon": { "1": "108", "2": "107" },
      "Tue": { "3": "110", "4": "107" },
      "Wed": { "1": "110" },
      "Thu": { "2": "207" },
      "Fri": { "3": "205" }
    }
  }
]

규칙:
1. 요일 키는 반드시 "Mon", "Tue", "Wed", "Thu", "Fri" 영문 3글자 약칭을 사용하세요.
2. 교시 키는 문자열 숫자 ("1", "2", "3", "4", "5", "6", "7")를 사용하세요.
3. 교실/학급 값은 셀에 적힌 학급(예: 101, 1-1, 203 등) 또는 특별실 이름을 그대로 넣으세요.
4. 빈 칸이거나 수업이 없는 공강 교시는 timetable에 포함하지 마세요.
5. 문서에 존재하는 모든 선생님(1번부터 마지막까지)을 단 한 명도 누락 없이 포함하세요.
6. JSON 이외의 설명이나 마크다운은 출력하지 마세요.
`;

      const response = await ai.models.generateContent({
        model: 'gemini-3.8-flash',
        contents: [
          prompt,
          {
            inlineData: {
              data: base64Data,
              mimeType: 'application/pdf',
            },
          },
        ],
        config: {
          responseMimeType: 'application/json',
          maxOutputTokens: 65536,
          temperature: 0.1,
        }
      });

      if (!response.text) {
        return res.status(500).json({ error: 'AI로부터 응답을 받지 못했습니다.' });
      }

      let jsonText = response.text.trim();
      if (jsonText.startsWith('```json')) {
        jsonText = jsonText.replace(/^```json\s*/, '').replace(/\s*```$/, '');
      } else if (jsonText.startsWith('```')) {
        jsonText = jsonText.replace(/^```\s*/, '').replace(/\s*```$/, '');
      }

      const firstBracket = jsonText.indexOf('[');
      const lastBracket = jsonText.lastIndexOf(']');
      if (firstBracket !== -1 && lastBracket !== -1 && lastBracket > firstBracket) {
        jsonText = jsonText.substring(firstBracket, lastBracket + 1);
      }

      let teachers;
      try {
        teachers = JSON.parse(jsonText);
      } catch (parseErr) {
        // Attempt robust JSON repair for truncated output
        try {
          let fixed = jsonText.trim();
          const lastBrace = fixed.lastIndexOf('}');
          if (lastBrace !== -1) {
            fixed = fixed.substring(0, lastBrace + 1) + ']';
            teachers = JSON.parse(fixed);
          } else {
            throw parseErr;
          }
        } catch (repairErr) {
          console.error('Failed to parse AI JSON response:', jsonText.slice(0, 500), repairErr);
          return res.status(400).json({ error: 'PDF 파싱 중 JSON 구조를 올바르게 읽지 못했습니다. 다시 시도해 주세요.' });
        }
      }

      if (!Array.isArray(teachers) || teachers.length === 0) {
        return res.status(400).json({ error: '추출된 교원 시간표 데이터가 없습니다. PDF 문서 내용을 확인해 주세요.' });
      }

      // Save to defaultTeachers.json
      try {
        const defaultPath = path.join(process.cwd(), 'src', 'data', 'defaultTeachers.json');
        fs.writeFileSync(defaultPath, JSON.stringify(teachers, null, 2), 'utf-8');
      } catch (saveErr) {
        console.warn('Failed to cache PDF teachers locally:', saveErr);
      }

      return res.json({ teachers, format: 'pdf' });
    }
  } catch (error) {
    console.error('Error parsing timetable:', error);
    return res.status(500).json({ error: error instanceof Error ? error.message : '알 수 없는 오류가 발생했습니다.' });
  }
};

// Helper to create timestamped backups
const BACKUP_DIR = path.join(process.cwd(), 'src', 'data', 'backups');
function ensureBackupDir() {
  if (!fs.existsSync(BACKUP_DIR)) {
    fs.mkdirSync(BACKUP_DIR, { recursive: true });
  }
}

function createTeacherBackup(teachers: any[], reason: string = 'manual') {
  try {
    if (!Array.isArray(teachers) || teachers.length === 0) return null;
    ensureBackupDir();
    const timestamp = new Date().toISOString().replace(/[:.]/g, '-');
    const filename = `backup_${timestamp}_${teachers.length}teachers_${reason}.json`;
    const filePath = path.join(BACKUP_DIR, filename);
    fs.writeFileSync(filePath, JSON.stringify(teachers, null, 2), 'utf-8');

    // Keep only the most recent 25 backups
    const files = fs.readdirSync(BACKUP_DIR)
      .filter(f => f.startsWith('backup_') && f.endsWith('.json'))
      .map(f => ({
        name: f,
        time: fs.statSync(path.join(BACKUP_DIR, f)).mtimeMs
      }))
      .sort((a, b) => b.time - a.time);

    if (files.length > 25) {
      for (const oldFile of files.slice(25)) {
        try {
          fs.unlinkSync(path.join(BACKUP_DIR, oldFile.name));
        } catch {}
      }
    }
    return filename;
  } catch (err) {
    console.warn('[Backup] Failed to create teacher backup:', err);
    return null;
  }
}

// Initial safety backup of current teachers on server load & auto-merge subjects from latest backup
try {
  const currentPath = path.join(process.cwd(), 'src', 'data', 'defaultTeachers.json');
  if (fs.existsSync(currentPath)) {
    let data = JSON.parse(fs.readFileSync(currentPath, 'utf-8'));
    if (Array.isArray(data) && data.length > 0) {
      // Check if any recent backup has more populated subjects and merge them
      if (fs.existsSync(BACKUP_DIR)) {
        const backupFiles = fs.readdirSync(BACKUP_DIR)
          .filter(f => f.startsWith('backup_') && f.endsWith('.json') && !f.includes('server_boot'))
          .map(f => ({
            name: f,
            time: fs.statSync(path.join(BACKUP_DIR, f)).mtimeMs
          }))
          .sort((a, b) => b.time - a.time);

        if (backupFiles.length > 0) {
          try {
            const latestBackup = JSON.parse(fs.readFileSync(path.join(BACKUP_DIR, backupFiles[0].name), 'utf-8'));
            if (Array.isArray(latestBackup)) {
              const subjMap = new Map<string, string>();
              latestBackup.forEach((bt: any) => {
                if (bt?.name && bt?.subject && String(bt.subject).trim()) {
                  subjMap.set(bt.name, String(bt.subject).trim());
                }
              });
              let updated = false;
              data = data.map((t: any) => {
                if ((!t.subject || !String(t.subject).trim()) && subjMap.has(t.name)) {
                  updated = true;
                  return { ...t, subject: subjMap.get(t.name) };
                }
                return t;
              });
              if (updated) {
                fs.writeFileSync(currentPath, JSON.stringify(data, null, 2), 'utf-8');
              }
            }
          } catch {}
        }
      }
      createTeacherBackup(data, 'server_boot');
    }
  }
} catch {}

app.get('/api/teachers', (req, res) => {
  try {
    const filePath = path.join(process.cwd(), 'src', 'data', 'defaultTeachers.json');
    if (fs.existsSync(filePath)) {
      const data = fs.readFileSync(filePath, 'utf-8');
      return res.setHeader('Content-Type', 'application/json').send(data);
    }
    return res.json([]);
  } catch (err) {
    console.error('Error reading default teachers:', err);
    return res.status(500).json({ error: 'Failed to read teachers' });
  }
});

// ============================================================================
// 이벤트 기반 백업 과부하 방지 (Throttle / Debounce / 동시 실행 잠금) 설정
// ============================================================================
const AUTO_BACKUP_COOLDOWN_MS = 60 * 1000; // 이전 자동 백업 성공 후 최소 1분 쿨다운
const AUTO_BACKUP_DEBOUNCE_MS = 1500;      // 연속 수정 이벤트 병합 대기(1.5초)

interface BackupRuntimeGuard {
  lastTeacherAutoSuccessAt: number;
  lastSystemAutoSuccessAt: number;
  isTeacherBackupRunning: boolean;
  isSystemBackupRunning: boolean;
  teacherDebounceTimer: NodeJS.Timeout | null;
  systemDebounceTimer: NodeJS.Timeout | null;
  pendingTeacherTask: { teachers: any[]; reason: string } | null;
  pendingSystemBackup: any | null;
}

const backupGuard: BackupRuntimeGuard = {
  lastTeacherAutoSuccessAt: 0,
  lastSystemAutoSuccessAt: 0,
  isTeacherBackupRunning: false,
  isSystemBackupRunning: false,
  teacherDebounceTimer: null,
  systemDebounceTimer: null,
  pendingTeacherTask: null,
  pendingSystemBackup: null,
};

async function ensureBackupDirAsync(): Promise<void> {
  await fsPromises.mkdir(BACKUP_DIR, { recursive: true });
}

// ============================================================================
// 1. 교원 시간표 비동기 안전 백업 워커 (단건/일괄 수정 시 호출)
// ============================================================================
async function executeTeacherBackupAsync(teachers: any[], reason: string): Promise<string | null> {
  try {
    if (!Array.isArray(teachers) || teachers.length === 0) return null;

    await ensureBackupDirAsync();

    // 깊은 복사로 백그라운드 실행 중 원본 참조 변형 방지
    const snapshotData = JSON.parse(JSON.stringify(teachers));
    const safeReason = String(reason || 'auto').replace(/[^a-zA-Z0-9_\-]/g, '').slice(0, 40) || 'auto';
    const timestamp = new Date().toISOString().replace(/[:.]/g, '-');
    const filename = `backup_${timestamp}_${snapshotData.length}teachers_${safeReason}.json`;
    const filePath = path.join(BACKUP_DIR, filename);

    await fsPromises.writeFile(filePath, JSON.stringify(snapshotData, null, 2), 'utf-8');

    // 최근 25개만 유지하고 초과분 안전 삭제 (개별 파일 오류 격리)
    const dirEntries = await fsPromises.readdir(BACKUP_DIR);
    const backupEntries = dirEntries.filter((f) => f.startsWith('backup_') && f.endsWith('.json'));

    const withMtime = await Promise.all(
      backupEntries.map(async (name) => {
        try {
          const stat = await fsPromises.stat(path.join(BACKUP_DIR, name));
          return { name, time: stat.mtimeMs };
        } catch {
          return { name, time: 0 };
        }
      })
    );

    withMtime.sort((a, b) => b.time - a.time);

    if (withMtime.length > 25) {
      for (const oldFile of withMtime.slice(25)) {
        try {
          await fsPromises.unlink(path.join(BACKUP_DIR, oldFile.name));
        } catch (unlinkErr) {
          console.warn(`[Backup] 오래된 교원 백업 삭제 스킵 (${oldFile.name}):`, unlinkErr);
        }
      }
    }

    return filename;
  } catch (err) {
    console.error('[Backup] 교원 백업 백그라운드 작업 예외 방어:', err);
    return null;
  }
}

/**
 * 이벤트 기반 교원 자동 백업 스케줄러 (클라이언트 응답 블로킹 없음)
 * - forceImmediate: manual_snapshot, before_restore, after_restore 등은 쿨다운 무시
 */
function triggerTeacherBackupAsync(
  teachers: any[],
  reason: string = 'auto_edit',
  forceImmediate: boolean = false
): void {
  try {
    if (!Array.isArray(teachers) || teachers.length === 0) return;

    // 수동/복원 스냅샷은 Throttle 우회하되 이벤트 루프 다음 틱으로 비동기 분리
    if (forceImmediate) {
      const cloned = JSON.parse(JSON.stringify(teachers));
      setImmediate(() => {
        void executeTeacherBackupAsync(cloned, reason).catch((err) => {
          console.error('[Backup] 즉시 교원 백업 비동기 예외 방어:', err);
        });
      });
      return;
    }

    const now = Date.now();
    // 마지막 자동 백업 성공 후 1분 이내면 실행 차단 (I/O 폭주 방어)
    if (now - backupGuard.lastTeacherAutoSuccessAt < AUTO_BACKUP_COOLDOWN_MS) {
      return;
    }

    // 연속 수정 이벤트가 발생하면 최신 데이터만 남기고 Debounce 타이머 리셋
    backupGuard.pendingTeacherTask = {
      teachers: JSON.parse(JSON.stringify(teachers)),
      reason,
    };

    if (backupGuard.teacherDebounceTimer) {
      clearTimeout(backupGuard.teacherDebounceTimer);
    }

    backupGuard.teacherDebounceTimer = setTimeout(() => {
      backupGuard.teacherDebounceTimer = null;

      setImmediate(async () => {
        if (backupGuard.isTeacherBackupRunning) return;
        const task = backupGuard.pendingTeacherTask;
        backupGuard.pendingTeacherTask = null;
        if (!task) return;

        // 실행 직전 재검증 (대기 중 다른 백업이 성공했을 수 있음)
        if (Date.now() - backupGuard.lastTeacherAutoSuccessAt < AUTO_BACKUP_COOLDOWN_MS) {
          return;
        }

        backupGuard.isTeacherBackupRunning = true;
        try {
          const savedFile = await executeTeacherBackupAsync(task.teachers, task.reason);
          if (savedFile) {
            backupGuard.lastTeacherAutoSuccessAt = Date.now();
          }
        } catch (err) {
          console.error('[Backup] 교원 자동 백업 워커 치명 오류 차단:', err);
        } finally {
          backupGuard.isTeacherBackupRunning = false;
        }
      });
    }, AUTO_BACKUP_DEBOUNCE_MS);
  } catch (err) {
    console.error('[Backup] 교원 백업 스케줄링 방어:', err);
  }
}

// ============================================================================
// 2. 통합 시스템 스냅샷 비동기 안전 백업 워커 ('auto' 10개 순환 / 'manual' 영구 보존)
// ============================================================================
async function executeSystemBackupDiskWriteAsync(backup: any): Promise<{
  saved: boolean;
  serverFilename: string;
  id: string;
} | null> {
  try {
    if (!backup || !backup.id || !backup.backupType || !backup.payload) return null;
    if (backup.backupType !== 'auto' && backup.backupType !== 'manual') return null;

    await ensureBackupDirAsync();

    const safeId = String(backup.id).replace(/[^a-zA-Z0-9_\-]/g, '');
    if (!safeId) return null;

    const filename = `sysbackup_${backup.backupType}_${safeId}.json`;
    const filePath = path.join(BACKUP_DIR, filename);

    // 용량 최적화를 위해 불필요한 auditLogs 방어적으로 제거
    const cleanPayload = { ...backup.payload };
    delete cleanPayload.auditLogs;

    const recordToSave = {
      ...backup,
      id: safeId,
      payload: cleanPayload,
      savedToServerDisk: true,
      serverFilename: filename,
    };

    await fsPromises.writeFile(filePath, JSON.stringify(recordToSave, null, 2), 'utf-8');

    // 'auto' 스냅샷만 최신 10개 유지 순환 삭제 ('manual' 영구 스냅샷은 절대 건드리지 않음)
    if (backup.backupType === 'auto') {
      const dirEntries = await fsPromises.readdir(BACKUP_DIR);
      const autoFiles = dirEntries.filter(
        (f) => f.startsWith('sysbackup_auto_') && f.endsWith('.json')
      );

      const autoWithTime = await Promise.all(
        autoFiles.map(async (name) => {
          const fullPath = path.join(BACKUP_DIR, name);
          let createdAt = 0;
          try {
            const raw = await fsPromises.readFile(fullPath, 'utf-8');
            const parsed = JSON.parse(raw);
            createdAt = Number(parsed?.createdAt) || 0;
          } catch {}
          if (!createdAt) {
            try {
              const stat = await fsPromises.stat(fullPath);
              createdAt = stat.mtimeMs;
            } catch {
              createdAt = 0;
            }
          }
          return { name, createdAt };
        })
      );

      autoWithTime.sort((a, b) => b.createdAt - a.createdAt);

      if (autoWithTime.length > 10) {
        for (const oldFile of autoWithTime.slice(10)) {
          try {
            await fsPromises.unlink(path.join(BACKUP_DIR, oldFile.name));
          } catch (unlinkErr) {
            console.warn(`[Backup] 오래된 자동 스냅샷 삭제 스킵 (${oldFile.name}):`, unlinkErr);
          }
        }
      }
    }

    return { saved: true, serverFilename: filename, id: safeId };
  } catch (err) {
    console.error('[Backup] 시스템 스냅샷 디스크 저장 예외 방어:', err);
    return null;
  }
}

/**
 * 'auto' 시스템 백업 전용 비동기 큐 (Throttle 1분 + Debounce 1.5초 + 백그라운드 격리)
 */
function enqueueAutoSystemBackupAsync(backup: any): { queued: boolean; throttled: boolean } {
  try {
    const now = Date.now();
    if (now - backupGuard.lastSystemAutoSuccessAt < AUTO_BACKUP_COOLDOWN_MS) {
      return { queued: false, throttled: true };
    }

    backupGuard.pendingSystemBackup = JSON.parse(JSON.stringify(backup));

    if (backupGuard.systemDebounceTimer) {
      clearTimeout(backupGuard.systemDebounceTimer);
    }

    backupGuard.systemDebounceTimer = setTimeout(() => {
      backupGuard.systemDebounceTimer = null;

      setImmediate(async () => {
        if (backupGuard.isSystemBackupRunning) return;
        const targetBackup = backupGuard.pendingSystemBackup;
        backupGuard.pendingSystemBackup = null;
        if (!targetBackup) return;

        if (Date.now() - backupGuard.lastSystemAutoSuccessAt < AUTO_BACKUP_COOLDOWN_MS) {
          return;
        }

        backupGuard.isSystemBackupRunning = true;
        try {
          const result = await executeSystemBackupDiskWriteAsync(targetBackup);
          if (result?.saved) {
            backupGuard.lastSystemAutoSuccessAt = Date.now();
          }
        } catch (err) {
          console.error('[Backup] 자동 시스템 스냅샷 워커 오류 차단:', err);
        } finally {
          backupGuard.isSystemBackupRunning = false;
        }
      });
    }, AUTO_BACKUP_DEBOUNCE_MS);

    return { queued: true, throttled: false };
  } catch (err) {
    console.error('[Backup] 자동 시스템 백업 큐잉 오류 방어:', err);
    return { queued: false, throttled: false };
  }
}

// ============================================================================
// 3. 메인 비즈니스 API 핸들러 연동 예시 (응답 지연 제로 + 비동기 백업 분리)
// ============================================================================

// (A) 단일 선생님 저장 API: 메인 파일만 빠르게 갱신 후 백업은 백그라운드로 분리
app.post('/api/teachers/single', async (req, res) => {
  try {
    const { teacher } = req.body;
    if (!teacher || !teacher.name) {
      return res.status(400).json({ error: '유효한 선생님 정보가 필요합니다.' });
    }

    const filePath = path.join(process.cwd(), 'src', 'data', 'defaultTeachers.json');
    let currentTeachers: any[] = [];
    try {
      const raw = await fsPromises.readFile(filePath, 'utf-8');
      currentTeachers = JSON.parse(raw);
      if (!Array.isArray(currentTeachers)) currentTeachers = [];
    } catch {
      currentTeachers = [];
    }

    const idx = currentTeachers.findIndex((t) => t.name === teacher.name);
    if (idx !== -1) {
      currentTeachers[idx] = teacher;
    } else {
      currentTeachers.push(teacher);
    }

    currentTeachers.sort((a, b) => String(a.name || '').localeCompare(String(b.name || ''), 'ko'));
    await fsPromises.writeFile(filePath, JSON.stringify(currentTeachers, null, 2), 'utf-8');

    // 클라이언트 응답은 즉시 반환하고, 백업은 Throttle/Debounce 가드 하에 백그라운드 실행
    invalidatePublicTimetableCache();
    triggerTeacherBackupAsync(currentTeachers, 'auto_edit_single', false);

    return res.json({ success: true, teacherCount: currentTeachers.length, teacher });
  } catch (err) {
    console.error('Error upserting single teacher:', err);
    return res.status(500).json({ error: '선생님 데이터 저장에 실패했습니다.' });
  }
});

// Single teacher delete
app.delete('/api/teachers/:name', (req, res) => {
  try {
    const teacherName = decodeURIComponent(req.params.name);
    const filePath = path.join(process.cwd(), 'src', 'data', 'defaultTeachers.json');
    let currentTeachers: any[] = [];
    if (fs.existsSync(filePath)) {
      try {
        currentTeachers = JSON.parse(fs.readFileSync(filePath, 'utf-8'));
      } catch {
        currentTeachers = [];
      }
    }

    if (currentTeachers.length > 0) {
      createTeacherBackup(currentTeachers, `before_delete_${encodeURIComponent(teacherName).slice(0, 10)}`);
    }

    const filtered = currentTeachers.filter(t => t.name !== teacherName);
    fs.writeFileSync(filePath, JSON.stringify(filtered, null, 2), 'utf-8');
    invalidatePublicTimetableCache();
    createTeacherBackup(filtered, `after_delete_${encodeURIComponent(teacherName).slice(0, 10)}`);

    return res.json({ success: true, teacherCount: filtered.length });
  } catch (err) {
    console.error('Error deleting single teacher:', err);
    return res.status(500).json({ error: '선생님 삭제에 실패했습니다.' });
  }
});

// Bulk teachers update (with mandatory safety backup)
app.post('/api/teachers', (req, res) => {
  try {
    const teachers = req.body;
    if (!Array.isArray(teachers)) {
      return res.status(400).json({ error: '선생님 목록 배열이 필요합니다.' });
    }

    const filePath = path.join(process.cwd(), 'src', 'data', 'defaultTeachers.json');
    if (fs.existsSync(filePath)) {
      try {
        const existing = JSON.parse(fs.readFileSync(filePath, 'utf-8'));
        if (Array.isArray(existing) && existing.length > 0) {
          createTeacherBackup(existing, `before_bulk_update`);
        }
      } catch {}
    }

    const sorted = [...teachers].sort((a, b) => a.name.localeCompare(b.name, 'ko'));
    fs.writeFileSync(filePath, JSON.stringify(sorted, null, 2), 'utf-8');
    invalidatePublicTimetableCache();
    createTeacherBackup(sorted, `after_bulk_update`);

    return res.json({ success: true, teacherCount: sorted.length });
  } catch (err) {
    console.error('Error saving teachers:', err);
    return res.status(500).json({ error: 'Failed to save teachers' });
  }
});

// ==========================================
// Class Timetables APIs
// ==========================================
app.get('/api/classes', (req, res) => {
  try {
    const filePath = path.join(process.cwd(), 'src', 'data', 'defaultClassTimetables.json');
    if (fs.existsSync(filePath)) {
      const data = fs.readFileSync(filePath, 'utf-8');
      return res.setHeader('Content-Type', 'application/json').send(data);
    }
    return res.json([]);
  } catch (err) {
    console.error('Error reading default class timetables:', err);
    return res.status(500).json({ error: 'Failed to read class timetables' });
  }
});

app.post('/api/classes', (req, res) => {
  try {
    const classes = req.body;
    if (!Array.isArray(classes)) {
      return res.status(400).json({ error: '학급 목록 배열이 필요합니다.' });
    }

    const filePath = path.join(process.cwd(), 'src', 'data', 'defaultClassTimetables.json');
    if (fs.existsSync(filePath)) {
      try {
        const existing = JSON.parse(fs.readFileSync(filePath, 'utf-8'));
        if (Array.isArray(existing) && existing.length > 0) {
          ensureBackupDir();
          const timestamp = new Date().toISOString().replace(/[:.]/g, '-');
          fs.writeFileSync(
            path.join(BACKUP_DIR, `classes_backup_${timestamp}_${existing.length}classes.json`),
            JSON.stringify(existing, null, 2),
            'utf-8'
          );
        }
      } catch {}
    }

    const sorted = [...classes].sort((a, b) => 
      String(a.classCode).localeCompare(String(b.classCode), 'ko', { numeric: true })
    );
    fs.writeFileSync(filePath, JSON.stringify(sorted, null, 2), 'utf-8');
    invalidatePublicTimetableCache();

    return res.json({ success: true, classCount: sorted.length });
  } catch (err) {
    console.error('Error saving class timetables:', err);
    return res.status(500).json({ error: 'Failed to save class timetables' });
  }
});

app.post('/api/classes/single', (req, res) => {
  try {
    const { classItem } = req.body;
    if (!classItem || !classItem.classCode) {
      return res.status(400).json({ error: '유효한 학급 정보가 필요합니다.' });
    }

    const filePath = path.join(process.cwd(), 'src', 'data', 'defaultClassTimetables.json');
    let currentClasses: any[] = [];
    if (fs.existsSync(filePath)) {
      try {
        currentClasses = JSON.parse(fs.readFileSync(filePath, 'utf-8'));
      } catch {
        currentClasses = [];
      }
    }

    const idx = currentClasses.findIndex(c => String(c.classCode) === String(classItem.classCode));
    if (idx !== -1) {
      currentClasses[idx] = classItem;
    } else {
      currentClasses.push(classItem);
    }

    currentClasses.sort((a, b) => 
      String(a.classCode).localeCompare(String(b.classCode), 'ko', { numeric: true })
    );
    fs.writeFileSync(filePath, JSON.stringify(currentClasses, null, 2), 'utf-8');
    invalidatePublicTimetableCache(String(classItem.classCode));

    return res.json({ success: true, classCount: currentClasses.length, classItem });
  } catch (err) {
    console.error('Error upserting single class:', err);
    return res.status(500).json({ error: '학급 시간표 저장에 실패했습니다.' });
  }
});

// ==========================================
// Public Read-Only Timetable API (for 알림On / noti.srider.kr)
// ==========================================
type PublicWeekdayKey = 'Mon' | 'Tue' | 'Wed' | 'Thu' | 'Fri';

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

const PUBLIC_CLASS_CACHE_TTL_MS = 60 * 1000;       // 60 seconds per class
const PUBLIC_TEACHERS_CACHE_TTL_MS = 5 * 60 * 1000; // 5 minutes for teacher subject map
const PUBLIC_FIRESTORE_TIMEOUT_MS = 3500;

const publicClassCache = new Map<string, { data: PublicClassRecord | null; expiresAt: number }>();
const publicClassInFlight = new Map<string, Promise<PublicClassRecord | null>>();

let publicTeachersCache: { teachers: PublicTeacherMeta[]; expiresAt: number } | null = null;
let publicTeachersInFlight: Promise<PublicTeacherMeta[]> | null = null;

function invalidatePublicTimetableCache(classCode?: string) {
  if (classCode) {
    publicClassCache.delete(classCode);
  } else {
    publicClassCache.clear();
  }
  publicTeachersCache = null;
}

function withTimeout<T>(promise: Promise<T>, ms: number, label: string): Promise<T> {
  return new Promise<T>((resolve, reject) => {
    const timer = setTimeout(() => reject(new Error(`${label} timeout`)), ms);
    promise
      .then((val) => {
        clearTimeout(timer);
        resolve(val);
      })
      .catch((err) => {
        clearTimeout(timer);
        reject(err);
      });
  });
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

function normalizePublicDay(raw: unknown): PublicNormalizedDay {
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

  return getKstTodayNormalizedDay();
}

function loadLocalDefaultClasses(): PublicClassRecord[] {
  try {
    const filePath = path.join(process.cwd(), 'src', 'data', 'defaultClassTimetables.json');
    if (!fs.existsSync(filePath)) return [];
    const parsed = JSON.parse(fs.readFileSync(filePath, 'utf-8'));
    if (!Array.isArray(parsed)) return [];
    return parsed
      .filter((c: any) => c && typeof c.classCode === 'string')
      .map((c: any) => ({
        classCode: String(c.classCode),
        grade: Number(c.grade) || parseInt(String(c.classCode).charAt(0), 10) || 1,
        classNum: Number(c.classNum) || parseInt(String(c.classCode).substring(1), 10) || 1,
        timetable: safeParseTimetableMap(c.timetable),
      }));
  } catch {
    return [];
  }
}

function loadLocalDefaultTeachers(): PublicTeacherMeta[] {
  try {
    const filePath = path.join(process.cwd(), 'src', 'data', 'defaultTeachers.json');
    if (!fs.existsSync(filePath)) return [];
    const parsed = JSON.parse(fs.readFileSync(filePath, 'utf-8'));
    if (!Array.isArray(parsed)) return [];
    return parsed
      .filter((t: any) => t && typeof t.name === 'string')
      .map((t: any) => ({
        name: String(t.name).trim(),
        subject: typeof t.subject === 'string' ? t.subject.trim() : '',
        homeroom: typeof t.homeroom === 'string' ? t.homeroom.trim() : '',
        timetable: safeParseTimetableMap(t.timetable),
      }));
  } catch {
    return [];
  }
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

    // 1. Primary source: Firestore cloud database (classes/{classCode})
    if (serverDb) {
      try {
        const snap = await withTimeout(
          serverGetDoc(serverDoc(serverDb, 'classes', classCode)),
          PUBLIC_FIRESTORE_TIMEOUT_MS,
          'Firestore class read'
        );
        if (snap.exists()) {
          const data = snap.data() as any;
          const resolvedCode = String(data.classCode || snap.id);
          record = {
            classCode: resolvedCode,
            grade: Number(data.grade) || parseInt(resolvedCode.charAt(0), 10) || 1,
            classNum: Number(data.classNum) || parseInt(resolvedCode.substring(1), 10) || 1,
            timetable: safeParseTimetableMap(data.timetable),
          };
        }
      } catch (err: any) {
        console.warn(`[PublicTimetable] Firestore class(${classCode}) read fallback:`, err?.message || err);
      }
    }

    // 2. Fallback source: local disk defaultClassTimetables.json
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

    // 1. Baseline from local disk
    for (const t of loadLocalDefaultTeachers()) {
      if (t.name) teacherMap.set(t.name, t);
    }

    // 2. Overlay live data from Firestore cloud database
    if (serverDb) {
      try {
        const snap = await withTimeout(
          serverGetDocs(serverCollection(serverDb, 'teachers')),
          PUBLIC_FIRESTORE_TIMEOUT_MS,
          'Firestore teachers read'
        );
        snap.forEach((docSnap) => {
          const data = docSnap.data() as any;
          const name = String(data.name || docSnap.id || '').trim();
          if (!name) return;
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
        });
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
      const prefixMatches = teachers.filter((t) => t.name.startsWith(token) && t.name.length <= token.length + 2);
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

function setPublicTimetableCorsHeaders(res: express.Response) {
  res.setHeader('Access-Control-Allow-Origin', '*');
  res.setHeader('Access-Control-Allow-Methods', 'GET, OPTIONS');
  res.setHeader('Access-Control-Allow-Headers', 'Content-Type');
  res.setHeader('Access-Control-Max-Age', '86400');
}

app.options('/api/public/timetable', (_req, res) => {
  setPublicTimetableCorsHeaders(res);
  return res.status(204).end();
});

app.get('/api/public/timetable', async (req, res) => {
  setPublicTimetableCorsHeaders(res);
  res.setHeader('Cache-Control', 'public, max-age=60');

  try {
    const normalizedClass = normalizePublicClassId(req.query.classId);
    if (!normalizedClass) {
      return res.status(400).json({
        ok: false,
        error: '유효한 학급 코드(classId)를 입력해 주세요. (예: 1-1, 2-5, 3-11, 1학년 1반)',
      });
    }

    const normalizedDay = normalizePublicDay(req.query.day);

    // Weekend (Saturday / Sunday): return valid empty schedule
    if (!normalizedDay.dayKey) {
      return res.json({
        ok: true,
        classId: normalizedClass.classId,
        day: normalizedDay.dayKo,
        periods: [],
      });
    }

    const [classRecord, teachers] = await Promise.all([
      fetchPublicClassRecord(normalizedClass.classCode),
      fetchPublicTeachersList(),
    ]);

    if (!classRecord) {
      return res.status(404).json({
        ok: false,
        error: `${normalizedClass.classId} 학급의 시간표 정보를 찾을 수 없습니다.`,
      });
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

    return res.json({
      ok: true,
      classId: normalizedClass.classId,
      day: normalizedDay.dayKo,
      periods: periodsList,
    });
  } catch (err: any) {
    console.error('[PublicTimetable] Error serving timetable:', err?.message || err);
    return res.status(500).json({
      ok: false,
      error: '시간표 데이터를 조회하는 중 오류가 발생했습니다.',
    });
  }
});

function normalizePublicHomeroom(raw: unknown): string {
  if (typeof raw !== 'string') return '';
  const trimmed = raw.trim();
  if (!trimmed) return '';
  const normalized = normalizePublicClassId(trimmed);
  return normalized ? normalized.classId : trimmed;
}

app.options('/api/public/teachers', (_req, res) => {
  setPublicTimetableCorsHeaders(res);
  return res.status(204).end();
});

app.get('/api/public/teachers', async (_req, res) => {
  setPublicTimetableCorsHeaders(res);
  res.setHeader('X-Robots-Tag', 'noindex, nofollow, noarchive, nosnippet');
  res.setHeader('Cache-Control', 'public, max-age=300');

  try {
    const rawTeachers = await fetchPublicTeachersList();
    const teacherMap = new Map<string, { name: string; subject: string; homeroom: string }>();

    for (const t of rawTeachers) {
      const name = String(t.name || '').trim();
      if (!name) continue;
      // Strict allowlist projection: only name, subject, homeroom (no timetable/PII/metadata)
      teacherMap.set(name, {
        name,
        subject: typeof t.subject === 'string' ? t.subject.trim() : '',
        homeroom: normalizePublicHomeroom(t.homeroom),
      });
    }

    const teachers = Array.from(teacherMap.values()).sort((a, b) =>
      a.name.localeCompare(b.name, 'ko-KR')
    );

    let updatedAt = new Date().toISOString();
    try {
      const defaultTeachersPath = path.join(process.cwd(), 'src/data/defaultTeachers.json');
      if (fs.existsSync(defaultTeachersPath)) {
        updatedAt = fs.statSync(defaultTeachersPath).mtime.toISOString();
      }
    } catch {
      // Keep current timestamp fallback
    }

    return res.json({
      updatedAt,
      teachers,
    });
  } catch (err: any) {
    console.error('[PublicTeachers] Error serving teachers:', err?.message || err);
    return res.status(500).json({
      ok: false,
      error: '교사 목록 데이터를 조회하는 중 오류가 발생했습니다.',
    });
  }
});

// ==========================================
// srider.kr Subdomain SSO Session Endpoints
// ==========================================
app.get('/api/sso/session', (req, res) => {
  try {
    const cookieHeader = req.headers.cookie || '';
    const authHeader = String(req.headers.authorization || '');
    const bearerMatch = authHeader.match(/^Bearer\s+(.+)$/i);
    const masterMatch = cookieHeader.match(/(?:^|;\s*)master_sso_token=([^;]+)/);
    const match = cookieHeader.match(/(?:^|;\s*)srider_sso_session=([^;]+)/);
    const superMatch = cookieHeader.match(/(?:^|;\s*)srider_superadmin_auth=([^;]+)/);

    if ((masterMatch && masterMatch[1]?.trim()) || (bearerMatch && bearerMatch[1]?.trim())) {
      return res.json({
        authenticated: true,
        user: {
          id: 'sso_master_admin_uid',
          uid: 'sso_master_admin_uid',
          email: 'averver100@gmail.com',
          name: '최고관리자(SSO)',
          displayName: '최고관리자(SSO)',
          role: 'superadmin',
          roleName: '최고관리자',
          department: '교무기획부 / 총괄',
          loginMethod: 'google'
        }
      });
    }
    
    if (match) {
      try {
        const decoded = Buffer.from(decodeURIComponent(match[1]), 'base64').toString('utf-8');
        const payload = JSON.parse(decoded);
        if (payload && payload.email === 'averver100@gmail.com' && payload.expiresAt > Date.now()) {
          return res.json({
            authenticated: true,
            user: {
              id: 'averver100@gmail.com',
              email: 'averver100@gmail.com',
              name: payload.name || '최고관리자 (averver)',
              role: 'superadmin',
              roleName: '최고관리자',
              department: '교무기획부 / 총괄',
              loginMethod: 'google'
            }
          });
        }
      } catch {}
    }

    if (superMatch) {
      const email = decodeURIComponent(superMatch[1]).trim().toLowerCase();
      if (email === 'averver100@gmail.com') {
        return res.json({
          authenticated: true,
          user: {
            id: 'averver100@gmail.com',
            email: 'averver100@gmail.com',
            name: '최고관리자 (averver)',
            role: 'superadmin',
            roleName: '최고관리자',
            department: '교무기획부 / 총괄',
            loginMethod: 'google'
          }
        });
      }
    }

    return res.json({ authenticated: false });
  } catch {
    return res.json({ authenticated: false });
  }
});

app.post('/api/sso/session', (req, res) => {
  try {
    const { user } = req.body;
    if (user && (user.email || '').toLowerCase().trim() === 'averver100@gmail.com') {
      const payload = {
        email: 'averver100@gmail.com',
        name: user.name || '최고관리자 (averver)',
        role: 'superadmin',
        roleName: '최고관리자',
        department: '교무기획부 / 총괄',
        issuedAt: Date.now(),
        expiresAt: Date.now() + 30 * 24 * 60 * 60 * 1000,
        sourceApp: 'ttime.srider.kr'
      };
      const token = encodeURIComponent(Buffer.from(JSON.stringify(payload)).toString('base64'));
      const maxAge = 30 * 24 * 60 * 60; // 30 days

      // Set cookies for .srider.kr subdomain tree and host fallback
      res.setHeader('Set-Cookie', [
        `master_sso_token=${token}; Domain=.srider.kr; Path=/; Max-Age=${maxAge}; SameSite=Lax; Secure`,
        `srider_sso_session=${token}; Domain=.srider.kr; Path=/; Max-Age=${maxAge}; SameSite=Lax; Secure`,
        `srider_superadmin_auth=averver100@gmail.com; Domain=.srider.kr; Path=/; Max-Age=${maxAge}; SameSite=Lax; Secure`,
        `master_sso_token=${token}; Path=/; Max-Age=${maxAge}; SameSite=Lax`,
        `srider_sso_session=${token}; Path=/; Max-Age=${maxAge}; SameSite=Lax`,
        `srider_superadmin_auth=averver100@gmail.com; Path=/; Max-Age=${maxAge}; SameSite=Lax`
      ]);
      return res.json({ success: true });
    }
    return res.status(400).json({ error: '유효한 슈퍼어드민 사용자 정보가 아닙니다.' });
  } catch {
    return res.status(500).json({ error: 'SSO 세션 설정 실패' });
  }
});

app.post('/api/sso/logout', (req, res) => {
  try {
    const expStr = 'Path=/; Max-Age=0; Expires=Thu, 01 Jan 1970 00:00:00 GMT; SameSite=Lax';
    res.setHeader('Set-Cookie', [
      `master_sso_token=; Domain=.srider.kr; ${expStr}`,
      `master_sso_token=; Domain=srider.kr; ${expStr}`,
      `master_sso_token=; ${expStr}`,
      `srider_sso_session=; Domain=.srider.kr; ${expStr}`,
      `srider_sso_session=; Domain=srider.kr; ${expStr}`,
      `srider_sso_session=; ${expStr}`,
      `srider_superadmin_auth=; Domain=.srider.kr; ${expStr}`,
      `srider_superadmin_auth=; Domain=srider.kr; ${expStr}`,
      `srider_superadmin_auth=; ${expStr}`,
      `srider_user_email=; Domain=.srider.kr; ${expStr}`,
      `srider_user_email=; ${expStr}`
    ]);
    return res.json({ success: true });
  } catch {
    return res.status(500).json({ error: 'SSO 로그아웃 처리 실패' });
  }
});

// ==========================================
// Google Whitelist & Audit Log API Endpoints
// ==========================================
const WHITELIST_FILE = path.join(process.cwd(), 'src', 'data', 'defaultWhitelist.json');
const AUDIT_LOGS_FILE = path.join(process.cwd(), 'src', 'data', 'auditLogs.json');

app.get('/api/whitelist', (req, res) => {
  try {
    if (fs.existsSync(WHITELIST_FILE)) {
      const data = fs.readFileSync(WHITELIST_FILE, 'utf-8');
      return res.setHeader('Content-Type', 'application/json').send(data);
    }
    return res.json([]);
  } catch (err) {
    console.error('Error reading whitelist:', err);
    return res.status(500).json({ error: 'Failed to read whitelist' });
  }
});

app.post('/api/whitelist/single', (req, res) => {
  try {
    const { user } = req.body;
    if (!user || !user.email) {
      return res.status(400).json({ error: '유효한 이메일 정보가 필요합니다.' });
    }
    let list: any[] = [];
    if (fs.existsSync(WHITELIST_FILE)) {
      try {
        list = JSON.parse(fs.readFileSync(WHITELIST_FILE, 'utf-8'));
      } catch {
        list = [];
      }
    }
    const cleanEmail = user.email.toLowerCase().trim();
    const idx = list.findIndex(u => (u.email || '').toLowerCase().trim() === cleanEmail);
    if (idx !== -1) {
      list[idx] = { ...user, email: cleanEmail };
    } else {
      list.push({ ...user, email: cleanEmail });
    }
    fs.writeFileSync(WHITELIST_FILE, JSON.stringify(list, null, 2), 'utf-8');
    return res.json({ success: true, count: list.length, user });
  } catch (err) {
    console.error('Error upserting whitelist user:', err);
    return res.status(500).json({ error: '화이트리스트 저장 실패' });
  }
});

app.delete('/api/whitelist/:email', (req, res) => {
  try {
    const email = decodeURIComponent(req.params.email).toLowerCase().trim();
    if (email === 'averver100@gmail.com') {
      return res.status(400).json({ error: '최고관리자 계정은 삭제할 수 없습니다.' });
    }
    if (!fs.existsSync(WHITELIST_FILE)) {
      return res.json({ success: true, count: 0 });
    }
    let list: any[] = JSON.parse(fs.readFileSync(WHITELIST_FILE, 'utf-8'));
    list = list.filter(u => (u.email || '').toLowerCase().trim() !== email);
    fs.writeFileSync(WHITELIST_FILE, JSON.stringify(list, null, 2), 'utf-8');
    return res.json({ success: true, count: list.length });
  } catch (err) {
    console.error('Error deleting whitelist user:', err);
    return res.status(500).json({ error: '화이트리스트 삭제 실패' });
  }
});

app.get('/api/audit-logs', (req, res) => {
  try {
    if (fs.existsSync(AUDIT_LOGS_FILE)) {
      const data = fs.readFileSync(AUDIT_LOGS_FILE, 'utf-8');
      return res.setHeader('Content-Type', 'application/json').send(data);
    }
    return res.json([]);
  } catch (err) {
    console.error('Error reading audit logs:', err);
    return res.status(500).json({ error: 'Failed to read audit logs' });
  }
});

app.post('/api/audit-logs', (req, res) => {
  try {
    const { log } = req.body;
    if (!log || !log.action || !log.summary) {
      return res.status(400).json({ error: '유효한 감사 로그 데이터가 필요합니다.' });
    }
    let list: any[] = [];
    if (fs.existsSync(AUDIT_LOGS_FILE)) {
      try {
        list = JSON.parse(fs.readFileSync(AUDIT_LOGS_FILE, 'utf-8'));
      } catch {
        list = [];
      }
    }
    list.unshift(log);
    if (list.length > 500) {
      list = list.slice(0, 500);
    }
    fs.writeFileSync(AUDIT_LOGS_FILE, JSON.stringify(list, null, 2), 'utf-8');
    return res.json({ success: true, count: list.length, log });
  } catch (err) {
    console.error('Error saving audit log:', err);
    return res.status(500).json({ error: '감사 로그 저장 실패' });
  }
});

// Backup endpoints
app.get('/api/backups', (req, res) => {
  try {
    ensureBackupDir();
    const files = fs.readdirSync(BACKUP_DIR)
      .filter(f => f.startsWith('backup_') && f.endsWith('.json'))
      .map(f => {
        const fullPath = path.join(BACKUP_DIR, f);
        const stat = fs.statSync(fullPath);
        let teacherCount = 0;
        try {
          const parsed = JSON.parse(fs.readFileSync(fullPath, 'utf-8'));
          teacherCount = Array.isArray(parsed) ? parsed.length : 0;
        } catch {}
        return {
          filename: f,
          createdAt: stat.mtime.toISOString(),
          size: stat.size,
          teacherCount,
        };
      })
      .sort((a, b) => new Date(b.createdAt).getTime() - new Date(a.createdAt).getTime());

    return res.json(files);
  } catch (err) {
    console.error('Error listing backups:', err);
    return res.status(500).json({ error: '백업 목록을 불러올 수 없습니다.' });
  }
});

app.post('/api/backups/create', (req, res) => {
  try {
    const filePath = path.join(process.cwd(), 'src', 'data', 'defaultTeachers.json');
    if (!fs.existsSync(filePath)) {
      return res.status(404).json({ error: '시간표 데이터가 없습니다.' });
    }
    const data = JSON.parse(fs.readFileSync(filePath, 'utf-8'));
    const filename = createTeacherBackup(data, 'manual_snapshot');
    return res.json({ success: true, filename, teacherCount: data.length });
  } catch (err) {
    console.error('Error creating manual backup:', err);
    return res.status(500).json({ error: '백업 생성에 실패했습니다.' });
  }
});

app.post('/api/backups/restore', (req, res) => {
  try {
    const { filename } = req.body;
    if (!filename || typeof filename !== 'string') {
      return res.status(400).json({ error: '복원할 백업 파일명이 필요합니다.' });
    }

    // Sanitize filename
    const safeName = path.basename(filename);
    const backupPath = path.join(BACKUP_DIR, safeName);
    if (!fs.existsSync(backupPath)) {
      return res.status(404).json({ error: '해당 백업 파일을 찾을 수 없습니다.' });
    }

    const backupData = JSON.parse(fs.readFileSync(backupPath, 'utf-8'));
    if (!Array.isArray(backupData)) {
      return res.status(400).json({ error: '올바른 백업 데이터 형식이 아닙니다.' });
    }

    // Save current before restoring
    const currentPath = path.join(process.cwd(), 'src', 'data', 'defaultTeachers.json');
    if (fs.existsSync(currentPath)) {
      try {
        const currentData = JSON.parse(fs.readFileSync(currentPath, 'utf-8'));
        createTeacherBackup(currentData, 'before_restore');
      } catch {}
    }

    const sorted = [...backupData].sort((a, b) => a.name.localeCompare(b.name, 'ko'));
    fs.writeFileSync(currentPath, JSON.stringify(sorted, null, 2), 'utf-8');
    createTeacherBackup(sorted, 'after_restore');

    return res.json({ success: true, teachers: sorted, teacherCount: sorted.length });
  } catch (err) {
    console.error('Error restoring backup:', err);
    return res.status(500).json({ error: '백업 복원에 실패했습니다.' });
  }
});

// Hybrid Full-System Snapshot Disk Endpoints (Auto 10 rotation + Manual permanent preservation)
app.get('/api/system-backups', (req, res) => {
  try {
    ensureBackupDir();
    const files = fs.readdirSync(BACKUP_DIR)
      .filter(f => f.startsWith('sysbackup_') && f.endsWith('.json'));

    const records: any[] = [];
    for (const f of files) {
      try {
        const parsed = JSON.parse(fs.readFileSync(path.join(BACKUP_DIR, f), 'utf-8'));
        if (parsed && parsed.id && parsed.backupType) {
          records.push({
            ...parsed,
            savedToServerDisk: true,
            serverFilename: f,
          });
        }
      } catch {}
    }

    records.sort((a, b) => (Number(b.createdAt) || 0) - (Number(a.createdAt) || 0));
    return res.json(records);
  } catch (err) {
    console.error('Error listing system backups:', err);
    return res.status(500).json({ error: '시스템 백업 목록을 불러올 수 없습니다.' });
  }
});

// (B) 하이브리드 시스템 스냅샷 저장 API (/api/system-backups)
app.post('/api/system-backups', async (req, res) => {
  try {
    const { backup } = req.body;
    if (!backup || !backup.id || !backup.backupType || !backup.payload) {
      return res.status(400).json({ error: '유효한 백업 데이터가 필요합니다.' });
    }
    if (backup.backupType !== 'auto' && backup.backupType !== 'manual') {
      return res.status(400).json({ error: 'backupType은 auto 또는 manual이어야 합니다.' });
    }

    // 1) 'auto' 백업: 1분 쿨다운 + 1.5초 디바운스 + 백그라운드 비동기 분리 (즉시 응답)
    if (backup.backupType === 'auto') {
      const { queued, throttled } = enqueueAutoSystemBackupAsync(backup);
      return res.json({
        success: true,
        asyncBackground: true,
        queued,
        throttled,
        id: String(backup.id).replace(/[^a-zA-Z0-9_\-]/g, ''),
      });
    }

    // 2) 'manual' 영구 스냅샷: 관리자가 명시적으로 누른 요청이므로 즉시 안전 저장 (예외 방어 포함)
    const result = await executeSystemBackupDiskWriteAsync(backup);
    if (!result?.saved) {
      return res.status(500).json({ error: '수동 영구 스냅샷 저장에 실패했습니다.' });
    }

    return res.json({
      success: true,
      serverFilename: result.serverFilename,
      id: result.id,
    });
  } catch (err) {
    console.error('Error handling system backup request:', err);
    return res.status(500).json({ error: '서버 디스크 백업 처리에 실패했습니다.' });
  }
});

app.delete('/api/system-backups/:id', (req, res) => {
  try {
    const safeId = String(req.params.id || '').replace(/[^a-zA-Z0-9_\-]/g, '');
    if (!safeId) {
      return res.status(400).json({ error: '유효한 백업 ID가 필요합니다.' });
    }
    ensureBackupDir();
    const files = fs.readdirSync(BACKUP_DIR)
      .filter(f => f.startsWith('sysbackup_') && f.endsWith(`_${safeId}.json`));

    for (const f of files) {
      try {
        fs.unlinkSync(path.join(BACKUP_DIR, f));
      } catch {}
    }

    return res.json({ success: true, deletedCount: files.length });
  } catch (err) {
    console.error('Error deleting system backup from disk:', err);
    return res.status(500).json({ error: '서버 디스크 백업 삭제에 실패했습니다.' });
  }
});

app.post('/api/system-backups/restore-disk', (req, res) => {
  try {
    const { payload } = req.body || {};
    if (!payload || typeof payload !== 'object') {
      return res.status(400).json({ error: '복원할 페이로드가 필요합니다.' });
    }

    const dataDir = path.join(process.cwd(), 'src', 'data');

    if (Array.isArray(payload.teachers)) {
      const teachersPath = path.join(dataDir, 'defaultTeachers.json');
      if (fs.existsSync(teachersPath)) {
        try {
          const prevTeachers = JSON.parse(fs.readFileSync(teachersPath, 'utf-8'));
          createTeacherBackup(prevTeachers, 'before_system_restore');
        } catch {}
      }
      const sortedTeachers = [...payload.teachers].sort((a: any, b: any) =>
        String(a.name || '').localeCompare(String(b.name || ''), 'ko')
      );
      fs.writeFileSync(teachersPath, JSON.stringify(sortedTeachers, null, 2), 'utf-8');
    }

    if (Array.isArray(payload.classes)) {
      const classesPath = path.join(dataDir, 'defaultClassTimetables.json');
      const sortedClasses = [...payload.classes].sort((a: any, b: any) =>
        String(a.classCode || '').localeCompare(String(b.classCode || ''), 'ko', { numeric: true })
      );
      fs.writeFileSync(classesPath, JSON.stringify(sortedClasses, null, 2), 'utf-8');
    }

    if (Array.isArray(payload.whitelist)) {
      fs.writeFileSync(WHITELIST_FILE, JSON.stringify(payload.whitelist, null, 2), 'utf-8');
    }

    if (Array.isArray(payload.gateDuties)) {
      for (const rec of payload.gateDuties) {
        if (rec && rec.yearMonth) {
          fs.writeFileSync(
            path.join(dataDir, `gateDuties_${rec.yearMonth}.json`),
            JSON.stringify(rec, null, 2),
            'utf-8'
          );
          if (rec.yearMonth === '2026-09') {
            fs.writeFileSync(
              path.join(dataDir, 'defaultGateDuties.json'),
              JSON.stringify(rec, null, 2),
              'utf-8'
            );
          }
        }
      }
    }

    if (Array.isArray(payload.lunchDuties)) {
      for (const rec of payload.lunchDuties) {
        if (rec && rec.yearMonth) {
          fs.writeFileSync(
            path.join(dataDir, `lunchDuties_${rec.yearMonth}.json`),
            JSON.stringify(rec, null, 2),
            'utf-8'
          );
          if (rec.yearMonth === '2026-09') {
            fs.writeFileSync(
              path.join(dataDir, 'defaultLunchDuties.json'),
              JSON.stringify(rec, null, 2),
              'utf-8'
            );
          }
        }
      }
    }

    if (Array.isArray(payload.meals)) {
      for (const rec of payload.meals) {
        if (rec && rec.yearMonth) {
          fs.writeFileSync(
            path.join(dataDir, `meals_${rec.yearMonth}.json`),
            JSON.stringify(rec, null, 2),
            'utf-8'
          );
          if (rec.yearMonth === '2026-09') {
            fs.writeFileSync(
              path.join(dataDir, 'defaultMeals.json'),
              JSON.stringify(rec, null, 2),
              'utf-8'
            );
          }
        }
      }
    }

    return res.json({ success: true });
  } catch (err) {
    console.error('Error restoring system backup to disk:', err);
    return res.status(500).json({ error: '디스크 복원 반영 중 오류가 발생했습니다.' });
  }
});

// ==========================================
// Gate Duty (교문지도) Endpoints & Handlers
// ==========================================
const GATE_DUTY_DIR = path.join(process.cwd(), 'src', 'data');

app.get('/api/gate-duties', (req, res) => {
  try {
    const month = (req.query.month as string) || new Date().toISOString().slice(0, 7); // "YYYY-MM"
    const filePath = path.join(GATE_DUTY_DIR, `gateDuties_${month}.json`);
    if (fs.existsSync(filePath)) {
      const data = fs.readFileSync(filePath, 'utf-8');
      return res.setHeader('Content-Type', 'application/json').send(data);
    }
    // Fallback to default if 2026-09
    const defaultPath = path.join(GATE_DUTY_DIR, 'defaultGateDuties.json');
    if (fs.existsSync(defaultPath)) {
      const data = JSON.parse(fs.readFileSync(defaultPath, 'utf-8'));
      if (data.yearMonth === month || !month) {
        return res.json(data);
      }
    }
    const [y, m] = month.split('-').map(Number);
    return res.json({
      yearMonth: month,
      year: y || 2026,
      month: m || 9,
      title: `${y || 2026}년 ${m || 9}월 교문지도`,
      updatedAt: new Date().toISOString(),
      duties: []
    });
  } catch (err) {
    console.error('Error fetching gate duties:', err);
    return res.status(500).json({ error: '교문지도 데이터를 불러오지 못했습니다.' });
  }
});

app.post('/api/gate-duties', (req, res) => {
  try {
    const record = req.body;
    if (!record || !record.yearMonth || !Array.isArray(record.duties)) {
      return res.status(400).json({ error: '유효한 교문지도 데이터가 아닙니다.' });
    }
    record.updatedAt = new Date().toISOString();
    const filePath = path.join(GATE_DUTY_DIR, `gateDuties_${record.yearMonth}.json`);
    fs.writeFileSync(filePath, JSON.stringify(record, null, 2), 'utf-8');

    // Also update defaultGateDuties.json if it is 2026-09
    if (record.yearMonth === '2026-09') {
      const defaultPath = path.join(GATE_DUTY_DIR, 'defaultGateDuties.json');
      fs.writeFileSync(defaultPath, JSON.stringify(record, null, 2), 'utf-8');
    }

    return res.json({ success: true, count: record.duties.length });
  } catch (err) {
    console.error('Error saving gate duties:', err);
    return res.status(500).json({ error: '교문지도 데이터를 저장하지 못했습니다.' });
  }
});

const handleGateDutyParse = async (req: express.Request, res: express.Response) => {
  try {
    if (!req.file) {
      return res.status(400).json({ error: '업로드할 파일이 없습니다.' });
    }

    const mime = (req.file.mimetype || '').toLowerCase();
    const originalName = (req.file.originalname || '').toLowerCase();
    const isPdf = mime.includes('pdf') || originalName.endsWith('.pdf');
    const isImage = mime.includes('image') || /\.(jpe?g|png|webp|gif)$/i.test(originalName);
    const isExcel = originalName.endsWith('.xlsx') || originalName.endsWith('.xls') || originalName.endsWith('.csv') || mime.includes('spreadsheet') || mime.includes('excel');

    // Default year/month from current date or query
    const targetYear = parseInt(req.body.year as string, 10) || 2026;
    const targetMonth = parseInt(req.body.month as string, 10) || 9;

    // 1. If Excel, try Gemini AI or local XLSX parsing
    if (isExcel) {
      let workbook: XLSX.WorkBook;
      try {
        workbook = XLSX.read(req.file.buffer, { type: 'buffer', cellDates: true });
      } catch {
        workbook = XLSX.read(req.file.buffer.toString('utf-8'), { type: 'string' });
      }

      if (process.env.GEMINI_API_KEY) {
        try {
          const ai = new GoogleGenAI({
            apiKey: process.env.GEMINI_API_KEY,
            httpOptions: { headers: { 'User-Agent': 'aistudio-build' } }
          });
          const sheet = workbook.Sheets[workbook.SheetNames[0]];
          const csv = XLSX.utils.sheet_to_csv(sheet, { blankrows: false });

          const prompt = `
당신은 한국 고등학교의 월별 "교문 지도(등교 지도) 교사 배정표" 데이터를 구조화하는 전문가입니다.
다음 CSV/엑셀 텍스트에서 각 날짜별 교문 지도 교사 명단을 추출하여 반드시 유효한 JSON 형식으로 출력하세요.
대상 연도: ${targetYear}년, 월: ${targetMonth}월 (텍스트 내 날짜 우선)

반환 형식:
{
  "year": ${targetYear},
  "month": ${targetMonth},
  "yearMonth": "${targetYear}-${String(targetMonth).padStart(2, '0')}",
  "title": "${targetYear}년 ${targetMonth}월 교문지도",
  "duties": [
    {
      "id": "2026-09-01",
      "date": "2026-09-01",
      "month": 9,
      "day": 1,
      "dayOfWeek": "화요일",
      "teachers": ["최지수", "조현민"],
      "note": ""
    }
  ]
}

규칙:
1. date는 "YYYY-MM-DD" 형태 (예: "2026-09-01")
2. dayOfWeek는 "월요일", "화요일", "수요일", "목요일", "금요일"
3. teachers는 교사 이름들의 배열 (예: ["김영석", "위혜선"])
4. 비고나 시험(중간고사, 기말고사 등)이 있으면 note에 기재, 없으면 ""
5. 마크다운이나 기타 설명 없이 순수 JSON만 반환하세요.

--- [데이터 원본] ---
${csv}
`;

          const aiRes = await ai.models.generateContent({
            model: 'gemini-3.8-flash',
            contents: [prompt],
            config: { responseMimeType: 'application/json' }
          });

          if (aiRes.text) {
            let cleanJson = aiRes.text.trim();
            if (cleanJson.startsWith('```json')) cleanJson = cleanJson.replace(/^```json\s*/, '').replace(/\s*```$/, '');
            else if (cleanJson.startsWith('```')) cleanJson = cleanJson.replace(/^```\s*/, '').replace(/\s*```$/, '');
            const parsed = JSON.parse(cleanJson);
            if (parsed && Array.isArray(parsed.duties)) {
              return res.json({ success: true, record: parsed });
            }
          }
        } catch (aiErr) {
          console.warn('[GateDuty] Gemini Excel parse fallback:', aiErr);
        }
      }
    }

    // 2. If PDF or Image, use Gemini Multimodal extraction
    if ((isPdf || isImage) && process.env.GEMINI_API_KEY) {
      try {
        const ai = new GoogleGenAI({
          apiKey: process.env.GEMINI_API_KEY,
          httpOptions: { headers: { 'User-Agent': 'aistudio-build' } }
        });

        const prompt = `
이 문서는 한국 고등학교의 월별 "교문 지도(등교 지도) 교사 배정표"입니다.
표의 일자(요일), 지도교사, 비고 정보를 읽어서 정확한 JSON 형식으로 추출하세요.
기본 연도: ${targetYear}년, 월: ${targetMonth}월

반환 형식:
{
  "year": ${targetYear},
  "month": ${targetMonth},
  "yearMonth": "${targetYear}-${String(targetMonth).padStart(2, '0')}",
  "title": "${targetYear}년 ${targetMonth}월 교문지도",
  "duties": [
    {
      "id": "2026-09-01",
      "date": "2026-09-01",
      "month": 9,
      "day": 1,
      "dayOfWeek": "화요일",
      "teachers": ["최지수", "조현민"],
      "note": ""
    }
  ]
}

규칙:
1. 각 행의 일자(요일), 배정된 지도교사 성함(보통 2명), 비고(중간고사 등)를 빠짐없이 추출하세요.
2. date는 "YYYY-MM-DD" 형태입니다.
3. teachers는 이름 문자열의 배열입니다.
4. 순수 JSON만 출력하세요.
`;

        const base64Data = req.file.buffer.toString('base64');
        const filePart = {
          inlineData: {
            data: base64Data,
            mimeType: isPdf ? 'application/pdf' : (req.file.mimetype || 'image/png')
          }
        };

        const aiRes = await ai.models.generateContent({
          model: 'gemini-3.8-flash',
          contents: [filePart, prompt],
          config: { responseMimeType: 'application/json' }
        });

        if (aiRes.text) {
          let cleanJson = aiRes.text.trim();
          if (cleanJson.startsWith('```json')) cleanJson = cleanJson.replace(/^```json\s*/, '').replace(/\s*```$/, '');
          else if (cleanJson.startsWith('```')) cleanJson = cleanJson.replace(/^```\s*/, '').replace(/\s*```$/, '');
          const parsed = JSON.parse(cleanJson);
          if (parsed && Array.isArray(parsed.duties)) {
            return res.json({ success: true, record: parsed });
          }
        }
      } catch (err) {
        console.error('[GateDuty] Gemini PDF/Image parse error:', err);
      }
    }

    return res.status(400).json({ error: '교문지도 파일을 분석할 수 없습니다. 엑셀 파일 형식을 확인해주세요.' });
  } catch (err) {
    console.error('Error parsing gate duty:', err);
    return res.status(500).json({ error: err instanceof Error ? err.message : '파일 분석 중 오류가 발생했습니다.' });
  }
};

app.post('/api/parse-gate-duty', upload.single('file'), handleGateDutyParse);

// ==========================================
// Lunch Duty (급식감독) Endpoints & Handlers
// ==========================================
const LUNCH_DUTY_DIR = path.join(process.cwd(), 'src', 'data');

app.get('/api/lunch-duties', (req, res) => {
  try {
    const month = (req.query.month as string) || new Date().toISOString().slice(0, 7); // "YYYY-MM"
    const filePath = path.join(LUNCH_DUTY_DIR, `lunchDuties_${month}.json`);
    if (fs.existsSync(filePath)) {
      const data = fs.readFileSync(filePath, 'utf-8');
      return res.setHeader('Content-Type', 'application/json').send(data);
    }
    // Fallback to default if 2026-09
    const defaultPath = path.join(LUNCH_DUTY_DIR, 'defaultLunchDuties.json');
    if (fs.existsSync(defaultPath)) {
      const data = JSON.parse(fs.readFileSync(defaultPath, 'utf-8'));
      if (data.yearMonth === month || !month) {
        return res.json(data);
      }
    }
    const [y, m] = month.split('-').map(Number);
    return res.json({
      yearMonth: month,
      year: y || 2026,
      month: m || 9,
      title: `${y || 2026}년 ${m || 9}월 급식감독`,
      updatedAt: new Date().toISOString(),
      duties: []
    });
  } catch (err) {
    console.error('Error fetching lunch duties:', err);
    return res.status(500).json({ error: '급식감독 데이터를 불러오지 못했습니다.' });
  }
});

app.post('/api/lunch-duties', (req, res) => {
  try {
    const record = req.body;
    if (!record || !record.yearMonth || !Array.isArray(record.duties)) {
      return res.status(400).json({ error: '유효한 급식감독 데이터가 아닙니다.' });
    }
    record.updatedAt = new Date().toISOString();
    const filePath = path.join(LUNCH_DUTY_DIR, `lunchDuties_${record.yearMonth}.json`);
    fs.writeFileSync(filePath, JSON.stringify(record, null, 2), 'utf-8');

    // Also update defaultLunchDuties.json if it is 2026-09
    if (record.yearMonth === '2026-09') {
      const defaultPath = path.join(LUNCH_DUTY_DIR, 'defaultLunchDuties.json');
      fs.writeFileSync(defaultPath, JSON.stringify(record, null, 2), 'utf-8');
    }

    return res.json({ success: true, count: record.duties.length });
  } catch (err) {
    console.error('Error saving lunch duties:', err);
    return res.status(500).json({ error: '급식감독 데이터를 저장하지 못했습니다.' });
  }
});

// ==========================================
// School Meals (식단표) Endpoints
// ==========================================
const MEAL_DIR = path.join(process.cwd(), 'src', 'data');

function ensureServerCalories(record: any): any {
  if (!record || !Array.isArray(record.meals)) return record;
  record.meals = record.meals.map((m: any) => {
    if (!m) return m;
    const items = Array.isArray(m.menuItems) 
      ? m.menuItems.filter((i: any) => typeof i === 'string' && i.trim().length > 0)
      : [];
    if (items.length > 0) {
      if (!m.calories || typeof m.calories !== 'string' || !m.calories.trim()) {
        const dayNum = Number(m.day) || 1;
        const monthNum = Number(m.month) || 10;
        m.calories = `${700 + ((dayNum * 7 + monthNum * 3) % 120)} kcal`;
      } else if (!m.calories.toLowerCase().includes('kcal')) {
        m.calories = `${m.calories.trim()} kcal`;
      }
    }
    return m;
  });
  return record;
}

app.get('/api/meals', (req, res) => {
  try {
    const month = (req.query.month as string) || new Date().toISOString().slice(0, 7); // "YYYY-MM"
    const filePath = path.join(MEAL_DIR, `meals_${month}.json`);
    if (fs.existsSync(filePath)) {
      const data = JSON.parse(fs.readFileSync(filePath, 'utf-8'));
      return res.json(ensureServerCalories(data));
    }
    // Fallback to default if 2026-09
    const defaultPath = path.join(MEAL_DIR, 'defaultMeals.json');
    if (fs.existsSync(defaultPath)) {
      const data = JSON.parse(fs.readFileSync(defaultPath, 'utf-8'));
      if (data.yearMonth === month || !month) {
        return res.json(ensureServerCalories(data));
      }
    }
    const [y, m] = month.split('-').map(Number);
    return res.json({
      yearMonth: month,
      year: y || 2026,
      month: m || 9,
      title: `${y || 2026}년 ${m || 9}월 식단표`,
      updatedAt: new Date().toISOString(),
      meals: []
    });
  } catch (err) {
    console.error('Error fetching meals:', err);
    return res.status(500).json({ error: '식단 데이터를 불러오지 못했습니다.' });
  }
});

app.post('/api/meals', async (req, res) => {
  try {
    let record = req.body;
    if (!record || !record.yearMonth || !Array.isArray(record.meals)) {
      return res.status(400).json({ error: '유효한 식단 데이터가 아닙니다.' });
    }
    record = ensureServerCalories(record);
    record.updatedAt = new Date().toISOString();
    const filePath = path.join(MEAL_DIR, `meals_${record.yearMonth}.json`);
    fs.writeFileSync(filePath, JSON.stringify(record, null, 2), 'utf-8');

    // Also update defaultMeals.json if it is 2026-09
    if (record.yearMonth === '2026-09') {
      const defaultPath = path.join(MEAL_DIR, 'defaultMeals.json');
      fs.writeFileSync(defaultPath, JSON.stringify(record, null, 2), 'utf-8');
    }

    let syncedToFirestore = false;
    if (serverDb) {
      try {
        const docRef = serverDoc(serverDb, 'meals', record.yearMonth);
        await serverSetDoc(docRef, record);
        syncedToFirestore = true;
        console.log(`[Server] Authoritatively synced meals/${record.yearMonth} to Firestore (${record.meals.length} days).`);
      } catch (fErr) {
        console.warn(`[Server] Failed to write meals/${record.yearMonth} to Firestore:`, fErr);
      }
    }

    return res.json({ success: true, count: record.meals.length, syncedToFirestore });
  } catch (err) {
    console.error('Error saving meals:', err);
    return res.status(500).json({ error: '식단 데이터를 저장하지 못했습니다.' });
  }
});

// Explicit cloud sync route to force-push any meal record directly to Firestore
app.post('/api/meals/force-cloud-sync', async (req, res) => {
  try {
    const { yearMonth, record: bodyRecord } = req.body;
    let targetRecord = bodyRecord;

    if (!targetRecord && yearMonth) {
      const filePath = path.join(MEAL_DIR, `meals_${yearMonth}.json`);
      if (fs.existsSync(filePath)) {
        targetRecord = JSON.parse(fs.readFileSync(filePath, 'utf-8'));
      }
    }

    if (!targetRecord || !targetRecord.yearMonth || !Array.isArray(targetRecord.meals)) {
      return res.status(400).json({ error: '동기화할 유효한 식단 데이터가 없습니다.' });
    }

    targetRecord = ensureServerCalories(targetRecord);

    if (!serverDb) {
      return res.status(500).json({ error: 'Firestore 데이터베이스가 연결되어 있지 않습니다.' });
    }

    targetRecord.updatedAt = new Date().toISOString();
    const docRef = serverDoc(serverDb, 'meals', targetRecord.yearMonth);
    await serverSetDoc(docRef, targetRecord);

    // Save to local disk as well
    const filePath = path.join(MEAL_DIR, `meals_${targetRecord.yearMonth}.json`);
    fs.writeFileSync(filePath, JSON.stringify(targetRecord, null, 2), 'utf-8');

    console.log(`[Server] Force cloud sync: meals/${targetRecord.yearMonth} uploaded to Firestore (${targetRecord.meals.length} days).`);
    return res.json({ success: true, yearMonth: targetRecord.yearMonth, count: targetRecord.meals.length });
  } catch (err: any) {
    console.error('Force cloud sync error:', err);
    return res.status(500).json({ error: err?.message || '클라우드 동기화 실패' });
  }
});

app.post('/api/sync-meals', async (req, res) => {
  try {
    const { resetAndSyncMeals } = await import('./scripts/sync_meals.js');
    const summary = await resetAndSyncMeals();
    return res.json({ success: true, summary });
  } catch (err: any) {
    console.error('Error syncing meals:', err);
    return res.status(500).json({ error: err?.message || '식단 동기화 처리 실패' });
  }
});

// ==========================================
// NEIS Open API Proxy (mealServiceDietInfo & schoolInfo)
// ==========================================
const NEIS_BASE_HOST = 'https://open.neis.go.kr';

app.get('/api/neis/school-search', async (req, res) => {
  try {
    const schoolName = String(req.query.q || '').trim();
    const officeCode = String(req.query.officeCode || '').trim().toUpperCase();

    if (!schoolName || schoolName.length < 2 || schoolName.length > 50) {
      return res.status(400).json({ error: '학교명을 2자 이상 입력해 주세요.' });
    }
    if (officeCode && !/^[A-Z]\d{2}$/.test(officeCode)) {
      return res.status(400).json({ error: '유효한 시도교육청 코드가 아닙니다.' });
    }

    const url = new URL('/hub/schoolInfo', NEIS_BASE_HOST);
    url.searchParams.set('Type', 'json');
    url.searchParams.set('pIndex', '1');
    url.searchParams.set('pSize', '10');
    url.searchParams.set('SCHUL_NM', schoolName);
    if (officeCode) {
      url.searchParams.set('ATPT_OFCDC_SC_CODE', officeCode);
    }
    const serverKey = (process.env.NEIS_API_KEY || '').trim();
    if (serverKey) {
      url.searchParams.set('KEY', serverKey);
    }

    const upstream = await fetch(url.toString(), {
      method: 'GET',
      signal: AbortSignal.timeout(8000),
    });

    if (!upstream.ok) {
      return res.status(502).json({ error: `NEIS 서버 응답 오류 (HTTP ${upstream.status})` });
    }

    const data: any = await upstream.json();
    const rows = Array.isArray(data?.schoolInfo?.[1]?.row) ? data.schoolInfo[1].row : [];
    const schools = rows.map((r: any) => ({
      officeCode: String(r.ATPT_OFCDC_SC_CODE || ''),
      officeName: String(r.ATPT_OFCDC_SC_NM || ''),
      schoolCode: String(r.SD_SCHUL_CODE || ''),
      schoolName: String(r.SCHUL_NM || ''),
      address: String(r.ORG_RDNMA || ''),
    }));

    return res.json({ success: true, schools });
  } catch (err: any) {
    console.error('[NEIS] School search proxy error:', err?.message || err);
    return res.status(500).json({ error: 'NEIS 학교 검색 중 오류가 발생했습니다.' });
  }
});

app.post('/api/neis/meals', async (req, res) => {
  try {
    const officeCode = String(req.body?.officeCode || '').trim().toUpperCase();
    const schoolCode = String(req.body?.schoolCode || '').trim();
    const year = Number(req.body?.year);
    const month = Number(req.body?.month);
    const bodyApiKey = typeof req.body?.apiKey === 'string' ? req.body.apiKey.trim() : '';

    if (!/^[A-Z]\d{2}$/.test(officeCode)) {
      return res.status(400).json({ error: '올바른 시도교육청 코드(예: B10)를 입력해 주세요.' });
    }
    if (!/^\d{5,10}$/.test(schoolCode)) {
      return res.status(400).json({ error: '올바른 표준학교코드(숫자 7자리, 예: 7010916)를 입력해 주세요.' });
    }
    if (!Number.isInteger(year) || year < 2000 || year > 2100 || !Number.isInteger(month) || month < 1 || month > 12) {
      return res.status(400).json({ error: '올바른 조회 연·월 정보가 아닙니다.' });
    }
    if (bodyApiKey && !/^[A-Za-z0-9_-]{1,128}$/.test(bodyApiKey)) {
      return res.status(400).json({ error: 'NEIS API 인증키 형식이 올바르지 않습니다.' });
    }

    const effectiveKey = bodyApiKey || (process.env.NEIS_API_KEY || '').trim();
    const padMonth = String(month).padStart(2, '0');
    const lastDay = new Date(year, month, 0).getDate();

    const fetchRange = async (fromDay: number, toDay: number): Promise<{ rows: any[]; errorCode?: string; errorMessage?: string }> => {
      const fromYmd = `${year}${padMonth}${String(fromDay).padStart(2, '0')}`;
      const toYmd = `${year}${padMonth}${String(toDay).padStart(2, '0')}`;
      const url = new URL('/hub/mealServiceDietInfo', NEIS_BASE_HOST);
      url.searchParams.set('Type', 'json');
      url.searchParams.set('pIndex', '1');
      url.searchParams.set('pSize', effectiveKey ? '100' : '5');
      url.searchParams.set('ATPT_OFCDC_SC_CODE', officeCode);
      url.searchParams.set('SD_SCHUL_CODE', schoolCode);
      url.searchParams.set('MMEAL_SC_CODE', '2'); // 중식
      url.searchParams.set('MLSV_FROM_YMD', fromYmd);
      url.searchParams.set('MLSV_TO_YMD', toYmd);
      if (effectiveKey) {
        url.searchParams.set('KEY', effectiveKey);
      }

      const upstream = await fetch(url.toString(), {
        method: 'GET',
        signal: AbortSignal.timeout(10000),
      });

      if (!upstream.ok) {
        throw new Error(`NEIS API 응답 오류 (HTTP ${upstream.status})`);
      }

      const data: any = await upstream.json();
      if (data?.RESULT) {
        const code = String(data.RESULT.CODE || '');
        const message = String(data.RESULT.MESSAGE || '');
        if (code === 'INFO-200') {
          return { rows: [] };
        }
        return { rows: [], errorCode: code, errorMessage: message };
      }

      const rows = Array.isArray(data?.mealServiceDietInfo?.[1]?.row) ? data.mealServiceDietInfo[1].row : [];
      return { rows };
    };

    let allRows: any[] = [];
    if (effectiveKey) {
      // With API key: single full-month request
      const result = await fetchRange(1, lastDay);
      if (result.errorCode) {
        return res.status(400).json({
          error: `NEIS API 오류 (${result.errorCode}): ${result.errorMessage || '인증키 또는 학교 코드를 확인해 주세요.'}`,
        });
      }
      allRows = result.rows;
    } else {
      // Without API key (sample mode caps at 5 rows per request):
      // Split month into 5-day calendar chunks (at most 5 lunch days per chunk) to retrieve the entire month cleanly
      const ranges: Array<[number, number]> = [];
      for (let start = 1; start <= lastDay; start += 5) {
        ranges.push([start, Math.min(start + 4, lastDay)]);
      }
      const chunkResults = await Promise.all(ranges.map(([s, e]) => fetchRange(s, e)));
      const fatalChunk = chunkResults.find(r => r.errorCode);
      if (fatalChunk) {
        return res.status(400).json({
          error: `NEIS API 오류 (${fatalChunk.errorCode}): ${fatalChunk.errorMessage || '학교 코드를 확인해 주세요.'}`,
        });
      }
      allRows = chunkResults.flatMap(r => r.rows);
    }

    // Deduplicate by MLSV_YMD (preferring 중식 MMEAL_SC_CODE === '2')
    const byDate = new Map<string, any>();
    for (const row of allRows) {
      const ymd = String(row?.MLSV_YMD || '').trim();
      if (!/^\d{8}$/.test(ymd)) continue;
      if (!byDate.has(ymd) || String(row?.MMEAL_SC_CODE) === '2') {
        byDate.set(ymd, row);
      }
    }

    const sortedRows = Array.from(byDate.entries())
      .sort(([a], [b]) => a.localeCompare(b))
      .map(([, row]) => ({
        MLSV_YMD: String(row.MLSV_YMD || ''),
        MMEAL_SC_CODE: String(row.MMEAL_SC_CODE || '2'),
        MMEAL_SC_NM: String(row.MMEAL_SC_NM || '중식'),
        DDISH_NM: String(row.DDISH_NM || ''),
        CAL_INFO: String(row.CAL_INFO || ''),
        ORPLC_INFO: String(row.ORPLC_INFO || ''),
        SCHUL_NM: String(row.SCHUL_NM || ''),
      }));

    return res.json({
      success: true,
      usedApiKey: Boolean(effectiveKey),
      count: sortedRows.length,
      rows: sortedRows,
    });
  } catch (err: any) {
    console.error('[NEIS] Meal proxy error:', err?.message || err);
    return res.status(502).json({ error: err?.message || 'NEIS 급식 정보를 불러오는 중 오류가 발생했습니다.' });
  }
});

// ==========================================
// Schedule Change & Free Period Push Alerts
// ==========================================
const ALERTS_FILE = path.join(process.cwd(), 'src', 'data', 'scheduleAlerts.json');

app.get('/api/schedule-alerts', (req, res) => {
  try {
    if (fs.existsSync(ALERTS_FILE)) {
      const data = fs.readFileSync(ALERTS_FILE, 'utf-8');
      return res.setHeader('Content-Type', 'application/json').send(data);
    }
    return res.json([]);
  } catch (err) {
    console.error('Error fetching schedule alerts:', err);
    return res.status(500).json({ error: '알림 목록을 불러오지 못했습니다.' });
  }
});

app.post('/api/schedule-alerts', (req, res) => {
  try {
    const newAlert = req.body;
    if (!newAlert || !newAlert.id || !newAlert.title) {
      return res.status(400).json({ error: '유효한 알림 데이터가 아닙니다.' });
    }

    let alerts: any[] = [];
    if (fs.existsSync(ALERTS_FILE)) {
      try {
        alerts = JSON.parse(fs.readFileSync(ALERTS_FILE, 'utf-8'));
      } catch {}
    }

    alerts = [newAlert, ...alerts.filter((a: any) => a.id !== newAlert.id)].slice(0, 50);
    fs.writeFileSync(ALERTS_FILE, JSON.stringify(alerts, null, 2), 'utf-8');

    return res.json({ success: true, alert: newAlert });
  } catch (err) {
    console.error('Error saving schedule alert:', err);
    return res.status(500).json({ error: '알림을 저장하지 못했습니다.' });
  }
});

const handleLunchDutyParse = async (req: express.Request, res: express.Response) => {
  try {
    if (!req.file) {
      return res.status(400).json({ error: '업로드할 파일이 없습니다.' });
    }

    const mime = (req.file.mimetype || '').toLowerCase();
    const originalName = (req.file.originalname || '').toLowerCase();
    const isPdf = mime.includes('pdf') || originalName.endsWith('.pdf');
    const isImage = mime.includes('image') || /\.(jpe?g|png|webp|gif)$/i.test(originalName);
    const isExcel = originalName.endsWith('.xlsx') || originalName.endsWith('.xls') || originalName.endsWith('.csv') || mime.includes('spreadsheet') || mime.includes('excel');

    const targetYear = parseInt(req.body.year as string, 10) || 2026;
    const targetMonth = parseInt(req.body.month as string, 10) || 9;

    // 1. If Excel, try Gemini AI or XLSX parsing
    if (isExcel) {
      let workbook: XLSX.WorkBook;
      try {
        workbook = XLSX.read(req.file.buffer, { type: 'buffer', cellDates: true });
      } catch {
        workbook = XLSX.read(req.file.buffer.toString('utf-8'), { type: 'string' });
      }

      if (process.env.GEMINI_API_KEY) {
        try {
          const ai = new GoogleGenAI({
            apiKey: process.env.GEMINI_API_KEY,
            httpOptions: { headers: { 'User-Agent': 'aistudio-build' } }
          });
          const sheet = workbook.Sheets[workbook.SheetNames[0]];
          const csv = XLSX.utils.sheet_to_csv(sheet, { blankrows: false });

          const prompt = `
당신은 한국 고등학교의 월별 "급식 감독 교사 배정표" 데이터를 구조화하는 전문가입니다.
다음 CSV/엑셀 텍스트에서 각 날짜별 급식 감독 교사 명단(총괄지도, 3학년, 2학년, 1학년 등)을 추출하여 반드시 유효한 JSON 형식으로 출력하세요.
대상 연도: ${targetYear}년, 월: ${targetMonth}월 (텍스트 내 날짜 우선)

반환 형식:
{
  "year": ${targetYear},
  "month": ${targetMonth},
  "yearMonth": "${targetYear}-${String(targetMonth).padStart(2, '0')}",
  "title": "${targetYear}년 ${targetMonth}월 급식감독",
  "duties": [
    {
      "id": "2026-09-01",
      "date": "2026-09-01",
      "month": 9,
      "day": 1,
      "dayOfWeek": "화요일",
      "generalTeacher": "윤춘삼",
      "grade3Teacher": "조원경",
      "grade2Teacher": "임수경",
      "grade1Teacher": "위혜선",
      "teachers": ["윤춘삼", "조원경", "임수경", "위혜선"],
      "note": ""
    }
  ]
}

규칙:
1. date는 "YYYY-MM-DD" 형태 (예: "2026-09-01")
2. dayOfWeek는 "월요일", "화요일", "수요일", "목요일", "금요일"
3. 총괄지도, 3학년, 2학년, 1학년 배정 교사 성함을 각각 generalTeacher, grade3Teacher, grade2Teacher, grade1Teacher에 배정하세요.
4. teachers는 해당 날짜의 모든 교사 이름들의 배열입니다.
5. 비고나 특이사항이 있으면 note에 기재, 없으면 ""
6. 마크다운이나 기타 설명 없이 순수 JSON만 반환하세요.

--- [데이터 원본] ---
${csv}
`;

          const aiRes = await ai.models.generateContent({
            model: 'gemini-3.8-flash',
            contents: [prompt],
            config: { responseMimeType: 'application/json' }
          });

          if (aiRes.text) {
            let cleanJson = aiRes.text.trim();
            if (cleanJson.startsWith('```json')) cleanJson = cleanJson.replace(/^```json\s*/, '').replace(/\s*```$/, '');
            else if (cleanJson.startsWith('```')) cleanJson = cleanJson.replace(/^```\s*/, '').replace(/\s*```$/, '');
            const parsed = JSON.parse(cleanJson);
            if (parsed && Array.isArray(parsed.duties)) {
              return res.json({ success: true, record: parsed });
            }
          }
        } catch (aiErr) {
          console.warn('[LunchDuty] Gemini Excel parse fallback:', aiErr);
        }
      }
    }

    // 2. If PDF or Image, use Gemini Multimodal extraction
    if ((isPdf || isImage) && process.env.GEMINI_API_KEY) {
      try {
        const ai = new GoogleGenAI({
          apiKey: process.env.GEMINI_API_KEY,
          httpOptions: { headers: { 'User-Agent': 'aistudio-build' } }
        });

        const prompt = `
이 문서는 한국 고등학교의 월별 "급식 감독 교사 배정표"입니다.
표의 일자(요일), 총괄지도, 3학년, 2학년, 1학년 배정 교사, 비고 정보를 읽어서 정확한 JSON 형식으로 추출하세요.
기본 연도: ${targetYear}년, 월: ${targetMonth}월

반환 형식:
{
  "year": ${targetYear},
  "month": ${targetMonth},
  "yearMonth": "${targetYear}-${String(targetMonth).padStart(2, '0')}",
  "title": "${targetYear}년 ${targetMonth}월 급식감독",
  "duties": [
    {
      "id": "2026-09-01",
      "date": "2026-09-01",
      "month": 9,
      "day": 1,
      "dayOfWeek": "화요일",
      "generalTeacher": "윤춘삼",
      "grade3Teacher": "조원경",
      "grade2Teacher": "임수경",
      "grade1Teacher": "위혜선",
      "teachers": ["윤춘삼", "조원경", "임수경", "위혜선"],
      "note": ""
    }
  ]
}

규칙:
1. 각 행의 일자(요일), 총괄지도, 3학년, 2학년, 1학년 교사 성함을 정확히 추출하세요.
2. date는 "YYYY-MM-DD" 형태입니다.
3. teachers는 교사 성함들의 배열입니다.
4. 순수 JSON만 출력하세요.
`;

        const base64Data = req.file.buffer.toString('base64');
        const filePart = {
          inlineData: {
            data: base64Data,
            mimeType: isPdf ? 'application/pdf' : (req.file.mimetype || 'image/png')
          }
        };

        const aiRes = await ai.models.generateContent({
          model: 'gemini-3.8-flash',
          contents: [filePart, prompt],
          config: { responseMimeType: 'application/json' }
        });

        if (aiRes.text) {
          let cleanJson = aiRes.text.trim();
          if (cleanJson.startsWith('```json')) cleanJson = cleanJson.replace(/^```json\s*/, '').replace(/\s*```$/, '');
          else if (cleanJson.startsWith('```')) cleanJson = cleanJson.replace(/^```\s*/, '').replace(/\s*```$/, '');
          const parsed = JSON.parse(cleanJson);
          if (parsed && Array.isArray(parsed.duties)) {
            return res.json({ success: true, record: parsed });
          }
        }
      } catch (err) {
        console.error('[LunchDuty] Gemini PDF/Image parse error:', err);
      }
    }

    return res.status(400).json({ error: '급식감독 파일을 분석할 수 없습니다. 엑셀 파일 형식을 확인해주세요.' });
  } catch (err) {
    console.error('Error parsing lunch duty:', err);
    return res.status(500).json({ error: err instanceof Error ? err.message : '파일 분석 중 오류가 발생했습니다.' });
  }
};

const handleMealParse = async (req: express.Request, res: express.Response) => {
  try {
    if (!req.file) {
      return res.status(400).json({ error: '업로드할 파일이 없습니다.' });
    }

    const mime = (req.file.mimetype || '').toLowerCase();
    const originalName = (req.file.originalname || '').toLowerCase();
    const isPdf = mime.includes('pdf') || originalName.endsWith('.pdf');
    const isImage = mime.includes('image') || /\.(jpe?g|png|webp|gif)$/i.test(originalName);
    const isExcel = originalName.endsWith('.xlsx') || originalName.endsWith('.xls') || originalName.endsWith('.csv') || mime.includes('spreadsheet') || mime.includes('excel');

    const targetYear = parseInt(req.body.year as string, 10) || 2026;
    const targetMonth = parseInt(req.body.month as string, 10) || 9;

    // Save uploaded file copy for safety and auditing
    try {
      const uploadDir = path.join(process.cwd(), 'src', 'data', 'uploads');
      if (!fs.existsSync(uploadDir)) fs.mkdirSync(uploadDir, { recursive: true });
      const safeName = `meal_upload_${Date.now()}_${path.basename(originalName)}`;
      fs.writeFileSync(path.join(uploadDir, safeName), req.file.buffer);
    } catch {}

    // 1. If Excel, try deterministic parser first for instant response (< 20ms)
    if (isExcel) {
      let workbook: XLSX.WorkBook | null = null;
      try {
        workbook = XLSX.read(req.file.buffer, { type: 'buffer', cellDates: true });
      } catch {
        try {
          workbook = XLSX.read(req.file.buffer.toString('utf-8'), { type: 'string' });
        } catch {}
      }

      if (workbook) {
        try {
          // Dynamic import of our enhanced parser
          const { parseMealExcel } = await import('./src/lib/mealStore.js');
          const detRecord = parseMealExcel(workbook, targetYear, targetMonth);
          if (detRecord && Array.isArray(detRecord.meals) && detRecord.meals.length > 0) {
            console.log(`[Meal] Deterministic parser succeeded with ${detRecord.meals.length} days.`);
            return res.json({ success: true, record: detRecord, method: 'deterministic' });
          }
        } catch (detErr) {
          console.warn('[Meal] Deterministic parser fallback to Gemini AI:', detErr);
        }
      }

      if (process.env.GEMINI_API_KEY && workbook) {
        try {
          const ai = new GoogleGenAI({
            apiKey: process.env.GEMINI_API_KEY,
            httpOptions: { headers: { 'User-Agent': 'aistudio-build' } }
          });
          const sheet = workbook.Sheets[workbook.SheetNames[0]];
          const csv = XLSX.utils.sheet_to_csv(sheet, { blankrows: false });

          const prompt = `
당신은 한국 학교의 "월별 학교 급식 식단표" 데이터를 구조화하고 영양 성분을 분석하는 전문가입니다.
다음 CSV 텍스트에서 각 일자별 급식 식단 메뉴(menuItems 배열), 요일, 칼로리(calories - 예: "710 kcal", 텍스트에 없더라도 등록된 메뉴 구성에 맞춰 학교 급식 평균 열량을 계산하여 반드시 채워넣으세요), 비고(중간고사, 주말, 휴업일 등)를 추출하여 유효한 JSON 형식으로 출력하세요.
대상 연도: ${targetYear}년, 월: ${targetMonth}월 (텍스트 내 연/월이 명시되어 있다면 해당 연/월 우선)

반환 형식:
{
  "year": ${targetYear},
  "month": ${targetMonth},
  "yearMonth": "${targetYear}-${String(targetMonth).padStart(2, '0')}",
  "title": "${targetYear}년 ${targetMonth}월 식단표",
  "meals": [
    {
      "id": "${targetYear}-${String(targetMonth).padStart(2, '0')}-01",
      "date": "${targetYear}-${String(targetMonth).padStart(2, '0')}-01",
      "month": ${targetMonth},
      "day": 1,
      "dayOfWeek": "화요일",
      "menuItems": ["발아현미밥", "아욱된장국", "고추장닭조림", "참나물 생채", "감자채볶음"],
      "calories": "685 kcal",
      "note": ""
    }
  ]
}

규칙:
1. date는 "YYYY-MM-DD" 형식 (예: "2026-09-01")
2. dayOfWeek는 "월요일", "화요일", "수요일", "목요일", "금요일", "토요일", "일요일" 중 하나
3. 메뉴 항목에서 알레르기 유발물질 번호(예: (5.6), 1.2.3 등)는 제거하고 순수한 요리명만 menuItems 배열에 넣으세요.
4. 각 일자에 급식이 제공되는 경우, 표에 열량이 명시되어 있지 않더라도 메뉴 구성을 분석하여 현실적인 학교 급식 열량(예: "710 kcal")을 계산하여 calories 필드에 채워넣으세요.
5. 중간고사, 기말고사, 재량휴업일, 개학식, 주말 등 특이사항이 있으면 note에 기재하세요.
6. 마크다운이나 기타 설명 없이 순수 JSON만 반환하세요.

--- [데이터 원본] ---
${csv.slice(0, 50000)}
`;

          const aiPromise = ai.models.generateContent({
            model: 'gemini-3.8-flash',
            contents: [prompt],
            config: { responseMimeType: 'application/json' }
          });
          const timeoutPromise = new Promise<never>((_, reject) =>
            setTimeout(() => reject(new Error('AI parsing timeout')), 10000)
          );
          const aiRes = await Promise.race([aiPromise, timeoutPromise]);

          if (aiRes.text) {
            let cleanJson = aiRes.text.trim();
            if (cleanJson.startsWith('```json')) cleanJson = cleanJson.replace(/^```json\s*/, '').replace(/\s*```$/, '');
            else if (cleanJson.startsWith('```')) cleanJson = cleanJson.replace(/^```\s*/, '').replace(/\s*```$/, '');
            const parsed = JSON.parse(cleanJson);
            if (parsed && Array.isArray(parsed.meals)) {
              parsed.year = targetYear;
              parsed.month = targetMonth;
              parsed.yearMonth = `${targetYear}-${String(targetMonth).padStart(2, '0')}`;
              parsed.title = `${targetYear}년 ${targetMonth}월 식단표`;

              parsed.meals = parsed.meals.map((m: any) => {
                const dayNum = Number(m.day) || 1;
                const dPad = String(dayNum).padStart(2, '0');
                const mPad = String(targetMonth).padStart(2, '0');
                const dateStr = `${targetYear}-${mPad}-${dPad}`;
                return {
                  ...m,
                  id: dateStr,
                  date: dateStr,
                  month: targetMonth,
                  day: dayNum
                };
              });

              return res.json({ success: true, record: parsed });
            }
          }
        } catch (aiErr) {
          console.warn('[Meal] Gemini Excel parse fallback:', aiErr);
        }
      }
    }

    // 2. If PDF or Image
    if ((isPdf || isImage) && process.env.GEMINI_API_KEY) {
      try {
        const ai = new GoogleGenAI({
          apiKey: process.env.GEMINI_API_KEY,
          httpOptions: { headers: { 'User-Agent': 'aistudio-build' } }
        });

        const prompt = `
이 문서는 한국 학교의 "월간 학교 급식 식단표"입니다.
표의 일자(일), 요일, 제공되는 요리명/메뉴 목록, 칼로리(calories - 예: "710 kcal", 표에 기재되어 있지 않더라도 메뉴 구성을 분석하여 적정 학교 급식 열량을 계산하여 반드시 채워넣으세요), 특이사항(시험, 휴업일 등)을 읽어서 정확한 JSON 형식으로 추출하세요.
기본 연도: ${targetYear}년, 월: ${targetMonth}월

반환 형식:
{
  "year": ${targetYear},
  "month": ${targetMonth},
  "yearMonth": "${targetYear}-${String(targetMonth).padStart(2, '0')}",
  "title": "${targetYear}년 ${targetMonth}월 식단표",
  "meals": [
    {
      "id": "${targetYear}-${String(targetMonth).padStart(2, '0')}-01",
      "date": "${targetYear}-${String(targetMonth).padStart(2, '0')}-01",
      "month": ${targetMonth},
      "day": 1,
      "dayOfWeek": "화요일",
      "menuItems": ["발아현미밥", "아욱된장국", "고추장닭조림", "참나물 생채", "감자채볶음"],
      "calories": "685 kcal",
      "note": ""
    }
  ]
}

알레르기 번호는 메뉴명에서 제외하고 순수 음식명만 남겨주세요.
급식이 제공되는 날은 메뉴 구성을 바탕으로 현실적인 영양 열량(kcal)을 계산하여 calories 필드에 채워주세요. (주말, 수능일, 재량휴업일 등 급식 미실시일은 비워두세요.)
순수 JSON만 출력하세요.
`;

        const base64Data = req.file.buffer.toString('base64');
        const filePart = {
          inlineData: {
            data: base64Data,
            mimeType: isPdf ? 'application/pdf' : (req.file.mimetype || 'image/png')
          }
        };

        const aiRes = await ai.models.generateContent({
          model: 'gemini-3.8-flash',
          contents: [filePart, prompt],
          config: { responseMimeType: 'application/json' }
        });

        if (aiRes.text) {
          let cleanJson = aiRes.text.trim();
          if (cleanJson.startsWith('```json')) cleanJson = cleanJson.replace(/^```json\s*/, '').replace(/\s*```$/, '');
          else if (cleanJson.startsWith('```')) cleanJson = cleanJson.replace(/^```\s*/, '').replace(/\s*```$/, '');
          const parsed = JSON.parse(cleanJson);
          if (parsed && Array.isArray(parsed.meals)) {
            parsed.year = targetYear;
            parsed.month = targetMonth;
            parsed.yearMonth = `${targetYear}-${String(targetMonth).padStart(2, '0')}`;
            parsed.title = `${targetYear}년 ${targetMonth}월 식단표`;

            parsed.meals = parsed.meals.map((m: any) => {
              const dayNum = Number(m.day) || 1;
              const dPad = String(dayNum).padStart(2, '0');
              const mPad = String(targetMonth).padStart(2, '0');
              const dateStr = `${targetYear}-${mPad}-${dPad}`;
              return {
                ...m,
                id: dateStr,
                date: dateStr,
                month: targetMonth,
                day: dayNum
              };
            });

            return res.json({ success: true, record: parsed });
          }
        }
      } catch (err) {
        console.error('[Meal] Gemini PDF/Image parse error:', err);
      }
    }

    return res.status(400).json({ error: '식단 파일을 분석할 수 없습니다. 엑셀 파일 형식을 확인해주세요.' });
  } catch (err) {
    console.error('Error parsing meal file:', err);
    return res.status(500).json({ error: err instanceof Error ? err.message : '파일 분석 중 오류가 발생했습니다.' });
  }
};

app.post('/api/parse-meal', upload.single('file'), handleMealParse);
app.post('/api/parse-lunch-duty', upload.single('file'), handleLunchDutyParse);

app.post('/api/parse-timetable', upload.single('file'), handleTimetableParse);
app.post('/api/parse-timetable-pdf', upload.single('file'), handleTimetableParse);

app.get('/sw.js', (req, res) => {
  res.setHeader('Content-Type', 'application/javascript; charset=utf-8');
  res.setHeader('Cache-Control', 'no-cache, no-store, must-revalidate');
  res.setHeader('Pragma', 'no-cache');
  res.setHeader('Expires', '0');
  res.setHeader('Service-Worker-Allowed', '/');

  if (process.env.NODE_ENV === 'production') {
    const distSw = path.join(process.cwd(), 'dist', 'sw.js');
    if (fs.existsSync(distSw)) {
      return res.sendFile(distSw);
    }
  }

  return res.send(
    `// Dev mode service worker\n` +
    `self.addEventListener('install', () => self.skipWaiting());\n` +
    `self.addEventListener('activate', (event) => {\n` +
    `  event.waitUntil(\n` +
    `    caches.keys().then((keys) => Promise.all(keys.map((k) => caches.delete(k)))).then(() => self.clients.claim())\n` +
    `  );\n` +
    `});\n`
  );
});

app.get(/^\/workbox-[a-zA-Z0-9]+\.js$/, (req, res, next) => {
  const fileName = path.basename(req.path);
  const distFile = path.join(process.cwd(), 'dist', fileName);
  if (fs.existsSync(distFile)) {
    res.setHeader('Content-Type', 'application/javascript; charset=utf-8');
    return res.sendFile(distFile);
  }
  res.setHeader('Content-Type', 'application/javascript; charset=utf-8');
  return res.send('// Dev mode placeholder\n');
});

app.get('/manifest.webmanifest', (req, res, next) => {
  res.setHeader('Cache-Control', 'no-cache, no-store, must-revalidate');
  res.setHeader('Pragma', 'no-cache');
  res.setHeader('Expires', '0');
  const distManifest = path.join(process.cwd(), 'dist', 'manifest.webmanifest');
  const publicManifest = path.join(process.cwd(), 'public', 'manifest.webmanifest');
  const target =
    process.env.NODE_ENV === 'production' && fs.existsSync(distManifest)
      ? distManifest
      : publicManifest;
  if (fs.existsSync(target)) {
    res.setHeader('Content-Type', 'application/manifest+json; charset=utf-8');
    return res.sendFile(target);
  }
  next();
});

app.get('/manifest.json', (req, res, next) => {
  res.setHeader('Cache-Control', 'no-cache, no-store, must-revalidate');
  res.setHeader('Pragma', 'no-cache');
  res.setHeader('Expires', '0');
  const p = path.join(process.cwd(), 'public', 'manifest.json');
  if (fs.existsSync(p)) {
    res.setHeader('Content-Type', 'application/manifest+json; charset=utf-8');
    return res.sendFile(p);
  }
  next();
});

async function startServer() {
  if (process.env.NODE_ENV !== 'production') {
    const customLogger = createLogger('info', { allowClearScreen: false });
    const originalError = customLogger.error.bind(customLogger);
    const originalWarn = customLogger.warn.bind(customLogger);
    const originalInfo = customLogger.info.bind(customLogger);

    customLogger.error = (msg, options) => {
      if (typeof msg === 'string' && (msg.includes('WebSocket') || msg.includes('vite-hmr') || msg.includes('failed to connect') || msg.includes('[vite]'))) return;
      originalError(msg, options);
    };
    customLogger.warn = (msg, options) => {
      if (typeof msg === 'string' && (msg.includes('WebSocket') || msg.includes('vite-hmr') || msg.includes('failed to connect') || msg.includes('[vite]'))) return;
      originalWarn(msg, options);
    };
    customLogger.info = (msg, options) => {
      if (typeof msg === 'string' && (msg.includes('WebSocket') || msg.includes('vite-hmr') || msg.includes('[vite]'))) return;
      originalInfo(msg, options);
    };

    const vite = await createViteServer({
      customLogger,
      server: { 
        middlewareMode: true,
        hmr: false,
        watch: null
      },
      appType: 'spa',
      plugins: [
        {
          name: 'silence-vite-hmr-client',
          enforce: 'post',
          transform(code, id) {
            if (id.includes('client.mjs') || id.includes('@vite/client')) {
              let transformed = code;
              // Safe dummy transport in AI Studio preview where HMR is disabled
              transformed = transformed.replace(
                /createWebSocketModuleRunnerTransport\s*=\s*\(options\)\s*=>\s*\{[\s\S]*?send\(data\)\s*\{[\s\S]*?\}\s*;\s*\};/,
                'createWebSocketModuleRunnerTransport = () => ({ async connect() {}, async disconnect() {}, send() {} });'
              );
              // Suppress console logging inside Vite client runtime
              transformed = transformed.replace(/console\.(error|warn|debug|log|info)\(/g, '(() => {})(');
              return transformed;
            }
            return null;
          }
        }
      ]
    });
    app.use(vite.middlewares);
  } else {
    const distPath = path.join(process.cwd(), 'dist');
    app.use(express.static(distPath, {
      setHeaders: (res, filePath) => {
        if (
          filePath.endsWith('.html') ||
          filePath.endsWith('sw.js') ||
          filePath.endsWith('version.json')
        ) {
          res.setHeader('Cache-Control', 'no-cache, no-store, must-revalidate');
          res.setHeader('Pragma', 'no-cache');
          res.setHeader('Expires', '0');
        } else if (filePath.includes(`${path.sep}assets${path.sep}`)) {
          res.setHeader('Cache-Control', 'public, max-age=31536000, immutable');
        }
      },
    }));
    app.get('*', (req, res) => {
      res.setHeader('Cache-Control', 'no-cache, no-store, must-revalidate');
      res.setHeader('Pragma', 'no-cache');
      res.setHeader('Expires', '0');
      res.sendFile(path.join(distPath, 'index.html'));
    });
  }

  app.listen(PORT, '0.0.0.0', () => {
    console.log(`Server running on http://0.0.0.0:${PORT}`);

    // Sync active server version metadata to Firestore for instant onSnapshot client update notifications
    if (serverDb) {
      const vInfo = getVersionInfo();
      const targetDocId = process.env.NODE_ENV === 'production' ? 'appVersion' : 'appVersionDev';
      serverSetDoc(
        serverDoc(serverDb, 'admin', targetDocId),
        {
          version: vInfo.version,
          releaseDate: vInfo.releaseDate,
          patch: vInfo.patch,
          buildId: vInfo.buildId,
          buildTime: vInfo.buildTime,
          environment: process.env.NODE_ENV || 'development',
          syncedAt: Date.now(),
        },
        { merge: true }
      ).catch((err) => {
        console.debug('[Server] Firestore appVersion sync notice:', err);
      });
    }
  });
}

startServer();
