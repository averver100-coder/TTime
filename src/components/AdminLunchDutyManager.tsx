import React, { useState, useEffect, useMemo, useRef } from 'react';
import { 
  Utensils, 
  Upload, 
  FileSpreadsheet, 
  FileText,
  FileDown, 
  Download,
  Calendar, 
  Plus, 
  Trash2, 
  Edit3, 
  Check, 
  X, 
  ChevronLeft, 
  ChevronRight, 
  AlertCircle,
  CheckCircle2,
  RefreshCw,
  Eraser,
  Save
} from 'lucide-react';
import * as XLSX from 'xlsx';
import { LunchDutyDay, LunchDutyMonthRecord } from '../types/lunchDuty';
import { 
  fetchLunchDutyMonth, 
  saveLunchDutyMonth, 
  parseLunchDutyExcel, 
  exportLunchDutyToExcel, 
  downloadLunchDutyTemplateExcel 
} from '../lib/lunchDutyStore';
import { parseLunchDutyPdf } from '../lib/lunchDutyPdfParser';
import { getKSTDate } from '../lib/gateDutyStore';

interface LunchPreviewRow {
  id: string;
  date: string;
  month: number;
  day: number;
  dayOfWeek: string;
  generalTeacher: string;
  grade3Teacher: string;
  grade2Teacher: string;
  grade1Teacher: string;
  note: string;
}

interface LunchUploadPreviewState {
  fileName: string;
  sourceType: 'pdf' | 'excel';
  year: number;
  month: number;
  rows: LunchPreviewRow[];
}

interface AdminLunchDutyManagerProps {
  onMessage?: (msg: string) => void;
}

export const AdminLunchDutyManager: React.FC<AdminLunchDutyManagerProps> = ({ onMessage }) => {
  const kst = getKSTDate();
  const [selectedYear, setSelectedYear] = useState<number>(kst.year);
  const [selectedMonth, setSelectedMonth] = useState<number>(kst.month);
  const [record, setRecord] = useState<LunchDutyMonthRecord | null>(null);
  const [loading, setLoading] = useState<boolean>(false);

  // Editing state for single day inline
  const [editingDayId, setEditingDayId] = useState<string | null>(null);
  const [editDate, setEditDate] = useState<string>('');
  const [editDayOfWeek, setEditDayOfWeek] = useState<string>('월요일');
  const [editGeneral, setEditGeneral] = useState<string>('');
  const [editGrade3, setEditGrade3] = useState<string>('');
  const [editGrade2, setEditGrade2] = useState<string>('');
  const [editGrade1, setEditGrade1] = useState<string>('');
  const [editNote, setEditNote] = useState<string>('');

  // Add new day state
  const [isAddingNew, setIsAddingNew] = useState<boolean>(false);

  // Upload & Preview Modal State
  const fileInputRef = useRef<HTMLInputElement | null>(null);
  const [parsingFile, setParsingFile] = useState<boolean>(false);
  const [isDragging, setIsDragging] = useState<boolean>(false);
  const [previewState, setPreviewState] = useState<LunchUploadPreviewState | null>(null);
  const [applyingPreview, setApplyingPreview] = useState<boolean>(false);
  const [statusBanner, setStatusBanner] = useState<{ type: 'success' | 'info' | 'error'; text: string } | null>(null);

  const yearMonthString = useMemo(() => {
    return `${selectedYear}-${String(selectedMonth).padStart(2, '0')}`;
  }, [selectedYear, selectedMonth]);

  // Load record whenever yearMonth changes
  useEffect(() => {
    let isMounted = true;
    const load = async () => {
      setLoading(true);
      try {
        const data = await fetchLunchDutyMonth(yearMonthString);
        if (isMounted) {
          setRecord(data);
        }
      } catch (err) {
        console.error('Failed to load lunch duties:', err);
      } finally {
        if (isMounted) setLoading(false);
      }
    };

    load();
    return () => {
      isMounted = false;
    };
  }, [yearMonthString]);

  // Handle Month Navigation
  const handlePrevMonth = () => {
    if (selectedMonth === 1) {
      setSelectedYear(selectedYear - 1);
      setSelectedMonth(12);
    } else {
      setSelectedMonth(selectedMonth - 1);
    }
  };

  const handleNextMonth = () => {
    if (selectedMonth === 12) {
      setSelectedYear(selectedYear + 1);
      setSelectedMonth(1);
    } else {
      setSelectedMonth(selectedMonth + 1);
    }
  };

  const resolveRoleFields = (day: LunchDutyDay) => {
    const hasRoleFields =
      day.generalTeacher !== undefined ||
      day.grade3Teacher !== undefined ||
      day.grade2Teacher !== undefined ||
      day.grade1Teacher !== undefined;
    return {
      generalTeacher: hasRoleFields ? (day.generalTeacher || '') : (day.teachers?.[0] || ''),
      grade3Teacher: hasRoleFields ? (day.grade3Teacher || '') : (day.teachers?.[1] || ''),
      grade2Teacher: hasRoleFields ? (day.grade2Teacher || '') : (day.teachers?.[2] || ''),
      grade1Teacher: hasRoleFields ? (day.grade1Teacher || '') : (day.teachers?.[3] || ''),
    };
  };

  const toPreviewRows = (duties: LunchDutyDay[]): LunchPreviewRow[] => {
    return [...duties]
      .sort((a, b) => a.date.localeCompare(b.date))
      .map((day) => {
        const roles = resolveRoleFields(day);
        return {
          id: day.id || day.date,
          date: day.date,
          month: day.month,
          day: day.day,
          dayOfWeek: day.dayOfWeek || '평일',
          ...roles,
          note: day.note || '',
        };
      });
  };

  const buildRecordFromPreview = (preview: LunchUploadPreviewState): LunchDutyMonthRecord => {
    const mPad = String(preview.month).padStart(2, '0');
    const duties: LunchDutyDay[] = [...preview.rows]
      .map((row) => {
        const dPad = String(row.day).padStart(2, '0');
        const isoDate = `${preview.year}-${mPad}-${dPad}`;
        const g = row.generalTeacher.trim();
        const g3 = row.grade3Teacher.trim();
        const g2 = row.grade2Teacher.trim();
        const g1 = row.grade1Teacher.trim();
        return {
          id: isoDate,
          date: isoDate,
          month: preview.month,
          day: row.day,
          dayOfWeek: row.dayOfWeek.trim() || '평일',
          generalTeacher: g,
          grade3Teacher: g3,
          grade2Teacher: g2,
          grade1Teacher: g1,
          teachers: [g, g3, g2, g1].filter(Boolean),
          note: row.note.trim(),
        };
      })
      .sort((a, b) => a.date.localeCompare(b.date));

    return {
      yearMonth: `${preview.year}-${mPad}`,
      year: preview.year,
      month: preview.month,
      title: `${preview.year}년 ${preview.month}월 급식감독`,
      updatedAt: new Date().toISOString(),
      duties,
    };
  };

  const processUploadedFile = async (file: File) => {
    const lowerName = file.name.toLowerCase();
    const isPdf = lowerName.endsWith('.pdf') || file.type === 'application/pdf';
    const isSpreadsheet =
      lowerName.endsWith('.xlsx') ||
      lowerName.endsWith('.xls') ||
      lowerName.endsWith('.csv');

    if (!isPdf && !isSpreadsheet) {
      const msg = '지원하지 않는 파일 형식입니다. (.xlsx, .xls, .csv, .pdf 파일만 업로드해 주세요)';
      setStatusBanner({ type: 'error', text: msg });
      onMessage?.(msg);
      return;
    }

    setParsingFile(true);
    setStatusBanner(null);

    try {
      let parsedRecord: LunchDutyMonthRecord | null = null;

      if (isPdf) {
        // 1. Primary path: Client-side pdfjs-dist 5-column calendar parser
        try {
          parsedRecord = await parseLunchDutyPdf(file, selectedYear, selectedMonth);
        } catch (pdfErr) {
          console.warn('[LunchDutyPDF] Client PDF parse warning, attempting server fallback:', pdfErr);
          const formData = new FormData();
          formData.append('file', file);
          formData.append('year', String(selectedYear));
          formData.append('month', String(selectedMonth));
          const res = await fetch('/api/parse-lunch-duty', {
            method: 'POST',
            body: formData,
          }).catch(() => null);
          if (res && res.ok) {
            const json = await res.json().catch(() => null);
            if (json?.success && json.record && Array.isArray(json.record.duties) && json.record.duties.length > 0) {
              parsedRecord = json.record;
            }
          }
          if (!parsedRecord) {
            throw pdfErr;
          }
        }
      } else {
        // Spreadsheet (.xlsx, .xls, .csv): parse client-side first
        try {
          const buffer = await file.arrayBuffer();
          const wb = XLSX.read(buffer, { type: 'array', cellDates: true });
          parsedRecord = parseLunchDutyExcel(wb, selectedYear, selectedMonth);
        } catch (xlsxErr) {
          console.warn('[LunchDutyExcel] Client parse warning, attempting server fallback:', xlsxErr);
          const formData = new FormData();
          formData.append('file', file);
          formData.append('year', String(selectedYear));
          formData.append('month', String(selectedMonth));
          const res = await fetch('/api/parse-lunch-duty', {
            method: 'POST',
            body: formData,
          }).catch(() => null);
          if (res && res.ok) {
            const json = await res.json().catch(() => null);
            if (json?.success && json.record && Array.isArray(json.record.duties)) {
              parsedRecord = json.record;
            }
          }
          if (!parsedRecord) {
            throw xlsxErr;
          }
        }
      }

      if (!parsedRecord || !parsedRecord.duties || parsedRecord.duties.length === 0) {
        throw new Error('파일에서 급식감독 일정을 추출하지 못했습니다. 파일 서식을 확인해 주세요.');
      }

      setPreviewState({
        fileName: file.name,
        sourceType: isPdf ? 'pdf' : 'excel',
        year: parsedRecord.year || selectedYear,
        month: parsedRecord.month || selectedMonth,
        rows: toPreviewRows(parsedRecord.duties),
      });
    } catch (err) {
      console.error('File upload failed:', err);
      const errMsg = err instanceof Error ? err.message : '급식감독 파일 분석 중 오류가 발생했습니다.';
      setStatusBanner({ type: 'error', text: errMsg });
      onMessage?.(errMsg);
    } finally {
      setParsingFile(false);
    }
  };

  // Upload and parse Excel / PDF / CSV
  const handleFileUpload = async (e: React.ChangeEvent<HTMLInputElement>) => {
    const file = e.target.files?.[0];
    if (!file) return;
    await processUploadedFile(file);
    e.target.value = '';
  };

  const handleDropFile = async (e: React.DragEvent<HTMLLabelElement>) => {
    e.preventDefault();
    setIsDragging(false);
    if (parsingFile || loading) return;
    const file = e.dataTransfer.files?.[0];
    if (file) {
      await processUploadedFile(file);
    }
  };

  const handlePreviewRowChange = (
    index: number,
    field: 'generalTeacher' | 'grade3Teacher' | 'grade2Teacher' | 'grade1Teacher' | 'note',
    value: string
  ) => {
    setPreviewState((prev) => {
      if (!prev) return prev;
      return {
        ...prev,
        rows: prev.rows.map((row, idx) => (idx === index ? { ...row, [field]: value } : row)),
      };
    });
  };

  const handleClearPreviewRowTeachers = (index: number) => {
    setPreviewState((prev) => {
      if (!prev) return prev;
      return {
        ...prev,
        rows: prev.rows.map((row, idx) =>
          idx === index
            ? { ...row, generalTeacher: '', grade3Teacher: '', grade2Teacher: '', grade1Teacher: '' }
            : row
        ),
      };
    });
  };

  const handleDeletePreviewRow = (index: number) => {
    setPreviewState((prev) => {
      if (!prev) return prev;
      return {
        ...prev,
        rows: prev.rows.filter((_, idx) => idx !== index),
      };
    });
  };

  const handleDownloadPreviewExcel = () => {
    if (!previewState || previewState.rows.length === 0) return;
    const finalRecord = buildRecordFromPreview(previewState);
    const downloadFilename = `상일미디어고등학교_${finalRecord.year}년_${finalRecord.month}월_급식감독.xlsx`;
    exportLunchDutyToExcel(finalRecord, downloadFilename);
    const msg = `${downloadFilename} 파일로 변환하여 다운로드를 시작했습니다.`;
    setStatusBanner({ type: 'info', text: msg });
    onMessage?.(msg);
  };

  const handleApplyPreviewToSchedule = async () => {
    if (!previewState || previewState.rows.length === 0) return;
    setApplyingPreview(true);
    try {
      const finalRecord = buildRecordFromPreview(previewState);
      await saveLunchDutyMonth(finalRecord);
      setSelectedYear(finalRecord.year);
      setSelectedMonth(finalRecord.month);
      setRecord(finalRecord);
      setPreviewState(null);

      const msg = `${finalRecord.year}년 ${finalRecord.month}월 급식감독 명단(총 ${finalRecord.duties.length}일)이 급식감독 현황 및 클라우드에 즉시 반영되었습니다.`;
      setStatusBanner({ type: 'success', text: msg });
      onMessage?.(msg);
    } catch (err) {
      console.error('Failed applying preview lunch duty:', err);
      const errMsg = err instanceof Error ? err.message : '급식감독 현황 반영 중 오류가 발생했습니다.';
      setStatusBanner({ type: 'error', text: errMsg });
      onMessage?.(errMsg);
    } finally {
      setApplyingPreview(false);
    }
  };

  // Start editing single day
  const handleStartEdit = (day: LunchDutyDay) => {
    const roles = resolveRoleFields(day);
    setEditingDayId(day.id);
    setEditDate(day.date);
    setEditDayOfWeek(day.dayOfWeek || '월요일');
    setEditGeneral(roles.generalTeacher);
    setEditGrade3(roles.grade3Teacher);
    setEditGrade2(roles.grade2Teacher);
    setEditGrade1(roles.grade1Teacher);
    setEditNote(day.note || '');
  };

  // Save edited day
  const handleSaveEdit = async () => {
    if (!record || !editingDayId) return;

    const g = editGeneral.trim();
    const g3 = editGrade3.trim();
    const g2 = editGrade2.trim();
    const g1 = editGrade1.trim();
    const teachersList = [g, g3, g2, g1].filter(Boolean);

    if (teachersList.length === 0 && !editNote.trim()) {
      setStatusBanner({ type: 'error', text: '급식감독 선생님 성함 또는 비고(공휴일/시험 등)를 1개 이상 입력해 주세요.' });
      return;
    }

    const updatedDuties = record.duties.map(d => {
      if (d.id === editingDayId) {
        return {
          ...d,
          dayOfWeek: editDayOfWeek,
          generalTeacher: g,
          grade3Teacher: g3,
          grade2Teacher: g2,
          grade1Teacher: g1,
          teachers: teachersList,
          note: editNote.trim(),
        };
      }
      return d;
    });

    const updatedRecord: LunchDutyMonthRecord = {
      ...record,
      duties: updatedDuties,
    };

    setLoading(true);
    try {
      await saveLunchDutyMonth(updatedRecord);
      setRecord(updatedRecord);
      setEditingDayId(null);
      if (onMessage) onMessage('급식감독 배정이 수정되었습니다.');
    } catch (err) {
      window.alert('수정 사항 저장 중 오류가 발생했습니다.');
    } finally {
      setLoading(false);
    }
  };

  // Delete single day
  const handleDeleteDay = async (dayId: string) => {
    if (!record) return;
    if (!window.confirm('이 날짜의 급식감독 배정을 삭제하시겠습니까?')) return;

    const updatedDuties = record.duties.filter(d => d.id !== dayId);
    const updatedRecord: LunchDutyMonthRecord = {
      ...record,
      duties: updatedDuties,
    };

    setLoading(true);
    try {
      await saveLunchDutyMonth(updatedRecord);
      setRecord(updatedRecord);
      if (onMessage) onMessage('급식감독 배정 날짜가 삭제되었습니다.');
    } catch (err) {
      window.alert('삭제 중 오류가 발생했습니다.');
    } finally {
      setLoading(false);
    }
  };

  // Add new day manually
  const handleAddNewDay = async () => {
    if (!record) return;
    if (!editDate || !/^\d{4}-\d{2}-\d{2}$/.test(editDate)) {
      window.alert('날짜 형식을 확인해주세요. (예: 2026-09-15)');
      return;
    }

    const g = editGeneral.trim();
    const g3 = editGrade3.trim();
    const g2 = editGrade2.trim();
    const g1 = editGrade1.trim();
    const teachersList = [g, g3, g2, g1].filter(Boolean);

    if (teachersList.length === 0) {
      window.alert('최소 1명 이상의 지도교사 성함을 입력해주세요.');
      return;
    }

    const parts = editDate.split('-').map(Number);
    const m = parts[1];
    const d = parts[2];

    // Check if duplicate date
    if (record.duties.some(item => item.date === editDate)) {
      window.alert('이미 등록된 날짜입니다. 기존 배정을 수정해 주세요.');
      return;
    }

    const newDay: LunchDutyDay = {
      id: editDate,
      date: editDate,
      month: m,
      day: d,
      dayOfWeek: editDayOfWeek,
      generalTeacher: g,
      grade3Teacher: g3,
      grade2Teacher: g2,
      grade1Teacher: g1,
      teachers: teachersList,
      note: editNote.trim(),
    };

    const newDuties = [...record.duties, newDay].sort((a, b) => a.date.localeCompare(b.date));
    const updatedRecord: LunchDutyMonthRecord = {
      ...record,
      duties: newDuties,
    };

    setLoading(true);
    try {
      await saveLunchDutyMonth(updatedRecord);
      setRecord(updatedRecord);
      setIsAddingNew(false);
      setEditGeneral('');
      setEditGrade3('');
      setEditGrade2('');
      setEditGrade1('');
      setEditNote('');
      if (onMessage) onMessage('새 급식감독 배정이 추가되었습니다.');
    } catch (err) {
      window.alert('배정 추가 중 오류가 발생했습니다.');
    } finally {
      setLoading(false);
    }
  };

  // Download blank template for current month
  const handleDownloadTemplate = () => {
    downloadLunchDutyTemplateExcel(selectedYear, selectedMonth);
    if (onMessage) onMessage(`${selectedMonth}월 급식감독 엑셀 양식이 다운로드되었습니다.`);
  };

  // Export current month duties to Excel
  const handleExportCurrentMonth = () => {
    if (!record || record.duties.length === 0) {
      window.alert('내보낼 급식감독 데이터가 없습니다.');
      return;
    }
    exportLunchDutyToExcel(record);
    if (onMessage) onMessage(`${record.year}년 ${record.month}월 급식감독 엑셀 파일이 다운로드되었습니다.`);
  };

  return (
    <div className="bg-white rounded-2xl border border-gray-200 shadow-xs p-5 sm:p-6 space-y-6">
      {/* Header & Month Selector */}
      <div className="flex flex-col md:flex-row md:items-center justify-between gap-4 border-b border-gray-100 pb-5">
        <div>
          <div className="flex items-center gap-2.5">
            <div className="w-10 h-10 rounded-xl bg-amber-500 text-white flex items-center justify-center shadow-xs">
              <Utensils className="w-5 h-5" />
            </div>
            <div>
              <h3 className="text-base sm:text-lg font-bold text-gray-900 leading-tight">
                <span className="block">월별 급식감독 선생님 명단 관리</span>
                <span className="block text-amber-600">및 엑셀 업로드</span>
              </h3>
              <p className="text-xs text-gray-500 mt-0.5">
                월별 급식감독(총괄/3학년/2학년/1학년) 명단을 엑셀 파일로 등록하고 수정합니다.
              </p>
            </div>
          </div>
        </div>

        {/* Month Selector Controls */}
        <div className="flex items-center gap-1.5 self-start md:self-auto bg-gray-50 p-1.5 rounded-xl border border-gray-200">
          <button
            type="button"
            onClick={handlePrevMonth}
            className="p-1.5 hover:bg-white rounded-lg text-gray-600 hover:text-gray-900 transition shadow-2xs"
            title="이전 달"
          >
            <ChevronLeft className="w-4 h-4" />
          </button>

          <div className="flex items-center gap-1 px-2">
            <Calendar className="w-4 h-4 text-amber-600" />
            <span className="text-sm font-bold text-gray-800 whitespace-nowrap">
              {selectedYear}년 {selectedMonth}월
            </span>
          </div>

          <button
            type="button"
            onClick={handleNextMonth}
            className="p-1.5 hover:bg-white rounded-lg text-gray-600 hover:text-gray-900 transition shadow-2xs"
            title="다음 달"
          >
            <ChevronRight className="w-4 h-4" />
          </button>
        </div>
      </div>

      {/* Status Notification Banner */}
      {statusBanner && (
        <div
          className={`flex items-start justify-between gap-3 px-4 py-3 rounded-xl border text-xs ${
            statusBanner.type === 'success'
              ? 'bg-emerald-50 border-emerald-200 text-emerald-900'
              : statusBanner.type === 'error'
              ? 'bg-red-50 border-red-200 text-red-900'
              : 'bg-amber-50 border-amber-200 text-amber-900'
          }`}
        >
          <div className="flex items-start gap-2">
            {statusBanner.type === 'success' ? (
              <CheckCircle2 className="w-4 h-4 text-emerald-600 shrink-0 mt-0.5" />
            ) : (
              <AlertCircle
                className={`w-4 h-4 shrink-0 mt-0.5 ${
                  statusBanner.type === 'error' ? 'text-red-600' : 'text-amber-600'
                }`}
              />
            )}
            <span className="font-medium leading-relaxed">{statusBanner.text}</span>
          </div>
          <button
            type="button"
            onClick={() => setStatusBanner(null)}
            className="p-0.5 rounded hover:bg-black/5 shrink-0 cursor-pointer"
            aria-label="알림 닫기"
          >
            <X className="w-3.5 h-3.5" />
          </button>
        </div>
      )}

      {/* Upload Box & Template Actions */}
      <div className="grid grid-cols-1 md:grid-cols-3 gap-4">
        {/* Upload File Drag/Click Box */}
        <label
          onDragOver={(e) => {
            e.preventDefault();
            setIsDragging(true);
          }}
          onDragLeave={() => setIsDragging(false)}
          onDrop={handleDropFile}
          className={`md:col-span-2 relative flex flex-col items-center justify-center p-5 border-2 border-dashed rounded-xl cursor-pointer transition group ${
            isDragging
              ? 'border-amber-600 bg-amber-100/70 scale-[0.99]'
              : 'border-amber-200 hover:border-amber-400 bg-amber-50/40 hover:bg-amber-50/70'
          }`}
        >
          <div className="flex items-center gap-3 text-center sm:text-left">
            <div className="w-10 h-10 rounded-xl bg-amber-600 text-white flex items-center justify-center group-hover:scale-105 transition-transform shadow-xs shrink-0">
              {parsingFile ? (
                <RefreshCw className="w-5 h-5 animate-spin" />
              ) : (
                <Upload className="w-5 h-5" />
              )}
            </div>
            <div>
              <p className="text-sm font-bold text-gray-800 group-hover:text-amber-700 transition">
                {parsingFile
                  ? '급식감독 파일을 분석하는 중입니다...'
                  : `${selectedYear}년 ${selectedMonth}월 급식감독 엑셀 · PDF 파일 업로드`}
              </p>
              <p className="text-xs text-gray-500">
                .xlsx, .xls, .csv, .pdf 지원 (급식감독 원본 PDF 자동 변환 지원)
              </p>
            </div>
          </div>
          <input
            ref={fileInputRef}
            type="file"
            accept=".xlsx,.xls,.csv,.pdf,application/pdf"
            onChange={handleFileUpload}
            disabled={loading || parsingFile}
            className="hidden"
          />
        </label>

        {/* Template & Export Quick Buttons */}
        <div className="flex flex-col gap-2">
          <button
            type="button"
            onClick={handleDownloadTemplate}
            className="flex items-center justify-center gap-2 px-3.5 py-2.5 bg-white hover:bg-gray-50 border border-gray-300 text-gray-700 text-xs font-bold rounded-xl transition shadow-2xs"
            title="날짜와 요일, 총괄/학년별 컬럼이 채워진 빈 엑셀 양식을 다운로드합니다"
          >
            <FileDown className="w-4 h-4 text-amber-600" />
            {selectedMonth}월 엑셀 양식 다운로드
          </button>

          <button
            type="button"
            onClick={handleExportCurrentMonth}
            disabled={!record || record.duties.length === 0}
            className="flex items-center justify-center gap-2 px-3.5 py-2.5 bg-amber-600 hover:bg-amber-700 text-white text-xs font-bold rounded-xl transition shadow-xs disabled:opacity-50"
            title="현재 월의 등록된 급식감독 명단을 엑셀 파일로 저장합니다"
          >
            <FileSpreadsheet className="w-4 h-4 text-amber-100" />
            현재 월 엑셀 다운로드
          </button>
        </div>
      </div>

      {/* Schedule Table Header with Add Button */}
      <div className="flex items-center justify-between pt-2">
        <div className="flex items-center gap-2">
          <h4 className="text-sm font-bold text-gray-800">
            {selectedYear}년 {selectedMonth}월 급식감독 배정 현황
          </h4>
          <span className="text-xs px-2 py-0.5 rounded-full bg-gray-100 text-gray-700 font-semibold">
            총 {record?.duties.length || 0}일 배정됨
          </span>
        </div>

        <button
          type="button"
          onClick={() => {
            setIsAddingNew(!isAddingNew);
            const mPad = String(selectedMonth).padStart(2, '0');
            setEditDate(`${selectedYear}-${mPad}-01`);
            setEditDayOfWeek('월요일');
            setEditGeneral('');
            setEditGrade3('');
            setEditGrade2('');
            setEditGrade1('');
            setEditNote('');
          }}
          className="inline-flex items-center gap-1.5 px-3 py-1.5 bg-white hover:bg-gray-50 border border-gray-300 text-gray-700 rounded-lg text-xs font-bold transition shadow-2xs"
        >
          <Plus className="w-3.5 h-3.5 text-amber-600" />
          날짜 직접 추가
        </button>
      </div>

      {/* Add New Day Form */}
      {isAddingNew && (
        <div className="p-4 bg-amber-50/60 border border-amber-200 rounded-xl space-y-3">
          <div className="text-xs font-bold text-amber-900 flex items-center gap-1.5">
            <Plus className="w-4 h-4" />
            새 날짜 급식 감독 배정 추가
          </div>
          <div className="grid grid-cols-1 sm:grid-cols-7 gap-2.5">
            <div className="sm:col-span-1">
              <label className="block text-[11px] font-bold text-gray-700 mb-1">날짜 (YYYY-MM-DD)</label>
              <input
                type="text"
                value={editDate}
                onChange={e => setEditDate(e.target.value)}
                placeholder="예: 2026-09-01"
                className="w-full text-xs px-2.5 py-1.5 bg-white border border-gray-300 rounded-lg outline-none focus:ring-2 focus:ring-amber-500"
              />
            </div>
            <div className="sm:col-span-1">
              <label className="block text-[11px] font-bold text-gray-700 mb-1">요일</label>
              <select
                value={editDayOfWeek}
                onChange={e => setEditDayOfWeek(e.target.value)}
                className="w-full text-xs px-2 py-1.5 bg-white border border-gray-300 rounded-lg outline-none focus:ring-2 focus:ring-amber-500"
              >
                <option value="월요일">월요일</option>
                <option value="화요일">화요일</option>
                <option value="수요일">수요일</option>
                <option value="목요일">목요일</option>
                <option value="금요일">금요일</option>
              </select>
            </div>
            <div className="sm:col-span-1">
              <label className="block text-[11px] font-bold text-purple-800 mb-1">총괄지도</label>
              <input
                type="text"
                value={editGeneral}
                onChange={e => setEditGeneral(e.target.value)}
                placeholder="총괄 교사 성함"
                className="w-full text-xs px-2.5 py-1.5 bg-white border border-purple-300 rounded-lg outline-none focus:ring-2 focus:ring-purple-500"
              />
            </div>
            <div className="sm:col-span-1">
              <label className="block text-[11px] font-bold text-blue-800 mb-1">3학년</label>
              <input
                type="text"
                value={editGrade3}
                onChange={e => setEditGrade3(e.target.value)}
                placeholder="3학년 교사 성함"
                className="w-full text-xs px-2.5 py-1.5 bg-white border border-blue-300 rounded-lg outline-none focus:ring-2 focus:ring-blue-500"
              />
            </div>
            <div className="sm:col-span-1">
              <label className="block text-[11px] font-bold text-emerald-800 mb-1">2학년</label>
              <input
                type="text"
                value={editGrade2}
                onChange={e => setEditGrade2(e.target.value)}
                placeholder="2학년 교사 성함"
                className="w-full text-xs px-2.5 py-1.5 bg-white border border-emerald-300 rounded-lg outline-none focus:ring-2 focus:ring-emerald-500"
              />
            </div>
            <div className="sm:col-span-1">
              <label className="block text-[11px] font-bold text-amber-800 mb-1">1학년</label>
              <input
                type="text"
                value={editGrade1}
                onChange={e => setEditGrade1(e.target.value)}
                placeholder="1학년 교사 성함"
                className="w-full text-xs px-2.5 py-1.5 bg-white border border-amber-300 rounded-lg outline-none focus:ring-2 focus:ring-amber-500"
              />
            </div>
            <div className="sm:col-span-1">
              <label className="block text-[11px] font-bold text-gray-700 mb-1">비고</label>
              <input
                type="text"
                value={editNote}
                onChange={e => setEditNote(e.target.value)}
                placeholder="메모 (선택)"
                className="w-full text-xs px-2.5 py-1.5 bg-white border border-gray-300 rounded-lg outline-none focus:ring-2 focus:ring-amber-500"
              />
            </div>
          </div>
          <div className="flex justify-end gap-2 pt-1">
            <button
              type="button"
              onClick={() => setIsAddingNew(false)}
              className="px-3 py-1.5 bg-white border border-gray-300 text-gray-600 rounded-lg text-xs font-semibold hover:bg-gray-50"
            >
              취소
            </button>
            <button
              type="button"
              onClick={handleAddNewDay}
              className="px-3.5 py-1.5 bg-amber-600 hover:bg-amber-700 text-white rounded-lg text-xs font-bold shadow-xs transition"
            >
              배정 추가 완료
            </button>
          </div>
        </div>
      )}

      {/* Duty Table */}
      <div className="border border-gray-200 rounded-xl overflow-x-auto">
        <table className="w-full text-xs text-left">
          <thead className="bg-gray-50 text-gray-600 border-b border-gray-200 font-bold uppercase tracking-wider">
            <tr>
              <th className="py-2.5 px-3 whitespace-nowrap">날짜 / 요일</th>
              <th className="py-2.5 px-3 whitespace-nowrap text-purple-900">총괄지도</th>
              <th className="py-2.5 px-3 whitespace-nowrap text-blue-900">3학년</th>
              <th className="py-2.5 px-3 whitespace-nowrap text-emerald-900">2학년</th>
              <th className="py-2.5 px-3 whitespace-nowrap text-amber-900">1학년</th>
              <th className="py-2.5 px-3 whitespace-nowrap">비고</th>
              <th className="py-2.5 px-3 whitespace-nowrap text-right">관리</th>
            </tr>
          </thead>
          <tbody className="divide-y divide-gray-200 bg-white">
            {loading ? (
              <tr>
                <td colSpan={7} className="py-8 text-center text-gray-400 text-xs">
                  데이터를 불러오는 중입니다...
                </td>
              </tr>
            ) : !record || record.duties.length === 0 ? (
              <tr>
                <td colSpan={7} className="py-8 text-center text-gray-400 text-xs space-y-1">
                  <AlertCircle className="w-5 h-5 mx-auto text-gray-300 mb-1" />
                  <p>등록된 급식감독 배정이 없습니다.</p>
                  <p className="text-[11px] text-gray-400">위 엑셀 업로드 또는 [날짜 직접 추가] 버튼을 이용해 등록해 주세요.</p>
                </td>
              </tr>
            ) : (
              record.duties.map(day => {
                const isEditing = editingDayId === day.id;

                if (isEditing) {
                  return (
                    <tr key={day.id} className="bg-amber-50/70">
                      <td className="py-2 px-3 whitespace-nowrap">
                        <span className="font-bold text-gray-800">{day.date}</span>
                        <select
                          value={editDayOfWeek}
                          onChange={e => setEditDayOfWeek(e.target.value)}
                          className="ml-1 text-[11px] px-1 py-0.5 border border-gray-300 rounded bg-white"
                        >
                          <option value="월요일">월요일</option>
                          <option value="화요일">화요일</option>
                          <option value="수요일">수요일</option>
                          <option value="목요일">목요일</option>
                          <option value="금요일">금요일</option>
                        </select>
                      </td>
                      <td className="py-2 px-3">
                        <input
                          type="text"
                          value={editGeneral}
                          onChange={e => setEditGeneral(e.target.value)}
                          placeholder="총괄 교사"
                          className="w-24 text-xs px-2 py-1 bg-white border border-purple-300 rounded focus:ring-1 focus:ring-purple-500 font-semibold text-purple-900"
                        />
                      </td>
                      <td className="py-2 px-3">
                        <input
                          type="text"
                          value={editGrade3}
                          onChange={e => setEditGrade3(e.target.value)}
                          placeholder="3학년 교사"
                          className="w-24 text-xs px-2 py-1 bg-white border border-blue-300 rounded focus:ring-1 focus:ring-blue-500 font-semibold text-blue-900"
                        />
                      </td>
                      <td className="py-2 px-3">
                        <input
                          type="text"
                          value={editGrade2}
                          onChange={e => setEditGrade2(e.target.value)}
                          placeholder="2학년 교사"
                          className="w-24 text-xs px-2 py-1 bg-white border border-emerald-300 rounded focus:ring-1 focus:ring-emerald-500 font-semibold text-emerald-900"
                        />
                      </td>
                      <td className="py-2 px-3">
                        <input
                          type="text"
                          value={editGrade1}
                          onChange={e => setEditGrade1(e.target.value)}
                          placeholder="1학년 교사"
                          className="w-24 text-xs px-2 py-1 bg-white border border-amber-300 rounded focus:ring-1 focus:ring-amber-500 font-semibold text-amber-900"
                        />
                      </td>
                      <td className="py-2 px-3">
                        <input
                          type="text"
                          value={editNote}
                          onChange={e => setEditNote(e.target.value)}
                          placeholder="비고"
                          className="w-28 text-xs px-2 py-1 bg-white border border-gray-300 rounded focus:ring-1 focus:ring-amber-500"
                        />
                      </td>
                      <td className="py-2 px-3 text-right whitespace-nowrap space-x-1">
                        <button
                          type="button"
                          onClick={handleSaveEdit}
                          className="p-1 text-emerald-700 bg-emerald-100 hover:bg-emerald-200 rounded transition"
                          title="저장"
                        >
                          <Check className="w-4 h-4" />
                        </button>
                        <button
                          type="button"
                          onClick={() => setEditingDayId(null)}
                          className="p-1 text-gray-500 bg-gray-100 hover:bg-gray-200 rounded transition"
                          title="취소"
                        >
                          <X className="w-4 h-4" />
                        </button>
                      </td>
                    </tr>
                  );
                }

                const roles = resolveRoleFields(day);
                const gen = roles.generalTeacher || '-';
                const g3 = roles.grade3Teacher || '-';
                const g2 = roles.grade2Teacher || '-';
                const g1 = roles.grade1Teacher || '-';

                return (
                  <tr key={day.id} className="hover:bg-gray-50/80 transition">
                    <td className="py-2.5 px-3 whitespace-nowrap font-medium text-gray-900">
                      <span>{String(day.month).padStart(2, '0')}월 {String(day.day).padStart(2, '0')}일</span>
                      <span className="text-gray-400 text-[11px] ml-1">({day.dayOfWeek ? day.dayOfWeek[0] : ''})</span>
                    </td>
                    <td className="py-2.5 px-3 whitespace-nowrap">
                      <span className="inline-flex items-center gap-1 font-bold text-purple-900 bg-purple-50 border border-purple-200 px-2 py-0.5 rounded-md text-[11px]">
                        {gen}
                      </span>
                    </td>
                    <td className="py-2.5 px-3 whitespace-nowrap">
                      <span className="inline-flex items-center gap-1 font-bold text-blue-900 bg-blue-50 border border-blue-200 px-2 py-0.5 rounded-md text-[11px]">
                        {g3}
                      </span>
                    </td>
                    <td className="py-2.5 px-3 whitespace-nowrap">
                      <span className="inline-flex items-center gap-1 font-bold text-emerald-900 bg-emerald-50 border border-emerald-200 px-2 py-0.5 rounded-md text-[11px]">
                        {g2}
                      </span>
                    </td>
                    <td className="py-2.5 px-3 whitespace-nowrap">
                      <span className="inline-flex items-center gap-1 font-bold text-amber-900 bg-amber-50 border border-amber-200 px-2 py-0.5 rounded-md text-[11px]">
                        {g1}
                      </span>
                    </td>
                    <td className="py-2.5 px-3 text-gray-500 whitespace-nowrap">
                      {day.note ? (
                        <span className="text-rose-600 font-semibold bg-rose-50 px-1.5 py-0.5 rounded text-[11px]">
                          {day.note}
                        </span>
                      ) : (
                        <span className="text-gray-300">-</span>
                      )}
                    </td>
                    <td className="py-2.5 px-3 text-right whitespace-nowrap space-x-1">
                      <button
                        type="button"
                        onClick={() => handleStartEdit(day)}
                        className="p-1.5 text-gray-500 hover:text-amber-700 hover:bg-amber-50 rounded-lg transition"
                        title="수정"
                      >
                        <Edit3 className="w-3.5 h-3.5" />
                      </button>
                      <button
                        type="button"
                        onClick={() => handleDeleteDay(day.id)}
                        className="p-1.5 text-gray-400 hover:text-rose-600 hover:bg-rose-50 rounded-lg transition"
                        title="삭제"
                      >
                        <Trash2 className="w-3.5 h-3.5" />
                      </button>
                    </td>
                  </tr>
                );
              })
            )}
            </tbody>
          </table>
        </div>

      {/* Upload Preview & Excel Conversion Modal */}
      {previewState && (
        <div
          className="fixed inset-0 z-50 flex items-center justify-center bg-black/50 backdrop-blur-[2px] p-3 sm:p-5"
          role="dialog"
          aria-modal="true"
          aria-labelledby="lunch-duty-preview-modal-title"
        >
          <div className="bg-white w-full max-w-5xl max-h-[90vh] rounded-2xl shadow-2xl border border-gray-200 flex flex-col overflow-hidden">
            {/* Modal Header */}
            <div className="flex items-start justify-between gap-3 px-5 py-4 border-b border-gray-100 bg-amber-50/60">
              <div className="flex items-start gap-3 min-w-0">
                <div className="w-10 h-10 rounded-xl bg-amber-600 text-white flex items-center justify-center shrink-0">
                  {previewState.sourceType === 'pdf' ? (
                    <FileText className="w-5 h-5" />
                  ) : (
                    <FileSpreadsheet className="w-5 h-5" />
                  )}
                </div>
                <div className="min-w-0">
                  <h3
                    id="lunch-duty-preview-modal-title"
                    className="text-base font-bold text-gray-900 flex items-center gap-2 flex-wrap"
                  >
                    <span>급식감독 업로드 미리보기 및 검토</span>
                    <span className="text-xs font-bold px-2 py-0.5 rounded-full bg-amber-100 text-amber-900">
                      총 {previewState.rows.length}일 추출됨
                    </span>
                  </h3>
                  <p className="text-xs text-gray-500 mt-0.5 truncate" title={previewState.fileName}>
                    원본 파일: <span className="font-semibold text-gray-700">{previewState.fileName}</span> · 성탄절 등 공휴일 행이나 교사명을 직접 수정·비울 수 있습니다.
                  </p>
                </div>
              </div>

              <button
                type="button"
                onClick={() => setPreviewState(null)}
                disabled={applyingPreview}
                className="p-1.5 rounded-lg text-gray-400 hover:text-gray-700 hover:bg-gray-100 transition cursor-pointer disabled:opacity-50"
                aria-label="미리보기 닫기"
              >
                <X className="w-5 h-5" />
              </button>
            </div>

            {/* Target Year / Month Bar */}
            <div className="flex items-center justify-between flex-wrap gap-3 px-5 py-3 bg-gray-50/70 border-b border-gray-100 text-xs">
              <div className="flex items-center gap-2 flex-wrap">
                <span className="font-bold text-gray-700">적용 연·월:</span>
                <input
                  type="number"
                  min={2020}
                  max={2099}
                  value={previewState.year}
                  onChange={(e) => {
                    const y = parseInt(e.target.value, 10);
                    if (!Number.isNaN(y)) {
                      setPreviewState((prev) => (prev ? { ...prev, year: y } : prev));
                    }
                  }}
                  className="w-20 px-2 py-1 bg-white border border-gray-300 rounded-lg font-bold text-gray-800 text-center"
                />
                <span className="text-gray-600 font-semibold">년</span>
                <select
                  value={previewState.month}
                  onChange={(e) => {
                    const m = parseInt(e.target.value, 10);
                    setPreviewState((prev) =>
                      prev
                        ? {
                            ...prev,
                            month: m,
                            rows: prev.rows.map((r) => ({ ...r, month: m })),
                          }
                        : prev
                    );
                  }}
                  className="px-2 py-1 bg-white border border-gray-300 rounded-lg font-bold text-gray-800"
                >
                  {Array.from({ length: 12 }, (_, i) => i + 1).map((m) => (
                    <option key={m} value={m}>
                      {m}월
                    </option>
                  ))}
                </select>
              </div>
              <div className="text-[11px] text-gray-500">
                * 12:20→3학년 · 12:40→2학년 · 13:00→1학년 · 총괄지도 자동 매핑 및 (서명) 정제 완료
              </div>
            </div>

            {/* Editable Preview Table */}
            <div className="flex-1 overflow-y-auto px-5 py-3">
              <div className="border border-gray-200 rounded-xl overflow-x-auto">
                <table className="w-full text-left text-xs min-w-[680px]">
                  <thead className="bg-gray-50 text-gray-600 font-bold border-b border-gray-200 sticky top-0 z-10">
                    <tr>
                      <th className="py-2.5 px-3 w-40 whitespace-nowrap">일자 및 요일</th>
                      <th className="py-2.5 px-2 text-purple-900">총괄지도</th>
                      <th className="py-2.5 px-2 text-blue-900">3학년</th>
                      <th className="py-2.5 px-2 text-emerald-900">2학년</th>
                      <th className="py-2.5 px-2 text-amber-900">1학년</th>
                      <th className="py-2.5 px-2">비고</th>
                      <th className="py-2.5 px-2 w-20 text-center">관리</th>
                    </tr>
                  </thead>
                  <tbody className="divide-y divide-gray-100">
                    {previewState.rows.map((row, idx) => {
                      const mPad = String(previewState.month).padStart(2, '0');
                      const dPad = String(row.day).padStart(2, '0');
                      const isNoTeacherRow =
                        !row.generalTeacher.trim() &&
                        !row.grade3Teacher.trim() &&
                        !row.grade2Teacher.trim() &&
                        !row.grade1Teacher.trim();

                      return (
                        <tr
                          key={`${row.id}-${idx}`}
                          className={isNoTeacherRow ? 'bg-rose-50/40' : 'hover:bg-gray-50/70'}
                        >
                          <td className="py-2 px-3 font-bold text-gray-900 whitespace-nowrap">
                            {mPad}월 {dPad}일({row.dayOfWeek})
                          </td>
                          <td className="py-1.5 px-1.5">
                            <input
                              type="text"
                              value={row.generalTeacher}
                              onChange={(e) => handlePreviewRowChange(idx, 'generalTeacher', e.target.value)}
                              placeholder="-"
                              className="w-full px-2 py-1.5 bg-white border border-purple-200 focus:border-purple-500 focus:ring-1 focus:ring-purple-500 rounded-lg text-xs font-semibold text-purple-950 outline-none"
                            />
                          </td>
                          <td className="py-1.5 px-1.5">
                            <input
                              type="text"
                              value={row.grade3Teacher}
                              onChange={(e) => handlePreviewRowChange(idx, 'grade3Teacher', e.target.value)}
                              placeholder="-"
                              className="w-full px-2 py-1.5 bg-white border border-blue-200 focus:border-blue-500 focus:ring-1 focus:ring-blue-500 rounded-lg text-xs font-semibold text-blue-950 outline-none"
                            />
                          </td>
                          <td className="py-1.5 px-1.5">
                            <input
                              type="text"
                              value={row.grade2Teacher}
                              onChange={(e) => handlePreviewRowChange(idx, 'grade2Teacher', e.target.value)}
                              placeholder="-"
                              className="w-full px-2 py-1.5 bg-white border border-emerald-200 focus:border-emerald-500 focus:ring-1 focus:ring-emerald-500 rounded-lg text-xs font-semibold text-emerald-950 outline-none"
                            />
                          </td>
                          <td className="py-1.5 px-1.5">
                            <input
                              type="text"
                              value={row.grade1Teacher}
                              onChange={(e) => handlePreviewRowChange(idx, 'grade1Teacher', e.target.value)}
                              placeholder="-"
                              className="w-full px-2 py-1.5 bg-white border border-amber-200 focus:border-amber-500 focus:ring-1 focus:ring-amber-500 rounded-lg text-xs font-semibold text-amber-950 outline-none"
                            />
                          </td>
                          <td className="py-1.5 px-1.5">
                            <input
                              type="text"
                              value={row.note}
                              onChange={(e) => handlePreviewRowChange(idx, 'note', e.target.value)}
                              placeholder="비고 없음"
                              className="w-full px-2 py-1.5 bg-white border border-gray-200 focus:border-rose-400 focus:ring-1 focus:ring-rose-400 rounded-lg text-xs text-gray-700 outline-none"
                            />
                          </td>
                          <td className="py-1.5 px-2 text-center whitespace-nowrap">
                            <div className="inline-flex items-center gap-0.5">
                              <button
                                type="button"
                                onClick={() => handleClearPreviewRowTeachers(idx)}
                                className="p-1.5 text-gray-400 hover:text-amber-700 hover:bg-amber-50 rounded-lg transition cursor-pointer"
                                title="교사명 모두 비우기 (공휴일/휴업일 처리)"
                                aria-label={`${mPad}월 ${dPad}일 교사명 비우기`}
                              >
                                <Eraser className="w-3.5 h-3.5" />
                              </button>
                              <button
                                type="button"
                                onClick={() => handleDeletePreviewRow(idx)}
                                className="p-1.5 text-gray-400 hover:text-rose-600 hover:bg-rose-50 rounded-lg transition cursor-pointer"
                                title="행 삭제"
                                aria-label={`${mPad}월 ${dPad}일 행 삭제`}
                              >
                                <Trash2 className="w-3.5 h-3.5" />
                              </button>
                            </div>
                          </td>
                        </tr>
                      );
                    })}
                  </tbody>
                </table>
              </div>
            </div>

            {/* Modal Footer */}
            <div className="flex items-center justify-between flex-wrap gap-2.5 px-5 py-4 border-t border-gray-100 bg-gray-50/70">
              <button
                type="button"
                onClick={() => setPreviewState(null)}
                disabled={applyingPreview}
                className="px-4 py-2 bg-white hover:bg-gray-100 border border-gray-300 text-gray-700 rounded-xl text-xs font-bold transition cursor-pointer disabled:opacity-50"
              >
                취소
              </button>

              <div className="flex items-center flex-wrap gap-2">
                <button
                  type="button"
                  onClick={handleDownloadPreviewExcel}
                  disabled={previewState.rows.length === 0 || applyingPreview}
                  className="inline-flex items-center gap-1.5 px-4 py-2 bg-emerald-600 hover:bg-emerald-700 text-white rounded-xl text-xs font-bold transition shadow-xs cursor-pointer disabled:opacity-50"
                  title={`상일미디어고등학교_${previewState.year}년_${previewState.month}월_급식감독.xlsx 파일로 다운로드합니다`}
                >
                  <Download className="w-4 h-4" />
                  <span>변환된 엑셀 다운로드 (.xlsx)</span>
                </button>

                <button
                  type="button"
                  onClick={handleApplyPreviewToSchedule}
                  disabled={previewState.rows.length === 0 || applyingPreview}
                  className="inline-flex items-center gap-1.5 px-4 py-2 bg-amber-600 hover:bg-amber-700 text-white rounded-xl text-xs font-bold transition shadow-xs cursor-pointer disabled:opacity-50"
                >
                  {applyingPreview ? (
                    <RefreshCw className="w-4 h-4 animate-spin" />
                  ) : (
                    <Check className="w-4 h-4" />
                  )}
                  <span>{applyingPreview ? '반영 중...' : '급식감독 현황에 즉시 반영'}</span>
                </button>
              </div>
            </div>
          </div>
        </div>
      )}
      </div>
  );
};
