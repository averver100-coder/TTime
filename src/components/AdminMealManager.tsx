import React, { useState, useEffect, useMemo, useRef } from 'react';
import { 
  UtensilsCrossed, 
  Plus, 
  Trash2, 
  Edit3, 
  Check, 
  X, 
  ChevronLeft, 
  ChevronRight, 
  FileDown, 
  Save, 
  Calendar,
  AlertCircle,
  Upload,
  FileSpreadsheet,
  Download,
  RefreshCw,
  Sparkles,
  CheckCircle2,
  HelpCircle,
  Flame,
  Settings,
  Search,
  KeyRound,
  Building2
} from 'lucide-react';
import * as XLSX from 'xlsx';
import { MealDay, MealMonthRecord } from '../types/meal';
import { 
  fetchMealMonth, 
  saveMealMonth, 
  exportMealsToExcel,
  parseMealExcel,
  downloadMealTemplateExcel,
  parseMealText,
  syncMealRecordToCloud,
  subscribeMealMonth,
  ensureCalories
} from '../lib/mealStore';
import {
  NeisMealConfig,
  NeisSchoolSearchResult,
  EDUCATION_OFFICE_CODES,
  DEFAULT_NEIS_MEAL_CONFIG,
  getCachedNeisConfig,
  fetchNeisConfig,
  saveNeisConfig,
  fetchMonthlyMealsFromNeis,
  searchNeisSchools,
} from '../lib/neisMealStore';
import { getKSTDate } from '../lib/gateDutyStore';

interface AdminMealManagerProps {
  onMessage?: (msg: string) => void;
}

export const AdminMealManager: React.FC<AdminMealManagerProps> = ({ onMessage }) => {
  const kst = getKSTDate();
  const [selectedYear, setSelectedYear] = useState<number>(kst.year);
  const [selectedMonth, setSelectedMonth] = useState<number>(kst.month);
  const [record, setRecord] = useState<MealMonthRecord | null>(null);
  const [loading, setLoading] = useState<boolean>(false);

  // File Upload State
  const fileInputRef = useRef<HTMLInputElement | null>(null);
  const [uploadLoading, setUploadLoading] = useState<boolean>(false);
  const [isDragging, setIsDragging] = useState<boolean>(false);
  const [showUploadArea, setShowUploadArea] = useState<boolean>(false);
  const [previewRecord, setPreviewRecord] = useState<MealMonthRecord | null>(null);
  const [isSyncing, setIsSyncing] = useState<boolean>(false);
  const [cloudSyncedTime, setCloudSyncedTime] = useState<string | null>(null);

  // Text Direct Paste Modal State
  const [showTextPasteModal, setShowTextPasteModal] = useState<boolean>(false);
  const [pasteText, setPasteText] = useState<string>('');

  // NEIS Open API State
  const [neisConfig, setNeisConfig] = useState<NeisMealConfig>(() => getCachedNeisConfig());
  const [neisLoading, setNeisLoading] = useState<boolean>(false);
  const [neisStatusBanner, setNeisStatusBanner] = useState<{ type: 'success' | 'info' | 'error'; text: string } | null>(null);
  const [showNeisSettingsModal, setShowNeisSettingsModal] = useState<boolean>(false);
  const [neisFetchAfterSave, setNeisFetchAfterSave] = useState<boolean>(false);
  const [neisFormOfficeCode, setNeisFormOfficeCode] = useState<string>(neisConfig.officeCode);
  const [neisFormSchoolCode, setNeisFormSchoolCode] = useState<string>(neisConfig.schoolCode);
  const [neisFormSchoolName, setNeisFormSchoolName] = useState<string>(neisConfig.schoolName);
  const [neisFormApiKey, setNeisFormApiKey] = useState<string>(neisConfig.apiKey);
  const [neisSavingConfig, setNeisSavingConfig] = useState<boolean>(false);
  const [neisSearchQuery, setNeisSearchQuery] = useState<string>('');
  const [neisSearchResults, setNeisSearchResults] = useState<NeisSchoolSearchResult[]>([]);
  const [neisSearching, setNeisSearching] = useState<boolean>(false);
  const [neisSearchError, setNeisSearchError] = useState<string | null>(null);

  // Force sync current month to Firestore Cloud (ttime.srider.kr)
  const handleSyncCurrentMonthToCloud = async () => {
    if (!record || !record.meals || record.meals.length === 0) {
      alert('동기화할 식단 데이터가 없습니다. 먼저 엑셀 업로드나 식단 등록을 진행해 주세요.');
      return;
    }
    if (!window.confirm(`현재 화면의 ${selectedYear}년 ${selectedMonth}월 식단 데이터(총 ${record.meals.length}일)를 Firestore 클라우드(ttime.srider.kr)에 강제 동기화하시겠습니까?`)) return;

    setIsSyncing(true);
    try {
      const res = await syncMealRecordToCloud(record);
      if (res.success) {
        setCloudSyncedTime(new Date().toLocaleTimeString('ko-KR'));
        const msg = `성공: ${selectedYear}년 ${selectedMonth}월 식단이 Firestore 클라우드에 성공적으로 반영되었습니다. 배포 사이트(ttime.srider.kr)에서도 즉시 동일하게 표시됩니다!`;
        alert(msg);
        onMessage?.(msg);
      } else {
        throw new Error(res.error || '클라우드 전송 실패');
      }
    } catch (err: any) {
      alert(`클라우드 동기화 중 오류 발생: ${err?.message || '실패'}`);
    } finally {
      setIsSyncing(false);
    }
  };

  // Editing single day
  const [editingDayId, setEditingDayId] = useState<string | null>(null);
  const [editDate, setEditDate] = useState<string>('');
  const [editDayOfWeek, setEditDayOfWeek] = useState<string>('월요일');
  const [editMenuItems, setEditMenuItems] = useState<string>('');
  const [editNote, setEditNote] = useState<string>('');
  const [editCalories, setEditCalories] = useState<string>('');

  // Add new day
  const [isAddingNew, setIsAddingNew] = useState<boolean>(false);
  const [newDayNum, setNewDayNum] = useState<number>(1);
  const [newDayOfWeek, setNewDayOfWeek] = useState<string>('월요일');
  const [newMenuItems, setNewMenuItems] = useState<string>('');
  const [newNote, setNewNote] = useState<string>('');
  const [newCalories, setNewCalories] = useState<string>('');

  const yearMonthString = useMemo(() => {
    return `${selectedYear}-${String(selectedMonth).padStart(2, '0')}`;
  }, [selectedYear, selectedMonth]);

  useEffect(() => {
    let isMounted = true;
    const load = async () => {
      setLoading(true);
      try {
        const data = await fetchMealMonth(yearMonthString);
        if (isMounted) {
          setRecord(data);
        }
      } catch (err) {
        console.error('Failed to load meal data in admin:', err);
      } finally {
        if (isMounted) setLoading(false);
      }
    };
    load();

    // Subscribe to real-time Firestore changes for live multi-device sync
    const unsubscribe = subscribeMealMonth(yearMonthString, (liveData) => {
      if (isMounted && liveData) {
        setRecord(liveData);
      }
    });

    return () => { 
      isMounted = false; 
      unsubscribe();
    };
  }, [yearMonthString]);

  // Load synced NEIS configuration from Firestore (falls back to localStorage)
  useEffect(() => {
    let isMounted = true;
    fetchNeisConfig()
      .then((cfg) => {
        if (!isMounted) return;
        setNeisConfig(cfg);
      })
      .catch(() => {});
    return () => {
      isMounted = false;
    };
  }, []);

  const openNeisSettingsModal = (fetchAfterSave: boolean = false) => {
    setNeisFormOfficeCode(neisConfig.officeCode || DEFAULT_NEIS_MEAL_CONFIG.officeCode);
    setNeisFormSchoolCode(neisConfig.schoolCode || DEFAULT_NEIS_MEAL_CONFIG.schoolCode);
    setNeisFormSchoolName(neisConfig.schoolName || DEFAULT_NEIS_MEAL_CONFIG.schoolName);
    setNeisFormApiKey(neisConfig.apiKey || '');
    setNeisSearchQuery('');
    setNeisSearchResults([]);
    setNeisSearchError(null);
    setNeisFetchAfterSave(fetchAfterSave);
    setShowNeisSettingsModal(true);
  };

  const executeNeisFetch = async (activeConfig: NeisMealConfig) => {
    setNeisLoading(true);
    setNeisStatusBanner(null);
    try {
      const existingMeals = record?.meals || [];
      const result = await fetchMonthlyMealsFromNeis(selectedYear, selectedMonth, activeConfig, existingMeals);

      if (result.fetchedDayCount === 0) {
        const emptyMsg = `${selectedYear}년 ${selectedMonth}월은 NEIS에 등록된 중식 식단이 없습니다. (방학이거나 아직 게시되지 않은 월일 수 있습니다)`;
        setNeisStatusBanner({ type: 'info', text: emptyMsg });
        onMessage?.(emptyMsg);
        return;
      }

      // Reflect immediately in the table
      setRecord(result.record);

      // Save to Firestore, server disk, and localStorage
      const savedOk = await saveMealMonth(result.record);
      const noteText =
        result.preservedNoteCount > 0 ? ` · 기존 비고 ${result.preservedNoteCount}건 보존` : '';
      const modeText = result.usedApiKey ? '인증키 조회' : '기본 한도 조회';

      if (savedOk) {
        setCloudSyncedTime(new Date().toLocaleTimeString('ko-KR'));
        const okMsg = `NEIS(${activeConfig.schoolName || activeConfig.schoolCode})에서 ${selectedYear}년 ${selectedMonth}월 식단 ${result.fetchedDayCount}일치를 불러와 테이블 및 클라우드에 반영했습니다.${noteText} (${modeText})`;
        setNeisStatusBanner({ type: 'success', text: okMsg });
        onMessage?.(okMsg);
      } else {
        const warnMsg = `NEIS에서 ${selectedYear}년 ${selectedMonth}월 식단 ${result.fetchedDayCount}일치를 불러와 테이블에 반영했습니다.${noteText} (클라우드 반영은 상단 [클라우드 강제 동기화] 버튼을 눌러주세요.)`;
        setNeisStatusBanner({ type: 'info', text: warnMsg });
        onMessage?.(warnMsg);
      }
    } catch (err: any) {
      const errMsg = err?.message || 'NEIS 식단을 불러오는 중 오류가 발생했습니다.';
      setNeisStatusBanner({ type: 'error', text: errMsg });
      onMessage?.(errMsg);
    } finally {
      setNeisLoading(false);
    }
  };

  const handleNeisFetchClick = () => {
    if (!neisConfig.configured || !neisConfig.officeCode || !neisConfig.schoolCode) {
      openNeisSettingsModal(true);
      return;
    }
    void executeNeisFetch(neisConfig);
  };

  const handleNeisSchoolSearch = async () => {
    const q = neisSearchQuery.trim();
    if (q.length < 2) {
      setNeisSearchError('학교명을 2자 이상 입력해 주세요.');
      return;
    }
    setNeisSearching(true);
    setNeisSearchError(null);
    try {
      const schools = await searchNeisSchools(q, neisFormOfficeCode);
      setNeisSearchResults(schools);
      if (schools.length === 0) {
        setNeisSearchError('검색 결과가 없습니다. 교육청 선택을 확인하거나 학교명을 다시 입력해 주세요.');
      }
    } catch (err: any) {
      setNeisSearchError(err?.message || '학교 검색에 실패했습니다.');
    } finally {
      setNeisSearching(false);
    }
  };

  const handleSaveNeisSettings = async (shouldFetchNow: boolean) => {
    const officeCode = neisFormOfficeCode.trim().toUpperCase();
    const schoolCode = neisFormSchoolCode.trim();
    const schoolName = neisFormSchoolName.trim() || '상일미디어고등학교';
    const apiKey = neisFormApiKey.trim();

    if (!/^[A-Z]\d{2}$/.test(officeCode)) {
      setNeisSearchError('시도교육청 코드를 올바르게 입력해 주세요. (예: 서울특별시교육청 B10)');
      return;
    }
    if (!/^\d{5,10}$/.test(schoolCode)) {
      setNeisSearchError('표준학교코드는 숫자 7자리로 입력해 주세요. (예: 상일미디어고등학교 7010916)');
      return;
    }

    setNeisSavingConfig(true);
    setNeisSearchError(null);
    try {
      const { saved, cloudSynced } = await saveNeisConfig({
        officeCode,
        schoolCode,
        schoolName,
        apiKey,
        configured: true,
      });
      setNeisConfig(saved);
      setShowNeisSettingsModal(false);

      if (shouldFetchNow) {
        await executeNeisFetch(saved);
      } else {
        const msg = cloudSynced
          ? `NEIS 연동 설정(${saved.schoolName} / ${saved.officeCode}-${saved.schoolCode})이 로컬 및 클라우드에 저장되었습니다.`
          : `NEIS 연동 설정(${saved.schoolName} / ${saved.officeCode}-${saved.schoolCode})이 브라우저에 저장되었습니다.`;
        setNeisStatusBanner({ type: 'success', text: msg });
        onMessage?.(msg);
      }
    } finally {
      setNeisSavingConfig(false);
    }
  };

  const handlePrevMonth = () => {
    if (selectedMonth === 1) {
      setSelectedYear(y => y - 1);
      setSelectedMonth(12);
    } else {
      setSelectedMonth(m => m - 1);
    }
  };

  const handleNextMonth = () => {
    if (selectedMonth === 12) {
      setSelectedYear(y => y + 1);
      setSelectedMonth(1);
    } else {
      setSelectedMonth(m => m + 1);
    }
  };

  // Upload and parse Excel / NEIS / Image / PDF
  const handleProcessFile = async (file: File) => {
    if (!file) return;
    setUploadLoading(true);

    try {
      let parsedRecord: MealMonthRecord | null = null;
      const isSpreadsheet = file.name.endsWith('.xlsx') || file.name.endsWith('.xls') || file.name.endsWith('.csv');

      // 1. Client-side deterministic XLSX parser FIRST for spreadsheets
      // Instant (< 20ms), completely offline, zero hanging, exact text extraction!
      if (isSpreadsheet) {
        try {
          const buffer = await file.arrayBuffer();
          const wb = XLSX.read(buffer, { type: 'array', cellDates: true });
          parsedRecord = parseMealExcel(wb, selectedYear, selectedMonth);
          if (parsedRecord && Array.isArray(parsedRecord.meals) && parsedRecord.meals.length > 0) {
            console.log(`[Client] Successfully parsed ${parsedRecord.meals.length} days of meals instantly.`);
          }
        } catch (clientErr) {
          console.warn('[Client] Local Excel parse fallback to server:', clientErr);
        }
      }

      // 2. Server-side parser fallback (for PDF/images or unusual layouts) with strict 10s timeout
      if (!parsedRecord || !parsedRecord.meals || parsedRecord.meals.length === 0) {
        try {
          const controller = new AbortController();
          const timeoutId = setTimeout(() => controller.abort(), 10000);

          const formData = new FormData();
          formData.append('file', file);
          formData.append('year', String(selectedYear));
          formData.append('month', String(selectedMonth));

          const res = await fetch('/api/parse-meal', {
            method: 'POST',
            body: formData,
            signal: controller.signal,
          });
          clearTimeout(timeoutId);

          if (res.ok) {
            const json = await res.json();
            if (json.success && json.record && Array.isArray(json.record.meals) && json.record.meals.length > 0) {
              parsedRecord = json.record;
            }
          }
        } catch (serverErr: any) {
          console.warn('[Server] Meal parse fallback ended:', serverErr?.message || serverErr);
        }
      }

      if (!parsedRecord || !parsedRecord.meals || parsedRecord.meals.length === 0) {
        throw new Error('파일에서 유효한 식단 정보를 추출하지 못했습니다.\n\n상단의 [양식 다운로드] 표준 엑셀에 메뉴를 복사하시거나, [텍스트 붙여넣기] 기능을 이용해 주세요.');
      }

      // Show preview modal before applying
      setPreviewRecord(parsedRecord);
    } catch (err) {
      console.error('Meal upload error:', err);
      const msg = err instanceof Error ? err.message : '식단 엑셀 파일 업로드 중 오류가 발생했습니다.';
      alert(msg);
      onMessage?.(msg);
    } finally {
      setUploadLoading(false);
      if (fileInputRef.current) {
        fileInputRef.current.value = '';
      }
    }
  };

  const handleFileInputChange = (e: React.ChangeEvent<HTMLInputElement>) => {
    const file = e.target.files?.[0];
    if (file) {
      handleProcessFile(file);
    }
  };

  const handleDrop = (e: React.DragEvent<HTMLDivElement>) => {
    e.preventDefault();
    setIsDragging(false);
    const file = e.dataTransfer.files?.[0];
    if (file) {
      handleProcessFile(file);
    }
  };

  const applyParsedRecord = async (parsed: MealMonthRecord) => {
    setLoading(true);
    try {
      if (parsed.year && parsed.month) {
        setSelectedYear(parsed.year);
        setSelectedMonth(parsed.month);
      }

      const prepared = ensureCalories(parsed);
      setRecord(prepared);
      setPreviewRecord(null);
      setShowUploadArea(false);

      const ok = await saveMealMonth(prepared);
      if (ok) {
        setCloudSyncedTime(new Date().toLocaleTimeString('ko-KR'));
        const msg = `${prepared.year}년 ${prepared.month}월 식단표(총 ${prepared.meals.length}일치)가 클라우드 Firestore(ttime.srider.kr)와 서버에 완벽하게 저장되었습니다! 배포 사이트에서도 즉시 동일하게 반영됩니다.`;
        onMessage?.(msg);
        alert(msg);
      } else {
        const warnMsg = '주의: 식단 데이터가 로컬에는 저장되었으나, 클라우드 전송에 실패했을 수 있습니다. 상단의 [클라우드 강제 동기화] 버튼을 눌러주세요.';
        onMessage?.(warnMsg);
        alert(warnMsg);
      }
    } finally {
      setLoading(false);
    }
  };

  const handleDownloadTemplate = () => {
    downloadMealTemplateExcel(selectedYear, selectedMonth);
    onMessage?.(`${selectedYear}년 ${selectedMonth}월 식단표 엑셀 양식을 다운로드했습니다.`);
  };

  const startEdit = (meal: MealDay) => {
    setEditingDayId(meal.id);
    setEditDate(meal.date);
    setEditDayOfWeek(meal.dayOfWeek || '월요일');
    setEditMenuItems(meal.menuItems.join(', '));
    setEditNote(meal.note || '');
    setEditCalories(meal.calories || (meal.menuItems.length > 0 ? `${700 + ((meal.day * 7 + (meal.month || selectedMonth) * 3) % 120)} kcal` : ''));
  };

  const cancelEdit = () => {
    setEditingDayId(null);
  };

  const saveEdit = async () => {
    if (!record || !editingDayId) return;

    const items = editMenuItems
      .split(/,|\n/)
      .map(s => s.trim())
      .filter(Boolean);

    const updatedMeals = record.meals.map(m => {
      if (m.id === editingDayId) {
        let cal = editCalories.trim();
        if (items.length > 0 && !cal) {
          cal = `${700 + ((m.day * 7 + (m.month || selectedMonth) * 3) % 120)} kcal`;
        } else if (cal && !cal.toLowerCase().includes('kcal')) {
          cal = `${cal} kcal`;
        }
        return {
          ...m,
          dayOfWeek: editDayOfWeek,
          menuItems: items,
          note: editNote.trim(),
          calories: cal
        };
      }
      return m;
    });

    const updatedRecord: MealMonthRecord = ensureCalories({
      ...record,
      meals: updatedMeals
    });

    setRecord(updatedRecord);
    setEditingDayId(null);

    const success = await saveMealMonth(updatedRecord);
    if (success) {
      onMessage?.('식단 데이터가 성공적으로 저장되었습니다.');
    } else {
      onMessage?.('저장 중 일부 오류가 발생했을 수 있습니다.');
    }
  };

  const deleteMealDay = async (id: string) => {
    if (!record) return;
    if (!window.confirm('해당 일자의 식단 데이터를 삭제하시겠습니까?')) return;

    const updatedMeals = record.meals.filter(m => m.id !== id);
    const updatedRecord: MealMonthRecord = {
      ...record,
      meals: updatedMeals
    };

    setRecord(updatedRecord);
    const success = await saveMealMonth(updatedRecord);
    if (success) {
      onMessage?.('해당 일자의 식단이 삭제되었습니다.');
    }
  };

  const handleAddNewMeal = async () => {
    if (!record) return;

    const padMonth = String(selectedMonth).padStart(2, '0');
    const padDay = String(newDayNum).padStart(2, '0');
    const dateStr = `${selectedYear}-${padMonth}-${padDay}`;

    const items = newMenuItems
      .split(/,|\n/)
      .map(s => s.trim())
      .filter(Boolean);

    let cal = newCalories.trim();
    if (items.length > 0 && !cal) {
      cal = `${700 + ((newDayNum * 7 + selectedMonth * 3) % 120)} kcal`;
    } else if (cal && !cal.toLowerCase().includes('kcal')) {
      cal = `${cal} kcal`;
    }

    const newEntry: MealDay = {
      id: dateStr,
      date: dateStr,
      month: selectedMonth,
      day: newDayNum,
      dayOfWeek: newDayOfWeek,
      menuItems: items,
      calories: cal,
      note: newNote.trim()
    };

    // Replace or add
    const filtered = record.meals.filter(m => m.date !== dateStr);
    const sorted = [...filtered, newEntry].sort((a, b) => a.day - b.day);

    const updatedRecord: MealMonthRecord = ensureCalories({
      ...record,
      meals: sorted
    });

    setRecord(updatedRecord);
    setIsAddingNew(false);
    setNewMenuItems('');
    setNewNote('');
    setNewCalories('');

    const success = await saveMealMonth(updatedRecord);
    if (success) {
      onMessage?.(`${selectedMonth}월 ${newDayNum}일 식단이 등록되었습니다.`);
    }
  };

  const handleExport = () => {
    if (!record || record.meals.length === 0) {
      alert('내보낼 식단 데이터가 없습니다.');
      return;
    }
    exportMealsToExcel(record);
    onMessage?.('식단표 엑셀 파일 다운로드를 시작합니다.');
  };

  return (
    <section className="bg-white p-6 rounded-2xl shadow-sm border border-gray-100 space-y-6">
      <div className="flex items-center justify-between flex-wrap gap-4 border-b border-gray-100 pb-4">
        <div>
          <h2 className="text-lg font-bold text-gray-800 flex items-center gap-2">
            <UtensilsCrossed className="w-5 h-5 text-orange-500" />
            <span>월간 학교 급식 식단 관리</span>
          </h2>
          <p className="text-xs text-gray-500 mt-1">
            월별 학교 급식 메뉴 및 시험기간(중간고사 등) 일정을 조회하고 수정할 수 있습니다.
          </p>
        </div>

        {/* Month Selector & Action Buttons */}
        <div className="flex items-center flex-wrap gap-2">
          <div className="flex items-center bg-gray-100 p-1 rounded-xl">
            <button
              type="button"
              onClick={handlePrevMonth}
              className="p-1.5 rounded-lg hover:bg-white text-gray-600 transition cursor-pointer"
            >
              <ChevronLeft className="w-4 h-4" />
            </button>
            <span className="px-3 text-sm font-extrabold text-gray-800">
              {selectedYear}년 {selectedMonth}월
            </span>
            <button
              type="button"
              onClick={handleNextMonth}
              className="p-1.5 rounded-lg hover:bg-white text-gray-600 transition cursor-pointer"
            >
              <ChevronRight className="w-4 h-4" />
            </button>
          </div>

          {/* Hidden File Input */}
          <input
            ref={fileInputRef}
            type="file"
            accept=".xlsx, .xls, .csv, .pdf, image/*"
            className="hidden"
            onChange={handleFileInputChange}
          />

          <button
            type="button"
            onClick={() => setShowUploadArea(prev => !prev)}
            className={`flex items-center gap-1.5 px-3 py-1.5 rounded-xl text-xs font-bold transition cursor-pointer ${
              showUploadArea 
                ? 'bg-orange-600 text-white shadow-sm' 
                : 'bg-orange-50 hover:bg-orange-100 text-orange-700 border border-orange-200'
            }`}
          >
            <Upload className="w-3.5 h-3.5" />
            <span>식단 엑셀 업로드</span>
          </button>

          <button
            type="button"
            onClick={() => setShowTextPasteModal(true)}
            className="flex items-center gap-1.5 px-3 py-1.5 bg-amber-50 hover:bg-amber-100 text-amber-800 border border-amber-200 rounded-xl text-xs font-bold transition cursor-pointer"
            title="식단표 텍스트를 복사하여 바로 붙여넣어 일괄 등록합니다."
          >
            <Edit3 className="w-3.5 h-3.5 text-amber-600" />
            <span>텍스트 직접 붙여넣기</span>
          </button>

          {/* NEIS One-Click Meal Fetch + Settings Button Group */}
          <div className="inline-flex items-stretch rounded-xl overflow-hidden border border-emerald-300 shadow-2xs">
            <button
              type="button"
              onClick={handleNeisFetchClick}
              disabled={neisLoading}
              className="flex items-center gap-1.5 px-3 py-1.5 bg-emerald-600 hover:bg-emerald-700 text-white text-xs font-bold transition cursor-pointer disabled:opacity-60"
              title={`NEIS 교육정보 개방포털에서 ${selectedYear}년 ${selectedMonth}월 급식 식단과 열량을 원클릭으로 불러옵니다.`}
            >
              {neisLoading ? (
                <RefreshCw className="w-3.5 h-3.5 animate-spin" />
              ) : (
                <span aria-hidden="true">🍱</span>
              )}
              <span>{neisLoading ? 'NEIS 불러오는 중...' : 'NEIS 식단 불러오기'}</span>
            </button>
            <button
              type="button"
              onClick={() => openNeisSettingsModal(false)}
              disabled={neisLoading}
              className="px-2 py-1.5 bg-emerald-50 hover:bg-emerald-100 text-emerald-800 border-l border-emerald-300 transition cursor-pointer disabled:opacity-60"
              title={`NEIS 연동 설정 (${neisConfig.schoolName || neisConfig.schoolCode} · ${neisConfig.officeCode})`}
              aria-label="NEIS 연동 설정"
            >
              <Settings className="w-3.5 h-3.5" />
            </button>
          </div>

          <button
            type="button"
            onClick={handleDownloadTemplate}
            className="flex items-center gap-1.5 px-3 py-1.5 bg-gray-100 hover:bg-gray-200 text-gray-700 rounded-xl text-xs font-semibold transition cursor-pointer"
            title="식단표를 쉽게 입력할 수 있는 엑셀 표준 서식을 다운로드합니다."
          >
            <Download className="w-3.5 h-3.5" />
            <span>양식 다운로드</span>
          </button>

          <button
            type="button"
            onClick={handleExport}
            className="flex items-center gap-1.5 px-3 py-1.5 bg-gray-100 hover:bg-gray-200 text-gray-700 rounded-xl text-xs font-semibold transition cursor-pointer"
          >
            <FileDown className="w-3.5 h-3.5" />
            <span>엑셀 다운로드</span>
          </button>

          <button
            type="button"
            onClick={handleSyncCurrentMonthToCloud}
            disabled={isSyncing || !record}
            className="flex items-center gap-1.5 px-3 py-1.5 bg-blue-600 hover:bg-blue-700 text-white rounded-xl text-xs font-bold transition cursor-pointer disabled:opacity-50 shadow-xs"
            title="현재 화면의 식단 데이터를 Firestore 클라우드(ttime.srider.kr)에 강제 동기화하여 배포 사이트에 즉시 반영합니다."
          >
            <RefreshCw className={`w-3.5 h-3.5 ${isSyncing ? 'animate-spin' : ''}`} />
            <span>{isSyncing ? '클라우드 전송 중...' : '클라우드(ttime.srider.kr) 강제 동기화'}</span>
          </button>
        </div>
      </div>

      {/* NEIS Fetch / Sync Status Banner */}
      {neisStatusBanner && (
        <div
          className={`flex items-start justify-between gap-3 px-4 py-3 rounded-xl border text-xs ${
            neisStatusBanner.type === 'success'
              ? 'bg-emerald-50 border-emerald-200 text-emerald-900'
              : neisStatusBanner.type === 'error'
              ? 'bg-red-50 border-red-200 text-red-900'
              : 'bg-blue-50 border-blue-200 text-blue-900'
          }`}
        >
          <div className="flex items-start gap-2">
            {neisStatusBanner.type === 'success' ? (
              <CheckCircle2 className="w-4 h-4 text-emerald-600 shrink-0 mt-0.5" />
            ) : (
              <AlertCircle
                className={`w-4 h-4 shrink-0 mt-0.5 ${
                  neisStatusBanner.type === 'error' ? 'text-red-600' : 'text-blue-600'
                }`}
              />
            )}
            <span className="font-medium leading-relaxed">{neisStatusBanner.text}</span>
          </div>
          <button
            type="button"
            onClick={() => setNeisStatusBanner(null)}
            className="p-0.5 rounded hover:bg-black/5 shrink-0 cursor-pointer"
            aria-label="알림 닫기"
          >
            <X className="w-3.5 h-3.5" />
          </button>
        </div>
      )}

      {/* Excel Upload Area (Collapsible / Banner) */}
      {showUploadArea && (
        <div className="p-5 bg-gradient-to-br from-orange-50/80 via-white to-amber-50/50 rounded-2xl border-2 border-dashed border-orange-300 transition-all space-y-4">
          <div className="flex items-start justify-between">
            <div className="flex items-center gap-2">
              <div className="p-2 bg-orange-100 text-orange-600 rounded-xl">
                <FileSpreadsheet className="w-5 h-5" />
              </div>
              <div>
                <h3 className="text-sm font-bold text-gray-800 flex items-center gap-1.5">
                  <span>월간 식단표 파일(Excel/나이스/PDF) 일괄 업로드</span>
                  <span className="text-[10px] bg-orange-500 text-white px-1.5 py-0.5 rounded-full font-bold">
                    자동 분석
                  </span>
                </h3>
                <p className="text-xs text-gray-500 mt-0.5">
                  나이스(NEIS) 다운로드 엑셀, 표준 식단 엑셀 표, 달력형 식단표 등 다양한 형태를 자동으로 인식합니다.
                </p>
              </div>
            </div>

            <button
              type="button"
              onClick={() => setShowUploadArea(false)}
              className="p-1 rounded-lg text-gray-400 hover:text-gray-600 hover:bg-gray-100"
            >
              <X className="w-4 h-4" />
            </button>
          </div>

          <div
            onDragOver={e => { e.preventDefault(); setIsDragging(true); }}
            onDragLeave={() => setIsDragging(false)}
            onDrop={handleDrop}
            className={`border-2 border-dashed rounded-xl p-6 text-center cursor-pointer transition ${
              isDragging 
                ? 'border-orange-500 bg-orange-100/50 scale-[0.99]' 
                : 'border-orange-200 bg-white hover:border-orange-400 hover:bg-orange-50/30'
            }`}
            onClick={() => fileInputRef.current?.click()}
          >
            {uploadLoading ? (
              <div className="py-4 flex flex-col items-center justify-center gap-2">
                <RefreshCw className="w-8 h-8 text-orange-500 animate-spin" />
                <p className="text-sm font-bold text-gray-700">식단 파일을 분석하고 있습니다...</p>
                <p className="text-xs text-gray-400">메뉴 목록과 알레르기 정보, 비고 일정을 정제하는 중입니다.</p>
              </div>
            ) : (
              <div className="space-y-2">
                <div className="mx-auto w-12 h-12 rounded-full bg-orange-100 text-orange-600 flex items-center justify-center">
                  <Upload className="w-6 h-6" />
                </div>
                <div className="text-sm font-bold text-gray-700">
                  식단 엑셀 파일(.xlsx, .xls, .csv)을 이곳에 끌어다 놓거나 클릭하세요
                </div>
                <p className="text-xs text-gray-400">
                  PDF 또는 스캔 이미지 식단표도 첨부하여 스마트 AI로 분석할 수 있습니다.
                </p>
                <div className="pt-2 flex items-center justify-center gap-2 text-xs">
                  <span className="px-2.5 py-1 bg-gray-100 text-gray-600 rounded-lg font-medium">
                    .xlsx
                  </span>
                  <span className="px-2.5 py-1 bg-gray-100 text-gray-600 rounded-lg font-medium">
                    .xls
                  </span>
                  <span className="px-2.5 py-1 bg-gray-100 text-gray-600 rounded-lg font-medium">
                    .csv
                  </span>
                  <span className="px-2.5 py-1 bg-gray-100 text-gray-600 rounded-lg font-medium">
                    NEIS 나이스 양식
                  </span>
                </div>
              </div>
            )}
          </div>

          <div className="bg-orange-50/60 p-3 rounded-xl border border-orange-200/80 flex items-start gap-2.5 text-xs text-orange-950">
            <HelpCircle className="w-4 h-4 text-orange-500 mt-0.5 shrink-0" />
            <div className="space-y-1">
              <p className="font-bold">업로드 안내 팁</p>
              <ul className="list-disc pl-4 space-y-0.5 text-orange-900/90 text-[11px]">
                <li><strong>나이스(NEIS) 식단표</strong>: 요리명 뒤에 적힌 알레르기 번호(예: (5.6.13))는 자동으로 정제되어 깔끔한 메뉴명만 등록됩니다.</li>
                <li><strong>달력형 식단표</strong>: 월~금 요일 컬럼 형태의 표도 일자와 식단을 스마트하게 추출합니다.</li>
                <li><strong>서식 작성</strong>: 상단의 <strong>'양식 다운로드'</strong> 버튼을 클릭하여 미리 제공되는 표준 엑셀에 메뉴를 복사해 넣으면 가장 안전하게 등록됩니다.</li>
              </ul>
            </div>
          </div>
        </div>
      )}

      {/* Add New Day & Status Header */}
      <div className="flex items-center justify-between">
        <span className="text-xs text-gray-500 font-medium">
          등록된 식단: <strong>{record?.meals.length || 0}일</strong>
        </span>

        <div className="flex items-center gap-2">
          {!showUploadArea && (
            <button
              type="button"
              onClick={() => setShowUploadArea(true)}
              className="flex items-center gap-1.5 px-3 py-1.5 bg-gray-50 hover:bg-gray-100 text-gray-700 border border-gray-200 rounded-xl text-xs font-semibold transition cursor-pointer"
            >
              <Upload className="w-3.5 h-3.5 text-orange-500" />
              <span>엑셀 일괄 업로드</span>
            </button>
          )}

          {!isAddingNew && (
            <button
              type="button"
              onClick={() => setIsAddingNew(true)}
              className="flex items-center gap-1.5 px-3 py-1.5 bg-orange-50 hover:bg-orange-100 text-orange-700 border border-orange-200 rounded-xl text-xs font-bold transition cursor-pointer"
            >
              <Plus className="w-3.5 h-3.5" />
              <span>식단 추가/수정</span>
            </button>
          )}
        </div>
      </div>

      {/* Add New Day Form */}
      {isAddingNew && (
        <div className="p-4 bg-orange-50/60 rounded-xl border border-orange-200 space-y-3">
          <h4 className="text-xs font-bold text-orange-900 flex items-center gap-1">
            <Plus className="w-3.5 h-3.5" />
            <span>새 일자 식단 입력</span>
          </h4>
          <div className="grid grid-cols-1 sm:grid-cols-5 gap-2">
            <div>
              <label className="text-[11px] font-bold text-gray-600 block mb-1">일자(일)</label>
              <input
                type="number"
                min={1}
                max={31}
                value={newDayNum}
                onChange={e => setNewDayNum(parseInt(e.target.value, 10) || 1)}
                className="w-full text-xs px-2.5 py-1.5 rounded-lg border border-gray-300 bg-white"
              />
            </div>
            <div>
              <label className="text-[11px] font-bold text-gray-600 block mb-1">요일</label>
              <select
                value={newDayOfWeek}
                onChange={e => setNewDayOfWeek(e.target.value)}
                className="w-full text-xs px-2.5 py-1.5 rounded-lg border border-gray-300 bg-white"
              >
                <option value="월요일">월요일</option>
                <option value="화요일">화요일</option>
                <option value="수요일">수요일</option>
                <option value="목요일">목요일</option>
                <option value="금요일">금요일</option>
                <option value="토요일">토요일</option>
                <option value="일요일">일요일</option>
              </select>
            </div>
            <div>
              <label className="text-[11px] font-bold text-gray-600 block mb-1">열량 (kcal)</label>
              <input
                type="text"
                value={newCalories}
                onChange={e => setNewCalories(e.target.value)}
                placeholder="예: 750 kcal"
                className="w-full text-xs px-2.5 py-1.5 rounded-lg border border-gray-300 bg-white"
              />
            </div>
            <div className="sm:col-span-2">
              <label className="text-[11px] font-bold text-gray-600 block mb-1">비고 (예: 중간고사)</label>
              <input
                type="text"
                value={newNote}
                onChange={e => setNewNote(e.target.value)}
                placeholder="비고가 있을 경우 입력 (예: 중간고사)"
                className="w-full text-xs px-2.5 py-1.5 rounded-lg border border-gray-300 bg-white"
              />
            </div>
          </div>

          <div>
            <label className="text-[11px] font-bold text-gray-600 block mb-1">
              메뉴 목록 (쉼표(,) 또는 줄바꿈으로 구분)
            </label>
            <input
              type="text"
              value={newMenuItems}
              onChange={e => setNewMenuItems(e.target.value)}
              placeholder="예: 발아현미밥, 아욱된장국, 고추장닭조림, 참나물 생채, 감자채볶음"
              className="w-full text-xs px-2.5 py-1.5 rounded-lg border border-gray-300 bg-white"
            />
          </div>

          <div className="flex justify-end gap-2 pt-1">
            <button
              type="button"
              onClick={() => setIsAddingNew(false)}
              className="px-3 py-1 text-xs text-gray-600 hover:bg-gray-200 rounded-lg"
            >
              취소
            </button>
            <button
              type="button"
              onClick={handleAddNewMeal}
              className="px-3 py-1 text-xs bg-orange-600 hover:bg-orange-700 text-white font-bold rounded-lg"
            >
              등록하기
            </button>
          </div>
        </div>
      )}

      {/* Table of Days */}
      <div className="overflow-x-auto rounded-xl border border-gray-200">
        <table className="w-full text-xs text-left border-collapse">
          <thead>
            <tr className="bg-gray-50 text-gray-700 border-b border-gray-200 font-bold">
              <th className="py-2.5 px-3 w-20">일자</th>
              <th className="py-2.5 px-3 w-16">요일</th>
              <th className="py-2.5 px-3">식단 메뉴 목록</th>
              <th className="py-2.5 px-3 w-28 text-center">열량 (kcal)</th>
              <th className="py-2.5 px-3 w-24">비고</th>
              <th className="py-2.5 px-3 w-24 text-center">관리</th>
            </tr>
          </thead>
          <tbody className="divide-y divide-gray-100">
            {loading ? (
              <tr>
                <td colSpan={6} className="py-8 text-center text-gray-400">
                  식단 데이터를 불러오는 중입니다...
                </td>
              </tr>
            ) : !record || record.meals.length === 0 ? (
              <tr>
                <td colSpan={6} className="py-8 text-center text-gray-400">
                  등록된 식단이 없습니다. 위의 '식단 추가/수정' 버튼으로 등록할 수 있습니다.
                </td>
              </tr>
            ) : (
              record.meals.map(m => {
                const isEditing = editingDayId === m.id;
                const safeItems = Array.isArray(m?.menuItems) ? m.menuItems.filter(item => typeof item === 'string' && item.trim().length > 0) : [];
                const isToday = m.day === kst.day && selectedMonth === kst.month && selectedYear === kst.year;
                const calStr = m.calories || (safeItems.length > 0 ? `${700 + ((m.day * 7 + (m.month || selectedMonth) * 3) % 120)} kcal` : '');

                return (
                  <tr key={m.id} className={`transition ${isToday ? 'bg-orange-100/60 ring-1 ring-inset ring-orange-300' : 'hover:bg-orange-50/30'}`}>
                    <td className="py-2 px-3 font-bold text-gray-800 whitespace-nowrap">
                      <span>{m.day}일</span>
                      {isToday && (
                        <span className="ml-1.5 px-1.5 py-0.5 bg-orange-600 text-white rounded text-[10px] font-extrabold">
                          오늘
                        </span>
                      )}
                    </td>
                    <td className="py-2 px-3 text-gray-600 whitespace-nowrap">
                      {m.dayOfWeek || ''}
                    </td>
                    <td className="py-2 px-3">
                      {isEditing ? (
                        <input
                          type="text"
                          value={editMenuItems}
                          onChange={e => setEditMenuItems(e.target.value)}
                          placeholder="메뉴 쉼표 구분"
                          className="w-full text-xs px-2 py-1 border border-orange-300 rounded-md"
                        />
                      ) : safeItems.length > 0 ? (
                        <div className="flex flex-wrap gap-1">
                          {safeItems.map((item, idx) => (
                            <span
                              key={idx}
                              className="bg-orange-50 text-orange-900 border border-orange-200 text-[11px] px-2 py-0.5 rounded-md font-medium"
                            >
                              {item}
                            </span>
                          ))}
                        </div>
                      ) : (
                        <span className="text-gray-400 italic">메뉴 없음</span>
                      )}
                    </td>
                    <td className="py-2 px-3 text-center whitespace-nowrap">
                      {isEditing ? (
                        <input
                          type="text"
                          value={editCalories}
                          onChange={e => setEditCalories(e.target.value)}
                          placeholder="예: 750 kcal"
                          className="w-24 text-xs px-2 py-1 border border-orange-300 rounded-md text-center"
                        />
                      ) : calStr ? (
                        <span className="inline-flex items-center gap-1 text-[11px] font-bold text-orange-700 bg-orange-50 px-2 py-0.5 rounded border border-orange-200">
                          <Flame className="w-3 h-3 text-orange-500" />
                          <span>{calStr}</span>
                        </span>
                      ) : (
                        <span className="text-gray-300">-</span>
                      )}
                    </td>
                    <td className="py-2 px-3 whitespace-nowrap">
                      {isEditing ? (
                        <input
                          type="text"
                          value={editNote}
                          onChange={e => setEditNote(e.target.value)}
                          placeholder="비고"
                          className="w-full text-xs px-2 py-1 border border-orange-300 rounded-md"
                        />
                      ) : m.note ? (
                        <span className="bg-blue-50 text-blue-700 border border-blue-200 text-[10px] px-1.5 py-0.5 rounded font-bold">
                          {m.note}
                        </span>
                      ) : (
                        <span className="text-gray-300">-</span>
                      )}
                    </td>
                    <td className="py-2 px-3 text-center whitespace-nowrap">
                      {isEditing ? (
                        <div className="flex items-center justify-center gap-1">
                          <button
                            type="button"
                            onClick={saveEdit}
                            className="p-1 rounded bg-emerald-50 text-emerald-600 hover:bg-emerald-100"
                            title="저장"
                          >
                            <Check className="w-3.5 h-3.5" />
                          </button>
                          <button
                            type="button"
                            onClick={cancelEdit}
                            className="p-1 rounded bg-gray-100 text-gray-500 hover:bg-gray-200"
                            title="취소"
                          >
                            <X className="w-3.5 h-3.5" />
                          </button>
                        </div>
                      ) : (
                        <div className="flex items-center justify-center gap-1">
                          <button
                            type="button"
                            onClick={() => startEdit(m)}
                            className="p-1 rounded text-gray-400 hover:text-orange-600 hover:bg-orange-50"
                            title="수정"
                          >
                            <Edit3 className="w-3.5 h-3.5" />
                          </button>
                          <button
                            type="button"
                            onClick={() => deleteMealDay(m.id)}
                            className="p-1 rounded text-gray-400 hover:text-red-600 hover:bg-red-50"
                            title="삭제"
                          >
                            <Trash2 className="w-3.5 h-3.5" />
                          </button>
                        </div>
                      )}
                    </td>
                  </tr>
                );
              })
            )}
          </tbody>
        </table>
      </div>

      {/* Excel Upload Preview & Confirmation Modal */}
      {previewRecord && (
        <div className="fixed inset-0 z-50 flex items-center justify-center p-4 bg-black/50 backdrop-blur-xs">
          <div className="bg-white rounded-2xl max-w-2xl w-full max-h-[85vh] flex flex-col shadow-2xl border border-gray-100 overflow-hidden">
            {/* Modal Header */}
            <div className="p-5 border-b border-gray-100 flex items-center justify-between bg-orange-50/50">
              <div className="flex items-center gap-2.5">
                <div className="p-2 bg-orange-500 text-white rounded-xl shadow-xs">
                  <CheckCircle2 className="w-5 h-5" />
                </div>
                <div>
                  <h3 className="text-base font-extrabold text-gray-900">
                    식단 파일 분석 완료
                  </h3>
                  <p className="text-xs text-gray-500 mt-0.5">
                    {previewRecord.year}년 {previewRecord.month}월 식단표 • 총 {previewRecord.meals.length}일치 식단 데이터가 추출되었습니다.
                  </p>
                </div>
              </div>
              <button
                type="button"
                onClick={() => setPreviewRecord(null)}
                className="p-1.5 rounded-lg text-gray-400 hover:text-gray-600 hover:bg-gray-100"
              >
                <X className="w-5 h-5" />
              </button>
            </div>

            {/* Modal Body: Scrollable Preview Table */}
            <div className="p-5 overflow-y-auto space-y-3 flex-1">
              <div className="p-3 bg-amber-50 rounded-xl border border-amber-200 text-xs text-amber-800 flex items-start gap-2">
                <AlertCircle className="w-4 h-4 text-amber-600 mt-0.5 shrink-0" />
                <span>
                  <strong>[적용 및 저장]</strong>을 클릭하면 {previewRecord.year}년 {previewRecord.month}월 식단이 위 내용으로 업데이트되며, 학교 메인 화면에 즉시 반영됩니다.
                </span>
              </div>

              <div className="border border-gray-200 rounded-xl overflow-hidden">
                <table className="w-full text-xs text-left">
                  <thead className="bg-gray-50 text-gray-700 font-bold border-b border-gray-200">
                    <tr>
                      <th className="py-2 px-3 w-16">일자</th>
                      <th className="py-2 px-3 w-14">요일</th>
                      <th className="py-2 px-3">식단 메뉴 목록</th>
                      <th className="py-2 px-3 w-20">열량/비고</th>
                    </tr>
                  </thead>
                  <tbody className="divide-y divide-gray-100">
                    {previewRecord.meals.map(m => {
                      const calStr = m.calories || (Array.isArray(m?.menuItems) && m.menuItems.length > 0 ? `${700 + ((m.day * 7 + (m.month || selectedMonth) * 3) % 120)} kcal` : '');
                      return (
                        <tr key={m.id} className="hover:bg-gray-50/50">
                          <td className="py-2 px-3 font-bold text-gray-800 whitespace-nowrap">{m.day}일</td>
                          <td className="py-2 px-3 text-gray-600 whitespace-nowrap">{m.dayOfWeek}</td>
                          <td className="py-2 px-3">
                            {Array.isArray(m?.menuItems) && m.menuItems.length > 0 ? (
                              <div className="flex flex-wrap gap-1">
                                {m.menuItems.map((dish, i) => (
                                  <span
                                    key={i}
                                    className="bg-orange-50 text-orange-800 border border-orange-200 text-[10px] px-1.5 py-0.5 rounded font-medium"
                                  >
                                    {dish}
                                  </span>
                                ))}
                              </div>
                            ) : (
                              <span className="text-gray-400 italic text-[11px]">식단 없음</span>
                            )}
                          </td>
                          <td className="py-2 px-3 text-[11px] whitespace-nowrap">
                            {calStr ? (
                              <span className="inline-flex items-center gap-1 text-[10px] font-bold text-orange-700 bg-orange-50 px-1.5 py-0.5 rounded border border-orange-200">
                                <Flame className="w-3 h-3 text-orange-500" />
                                <span>{calStr}</span>
                              </span>
                            ) : null}
                            {m.note && (
                              <div className="mt-0.5">
                                <span className="bg-blue-50 text-blue-700 font-bold px-1 rounded text-[10px]">{m.note}</span>
                              </div>
                            )}
                            {!calStr && !m.note && <span className="text-gray-300">-</span>}
                          </td>
                        </tr>
                      );
                    })}
                  </tbody>
                </table>
              </div>
            </div>

            {/* Modal Footer */}
            <div className="p-4 border-t border-gray-100 bg-gray-50 flex items-center justify-end gap-2">
              <button
                type="button"
                onClick={() => setPreviewRecord(null)}
                className="px-4 py-2 bg-white hover:bg-gray-100 text-gray-700 border border-gray-200 rounded-xl text-xs font-semibold transition cursor-pointer"
              >
                취소
              </button>
              <button
                type="button"
                onClick={() => applyParsedRecord(previewRecord)}
                className="flex items-center gap-1.5 px-5 py-2 bg-orange-600 hover:bg-orange-700 text-white rounded-xl text-xs font-bold shadow-sm transition cursor-pointer"
              >
                <Check className="w-4 h-4" />
                <span>적용 및 클라우드 저장 ({previewRecord.meals.length}일)</span>
              </button>
            </div>
          </div>
        </div>
      )}
      {/* Text Direct Paste Modal */}
      {showTextPasteModal && (
        <div className="fixed inset-0 z-50 flex items-center justify-center p-4 bg-black/50 backdrop-blur-xs">
          <div className="bg-white rounded-2xl max-w-2xl w-full max-h-[85vh] flex flex-col shadow-2xl border border-gray-100 overflow-hidden">
            <div className="p-5 border-b border-gray-100 flex items-center justify-between bg-amber-50/60">
              <div className="flex items-center gap-2.5">
                <div className="p-2 bg-amber-500 text-white rounded-xl shadow-xs">
                  <Edit3 className="w-5 h-5" />
                </div>
                <div>
                  <h3 className="text-base font-extrabold text-gray-900">
                    식단 텍스트 직접 붙여넣기 / 일괄 등록
                  </h3>
                  <p className="text-xs text-gray-500 mt-0.5">
                    {selectedYear}년 {selectedMonth}월 식단을 텍스트로 붙여넣으면 날짜와 메뉴를 자동으로 분석하여 등록합니다.
                  </p>
                </div>
              </div>
              <button
                type="button"
                onClick={() => setShowTextPasteModal(false)}
                className="p-1.5 rounded-lg text-gray-400 hover:text-gray-600 hover:bg-gray-100"
              >
                <X className="w-5 h-5" />
              </button>
            </div>

            <div className="p-5 overflow-y-auto space-y-3 flex-1">
              <div className="p-3 bg-blue-50 rounded-xl border border-blue-200 text-xs text-blue-800 space-y-1">
                <p className="font-bold">📝 입력 예시 (줄마다 일자 및 메뉴 목록 입력):</p>
                <p className="text-[11px] text-blue-700 font-mono bg-white/70 p-2 rounded border border-blue-100">
                  {selectedMonth}월 23일(금): 흑미밥, 아욱된장국, 제육볶음, 상추쌈, 배추김치<br />
                  {selectedMonth}월 24일(토): 주말<br />
                  {selectedMonth}월 26일(월): 보리밥, 청국장찌개, 매콤돼지갈비찜, 깻잎나물, 배추김치
                </p>
              </div>

              <div>
                <label className="block text-xs font-bold text-gray-700 mb-1.5">
                  식단 내용 붙여넣기
                </label>
                <textarea
                  rows={10}
                  value={pasteText}
                  onChange={e => setPasteText(e.target.value)}
                  placeholder={`여기에 식단표 텍스트를 붙여넣으세요...\n예시:\n${selectedMonth}월 23일: 흑미밥, 된장국, 제육볶음\n24일: 주말`}
                  className="w-full text-xs font-mono p-3 rounded-xl border border-gray-300 focus:border-orange-500 focus:ring-1 focus:ring-orange-500 outline-none"
                />
              </div>
            </div>

            <div className="p-4 border-t border-gray-100 bg-gray-50 flex items-center justify-end gap-2">
              <button
                type="button"
                onClick={() => setShowTextPasteModal(false)}
                className="px-4 py-2 bg-white hover:bg-gray-100 text-gray-700 border border-gray-200 rounded-xl text-xs font-semibold transition cursor-pointer"
              >
                취소
              </button>
              <button
                type="button"
                onClick={() => {
                  if (!pasteText.trim()) {
                    alert('붙여넣을 식단 텍스트를 입력해 주세요.');
                    return;
                  }
                  try {
                    const parsed = parseMealText(pasteText, selectedYear, selectedMonth);
                    if (!parsed || parsed.meals.length === 0) {
                      throw new Error('입력하신 텍스트에서 유효한 일자 및 메뉴 정보를 찾을 수 없습니다.');
                    }
                    setShowTextPasteModal(false);
                    setPreviewRecord(parsed);
                  } catch (err: any) {
                    alert(err?.message || '텍스트 분석 오류');
                  }
                }}
                className="flex items-center gap-1.5 px-5 py-2 bg-orange-600 hover:bg-orange-700 text-white rounded-xl text-xs font-bold shadow-sm transition cursor-pointer"
              >
                <Sparkles className="w-4 h-4" />
                <span>분석 및 미리보기</span>
              </button>
            </div>
          </div>
        </div>
      )}

      {/* NEIS Open API Configuration Modal */}
      {showNeisSettingsModal && (
        <div className="fixed inset-0 z-50 flex items-center justify-center p-4 bg-black/50 backdrop-blur-xs">
          <div className="bg-white rounded-2xl max-w-lg w-full max-h-[90vh] flex flex-col shadow-2xl border border-gray-100 overflow-hidden">
            {/* Modal Header */}
            <div className="p-5 border-b border-gray-100 flex items-center justify-between bg-emerald-50/70">
              <div className="flex items-center gap-2.5">
                <div className="p-2 bg-emerald-600 text-white rounded-xl shadow-xs">
                  <Building2 className="w-5 h-5" />
                </div>
                <div>
                  <h3 className="text-base font-extrabold text-gray-900">
                    NEIS 급식 Open API 설정
                  </h3>
                  <p className="text-xs text-gray-500 mt-0.5">
                    최초 1회 저장하면 브라우저와 클라우드에 동기화되어 원클릭으로 식단을 불러옵니다.
                  </p>
                </div>
              </div>
              <button
                type="button"
                onClick={() => setShowNeisSettingsModal(false)}
                className="p-1.5 rounded-lg text-gray-400 hover:text-gray-600 hover:bg-gray-100 cursor-pointer"
                aria-label="닫기"
              >
                <X className="w-5 h-5" />
              </button>
            </div>

            {/* Modal Body */}
            <div className="p-5 overflow-y-auto space-y-4 flex-1">
              {/* Quick School Code Search */}
              <div className="p-3.5 bg-gray-50 rounded-xl border border-gray-200 space-y-2">
                <label className="block text-xs font-bold text-gray-700">
                  학교명으로 표준학교코드 자동 조회 (선택)
                </label>
                <div className="flex gap-2">
                  <input
                    type="text"
                    value={neisSearchQuery}
                    onChange={e => setNeisSearchQuery(e.target.value)}
                    onKeyDown={e => {
                      if (e.key === 'Enter') {
                        e.preventDefault();
                        void handleNeisSchoolSearch();
                      }
                    }}
                    placeholder="예: 상일미디어고등학교"
                    className="flex-1 text-xs px-3 py-2 rounded-lg border border-gray-300 bg-white focus:border-emerald-500 outline-none"
                  />
                  <button
                    type="button"
                    onClick={() => void handleNeisSchoolSearch()}
                    disabled={neisSearching}
                    className="flex items-center gap-1 px-3 py-2 bg-gray-800 hover:bg-gray-900 text-white rounded-lg text-xs font-bold transition cursor-pointer disabled:opacity-60"
                  >
                    <Search className="w-3.5 h-3.5" />
                    <span>{neisSearching ? '검색중' : '검색'}</span>
                  </button>
                </div>

                {neisSearchResults.length > 0 && (
                  <div className="max-h-36 overflow-y-auto divide-y divide-gray-100 bg-white rounded-lg border border-gray-200">
                    {neisSearchResults.map((school) => (
                      <button
                        key={`${school.officeCode}-${school.schoolCode}`}
                        type="button"
                        onClick={() => {
                          setNeisFormOfficeCode(school.officeCode);
                          setNeisFormSchoolCode(school.schoolCode);
                          setNeisFormSchoolName(school.schoolName);
                          setNeisSearchResults([]);
                          setNeisSearchError(null);
                        }}
                        className="w-full text-left px-3 py-2 hover:bg-emerald-50 transition flex items-center justify-between gap-2 cursor-pointer"
                      >
                        <div>
                          <div className="text-xs font-bold text-gray-900">{school.schoolName}</div>
                          <div className="text-[11px] text-gray-500">
                            {school.officeName} ({school.officeCode}) · {school.address}
                          </div>
                        </div>
                        <span className="text-[11px] font-mono font-bold text-emerald-700 bg-emerald-50 border border-emerald-200 px-2 py-0.5 rounded shrink-0">
                          {school.schoolCode}
                        </span>
                      </button>
                    ))}
                  </div>
                )}
              </div>

              {/* Education Office Code */}
              <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
                <div>
                  <label className="block text-xs font-bold text-gray-700 mb-1">
                    시도교육청 코드 <span className="text-red-500">*</span>
                  </label>
                  <select
                    value={neisFormOfficeCode}
                    onChange={e => setNeisFormOfficeCode(e.target.value)}
                    className="w-full text-xs px-3 py-2 rounded-xl border border-gray-300 bg-white focus:border-emerald-500 outline-none"
                  >
                    {EDUCATION_OFFICE_CODES.map((office) => (
                      <option key={office.code} value={office.code}>
                        {office.name} ({office.code})
                      </option>
                    ))}
                  </select>
                </div>

                <div>
                  <label className="block text-xs font-bold text-gray-700 mb-1">
                    표준학교코드 <span className="text-red-500">*</span>
                  </label>
                  <input
                    type="text"
                    value={neisFormSchoolCode}
                    onChange={e => setNeisFormSchoolCode(e.target.value)}
                    placeholder="예: 7010916"
                    className="w-full text-xs font-mono px-3 py-2 rounded-xl border border-gray-300 bg-white focus:border-emerald-500 outline-none"
                  />
                  <p className="text-[11px] text-gray-400 mt-1">
                    상일미디어고등학교 기본값: <strong className="text-gray-600">7010916</strong>
                  </p>
                </div>
              </div>

              {/* School Name Display */}
              <div>
                <label className="block text-xs font-bold text-gray-700 mb-1">
                  학교명 표시
                </label>
                <input
                  type="text"
                  value={neisFormSchoolName}
                  onChange={e => setNeisFormSchoolName(e.target.value)}
                  placeholder="상일미디어고등학교"
                  className="w-full text-xs px-3 py-2 rounded-xl border border-gray-300 bg-white focus:border-emerald-500 outline-none"
                />
              </div>

              {/* Optional NEIS API Key */}
              <div>
                <label className="flex items-center justify-between text-xs font-bold text-gray-700 mb-1">
                  <span className="flex items-center gap-1">
                    <KeyRound className="w-3.5 h-3.5 text-emerald-600" />
                    <span>NEIS Open API 인증키 (선택)</span>
                  </span>
                  <span className="text-[10px] font-medium text-gray-400">미입력 시 기본 한도 호출</span>
                </label>
                <input
                  type="password"
                  autoComplete="off"
                  value={neisFormApiKey}
                  onChange={e => setNeisFormApiKey(e.target.value)}
                  placeholder="나이스 교육정보 개방포털 인증키 입력 (비워두어도 호출 가능)"
                  className="w-full text-xs font-mono px-3 py-2 rounded-xl border border-gray-300 bg-white focus:border-emerald-500 outline-none"
                />
                <p className="text-[11px] text-gray-500 mt-1.5 leading-relaxed">
                  인증키를 입력하지 않아도 1일~말일 중식 식단을 자동으로 분할 조회합니다. 인증키를 등록하면 단일 요청으로 더욱 빠르게 조회할 수 있습니다.
                </p>
              </div>

              {neisSearchError && (
                <div className="p-2.5 bg-red-50 border border-red-200 rounded-xl text-xs text-red-700 flex items-center gap-1.5">
                  <AlertCircle className="w-4 h-4 shrink-0" />
                  <span>{neisSearchError}</span>
                </div>
              )}

              <div className="p-3 bg-emerald-50/70 border border-emerald-200/80 rounded-xl text-[11px] text-emerald-900 space-y-1">
                <p className="font-bold">자동 정제 및 보존 규칙</p>
                <ul className="list-disc pl-4 space-y-0.5 text-emerald-800">
                  <li>메뉴 뒤 알레르기 번호(예: <code className="font-mono">(1.5.6.15)</code>) 및 특수기호 자동 제거</li>
                  <li>열량(<code className="font-mono">CAL_INFO</code>)에서 숫자만 추출해 <code className="font-mono">kcal</code> 배지로 표시</li>
                  <li>이미 입력된 날짜별 <strong>비고(기말고사 등)</strong>는 덮어쓰지 않고 그대로 유지</li>
                </ul>
              </div>
            </div>

            {/* Modal Footer */}
            <div className="p-4 border-t border-gray-100 bg-gray-50 flex items-center justify-end gap-2">
              <button
                type="button"
                onClick={() => setShowNeisSettingsModal(false)}
                className="px-4 py-2 bg-white hover:bg-gray-100 text-gray-700 border border-gray-200 rounded-xl text-xs font-semibold transition cursor-pointer"
              >
                취소
              </button>
              <button
                type="button"
                onClick={() => void handleSaveNeisSettings(false)}
                disabled={neisSavingConfig}
                className="flex items-center gap-1.5 px-4 py-2 bg-gray-800 hover:bg-gray-900 text-white rounded-xl text-xs font-bold transition cursor-pointer disabled:opacity-60"
              >
                <Save className="w-3.5 h-3.5" />
                <span>설정만 저장</span>
              </button>
              <button
                type="button"
                onClick={() => void handleSaveNeisSettings(true)}
                disabled={neisSavingConfig}
                className="flex items-center gap-1.5 px-4 py-2 bg-emerald-600 hover:bg-emerald-700 text-white rounded-xl text-xs font-bold shadow-sm transition cursor-pointer disabled:opacity-60"
              >
                <Check className="w-4 h-4" />
                <span>
                  {neisSavingConfig
                    ? '저장 중...'
                    : neisFetchAfterSave
                    ? `저장 후 ${selectedMonth}월 식단 불러오기`
                    : `저장 및 ${selectedMonth}월 불러오기`}
                </span>
              </button>
            </div>
          </div>
        </div>
      )}
    </section>
  );
};
