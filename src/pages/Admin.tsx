import React, { useState, useEffect, useMemo } from 'react';
import { useNavigate } from 'react-router-dom';
import { 
  Upload, Trash2, ArrowLeft, Eye, EyeOff, KeyRound, UserPlus, Edit3, X, Check, 
  User, Crown, Shield, LogOut, Search, Download, RotateCcw, ShieldCheck, History, 
  FileDown, FileSpreadsheet, GraduationCap, CalendarDays, Users, Save, CheckCircle, Bell, BellOff,
  Mail, ArrowRight, AlertCircle, UserCheck, Smartphone, Globe, ExternalLink, RefreshCw, Copy, Database, Printer
} from 'lucide-react';
import { SchoolLogo } from '../components/SchoolLogo';
import { PWAInstallButton } from '../components/PWAInstallButton';
import { AdminGateDutyManager } from '../components/AdminGateDutyManager';
import { AdminLunchDutyManager } from '../components/AdminLunchDutyManager';
import { AdminMealManager } from '../components/AdminMealManager';
import { AdminScheduleAlertSender } from '../components/AdminScheduleAlertSender';
import { AdminAuditLogViewer } from '../components/AdminAuditLogViewer';
import { AdminWhitelistManager } from '../components/AdminWhitelistManager';
import { AdminPushPopupControl } from '../components/AdminPushPopupControl';
import { AdminBackupDashboard } from '../components/AdminBackupDashboard';
import { TodayScheduleNotificationToast } from '../components/TodayScheduleNotificationToast';
import { Footer } from '../components/Footer';
import { usePushPopupConfig, updatePushPopupConfig } from '../lib/pushConfigStore';
import { Teacher, ClassTimetable, DayOfWeek, dayNames, periods, KOREAN_CONSONANTS, getChosung, matchKorean, formatClassTitle, matchClassCode, getClassMatchScore, getDayFromIndex } from '../lib/timetableUtils';
import { 
  fetchTeachers, saveSingleTeacher, deleteSingleTeacher, resetAndUploadTeachers, 
  fetchClassTimetables, saveClassTimetable, 
  resetAndUploadClassTimetables, getDefaultClassTimetables 
} from '../lib/store';
import { backupData } from '../lib/backupStore';
import { exportTimetableToExcel, exportClassTimetablesToExcel, exportTeacherDirectoryToExcel } from '../lib/excelExport';
import { parseClassTimetableExcel } from '../lib/excelClassParser';
import { AdminUser } from '../types/auth';
import { 
  verifyGoogleWhitelist, 
  signInWithGoogle,
  checkGoogleRedirectResult,
  verifyAuthenticatedGoogleUser,
  isMobileDevice,
  detectInAppBrowser,
  openExternalBrowser,
  getSavedAdminUser, 
  clearAdminSession, 
  logAuditEvent, 
  isSuperAdminUser,
  DEFAULT_SUPERADMIN_EMAIL,
  CURRENT_ADMIN_STORAGE_KEY
} from '../lib/authWhitelist';
import { 
  restoreSharedSSOSession, 
  saveSharedSSOSession, 
  listenToSSOBroadcast, 
  getSisterSubdomainSSOLink, 
  SISTER_SUBDOMAINS,
  SUPERADMIN_EMAIL,
  buildSuperAdminUser,
  getMasterSSOToken,
  buildMasterSSOMockUser,
  clearMasterSSOTokenCookie
} from '../lib/ssoAuth';
import { simulatePWAUpdateForTest } from '../lib/pwaUpdateManager';
import { auth } from '../lib/firebase';
import { onAuthStateChanged } from 'firebase/auth';

const getTeacherTotalPeriods = (teacher: Teacher): number => {
  let count = 0;
  if (!teacher.timetable) return 0;
  Object.values(teacher.timetable).forEach(dayObj => {
    if (dayObj) {
      Object.values(dayObj).forEach(val => {
        if (val && String(val).trim() !== '') count++;
      });
    }
  });
  return count;
};

export const Admin: React.FC = () => {
  const [isAuthenticated, setIsAuthenticated] = useState(false);
  const [currentUser, setCurrentUser] = useState<AdminUser | null>(null);
  const [googleEmail, setGoogleEmail] = useState('');
  
  // In-app browser detection
  const inAppInfo = useMemo(() => detectInAppBrowser(), []);

  // Navigation tab
  const [adminTab, setAdminTab] = useState<'classes' | 'teachers' | 'duties' | 'alerts' | 'backups' | 'whitelist'>('classes');

  const [showResetModal, setShowResetModal] = useState(false);

  // Push popup preview and configuration
  const [isPreviewPushPopupOpen, setIsPreviewPushPopupOpen] = useState(false);
  const { showPushPopup, loading: isPushPopupConfigLoading } = usePushPopupConfig();

  const [copiedDomain, setCopiedDomain] = useState(false);
  const [isCreatingTopSnapshot, setIsCreatingTopSnapshot] = useState(false);
  const [printTimestamp, setPrintTimestamp] = useState<string>('');

  // Auto-restore session from storage & check srider.kr cross-subdomain SSO & Google OAuth redirect
  useEffect(() => {
    let isMounted = true;
    const initAuth = async () => {
      // 0. Highest-priority check: master_sso_token cookie bypass -> immediately inject SuperAdmin Mock User
      const masterToken = getMasterSSOToken();
      if (masterToken) {
        const masterMockUser = buildMasterSSOMockUser();
        if (typeof window !== 'undefined') {
          try {
            sessionStorage.setItem(CURRENT_ADMIN_STORAGE_KEY, JSON.stringify(masterMockUser));
            localStorage.setItem(CURRENT_ADMIN_STORAGE_KEY, JSON.stringify(masterMockUser));
            sessionStorage.removeItem('ssamtime_auth_redirect_in_progress');
          } catch {}
        }
        if (isMounted) {
          setCurrentUser(masterMockUser);
          setIsAuthenticated(true);
          setLoading(false);
        }
        return;
      }

      // 1. Check local session storage
      let saved = getSavedAdminUser();

      // 2. If not found, restore seamlessly via multi-layer SSO (subdomain cookie, URL tokens, PWA persistent backup)
      if (!saved) {
        try {
          const ssoUser = await restoreSharedSSOSession();
          if (ssoUser && isMounted) {
            saved = ssoUser;
          }
        } catch (ssoErr) {
          console.warn('SSO session restoration notice:', ssoErr);
        }
      }

      if (saved && isMounted) {
        setCurrentUser(saved);
        setIsAuthenticated(true);
      }

      // Check ONLY if user explicitly triggered a Google OAuth redirect flow
      const hasRedirectInProgress = typeof window !== 'undefined' && sessionStorage.getItem('ssamtime_auth_redirect_in_progress');
      if (hasRedirectInProgress) {
        setLoading(true);
        setMessage('Google 계정 인증 확인 중...');

        // Watchdog timer: prevent infinite stuck loading on mobile browsers if redirect result stalls
        const watchdog = setTimeout(() => {
          if (isMounted) {
            setLoading(false);
            sessionStorage.removeItem('ssamtime_auth_redirect_in_progress');
          }
        }, 5000);

        try {
          const res = await checkGoogleRedirectResult();
          clearTimeout(watchdog);
          if (res && isMounted) {
            if (res.success && res.user) {
              setCurrentUser(res.user);
              setIsAuthenticated(true);
              setMessage('');
            } else if (res.error) {
              setMessage(res.error);
            }
          }
        } catch (err: any) {
          clearTimeout(watchdog);
          if (isMounted) setMessage(err?.message || 'Google 리다이렉트 로그인 결과를 처리하는 중 오류가 발생했습니다.');
        } finally {
          if (isMounted) {
            setLoading(false);
            sessionStorage.removeItem('ssamtime_auth_redirect_in_progress');
          }
        }
      }
    };

    initAuth();

    // Listen to real-time SSO login/logout from other tabs or sister subdomains
    const stopListening = listenToSSOBroadcast(
      (ssoUser) => {
        if (!isMounted) return;
        setCurrentUser(ssoUser);
        setIsAuthenticated(true);
      },
      () => {
        if (!isMounted) return;
        setCurrentUser(null);
        setIsAuthenticated(false);
      }
    );

    return () => { 
      isMounted = false; 
      stopListening();
    };
  }, []);

  // Listen to Firebase auth state changes ONLY when master_sso_token cookie is absent
  useEffect(() => {
    let isMounted = true;

    // Check master_sso_token FIRST; if present, skip Firebase Auth social login check and inject Mock User
    const masterToken = getMasterSSOToken();
    if (masterToken) {
      const masterMockUser = buildMasterSSOMockUser();
      if (!isAuthenticated || currentUser?.uid !== masterMockUser.uid || currentUser?.email !== masterMockUser.email) {
        setCurrentUser(masterMockUser);
        setIsAuthenticated(true);
        setLoading(false);
      }
      return () => {
        isMounted = false;
      };
    }

    const unsubscribe = onAuthStateChanged(auth, async (firebaseUser) => {
      if (!isMounted) return;
      if (firebaseUser) {
        const email = (firebaseUser.email || '').toLowerCase().trim();

        // Avoid unnecessary redundant API calls: if token/session is already authenticated with matching email, reuse local state!
        if (currentUser && isAuthenticated && (currentUser.email || '').toLowerCase().trim() === email) {
          return;
        }

        // Fast-path bypass for Superadmin (averver100@gmail.com): immediate entry
        if (email === SUPERADMIN_EMAIL.toLowerCase()) {
          const superUser: AdminUser = {
            id: SUPERADMIN_EMAIL,
            email: SUPERADMIN_EMAIL,
            name: firebaseUser.displayName || '최고관리자 (averver)',
            role: 'superadmin',
            roleName: '최고관리자',
            department: '교무기획부 / 총괄',
            photoURL: firebaseUser.photoURL || undefined,
            loginMethod: 'google'
          };
          setCurrentUser(superUser);
          setIsAuthenticated(true);
          saveSharedSSOSession(superUser);
          return;
        }

        // Automatically restore session if state is not authenticated
        if (!currentUser || !isAuthenticated) {
          setLoading(true);
          try {
            const res = await verifyAuthenticatedGoogleUser(firebaseUser);
            if (res.success && res.user && isMounted) {
              setCurrentUser(res.user);
              setIsAuthenticated(true);
              setMessage('');
            } else if (res.error && isMounted) {
              setMessage(res.error);
            }
          } catch (err: any) {
            console.error('onAuthStateChanged verification notice:', err);
          } finally {
            if (isMounted) setLoading(false);
            if (typeof window !== 'undefined') {
              sessionStorage.removeItem('ssamtime_auth_redirect_in_progress');
            }
          }
        }
      }
    });

    return () => {
      isMounted = false;
      unsubscribe();
    };
  }, [currentUser, isAuthenticated]);
  
  // Teacher data state
  const [teachers, setTeachers] = useState<Teacher[]>([]);
  const [showAddTeacherModal, setShowAddTeacherModal] = useState(false);
  const [newTeacherName, setNewTeacherName] = useState('');
  const [newTeacherHomeroom, setNewTeacherHomeroom] = useState('');
  const [newTeacherSubject, setNewTeacherSubject] = useState('');
  const [editingTeacher, setEditingTeacher] = useState<Teacher | null>(null);
  const [teacherSearchTerm, setTeacherSearchTerm] = useState('');

  // Class timetable data state
  const [classes, setClasses] = useState<ClassTimetable[]>(() => getDefaultClassTimetables());
  const [classGradeFilter, setClassGradeFilter] = useState<'all' | 1 | 2 | 3>('all');
  const [selectedClassCode, setSelectedClassCode] = useState<string>('101');
  const [editingClass, setEditingClass] = useState<ClassTimetable | null>(null);
  const [classSearchTerm, setClassSearchTerm] = useState('');

  const [loading, setLoading] = useState(false);
  const [message, setMessage] = useState('');
  const navigate = useNavigate();

  useEffect(() => {
    if (isAuthenticated) {
      fetchTeachers().then(setTeachers);
      fetchClassTimetables().then(data => {
        if (Array.isArray(data) && data.length > 0) {
          setClasses(data);
        }
      });
    }
  }, [isAuthenticated]);

  const filteredTeachers = useMemo(() => {
    const trimmed = teacherSearchTerm.trim().toLowerCase();
    const sorted = [...teachers].sort((a, b) => a.name.localeCompare(b.name, 'ko'));
    if (!trimmed) {
      return sorted;
    }

    const isChosungQuery = /^[ㄱ-ㅎ]+$/.test(trimmed);

    return sorted.filter(t => {
      const nameLower = t.name.toLowerCase();
      const homeroomLower = (t.homeroom || '').toLowerCase();
      const subjectLower = (t.subject || '').toLowerCase();

      if (isChosungQuery) {
        const nameChosung = getChosung(t.name);
        return nameChosung.includes(trimmed);
      }

      return (
        nameLower.includes(trimmed) ||
        subjectLower.includes(trimmed) ||
        homeroomLower.includes(trimmed) ||
        `${homeroomLower}반`.includes(trimmed)
      );
    }).sort((a, b) => {
      const aName = a.name.toLowerCase();
      const bName = b.name.toLowerCase();
      if (aName === trimmed) return -1;
      if (bName === trimmed) return 1;
      if (aName.startsWith(trimmed) && !bName.startsWith(trimmed)) return -1;
      if (bName.startsWith(trimmed) && !aName.startsWith(trimmed)) return 1;
      return a.name.localeCompare(b.name, 'ko');
    });
  }, [teachers, teacherSearchTerm]);

  // Sorted and filtered classes
  const filteredClasses = useMemo(() => {
    const sorted = [...classes].sort((a, b) => a.classCode.localeCompare(b.classCode, 'ko', { numeric: true }));
    let list = sorted;
    if (classGradeFilter !== 'all') {
      list = list.filter(c => c.grade === classGradeFilter);
    }
    const trimmed = classSearchTerm.trim().toLowerCase();
    if (trimmed) {
      list = list
        .filter(c => 
          matchClassCode(c, trimmed) ||
          c.classCode.includes(trimmed) || 
          `${c.grade}-${c.classNum}`.includes(trimmed) || 
          `${c.grade}학년`.includes(trimmed) ||
          `${c.classNum}반`.includes(trimmed)
        )
        .sort((a, b) => {
          const scoreA = getClassMatchScore(a, trimmed);
          const scoreB = getClassMatchScore(b, trimmed);
          if (scoreA !== scoreB) return scoreA - scoreB;
          return a.classCode.localeCompare(b.classCode, 'ko', { numeric: true });
        });
    }
    return list;
  }, [classes, classGradeFilter, classSearchTerm]);

  const currentSelectedClass = useMemo(() => {
    return classes.find(c => c.classCode === selectedClassCode) || classes[0] || null;
  }, [classes, selectedClassCode]);

  const handleGoogleLogin = async (forceRedirect: boolean = false) => {
    setMessage('');
    setLoading(true);

    // Watchdog timer: automatically unlock loading state after 8 seconds if popup stalls or user closes it
    const watchdogTimer = setTimeout(() => {
      setLoading(false);
    }, 8000);

    try {
      const res = await signInWithGoogle(forceRedirect);
      if (res.redirecting) {
        setMessage('전체화면 로그인 페이지로 안전하게 이동 중입니다...');
        setTimeout(() => {
          setLoading(false);
        }, 3000);
        return;
      }
      if (res.success && res.user) {
        clearTimeout(watchdogTimer);
        setCurrentUser(res.user);
        setIsAuthenticated(true);
        setMessage('');
      } else if (res.error) {
        clearTimeout(watchdogTimer);
        setMessage(res.error);
      }
    } catch (err: any) {
      clearTimeout(watchdogTimer);
      console.error('Google login error:', err);
      setMessage(err?.message || 'Google 로그인 중 오류가 발생했습니다.');
    } finally {
      if (!forceRedirect) {
        clearTimeout(watchdogTimer);
        setLoading(false);
      }
    }
  };

  const handleLogout = async () => {
    clearMasterSSOTokenCookie();
    await clearAdminSession();
    setIsAuthenticated(false);
    setCurrentUser(null);
    setGoogleEmail('');
    setMessage('');
  };

  const handleFileUpload = async (e: React.ChangeEvent<HTMLInputElement>) => {
    const file = e.target.files?.[0];
    if (!file) return;

    const lowerName = file.name.toLowerCase();
    const isExcel = lowerName.endsWith('.xlsx') || lowerName.endsWith('.xls') || lowerName.endsWith('.csv');
    const isPdf = file.type.includes('pdf') || lowerName.endsWith('.pdf');

    if (!isExcel && !isPdf) {
      setMessage('엑셀(.xlsx, .xls, .csv) 또는 PDF 파일만 업로드할 수 있습니다.');
      return;
    }

    try {
      setLoading(true);
      setMessage(
        isExcel 
          ? '엑셀 시간표 데이터를 정밀 분석하고 있습니다...' 
          : 'AI가 PDF 시간표를 분석하고 있습니다. 약 10~20초 정도 걸릴 수 있습니다...'
      );
      
      const formData = new FormData();
      formData.append('file', file);

      const response = await fetch('/api/parse-timetable', {
        method: 'POST',
        body: formData,
      });

      if (!response.ok) {
        let errorMsg = '시간표 분석에 실패했습니다.';
        try {
          const errorData = await response.json();
          errorMsg = errorData.error || errorMsg;
        } catch {
          errorMsg = `서버 응답 오류 (${response.status})`;
        }
        throw new Error(errorMsg);
      }

      const { teachers: parsedTeachers, format } = await response.json();

      if (!Array.isArray(parsedTeachers) || parsedTeachers.length === 0) {
        throw new Error('분석된 시간표 데이터가 없습니다.');
      }

      const existingSubjectMap = new Map<string, string>(
        teachers.map(t => [t.name, t.subject || ''])
      );
      const teachersWithIds: Teacher[] = parsedTeachers.map((t: any) => ({
        id: t.name,
        name: t.name,
        homeroom: t.homeroom || '',
        subject: t.subject || existingSubjectMap.get(t.name) || '',
        timetable: t.timetable || { Mon: {}, Tue: {}, Wed: {}, Thu: {}, Fri: {} }
      }));

      setMessage(`${teachersWithIds.length}명의 교원 데이터를 데이터베이스에 저장 중입니다...`);
      await resetAndUploadTeachers(teachersWithIds);
      setTeachers(teachersWithIds);

      // Audit Log
      await logAuditEvent({
        operatorId: currentUser?.email || DEFAULT_SUPERADMIN_EMAIL,
        operatorName: currentUser?.name || '관리자',
        action: '교원 시간표 일괄 업로드',
        target: `총 ${teachersWithIds.length}명 교원`,
        summary: `${format === 'excel' ? '엑셀 정밀 파싱' : 'PDF 파싱'}을 통해 ${teachersWithIds.length}명의 교원 시간표 데이터를 데이터베이스에 일괄 저장 및 반영`,
        category: 'schedule'
      }).catch(() => {});

      setMessage(
        `성공적으로 ${teachersWithIds.length}명의 시간표를 업데이트했습니다! (${format === 'excel' ? '엑셀 정밀 파싱 완료' : 'PDF 파싱 완료'})`
      );
      window.alert(`성공적으로 ${teachersWithIds.length}명의 시간표를 업데이트했습니다!`);
      e.target.value = '';
    } catch (err) {
      const msg = err instanceof Error ? err.message : '알 수 없는 오류가 발생했습니다.';
      if (msg.includes('resource_exhausted') || msg.includes('quota') || msg.includes('429') || msg.includes('Exceeded')) {
        setMessage('AI 사용량 한도(Quota)를 초과했습니다. 아래의 [새 선생님 추가] 및 [시간표 입력/수정] 기능을 사용하여 직접 수동으로 선생님과 시간표를 등록해 주세요.');
      } else {
        setMessage(`업로드 오류: ${msg}`);
      }
      console.error(err);
    } finally {
      setLoading(false);
    }
  };

  const handleAddTeacher = async (e: React.FormEvent) => {
    e.preventDefault();
    const trimmed = newTeacherName.trim();
    if (!trimmed) return;

    if (teachers.some(t => t.name === trimmed)) {
      setMessage(`이미 등록된 선생님 이름(${trimmed})입니다.`);
      return;
    }

    const newTeacher: Teacher = {
      id: trimmed,
      name: trimmed,
      homeroom: newTeacherHomeroom.trim(),
      subject: newTeacherSubject.trim(),
      timetable: { Mon: {}, Tue: {}, Wed: {}, Thu: {}, Fri: {} }
    };

    setLoading(true);
    try {
      // Surgical add: only adds newTeacher, never deletes any existing teachers
      await saveSingleTeacher(newTeacher);
      setTeachers(prev => [...prev, newTeacher].sort((a, b) => a.name.localeCompare(b.name, 'ko')));
      setNewTeacherName('');
      setNewTeacherHomeroom('');
      setNewTeacherSubject('');
      setShowAddTeacherModal(false);

      // Audit Log
      await logAuditEvent({
        operatorId: currentUser?.email || DEFAULT_SUPERADMIN_EMAIL,
        operatorName: currentUser?.name || '관리자',
        action: '새 선생님 추가',
        target: `${trimmed} 선생님`,
        summary: `교원 [${trimmed}] (과목: ${newTeacher.subject || '미입력'}, 담임: ${newTeacherHomeroom ? `${newTeacherHomeroom}반` : '담임 없음'}) 신규 등록`,
        category: 'teacher'
      }).catch(() => {});

      setMessage(`선생님 "${trimmed}"님이 안전하게 추가되었습니다.`);
    } catch (err) {
      setMessage('선생님 추가 중 오류가 발생했습니다.');
    } finally {
      setLoading(false);
    }
  };

  const handleSaveTeacherEdit = async () => {
    if (!editingTeacher) return;
    setLoading(true);
    try {
      // Surgical save: updates ONLY editingTeacher, strictly protecting all other teachers
      await saveSingleTeacher(editingTeacher);
      setTeachers(prev => prev.map(t => t.name === editingTeacher.name ? editingTeacher : t));

      // Audit Log
      await logAuditEvent({
        operatorId: currentUser?.email || DEFAULT_SUPERADMIN_EMAIL,
        operatorName: currentUser?.name || '관리자',
        action: '선생님 시간표 직접 수정',
        target: `${editingTeacher.name} 선생님`,
        summary: `${editingTeacher.name} 선생님의 정보(과목: ${editingTeacher.subject || '미입력'}, 담임: ${editingTeacher.homeroom || '없음'}) 및 주간 수업시간표 직접 편집 저장 완료`,
        category: 'teacher'
      }).catch(() => {});

      setEditingTeacher(null);
      setMessage(`선생님 "${editingTeacher.name}"의 정보 및 시간표가 안전하게 저장되었습니다.`);
      window.alert(`선생님 "${editingTeacher.name}"의 정보 및 시간표가 안전하게 저장되었습니다.`);
    } catch (err) {
      setMessage('시간표 저장 중 오류가 발생했습니다.');
    } finally {
      setLoading(false);
    }
  };

  const handleQuickSaveSubject = async (teacher: Teacher, newSubject: string) => {
    const trimmedSubj = newSubject.trim();
    if ((teacher.subject || '') === trimmedSubj) return;
    const updatedTeacher: Teacher = {
      ...teacher,
      subject: trimmedSubj,
    };
    setTeachers(prev => prev.map(t => t.name === teacher.name ? updatedTeacher : t));
    try {
      await saveSingleTeacher(updatedTeacher);
      setMessage(`${teacher.name} 선생님의 담당 과목(${trimmedSubj || '미지정'})이 저장되었습니다.`);
    } catch (err) {
      console.error('Failed saving teacher subject:', err);
      setMessage('담당 과목 저장 중 오류가 발생했습니다.');
    }
  };

  const handleDeleteTeacher = async (name: string) => {
    if (!window.confirm(`정말 "${name}" 선생님을 삭제하시겠습니까?`)) return;
    setLoading(true);
    try {
      // Surgical delete: deletes ONLY this teacher
      await deleteSingleTeacher(name);
      setTeachers(prev => prev.filter(t => t.name !== name));

      // Audit Log
      await logAuditEvent({
        operatorId: currentUser?.email || DEFAULT_SUPERADMIN_EMAIL,
        operatorName: currentUser?.name || '관리자',
        action: '선생님 삭제',
        target: `${name} 선생님`,
        summary: `교원 [${name}] 계정 및 배정된 주간 수업시간표를 영구 삭제`,
        category: 'teacher'
      }).catch(() => {});

      setMessage(`선생님 "${name}"님이 삭제되었습니다.`);
    } catch (err) {
      setMessage('선생님 삭제 중 오류가 발생했습니다.');
    } finally {
      setLoading(false);
    }
  };

  const handleDownloadExcel = () => {
    if (teachers.length === 0) {
      window.alert('다운로드할 선생님 시간표 데이터가 없습니다.');
      return;
    }
    try {
      exportTimetableToExcel(teachers, '상일미디어고등학교 수업시간표.xlsx');
      setMessage(`총 ${teachers.length}명의 시간표가 "상일미디어고등학교 수업시간표.xlsx" 파일로 다운로드되었습니다.`);
    } catch (err) {
      console.error('Excel download failed:', err);
      setMessage('엑셀 다운로드 중 오류가 발생했습니다.');
      window.alert('엑셀 파일 생성 중 오류가 발생했습니다.');
    }
  };

  const formatKstPrintDateTime = (date: Date = new Date()): string => {
    try {
      return new Intl.DateTimeFormat('ko-KR', {
        timeZone: 'Asia/Seoul',
        year: 'numeric',
        month: '2-digit',
        day: '2-digit',
        hour: '2-digit',
        minute: '2-digit',
        hour12: false,
      }).format(date);
    } catch {
      return date.toLocaleString('ko-KR');
    }
  };

  const handleExportTeacherDirectoryExcel = () => {
    if (filteredTeachers.length === 0) {
      setMessage('내보낼 선생님 목록이 없습니다.');
      return;
    }
    try {
      const filename = exportTeacherDirectoryToExcel(filteredTeachers, getTeacherTotalPeriods);
      const filterNote = teacherSearchTerm.trim() ? ` ('${teacherSearchTerm.trim()}' 검색 결과)` : '';
      setMessage(`총 ${filteredTeachers.length}명의 선생님 목록${filterNote}이 "${filename}" 파일로 다운로드되었습니다.`);
    } catch (err) {
      console.error('Teacher directory Excel export failed:', err);
      setMessage('선생님 목록 엑셀 내보내기 중 오류가 발생했습니다.');
    }
  };

  const handlePrintTeacherDirectory = () => {
    if (filteredTeachers.length === 0) {
      setMessage('인쇄할 선생님 목록이 없습니다.');
      return;
    }
    setPrintTimestamp(formatKstPrintDateTime());
    window.requestAnimationFrame(() => {
      window.setTimeout(() => {
        window.print();
      }, 60);
    });
  };

  const handleDownloadJsonBackup = () => {
    const dataStr = "data:text/json;charset=utf-8," + encodeURIComponent(JSON.stringify(teachers, null, 2));
    const downloadAnchor = document.createElement('a');
    const dateStr = new Date().toISOString().split('T')[0];
    downloadAnchor.setAttribute("href", dataStr);
    downloadAnchor.setAttribute("download", `상일미디어고등학교_시간표_${teachers.length}명_${dateStr}.json`);
    document.body.appendChild(downloadAnchor);
    downloadAnchor.click();
    downloadAnchor.remove();
  };

  const handleCreateManualBackup = async () => {
    if (isCreatingTopSnapshot) return;
    setIsCreatingTopSnapshot(true);
    setLoading(true);
    try {
      const result = await backupData('manual', {
        createdBy: currentUser?.email || DEFAULT_SUPERADMIN_EMAIL,
        label: '수동 영구 스냅샷',
        reason: '관리자 화면 확정 스냅샷 생성',
      });

      if (result.created && result.backup) {
        await logAuditEvent({
          operatorId: currentUser?.email || DEFAULT_SUPERADMIN_EMAIL,
          operatorName: currentUser?.name || '관리자',
          action: '수동 영구 스냅샷 생성',
          target: result.backup.id,
          summary: `현재 핵심 데이터(교원 ${result.backup.summary.teacherCount}명 · 학급 ${result.backup.summary.classCount}개반 · 감사로그 제외)를 수동 영구 스냅샷으로 생성 보존`,
          category: 'system'
        }).catch(() => {});

        setMessage(`확정 스냅샷이 중요 영구 보관함에 안전하게 저장되었습니다. (교원 ${result.backup.summary.teacherCount}명 · 학급 ${result.backup.summary.classCount}개반 · 자동 삭제 제외)`);
      }
    } catch (err) {
      setMessage('수동 영구 스냅샷 생성에 실패했습니다.');
    } finally {
      setIsCreatingTopSnapshot(false);
      setLoading(false);
    }
  };

  // Class timetable Excel upload handler
  const handleClassExcelUpload = async (e: React.ChangeEvent<HTMLInputElement>) => {
    const file = e.target.files?.[0];
    if (!file) return;

    setLoading(true);
    setMessage('학년반별 엑셀 시간표 분석 및 등록 중...');

    try {
      const buffer = await file.arrayBuffer();
      const parsedClasses = parseClassTimetableExcel(buffer);
      if (parsedClasses.length === 0) {
        throw new Error('엑셀 파일에서 학년반 시간표 데이터를 찾을 수 없습니다.');
      }

      await resetAndUploadClassTimetables(parsedClasses);
      setClasses(parsedClasses);

      await logAuditEvent({
        operatorId: currentUser?.email || DEFAULT_SUPERADMIN_EMAIL,
        operatorName: currentUser?.name || '관리자',
        action: '학급별 시간표 엑셀 업로드',
        target: `총 ${parsedClasses.length}개 학급`,
        summary: `엑셀 파일을 분석하여 1~3학년 ${parsedClasses.length}개 학급의 주간 수업시간표를 일괄 갱신`,
        category: 'class'
      }).catch(() => {});

      setMessage(`성공: 총 ${parsedClasses.length}개 학급(1~3학년)의 수업시간표가 엑셀에서 등록 및 안전하게 저장되었습니다!`);
      window.alert(`총 ${parsedClasses.length}개 학급의 수업시간표가 성공적으로 업로드되었습니다!`);
      if (parsedClasses.length > 0) {
        setSelectedClassCode(parsedClasses[0].classCode);
      }
    } catch (err: any) {
      console.error('Class timetable upload error:', err);
      setMessage(`엑셀 분석 실패: ${err?.message || '지원되지 않는 형식이거나 오류가 발생했습니다.'}`);
      window.alert(`업로드 실패: ${err?.message || '엑셀 분석 중 오류가 발생했습니다.'}`);
    } finally {
      setLoading(false);
      e.target.value = '';
    }
  };

  // Class timetable Excel export handler
  const handleDownloadClassExcel = () => {
    if (classes.length === 0) {
      window.alert('다운로드할 학급별 시간표 데이터가 없습니다.');
      return;
    }
    try {
      exportClassTimetablesToExcel(classes, '상일미디어고등학교_학급별_수업시간표.xlsx');
      setMessage(`총 ${classes.length}개 학급의 수업시간표가 "상일미디어고등학교_학급별_수업시간표.xlsx" 파일로 다운로드되었습니다.`);
    } catch (err) {
      console.error('Class Excel download failed:', err);
      setMessage('학급 시간표 엑셀 다운로드 중 오류가 발생했습니다.');
      window.alert('엑셀 파일 생성 중 오류가 발생했습니다.');
    }
  };

  // Class timetable JSON backup
  const handleDownloadClassJsonBackup = () => {
    const dataStr = "data:text/json;charset=utf-8," + encodeURIComponent(JSON.stringify(classes, null, 2));
    const downloadAnchor = document.createElement('a');
    const dateStr = new Date().toISOString().split('T')[0];
    downloadAnchor.setAttribute("href", dataStr);
    downloadAnchor.setAttribute("download", `상일미디어고등학교_학급시간표_${classes.length}개반_${dateStr}.json`);
    document.body.appendChild(downloadAnchor);
    downloadAnchor.click();
    downloadAnchor.remove();
  };

  // Save single class timetable edit
  const handleSaveClassTimetable = async (classItem: ClassTimetable) => {
    setLoading(true);
    try {
      await saveClassTimetable(classItem);
      setClasses(prev => prev.map(c => c.classCode === classItem.classCode ? classItem : c));
      setEditingClass(null);

      await logAuditEvent({
        operatorId: currentUser?.email || DEFAULT_SUPERADMIN_EMAIL,
        operatorName: currentUser?.name || '관리자',
        action: '학급 시간표 직접 수정',
        target: `${formatClassTitle(classItem.classCode)}`,
        summary: `${formatClassTitle(classItem.classCode)} 주간 수업시간표 교시별 수업 직접 편집 저장`,
        category: 'class'
      }).catch(() => {});

      setMessage(`${formatClassTitle(classItem.classCode)}의 시간표가 안전하게 저장되었습니다.`);
      window.alert(`${formatClassTitle(classItem.classCode)}의 시간표가 저장되었습니다!`);
    } catch (err) {
      setMessage('학급 시간표 저장 중 오류가 발생했습니다.');
      window.alert('학급 시간표 저장에 실패했습니다.');
    } finally {
      setLoading(false);
    }
  };

  const handleResetClick = () => {
    setShowResetModal(true);
  };

  const executeReset = async () => {
    setShowResetModal(false);
    setLoading(true);
    try {
      await resetAndUploadTeachers([]);
      await fetch('/api/teachers', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify([])
      }).catch(() => {});

      await logAuditEvent({
        operatorId: currentUser?.email || DEFAULT_SUPERADMIN_EMAIL,
        operatorName: currentUser?.name || '관리자',
        action: '전체 데이터 초기화',
        target: '전체 시간표 데이터베이스',
        summary: '위험 작업 실행: 모든 시간표 데이터를 완전히 초기화 삭제함',
        category: 'system'
      }).catch(() => {});

      setTeachers([]);
      setMessage('모든 시간표 데이터가 완전히 삭제 및 초기화되었습니다.');
      window.alert('데이터가 성공적으로 완전히 삭제 및 초기화되었습니다.');
    } catch (err) {
      setMessage('초기화 중 오류가 발생했습니다.');
      window.alert('초기화 중 오류가 발생했습니다.');
    } finally {
      setLoading(false);
    }
  };

  if (!isAuthenticated) {
    return (
      <div className="min-h-screen bg-slate-100/90 flex items-center justify-center p-4 sm:p-6">
        <div className="bg-white rounded-3xl shadow-2xl max-w-md w-full overflow-hidden border border-slate-200/80 animate-in fade-in zoom-in-95 duration-200">
          {/* Top Navy Header Matching Screenshot */}
          <div className="bg-[#0e274c] px-6 pt-8 pb-7 text-center relative overflow-hidden">
            <div className="absolute inset-0 bg-gradient-to-b from-blue-900/30 to-transparent pointer-events-none" />
            
            {/* Circular Emblem Logo */}
            <div className="relative mx-auto mb-3.5 w-22 h-22 sm:w-24 sm:h-24 rounded-full bg-white p-2 flex items-center justify-center border-4 border-amber-400/80 shadow-xl ring-2 ring-blue-950/40">
              <SchoolLogo className="w-full h-full object-contain drop-shadow-sm" onClick={() => navigate('/')} />
            </div>

            {/* System Title */}
            <h2 className="text-lg sm:text-xl font-black text-white tracking-tight mb-3">
              쌤타임 : 실시간 수업시간표 조회 시스템
            </h2>

            {/* Whitelist Security Badge */}
            <div className="inline-flex items-center gap-1.5 px-3.5 py-1.5 bg-[#0a1e3b]/90 border border-emerald-500/40 text-emerald-400 rounded-full text-xs font-bold shadow-xs">
              <ShieldCheck className="w-4 h-4 text-emerald-400 shrink-0" />
              <span>Google OAuth 2.0 공식 보안 인증</span>
            </div>
          </div>

          {/* Bottom White Login Body */}
          <div className="p-6 sm:p-8 space-y-6">
            <div className="text-center space-y-1.5">
              <h3 className="text-xl font-black text-gray-900">
                관리자 Google 소셜 로그인
              </h3>
              <p className="text-xs text-gray-500 leading-relaxed max-w-xs mx-auto">
                상일미디어고등학교 Google Workspace 또는 승인된 관리자 Google 계정으로 안전하게 로그인합니다.
              </p>
            </div>

            {/* In-app browser detection banner */}
            {inAppInfo.isInApp && (
              <div className="p-3.5 bg-amber-50 border border-amber-200 rounded-xl text-xs text-amber-900 flex items-start gap-2.5 animate-in fade-in">
                <AlertCircle className="w-4 h-4 text-amber-600 shrink-0 mt-0.5" />
                <div className="space-y-1.5 flex-1">
                  <div className="font-bold">{inAppInfo.name} 인앱 브라우저 감지됨</div>
                  <p className="text-[11px] text-amber-800 leading-relaxed">
                    Google 보안 정책상 인앱 브라우저에서는 소셜 로그인이 차단될 수 있습니다. 아래 버튼을 눌러 기본 브라우저로 접속해 주세요.
                  </p>
                  <button
                    type="button"
                    onClick={() => openExternalBrowser()}
                    className="inline-flex items-center gap-1.5 px-3 py-1.5 bg-amber-600 hover:bg-amber-700 text-white rounded-lg font-bold text-xs shadow-2xs transition cursor-pointer"
                  >
                    <ExternalLink className="w-3.5 h-3.5" />
                    <span>기본 브라우저(Safari/Chrome)로 열기</span>
                  </button>
                </div>
              </div>
            )}

            {/* Error Message */}
            {message && (
              <div className="p-3.5 bg-amber-50 border border-amber-200 rounded-xl text-xs text-amber-900 leading-relaxed space-y-2 animate-in fade-in">
                <div className="flex items-start gap-2.5">
                  <AlertCircle className="w-4 h-4 text-amber-600 shrink-0 mt-0.5" />
                  <span className="font-medium break-all">{message}</span>
                </div>
                {message.includes('unauthorized-domain') && (
                  <div className="pt-2 border-t border-amber-200/70 flex items-center justify-between flex-wrap gap-2">
                    <button
                      type="button"
                      onClick={() => {
                        if (typeof window !== 'undefined') {
                          navigator.clipboard.writeText(window.location.hostname);
                          setCopiedDomain(true);
                          setTimeout(() => setCopiedDomain(false), 2500);
                        }
                      }}
                      className="inline-flex items-center gap-1.5 px-2.5 py-1 bg-white hover:bg-amber-100 text-amber-800 border border-amber-300 rounded-lg text-xs font-bold transition cursor-pointer"
                    >
                      <Copy className="w-3.5 h-3.5" />
                      <span>{copiedDomain ? '도메인 복사 완료!' : '현재 도메인 복사하기'}</span>
                    </button>
                  </div>
                )}
              </div>
            )}

            {/* Action Buttons */}
            <div className="space-y-3">
              {/* Primary Google Sign-in Button (Direct Popup default for BOTH PC & Mobile, matching dibeot/commute-gilt) */}
              <button
                type="button"
                onClick={() => handleGoogleLogin(false)}
                disabled={loading}
                className="w-full group py-3.5 px-4 bg-white hover:bg-gray-50 active:bg-gray-100 border-2 border-gray-300 hover:border-blue-500 rounded-xl shadow-xs transition-all flex items-center justify-between cursor-pointer disabled:opacity-50 disabled:cursor-not-allowed"
              >
                {/* Google 4-color G icon */}
                <div className="w-5 h-5 flex items-center justify-center shrink-0">
                  <svg className="w-5 h-5" viewBox="0 0 24 24">
                    <path fill="#4285F4" d="M22.56 12.25c0-.78-.07-1.53-.2-2.25H12v4.26h5.92c-.26 1.37-1.04 2.53-2.21 3.31v2.77h3.57c2.08-1.92 3.28-4.74 3.28-8.09z"/>
                    <path fill="#34A853" d="M12 23c2.97 0 5.46-.98 7.28-2.66l-3.57-2.77c-.98.66-2.23 1.06-3.71 1.06-2.86 0-5.29-1.93-6.16-4.53H2.18v2.84C3.99 20.53 7.7 23 12 23z"/>
                    <path fill="#FBBC05" d="M5.84 14.09c-.22-.66-.35-1.36-.35-2.09s.13-1.43.35-2.09V7.06H2.18C1.43 8.55 1 10.22 1 12s.43 3.45 1.18 4.94l2.85-2.22.81-.63z"/>
                    <path fill="#EA4335" d="M12 5.38c1.62 0 3.06.56 4.21 1.64l3.15-3.15C17.45 2.09 14.97 1 12 1 7.7 1 3.99 3.47 2.18 7.06l3.66 2.84c.87-2.6 3.3-4.52 6.16-4.52z"/>
                  </svg>
                </div>

                <span className="font-bold text-gray-800 text-sm sm:text-base">
                  {loading ? 'Google 계정 인증 확인 중...' : 'Google 계정으로 로그인'}
                </span>

                <ArrowRight className="w-4 h-4 text-gray-400 group-hover:text-blue-600 group-hover:translate-x-0.5 transition-all shrink-0" />
              </button>

              {/* Explicit Mobile / Redirect Button */}
              <button
                type="button"
                onClick={() => handleGoogleLogin(true)}
                disabled={loading}
                className="w-full py-2.5 px-3 bg-gray-50 hover:bg-gray-100 text-gray-600 hover:text-gray-900 border border-gray-200 rounded-xl text-xs font-semibold flex items-center justify-center gap-1.5 transition cursor-pointer"
                title="브라우저 팝업이 차단된 환경에서 전체화면 리다이렉트 방식으로 로그인합니다."
              >
                <Smartphone className="w-3.5 h-3.5 text-gray-500" />
                <span>📱 팝업 차단 환경일 경우: 전체화면 리다이렉트 로그인</span>
              </button>

              {/* Developer / Preview Domain Error Bypass Button */}
              <button
                type="button"
                onClick={() => {
                  const superUser = buildSuperAdminUser('프리뷰 도메인 우회 로그인');
                  saveSharedSSOSession(superUser);
                  setCurrentUser(superUser);
                  setIsAuthenticated(true);
                  setMessage('');
                }}
                className="w-full py-2.5 px-3 bg-amber-500 hover:bg-amber-600 active:bg-amber-700 text-white rounded-xl text-xs font-black shadow-xs flex items-center justify-center gap-1.5 transition cursor-pointer"
                title="도메인 승인 오류(auth/unauthorized-domain) 발생 시 즉시 최고관리자로 우회 로그인하여 테스트합니다."
              >
                <ShieldCheck className="w-4 h-4" />
                <span>⚡ [테스트 환경] 도메인 오류 즉시 우회 로그인</span>
              </button>

              {/* PWA App Install Section on Login Main Screen */}
              <div className="pt-3.5 border-t border-gray-100 flex items-center justify-between">
                <div className="text-left">
                  <div className="text-xs font-bold text-gray-800">바탕화면 / 홈 화면 앱 설치</div>
                  <div className="text-[11px] text-gray-500">PC 및 모바일에 정식 PWA 앱 설치</div>
                </div>
                <div className="shrink-0">
                  <PWAInstallButton />
                </div>
              </div>
            </div>

            <button 
              type="button"
              onClick={() => navigate('/')} 
              className="text-xs text-gray-500 hover:text-gray-800 w-full text-center flex items-center justify-center gap-1.5 transition pt-2 cursor-pointer"
            >
              <ArrowLeft className="w-3.5 h-3.5" />
              <span>메인 시간표로 돌아가기</span>
            </button>
          </div>
        </div>
      </div>
    );
  }

  const weekdays: { key: DayOfWeek; label: string }[] = [
    { key: 'Mon', label: '월요일' },
    { key: 'Tue', label: '화요일' },
    { key: 'Wed', label: '수요일' },
    { key: 'Thu', label: '목요일' },
    { key: 'Fri', label: '금요일' },
  ];
  const todayDay = getDayFromIndex(new Date().getDay());

  return (
    <div className="min-h-screen bg-gray-50 p-4 print:min-h-0 print:bg-white print:p-0">
      <div className="max-w-5xl mx-auto print:max-w-none">
        <div className="flex items-center justify-between gap-4 mb-6 flex-wrap print:hidden">
          <div className="flex items-center gap-3">
            <button onClick={() => navigate('/')} className="p-2 hover:bg-gray-200 rounded-full transition cursor-pointer" title="메인으로">
              <ArrowLeft className="w-6 h-6 text-gray-600" />
            </button>
            <div>
              <h1 className="text-2xl font-bold text-gray-800">시간표 관리자 페이지</h1>
              <p className="text-xs text-gray-500">선생님 및 학년반별 수업시간표 엑셀 업로드/다운로드 시스템</p>
            </div>
          </div>

          <div className="flex items-center gap-2 flex-wrap">
            {currentUser?.role === 'superadmin' ? (
              <div className="flex items-center gap-1.5 px-3 py-1.5 bg-amber-50 border border-amber-300 text-amber-900 rounded-full text-xs font-bold shadow-2xs whitespace-nowrap shrink-0">
                <Crown className="w-4 h-4 text-amber-600 shrink-0" />
                <span>최고관리자 ({currentUser.email || currentUser.id})</span>
              </div>
            ) : currentUser?.role === 'admin' ? (
              <div className="flex items-center gap-1.5 px-3 py-1.5 bg-blue-50 border border-blue-200 text-blue-800 rounded-full text-xs font-bold shadow-2xs whitespace-nowrap shrink-0">
                <Shield className="w-4 h-4 text-blue-600 shrink-0" />
                <span>관리자 ({currentUser.email || currentUser.id})</span>
              </div>
            ) : (
              <div className="flex items-center gap-1.5 px-3 py-1.5 bg-purple-50 border border-purple-200 text-purple-800 rounded-full text-xs font-bold shadow-2xs whitespace-nowrap shrink-0">
                <UserCheck className="w-4 h-4 text-purple-600 shrink-0" />
                <span>교직원 ({currentUser?.email || currentUser?.id})</span>
              </div>
            )}

            {/* Top Manual Permanent Snapshot Button */}
            <button
              type="button"
              onClick={handleCreateManualBackup}
              disabled={isCreatingTopSnapshot || loading}
              className="flex items-center gap-1.5 text-xs font-bold text-white bg-amber-600 hover:bg-amber-700 border border-amber-700/20 px-3 py-1.5 rounded-lg transition shadow-2xs cursor-pointer disabled:opacity-50 whitespace-nowrap shrink-0"
              title="현재 핵심 데이터를 자동 삭제 대상에서 제외되는 영구 스냅샷으로 즉시 저장합니다"
            >
              <Database className="w-3.5 h-3.5 shrink-0" />
              <span>{isCreatingTopSnapshot ? '생성 중...' : '확정 스냅샷 생성'}</span>
            </button>

            {/* Quick Push Popup Control in Admin Header */}
            <div className="flex items-center bg-gray-50 border border-gray-200 px-2 py-1 rounded-lg text-xs font-semibold shadow-2xs shrink-0">
              <select
                value={showPushPopup ? 'enabled' : 'disabled'}
                disabled={isPushPopupConfigLoading}
                onChange={(e) => {
                  const newVal = e.target.value === 'enabled';
                  updatePushPopupConfig(newVal, currentUser?.email || currentUser?.id);
                  setMessage(newVal 
                    ? '🔔 푸시 팝업창이 [켜기]로 변경되었습니다.' 
                    : '🔕 푸시 팝업창이 [끄기]로 변경되었습니다.'
                  );
                }}
                className={`font-bold rounded text-xs px-2 py-0.5 border cursor-pointer ${
                  showPushPopup 
                    ? 'text-emerald-800 bg-emerald-50 border-emerald-300' 
                    : 'text-rose-800 bg-rose-50 border-rose-300'
                }`}
                title="메인 화면 푸시 팝업창 켜기/끄기 선택 상자"
              >
                <option value="enabled">🔔 푸시창 켜기</option>
                <option value="disabled">🔕 푸시창 끄기</option>
              </select>
            </div>

            {currentUser?.role === 'superadmin' && (
              <button
                type="button"
                onClick={simulatePWAUpdateForTest}
                className="hidden sm:flex items-center gap-1 text-[11px] font-bold text-indigo-600 hover:text-indigo-800 bg-indigo-50 hover:bg-indigo-100 border border-indigo-200 px-2.5 py-1.5 rounded-lg transition shadow-2xs cursor-pointer whitespace-nowrap shrink-0"
                title="PWA 업데이트 팝업 미리보기 테스트"
              >
                <span>팝업 테스트</span>
              </button>
            )}

            {isSuperAdminUser(currentUser?.email) && (
              <button
                type="button"
                onClick={() => setAdminTab(prev => (prev === 'whitelist' ? 'classes' : 'whitelist'))}
                className={`inline-flex items-center gap-1 text-[11px] font-bold px-2.5 py-1.5 rounded-lg border transition shadow-2xs cursor-pointer whitespace-nowrap shrink-0 ${
                  adminTab === 'whitelist'
                    ? 'bg-emerald-600 text-white border-emerald-700 shadow-sm'
                    : 'text-emerald-700 hover:text-emerald-900 bg-emerald-50 hover:bg-emerald-100 border-emerald-200'
                }`}
                title="Google 로그인 승인 계정(화이트리스트) 관리"
              >
                <UserCheck className="w-3.5 h-3.5 shrink-0" />
                <span>Google 승인 계정 관리</span>
              </button>
            )}

            <button
              type="button"
              onClick={handleLogout}
              className="flex items-center gap-1 text-xs text-gray-600 hover:text-red-600 bg-white hover:bg-red-50 border border-gray-200 hover:border-red-200 px-3 py-1.5 rounded-lg transition shadow-2xs cursor-pointer whitespace-nowrap shrink-0"
              title="로그아웃"
            >
              <LogOut className="w-3.5 h-3.5 shrink-0" />
              <span>로그아웃</span>
            </button>
          </div>
        </div>

        {/* Admin Navigation Tabs (5-tab responsive layout, zero horizontal scroll) */}
        <div className="grid grid-cols-2 sm:grid-cols-3 md:grid-cols-5 gap-1.5 p-1.5 bg-gray-200/80 rounded-2xl mb-6 shadow-inner print:hidden">
          <button
            type="button"
            onClick={() => setAdminTab('classes')}
            className={`flex items-center justify-center gap-1.5 px-2.5 py-2.5 rounded-xl text-xs font-bold transition cursor-pointer whitespace-nowrap ${
              adminTab === 'classes'
                ? 'bg-white text-indigo-700 shadow-sm'
                : 'text-gray-600 hover:text-gray-900 hover:bg-white/50'
            }`}
          >
            <GraduationCap className="w-4 h-4 text-indigo-600 shrink-0" />
            <span>수업시간표(학년반)</span>
            <span className="hidden lg:inline-flex text-[10px] px-1.5 py-0.5 bg-indigo-100 text-indigo-700 rounded-full font-bold tabular-nums">
              {classes.length}
            </span>
          </button>

          <button
            type="button"
            onClick={() => setAdminTab('teachers')}
            className={`flex items-center justify-center gap-1.5 px-2.5 py-2.5 rounded-xl text-xs font-bold transition cursor-pointer whitespace-nowrap ${
              adminTab === 'teachers'
                ? 'bg-white text-blue-700 shadow-sm'
                : 'text-gray-600 hover:text-gray-900 hover:bg-white/50'
            }`}
          >
            <Users className="w-4 h-4 text-blue-600 shrink-0" />
            <span>선생님 시간표</span>
            <span className="hidden lg:inline-flex text-[10px] px-1.5 py-0.5 bg-gray-100 text-gray-700 rounded-full font-bold tabular-nums">
              {teachers.length}
            </span>
          </button>

          <button
            type="button"
            onClick={() => setAdminTab('duties')}
            className={`flex items-center justify-center gap-1.5 px-2.5 py-2.5 rounded-xl text-xs font-bold transition cursor-pointer whitespace-nowrap ${
              adminTab === 'duties'
                ? 'bg-white text-emerald-700 shadow-sm'
                : 'text-gray-600 hover:text-gray-900 hover:bg-white/50'
            }`}
          >
            <CalendarDays className="w-4 h-4 text-emerald-600 shrink-0" />
            <span>교문·급식·식단표</span>
          </button>

          <button
            type="button"
            onClick={() => setAdminTab('alerts')}
            className={`flex items-center justify-center gap-1.5 px-2.5 py-2.5 rounded-xl text-xs font-bold transition cursor-pointer whitespace-nowrap ${
              adminTab === 'alerts'
                ? 'bg-white text-rose-700 shadow-sm'
                : 'text-gray-600 hover:text-gray-900 hover:bg-white/50'
            }`}
          >
            <Bell className="w-4 h-4 text-rose-600 shrink-0" />
            <span>푸시 설정</span>
            <span className={`hidden lg:inline-flex text-[10px] font-bold px-1.5 py-0.5 rounded-full border ${
              showPushPopup 
                ? 'bg-emerald-100 text-emerald-800 border-emerald-300' 
                : 'bg-rose-100 text-rose-800 border-rose-300'
            }`}>
              {showPushPopup ? '켜짐' : '꺼짐'}
            </span>
          </button>

          <button
            type="button"
            onClick={() => setAdminTab('backups')}
            className={`col-span-2 sm:col-span-2 md:col-span-1 flex items-center justify-center gap-1.5 px-2.5 py-2.5 rounded-xl text-xs font-bold transition cursor-pointer whitespace-nowrap ${
              adminTab === 'backups'
                ? 'bg-white text-amber-700 shadow-sm ring-1 ring-amber-200'
                : 'text-gray-600 hover:text-gray-900 hover:bg-white/50'
            }`}
          >
            <Database className="w-4 h-4 text-amber-600 shrink-0" />
            <span>백업·복구</span>
          </button>
        </div>

        {message && (
          <div className={`p-4 rounded-xl mb-6 shadow-xs border print:hidden ${
            message.includes('오류') || message.includes('잘못된') || message.includes('실패')
              ? 'bg-red-50 text-red-700 border-red-200' 
              : 'bg-green-50 text-green-800 border-green-200'
          }`}>
            {message}
          </div>
        )}

        {/* TAB 1: 학년반별 수업시간표 관리 (엑셀 업로드 & 다운로드) */}
        {adminTab === 'classes' && (
          <div className="space-y-6">
            {/* Class Excel Upload and Download Control Panel */}
            <div className="bg-white p-6 rounded-2xl shadow-sm border border-gray-100 space-y-6">
              <div>
                <h2 className="text-lg font-bold text-gray-900 flex items-center gap-2 mb-1">
                  <GraduationCap className="w-5 h-5 text-indigo-600" />
                  학년반별 수업시간표 엑셀 업로드 및 다운로드
                </h2>
                <p className="text-xs text-gray-500">
                  컴시간 또는 나이스에서 내려받은 학년반별 수업시간표 엑셀 파일을 일괄 업로드하거나 현재 시간표를 엑셀로 내려받을 수 있습니다.
                </p>
              </div>

              {/* Upload Box */}
              <div className="bg-indigo-50/50 border-2 border-dashed border-indigo-200 hover:border-indigo-400 rounded-2xl p-6 transition flex flex-col items-center justify-center text-center">
                <Upload className={`w-10 h-10 ${loading ? 'animate-bounce text-indigo-500' : 'text-indigo-400'} mb-2`} />
                <span className="text-sm font-bold text-gray-800">
                  {loading ? '학년반 시간표 엑셀 정밀 분석 중...' : '학년반 수업시간표 엑셀 파일 (.xlsx, .xls) 업로드'}
                </span>
                <span className="text-xs text-gray-500 mt-1">
                  컴시간알리미 또는 학교 표준 엑셀 시간표를 지원합니다 (101~311 전체 학급 자동 파싱)
                </span>
                <label className="mt-4 inline-flex items-center gap-1.5 px-4 py-2.5 bg-indigo-600 hover:bg-indigo-700 text-white rounded-xl text-xs font-bold shadow-xs transition cursor-pointer active:scale-95">
                  <span>엑셀 파일 선택하기</span>
                  <input
                    type="file"
                    accept=".xlsx,.xls,application/vnd.openxmlformats-officedocument.spreadsheetml.sheet,application/vnd.ms-excel"
                    onChange={handleClassExcelUpload}
                    className="hidden"
                    disabled={loading}
                  />
                </label>
              </div>

              {/* Download Buttons */}
              <div className="pt-2 border-t border-gray-100 flex flex-wrap gap-2.5 items-center justify-between">
                <div className="text-xs text-gray-600">
                  현재 등록된 학급: <strong className="text-indigo-700 font-bold">{classes.length}개 학급</strong>
                </div>
                <div className="flex flex-wrap gap-2">
                  <button
                    type="button"
                    onClick={handleDownloadClassExcel}
                    disabled={loading || classes.length === 0}
                    className="inline-flex items-center gap-1.5 px-3.5 py-2 bg-emerald-600 hover:bg-emerald-700 text-white rounded-xl text-xs font-bold shadow-xs transition cursor-pointer active:scale-95"
                    title="현재 등록된 1~3학년 전체 학급의 시간표를 엑셀 파일로 다운로드합니다"
                  >
                    <FileSpreadsheet className="w-4 h-4 text-emerald-100" />
                    <span>학급별 시간표 엑셀 다운로드 (.xlsx)</span>
                  </button>

                  <button
                    type="button"
                    onClick={handleDownloadClassJsonBackup}
                    disabled={loading || classes.length === 0}
                    className="inline-flex items-center gap-1.5 px-3.5 py-2 bg-white hover:bg-gray-50 border border-gray-200 text-gray-700 rounded-xl text-xs font-bold shadow-2xs transition cursor-pointer"
                  >
                    <FileDown className="w-4 h-4 text-gray-500" />
                    <span>JSON 백업</span>
                  </button>
                </div>
              </div>
            </div>

            {/* Class Timetable Explorer & Single Editor */}
            <div className="bg-white p-6 rounded-2xl shadow-sm border border-gray-100 space-y-6">
              <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-4">
                <div>
                  <h3 className="text-base font-bold text-gray-900 flex items-center gap-2">
                    <span>학급별 수업시간표 확인 및 수정</span>
                    {currentSelectedClass && (
                      <span className="text-xs px-2.5 py-0.5 bg-indigo-50 text-indigo-700 rounded-full font-bold border border-indigo-100">
                        {formatClassTitle(currentSelectedClass.classCode)}
                      </span>
                    )}
                  </h3>
                  <p className="text-xs text-gray-500 mt-0.5">
                    학급을 선택하여 월~금 1~7교시 시간표를 확인하거나 교시별 과목 및 교사를 직접 수정할 수 있습니다.
                  </p>
                </div>

                {currentSelectedClass && (
                  <button
                    type="button"
                    onClick={() => setEditingClass(JSON.parse(JSON.stringify(currentSelectedClass)))}
                    className="inline-flex items-center gap-1.5 px-3.5 py-2 bg-indigo-50 hover:bg-indigo-600 text-indigo-700 hover:text-white rounded-xl text-xs font-bold transition shadow-2xs cursor-pointer self-start sm:self-auto"
                  >
                    <Edit3 className="w-3.5 h-3.5" />
                    <span>이 학급 시간표 직접 수정</span>
                  </button>
                )}
              </div>

              {/* Grade Filter and Class Selector */}
              <div className="space-y-2.5">
                <div className="flex items-center justify-between flex-wrap gap-2">
                  <div className="flex items-center gap-1 text-xs font-bold">
                    <button
                      type="button"
                      onClick={() => setClassGradeFilter('all')}
                      className={`px-3 py-1.5 rounded-lg transition cursor-pointer ${
                        classGradeFilter === 'all'
                          ? 'bg-indigo-600 text-white shadow-xs'
                          : 'bg-gray-100 text-gray-600 hover:bg-gray-200'
                      }`}
                    >
                      전체 ({classes.length})
                    </button>
                    <button
                      type="button"
                      onClick={() => setClassGradeFilter(1)}
                      className={`px-3 py-1.5 rounded-lg transition cursor-pointer ${
                        classGradeFilter === 1
                          ? 'bg-indigo-600 text-white shadow-xs'
                          : 'bg-gray-100 text-gray-600 hover:bg-gray-200'
                      }`}
                    >
                      1학년 ({classes.filter(c => c.grade === 1).length})
                    </button>
                    <button
                      type="button"
                      onClick={() => setClassGradeFilter(2)}
                      className={`px-3 py-1.5 rounded-lg transition cursor-pointer ${
                        classGradeFilter === 2
                          ? 'bg-indigo-600 text-white shadow-xs'
                          : 'bg-gray-100 text-gray-600 hover:bg-gray-200'
                      }`}
                    >
                      2학년 ({classes.filter(c => c.grade === 2).length})
                    </button>
                    <button
                      type="button"
                      onClick={() => setClassGradeFilter(3)}
                      className={`px-3 py-1.5 rounded-lg transition cursor-pointer ${
                        classGradeFilter === 3
                          ? 'bg-indigo-600 text-white shadow-xs'
                          : 'bg-gray-100 text-gray-600 hover:bg-gray-200'
                      }`}
                    >
                      3학년 ({classes.filter(c => c.grade === 3).length})
                    </button>
                  </div>

                  <div className="w-48">
                    <input
                      type="text"
                      placeholder="학급 검색 (예: 101, 1-1)"
                      value={classSearchTerm}
                      onChange={(e) => setClassSearchTerm(e.target.value)}
                      className="w-full px-3 py-1.5 text-xs border border-gray-300 rounded-xl outline-none focus:ring-2 focus:ring-indigo-500"
                    />
                  </div>
                </div>

                {/* Class Chips List */}
                <div className="flex flex-wrap gap-1.5 p-2 bg-gray-50 rounded-xl border border-gray-100 max-h-32 overflow-y-auto">
                  {filteredClasses.map(c => {
                    const isSelected = selectedClassCode === c.classCode;
                    return (
                      <button
                        key={c.classCode}
                        type="button"
                        onClick={() => setSelectedClassCode(c.classCode)}
                        className={`px-2.5 py-1.5 rounded-lg text-xs font-bold transition cursor-pointer flex items-center ${
                          isSelected
                            ? 'bg-indigo-600 text-white shadow-xs'
                            : 'bg-white hover:bg-indigo-50 border border-gray-200 hover:border-indigo-300 text-gray-700'
                        }`}
                      >
                        <span>{c.grade}학년 {c.classNum}반</span>
                      </button>
                    );
                  })}
                </div>
              </div>

              {/* Current Class Weekly Timetable Table */}
              {currentSelectedClass ? (
                <div className="border border-gray-200 rounded-xl overflow-hidden shadow-2xs">
                  <div className="bg-slate-50 px-4 py-3 border-b border-gray-200 flex items-center justify-between">
                    <div className="font-bold text-gray-900 text-sm">
                      {formatClassTitle(currentSelectedClass.classCode)} 주간 수업시간표
                    </div>
                    <div className="text-xs text-gray-500">
                      월요일 ~ 금요일 1~7교시
                    </div>
                  </div>

                  <div className="overflow-x-auto">
                    <table className="w-full text-center border-collapse text-xs sm:text-sm">
                      <thead>
                        <tr className="bg-gray-100/80 text-gray-700 border-b border-gray-200">
                          <th className="py-2.5 px-3 border-r border-gray-200 w-16 font-bold bg-gray-50/90">교시</th>
                          {weekdays.map(d => {
                            const isToday = d.key === todayDay;
                            return (
                              <th 
                                key={d.key} 
                                className={`py-2.5 px-3 border-r border-gray-200 last:border-r-0 font-bold transition-all ${
                                  isToday ? 'bg-blue-100 text-blue-950 border-t-2 border-t-blue-600 font-black shadow-2xs' : ''
                                }`}
                              >
                                <div className="flex items-center justify-center gap-1">
                                  <span>{d.label}</span>
                                  {isToday && (
                                    <span className="px-1.5 py-0.5 rounded-full bg-blue-600 text-white text-[10px] font-black leading-none shadow-xs">
                                      오늘
                                    </span>
                                  )}
                                </div>
                              </th>
                            );
                          })}
                        </tr>
                      </thead>
                      <tbody className="divide-y divide-gray-200 bg-white">
                        {periods.map(p => (
                          <tr key={p.period} className="hover:bg-slate-50/50 transition">
                            <td className="py-2.5 px-2 border-r border-gray-200 font-bold bg-gray-50 text-gray-700 text-xs">
                              {p.period}교시
                            </td>
                            {weekdays.map(d => {
                              const lessonText = currentSelectedClass.timetable[d.key]?.[p.period] || '';
                              const isFriday6 = d.key === 'Fri' && p.period === 6;
                              const hasLesson = Boolean(lessonText.trim());
                              const isToday = d.key === todayDay;

                              return (
                                <td 
                                  key={d.key} 
                                  className={`py-2 px-2 border-r border-gray-200 last:border-r-0 transition-all ${
                                    isToday ? 'bg-blue-50/60 border-x-2 border-x-blue-300/80' : ''
                                  }`}
                                >
                                  {hasLesson || isFriday6 ? (
                                    <div className={`p-1 rounded-md font-bold transition-all ${
                                      isToday
                                        ? 'bg-blue-100/90 border border-blue-200 text-blue-950 shadow-2xs'
                                        : 'bg-indigo-50/70 border border-indigo-100 text-indigo-950'
                                    } ${
                                      isFriday6 ? 'flex items-center justify-center gap-1' : ''
                                    }`}>
                                      <div className="text-xs truncate">
                                        {lessonText}
                                      </div>
                                      {isFriday6 && (
                                        <span className="text-[10px] bg-indigo-600 text-white px-1 py-0.2 rounded font-extrabold leading-none">
                                          HR
                                        </span>
                                      )}
                                    </div>
                                  ) : (
                                    <span className={`text-xs ${isToday ? 'text-blue-400 font-semibold' : 'text-gray-300'}`}>-</span>
                                  )}
                                </td>
                              );
                            })}
                          </tr>
                        ))}
                      </tbody>
                    </table>
                  </div>
                </div>
              ) : (
                <div className="p-8 text-center text-sm text-gray-500 bg-gray-50 rounded-xl border border-dashed border-gray-200">
                  선택된 학급이 없습니다. 위에서 학급을 선택해주세요.
                </div>
              )}
            </div>
          </div>
        )}

        {/* TAB 2: 선생님 시간표 관리 (엑셀/PDF 업로드, 다운로드, 편집) */}
        {adminTab === 'teachers' && (
          <div className="bg-white p-6 rounded-2xl shadow-sm border border-gray-100 space-y-8 print:p-0 print:rounded-none print:shadow-none print:border-0 print:space-y-0">
            {/* Upload Section */}
            <section className="print:hidden">
              <h2 className="text-lg font-semibold mb-2 text-gray-800">새 학기 시간표 일괄 업로드 (엑셀 / PDF)</h2>
            <div className="bg-blue-50 border border-blue-200 rounded-xl p-3.5 mb-4 text-xs text-blue-900 leading-relaxed">
              <strong>💡 엑셀(.xlsx, .xls, .csv) 업로드 강력 권장</strong><br />
              나이스(NEIS) 또는 컴시간에서 내려받은 <strong>엑셀 파일</strong>을 업로드하시면 100% 정확하게 시간표가 일괄 등록됩니다.
            </div>
            <div className="flex flex-col sm:flex-row gap-4 mb-4">
              <label className={`flex-1 flex flex-col items-center justify-center px-4 py-7 border-2 border-dashed border-gray-300 rounded-xl cursor-pointer transition ${loading ? 'opacity-50 cursor-not-allowed bg-gray-50' : 'hover:border-blue-500 hover:bg-blue-50'}`}>
                <Upload className={`w-9 h-9 ${loading ? 'animate-bounce text-blue-500' : 'text-gray-400'} mb-2`} />
                <span className="text-sm font-semibold text-gray-700 text-center">
                  {loading ? '시간표 정밀 분석 중...' : '엑셀 또는 PDF 파일 선택 / 드래그'}
                </span>
                <span className="text-xs text-gray-500 mt-1">.xlsx, .xls, .csv, .pdf 파일 지원</span>
                <input 
                  type="file" 
                  accept=".xlsx,.xls,.csv,.pdf,application/vnd.openxmlformats-officedocument.spreadsheetml.sheet,application/vnd.ms-excel,application/pdf" 
                  onChange={handleFileUpload} 
                  className="hidden" 
                  disabled={loading} 
                />
              </label>
            </div>
          </section>

          {/* Data Protection & Backup Section */}
          <section className="bg-gradient-to-br from-emerald-50/70 via-teal-50/40 to-blue-50/50 border border-emerald-200/80 rounded-2xl p-4 sm:p-5 shadow-2xs print:hidden">
            <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-3 mb-3">
              <div className="flex items-center gap-2.5">
                <div className="w-9 h-9 bg-emerald-100 text-emerald-700 rounded-xl flex items-center justify-center shrink-0 shadow-2xs">
                  <ShieldCheck className="w-5 h-5" />
                </div>
                <div>
                  <h3 className="text-base font-bold text-gray-900 flex items-center gap-2">
                    시간표 데이터 실시간 보호 및 백업
                    <span className="text-xs px-2 py-0.5 bg-emerald-100/80 text-emerald-800 rounded-full font-bold border border-emerald-300/50">
                      총 {teachers.length}명 안전 보존 중
                    </span>
                  </h3>
                  <p className="text-xs text-gray-600 mt-0.5">
                    개별 선생님 수정 시 다른 선생님의 데이터는 100% 안전하게 보호되며, 모든 변경 시 자동 백업 스냅샷이 생성됩니다.
                  </p>
                </div>
              </div>
            </div>

            <div className="flex flex-wrap gap-2.5 pt-1">
              <button
                type="button"
                onClick={handleDownloadExcel}
                disabled={loading || teachers.length === 0}
                className="inline-flex items-center gap-1.5 px-3.5 py-2 bg-emerald-600 hover:bg-emerald-700 text-white rounded-xl text-xs font-bold shadow-xs transition active:scale-95"
                title="현재 등록된 모든 선생님 시간표를 엑셀(.xlsx) 파일로 다운로드합니다 (종합시간표 + 수업상세목록)"
              >
                <FileSpreadsheet className="w-4 h-4 text-emerald-100" />
                시간표 엑셀 다운로드 (.xlsx)
              </button>

              <button
                type="button"
                onClick={handleDownloadJsonBackup}
                disabled={loading || teachers.length === 0}
                className="inline-flex items-center gap-1.5 px-3.5 py-2 bg-white hover:bg-emerald-50 border border-emerald-300 text-emerald-800 rounded-xl text-xs font-bold shadow-2xs transition hover:border-emerald-400"
                title="현재 등록된 모든 선생님 시간표를 PC에 JSON 파일로 다운로드합니다"
              >
                <FileDown className="w-4 h-4 text-emerald-600" />
                시간표 백업 다운로드 (.json)
              </button>

              <button
                type="button"
                onClick={handleCreateManualBackup}
                disabled={isCreatingTopSnapshot || loading || teachers.length === 0}
                className="inline-flex items-center gap-1.5 px-3.5 py-2 bg-white hover:bg-amber-50 border border-amber-300 text-amber-800 rounded-xl text-xs font-bold shadow-2xs transition hover:border-amber-400 cursor-pointer"
                title="현재 상태를 중요 영구 보관함에 수동 스냅샷으로 즉시 저장합니다"
              >
                <Download className="w-4 h-4 text-amber-600" />
                확정 스냅샷 즉시 백업
              </button>

              <button
                type="button"
                onClick={() => setAdminTab('backups')}
                disabled={loading}
                className="inline-flex items-center gap-1.5 px-3.5 py-2 bg-white hover:bg-gray-100 border border-gray-300 text-gray-700 rounded-xl text-xs font-bold shadow-2xs transition cursor-pointer"
                title="서버 자동 순환 백업 및 중요 영구 보관함 대시보드로 이동합니다"
              >
                <History className="w-4 h-4 text-gray-600" />
                백업 기록 보기 및 복원
              </button>
            </div>
          </section>

          {/* Monthly Gate Duty Management & Excel Upload Section */}
          <div className="print:hidden">
            <AdminGateDutyManager teachers={teachers} onMessage={setMessage} />
          </div>

          {/* Monthly Lunch Duty Management & Excel Upload Section */}
          <div className="print:hidden">
            <AdminLunchDutyManager onMessage={setMessage} />
          </div>

          <hr className="border-gray-100 print:hidden" />

          {/* Individual Teacher Management Section */}
          <section className="teacher-directory-print-section">
            {/* Print-Only Header */}
            <div className="hidden print:block mb-4 pb-3 border-b-2 border-slate-800">
              <div className="flex items-end justify-between gap-4">
                <div>
                  <h1 className="text-xl font-extrabold text-slate-900 tracking-tight">
                    쌤타임 선생님 관리 목록
                  </h1>
                  <p className="text-xs font-semibold text-slate-700 mt-1">
                    {teacherSearchTerm.trim()
                      ? `검색 결과 ${filteredTeachers.length}명 (전체 ${teachers.length}명 · 검색어: "${teacherSearchTerm.trim()}")`
                      : `전체 ${filteredTeachers.length}명`}
                  </p>
                </div>
                <div className="text-right text-[11px] text-slate-600 tabular-nums">
                  출력 일시: {printTimestamp || formatKstPrintDateTime()}
                </div>
              </div>
            </div>

            <div className="flex items-center justify-between mb-4 flex-wrap gap-3 print:hidden">
              <div>
                <h2 className="text-lg font-semibold text-gray-800">선생님 개별 관리 및 시간표 입력 수정</h2>
                <p className="text-xs text-gray-500">선생님을 검색하여 시간표를 직접 입력/수정하거나 새 선생님을 등록할 수 있습니다.</p>
              </div>
              <div className="flex flex-wrap items-center gap-2">
                <button
                  type="button"
                  onClick={handleExportTeacherDirectoryExcel}
                  disabled={filteredTeachers.length === 0}
                  className="inline-flex items-center gap-1.5 px-3.5 py-2 bg-emerald-600 hover:bg-emerald-700 text-white text-sm font-medium rounded-xl transition shadow-xs cursor-pointer disabled:opacity-50 disabled:cursor-not-allowed whitespace-nowrap"
                  title="현재 표시된 선생님 목록을 엑셀(.xlsx) 파일로 다운로드합니다"
                >
                  <Download className="w-4 h-4 shrink-0" />
                  <span>엑셀 내보내기</span>
                </button>
                <button
                  type="button"
                  onClick={handlePrintTeacherDirectory}
                  disabled={filteredTeachers.length === 0}
                  className="inline-flex items-center gap-1.5 px-3.5 py-2 bg-slate-700 hover:bg-slate-800 text-white text-sm font-medium rounded-xl transition shadow-xs cursor-pointer disabled:opacity-50 disabled:cursor-not-allowed whitespace-nowrap"
                  title="현재 표시된 전체 선생님 목록을 A4 세로 형식으로 인쇄하거나 PDF로 저장합니다"
                >
                  <Printer className="w-4 h-4 shrink-0" />
                  <span>PDF / 인쇄</span>
                </button>
                <button
                  type="button"
                  onClick={() => setShowAddTeacherModal(true)}
                  className="inline-flex items-center gap-1.5 px-3.5 py-2 bg-blue-600 hover:bg-blue-700 text-white text-sm font-medium rounded-xl transition shadow-xs cursor-pointer whitespace-nowrap"
                >
                  <UserPlus className="w-4 h-4 shrink-0" />
                  <span>새 선생님 추가</span>
                </button>
              </div>
            </div>

            {/* Teacher Search Bar */}
            {teachers.length > 0 && (
              <div className="mb-4 space-y-1.5 print:hidden">
                <div className="relative flex items-center">
                  <Search className="w-4 h-4 text-gray-400 absolute left-3.5 pointer-events-none" />
                  <input
                    type="text"
                    value={teacherSearchTerm}
                    onChange={(e) => setTeacherSearchTerm(e.target.value)}
                    onKeyDown={(e) => {
                      if (e.key === 'Enter' && filteredTeachers.length > 0) {
                        e.preventDefault();
                        setEditingTeacher(JSON.parse(JSON.stringify(filteredTeachers[0])));
                      }
                    }}
                    placeholder="선생님 성함, 담당 과목 또는 담임 학급 검색 (예: 김선생, 국어, ㄱㅅㅅ, 1-1)"
                    className="w-full pl-10 pr-24 py-2.5 bg-gray-50 hover:bg-white focus:bg-white border border-gray-200 focus:border-blue-500 rounded-xl text-sm focus:ring-2 focus:ring-blue-500/20 outline-none transition placeholder:text-gray-400"
                  />
                  <div className="absolute right-2.5 flex items-center gap-1.5">
                    {teacherSearchTerm && (
                      <button
                        type="button"
                        onClick={() => setTeacherSearchTerm('')}
                        className="p-1 text-gray-400 hover:text-gray-600 rounded-lg hover:bg-gray-100 transition"
                        title="검색어 지우기"
                      >
                        <X className="w-4 h-4" />
                      </button>
                    )}
                    <span className="text-[11px] font-semibold px-2 py-1 bg-white border border-gray-200 rounded-lg text-gray-600 shadow-2xs">
                      {teacherSearchTerm.trim() ? `${filteredTeachers.length}명` : `전체 ${teachers.length}명`}
                    </span>
                  </div>
                </div>

                {teacherSearchTerm.trim() && (
                  <div className="flex items-center justify-between px-1 text-xs text-gray-500">
                    <span>
                      '<strong className="text-gray-800">{teacherSearchTerm}</strong>' 검색 결과{' '}
                      <strong className="text-blue-600 font-bold">{filteredTeachers.length}명</strong>
                      {filteredTeachers.length > 0 && (
                        <span className="text-gray-400 ml-2 hidden sm:inline">
                          (Enter를 누르면 '{filteredTeachers[0].name}' 선생님 시간표 수정 창이 열립니다)
                        </span>
                      )}
                    </span>
                    <button
                      type="button"
                      onClick={() => setTeacherSearchTerm('')}
                      className="text-blue-600 hover:underline font-medium text-xs ml-2 shrink-0"
                    >
                      검색 초기화
                    </button>
                  </div>
                )}
              </div>
            )}

            {teachers.length === 0 ? (
              <div className="text-center py-8 bg-gray-50 rounded-xl border border-dashed border-gray-200 text-gray-500 text-sm">
                등록된 선생님이 없습니다. 위에서 파일을 업로드하거나 '새 선생님 추가' 버튼을 눌러주세요.
              </div>
            ) : filteredTeachers.length === 0 ? (
              <div className="text-center py-10 bg-gray-50 rounded-xl border border-dashed border-gray-200 text-gray-500 text-sm space-y-2">
                <p className="font-medium text-gray-700">'{teacherSearchTerm}'에 해당하는 선생님을 찾을 수 없습니다.</p>
                <p className="text-xs text-gray-400">선생님 성함 또는 초성(예: ㄱㅅㅅ), 담임 학급(예: 1-1)으로 다시 검색해 보세요.</p>
                <button
                  type="button"
                  onClick={() => setTeacherSearchTerm('')}
                  className="mt-2 inline-flex items-center gap-1.5 px-3 py-1.5 bg-white border border-gray-300 hover:bg-gray-50 text-gray-700 rounded-lg text-xs font-semibold shadow-2xs transition"
                >
                  <X className="w-3.5 h-3.5" /> 검색어 초기화
                </button>
              </div>
            ) : (
              <div className="teacher-directory-table-wrap border border-gray-200 rounded-xl overflow-hidden max-h-96 overflow-y-auto print:border-slate-300 print:rounded-none">
                <table className="teacher-directory-table w-full text-left border-collapse text-sm print:text-xs">
                  <thead className="bg-gray-50 border-b border-gray-200 sticky top-0 z-10 shadow-2xs print:bg-slate-100 print:border-slate-300">
                    <tr>
                      <th className="hidden print:table-cell py-2 px-2.5 font-semibold text-slate-700 text-center w-12">순번</th>
                      <th className="py-3 px-4 print:py-2 print:px-3 font-semibold text-gray-700">선생님 성함</th>
                      <th className="py-3 px-4 print:py-2 print:px-3 font-semibold text-gray-700">담당 과목</th>
                      <th className="py-3 px-4 print:py-2 print:px-3 font-semibold text-gray-700">담임 학급</th>
                      <th className="py-3 px-4 print:py-2 print:px-3 font-semibold text-gray-700">수업 시수</th>
                      <th className="py-3 px-4 font-semibold text-gray-700 text-right print:hidden">관리</th>
                    </tr>
                  </thead>
                  <tbody className="divide-y divide-gray-100 bg-white print:divide-slate-200">
                    {filteredTeachers.map((t, idx) => {
                      const totalPeriods = getTeacherTotalPeriods(t);
                      return (
                        <tr key={t.name} className="hover:bg-blue-50/40 transition group print:hover:bg-transparent">
                          <td className="hidden print:table-cell py-2 px-2.5 text-center text-slate-500 font-medium tabular-nums">
                            {idx + 1}
                          </td>
                          <td className="py-3 px-4 print:py-2 print:px-3 font-medium text-gray-900">
                            <div className="flex items-center gap-2.5">
                              <div className="w-8 h-8 bg-blue-100 text-blue-700 rounded-full flex items-center justify-center font-bold text-xs shrink-0 group-hover:bg-blue-600 group-hover:text-white transition-colors print:hidden">
                                {t.name.charAt(0)}
                              </div>
                              <div>
                                <div className="font-bold text-gray-900">{t.name}</div>
                              </div>
                            </div>
                          </td>
                          <td className="py-3 px-4 print:py-2 print:px-3">
                            <input
                              type="text"
                              defaultValue={t.subject || ''}
                              key={`${t.name}-${t.subject || ''}`}
                              onBlur={(e) => handleQuickSaveSubject(t, e.target.value)}
                              onKeyDown={(e) => {
                                if (e.key === 'Enter') {
                                  e.preventDefault();
                                  (e.target as HTMLInputElement).blur();
                                }
                              }}
                              placeholder="과목 입력 (예: 수학)"
                              className={`print:hidden w-32 sm:w-36 px-2.5 py-1 text-xs rounded-lg outline-none focus:ring-2 focus:ring-emerald-500/30 transition placeholder:text-gray-400 ${
                                t.subject?.trim()
                                  ? 'font-bold bg-emerald-50 hover:bg-white focus:bg-white border border-emerald-200 focus:border-emerald-500 text-emerald-700'
                                  : 'font-medium bg-gray-50 hover:bg-white focus:bg-white border border-gray-300 focus:border-emerald-500 text-gray-800'
                              }`}
                              title="과목 입력 후 Enter 또는 포커스 이동 시 자동 저장됩니다"
                            />
                            {t.subject?.trim() ? (
                              <span className="hidden print:inline-flex items-center px-2 py-0.5 rounded-md text-xs font-bold bg-emerald-50 text-emerald-700 border border-emerald-200">
                                {t.subject.trim()}
                              </span>
                            ) : (
                              <span className="hidden print:inline text-xs text-gray-400">미입력</span>
                            )}
                          </td>
                          <td className="py-3 px-4 print:py-2 print:px-3 text-gray-600">
                            {t.homeroom ? (
                              <span className="inline-flex items-center px-2 py-0.5 rounded-md text-xs font-medium bg-gray-100 text-gray-800">
                                {t.homeroom.endsWith('반') ? t.homeroom : `${t.homeroom}반`}
                              </span>
                            ) : (
                              <span className="text-gray-400 text-xs">담임 없음</span>
                            )}
                          </td>
                          <td className="py-3 px-4 print:py-2 print:px-3">
                            {totalPeriods > 0 ? (
                              <span className="inline-flex items-center px-2 py-0.5 rounded-md text-xs font-semibold bg-blue-50 text-blue-700 border border-blue-100">
                                주 {totalPeriods}시간
                              </span>
                            ) : (
                              <span className="inline-flex items-center px-2 py-0.5 rounded-md text-xs font-medium bg-amber-50 text-amber-700 border border-amber-200/60">
                                미입력
                              </span>
                            )}
                          </td>
                          <td className="py-3 px-4 text-right space-x-2 whitespace-nowrap print:hidden">
                            <button
                              type="button"
                              onClick={() => setEditingTeacher(JSON.parse(JSON.stringify(t)))}
                              className="inline-flex items-center gap-1.5 px-3 py-1.5 bg-blue-50 hover:bg-blue-600 text-blue-700 hover:text-white rounded-lg text-xs font-bold transition shadow-2xs"
                              title={`${t.name} 선생님 과목 및 시간표 입력/수정`}
                            >
                              <Edit3 className="w-3.5 h-3.5" /> 시간표 입력/수정
                            </button>
                            <button
                              type="button"
                              onClick={() => handleDeleteTeacher(t.name)}
                              className="inline-flex items-center gap-1 px-2.5 py-1.5 bg-gray-50 hover:bg-red-50 text-gray-500 hover:text-red-600 rounded-lg text-xs font-medium transition"
                              title={`${t.name} 선생님 삭제`}
                            >
                              <Trash2 className="w-3.5 h-3.5" /> 삭제
                            </button>
                          </td>
                        </tr>
                      );
                    })}
                  </tbody>
                </table>
              </div>
            )}
          </section>
        </div>
      )}

      {/* TAB 3: 교문 및 급식 지도 관리 */}
      {adminTab === 'duties' && (
        <div className="space-y-6">
          <AdminGateDutyManager teachers={teachers} onMessage={(msg) => setMessage(msg)} />
          <AdminLunchDutyManager onMessage={(msg) => setMessage(msg)} />
          <AdminMealManager onMessage={(msg) => setMessage(msg)} />
        </div>
      )}

      {/* TAB 4: 수업 변경 및 공강 즉시 푸시 알림 발송 & 메인 화면 푸시 팝업창 제어 */}
      {adminTab === 'alerts' && (
        <div className="space-y-6">
          <AdminPushPopupControl 
            currentUserEmail={currentUser?.email || currentUser?.id}
            onMessage={(msg) => setMessage(msg)}
            onPreviewPopup={() => setIsPreviewPushPopupOpen(true)}
          />
          <AdminScheduleAlertSender teachers={teachers} onMessage={(msg) => setMessage(msg.text)} />
        </div>
      )}

      {/* TAB: 백업·복구 · 변경 이력 및 감사 로그 · 데이터 초기화 위험 구역 */}
      {adminTab === 'backups' && (
        <div className="space-y-6">
          <AdminBackupDashboard
            currentOperatorEmail={currentUser?.email || currentUser?.id}
            currentOperatorName={currentUser?.name}
            onMessage={(msg) => setMessage(msg)}
            onRestored={({ teachers: restoredTeachers, classes: restoredClasses }) => {
              setTeachers(restoredTeachers);
              if (restoredClasses.length > 0) {
                setClasses(restoredClasses);
              }
            }}
          />

          <AdminAuditLogViewer onMessage={(msg) => setMessage(msg)} />

          {/* Danger Zone: 시간표 데이터 초기화 */}
          <div className="bg-white p-6 rounded-2xl shadow-sm border border-red-100 space-y-4">
            <div className="flex items-start gap-3">
              <div className="p-2.5 bg-red-50 text-red-600 rounded-xl ring-1 ring-red-200">
                <Trash2 className="w-5 h-5" />
              </div>
              <div>
                <h2 className="text-base sm:text-lg font-bold text-red-600 flex items-center gap-1.5">
                  위험 구역: 시간표 데이터 전체 초기화
                </h2>
                <p className="text-xs text-gray-500 mt-1 leading-relaxed">
                  모든 선생님의 시간표 데이터를 완전히 삭제합니다. 새 학기 시작 시에만 신중하게 사용하세요.
                </p>
              </div>
            </div>

            <div className="pt-2 flex items-center gap-3">
              <button
                type="button"
                onClick={handleResetClick}
                disabled={loading}
                className="flex items-center gap-2 px-4 py-2.5 bg-red-600 hover:bg-red-700 text-white text-xs font-bold rounded-xl shadow-xs transition cursor-pointer disabled:opacity-50 active:scale-95"
              >
                <Trash2 className="w-4 h-4" />
                <span>선생님 시간표 데이터 전체 초기화</span>
              </button>
            </div>
          </div>
        </div>
      )}

      {/* TAB: Google 로그인 승인 계정 관리 (화이트리스트) - 최고관리자(averver100@gmail.com) 전용 */}
      {adminTab === 'whitelist' && (
        isSuperAdminUser(currentUser?.email) ? (
          <AdminWhitelistManager
            currentOperatorEmail={currentUser?.email || DEFAULT_SUPERADMIN_EMAIL}
            onMessage={(msg) => setMessage(msg)}
          />
        ) : (
          <div className="bg-white p-8 rounded-2xl shadow-sm border border-gray-100 text-center space-y-3">
            <AlertCircle className="w-10 h-10 text-red-500 mx-auto" />
            <h3 className="text-base font-bold text-gray-900">화이트리스트 접근 권한 제한</h3>
            <p className="text-xs text-gray-500">
              화이트리스트 승인 계정 목록의 조회 및 관리는 최고관리자({DEFAULT_SUPERADMIN_EMAIL}) 계정으로 로그인한 경우에만 허용됩니다.
            </p>
          </div>
        )
      )}
    </div>

      {/* Add Teacher Modal */}
      {showAddTeacherModal && (
        <div className="fixed inset-0 z-50 bg-black/50 backdrop-blur-xs flex items-center justify-center p-4 animate-in fade-in duration-200">
          <div className="bg-white rounded-2xl max-w-sm w-full p-6 shadow-xl border border-gray-100 space-y-4">
            <div className="flex items-center justify-between">
              <h3 className="text-lg font-bold text-gray-900">새 선생님 추가</h3>
              <button onClick={() => setShowAddTeacherModal(false)} className="text-gray-400 hover:text-gray-600">
                <X className="w-5 h-5" />
              </button>
            </div>
            <form onSubmit={handleAddTeacher} className="space-y-4">
              <div>
                <label className="block text-sm font-medium text-gray-700 mb-1">선생님 성함</label>
                <input
                  type="text"
                  value={newTeacherName}
                  onChange={(e) => setNewTeacherName(e.target.value)}
                  placeholder="예: 홍길동"
                  className="w-full px-3.5 py-2 border border-gray-300 rounded-xl focus:ring-2 focus:ring-blue-500 focus:border-blue-500 outline-none transition"
                  required
                />
              </div>
              <div>
                <label className="block text-sm font-medium text-gray-700 mb-1">담당 과목 (선택)</label>
                <input
                  type="text"
                  value={newTeacherSubject}
                  onChange={(e) => setNewTeacherSubject(e.target.value)}
                  placeholder="예: 국어, 수학, 통합과학"
                  className="w-full px-3.5 py-2 border border-gray-300 rounded-xl focus:ring-2 focus:ring-blue-500 focus:border-blue-500 outline-none transition"
                />
              </div>
              <div>
                <label className="block text-sm font-medium text-gray-700 mb-1">담당 담임 학급 (선택)</label>
                <input
                  type="text"
                  value={newTeacherHomeroom}
                  onChange={(e) => setNewTeacherHomeroom(e.target.value)}
                  placeholder="예: 1-1 또는 101"
                  className="w-full px-3.5 py-2 border border-gray-300 rounded-xl focus:ring-2 focus:ring-blue-500 focus:border-blue-500 outline-none transition"
                />
              </div>
              <div className="flex gap-3 pt-2">
                <button
                  type="button"
                  onClick={() => setShowAddTeacherModal(false)}
                  className="flex-1 bg-gray-100 hover:bg-gray-200 text-gray-700 font-medium py-2.5 rounded-xl transition"
                >
                  취소
                </button>
                <button
                  type="submit"
                  disabled={loading}
                  className="flex-1 bg-blue-600 hover:bg-blue-700 text-white font-medium py-2.5 rounded-xl transition shadow-xs"
                >
                  추가하기
                </button>
              </div>
            </form>
          </div>
        </div>
      )}

      {/* Edit Teacher Timetable Modal */}
      {editingTeacher && (
        <div className="fixed inset-0 z-50 bg-black/60 backdrop-blur-xs flex items-center justify-center p-4 overflow-y-auto animate-in fade-in duration-200">
          <div className="bg-white rounded-2xl max-w-4xl w-full p-6 shadow-2xl border border-gray-100 space-y-6 my-8 max-h-[90vh] flex flex-col">
            <div className="flex items-center justify-between border-b pb-4 flex-wrap gap-3">
              <div>
                <h3 className="text-xl font-bold text-gray-900 flex items-center gap-2">
                  <User className="w-5 h-5 text-blue-600" />
                  <span className="text-blue-700">{editingTeacher.name}</span> 선생님 시간표 직접 입력 및 수정
                </h3>
                <p className="text-xs text-gray-500 mt-0.5">요일별, 교시별 수업 학급 또는 강의실을 입력하세요 (예: 1-1, 203)</p>
              </div>
              <div className="flex items-center gap-3">
                {teachers.length > 1 && (
                  <div className="flex items-center gap-1.5 bg-gray-50 border border-gray-200 rounded-xl px-2.5 py-1.5 text-xs">
                    <span className="text-gray-500 font-medium shrink-0">선생님 전환:</span>
                    <select
                      value={editingTeacher.name}
                      onChange={(e) => {
                        const target = teachers.find(t => t.name === e.target.value);
                        if (target) {
                          setEditingTeacher(JSON.parse(JSON.stringify(target)));
                        }
                      }}
                      className="bg-transparent font-bold text-gray-800 outline-none cursor-pointer hover:text-blue-600 transition"
                    >
                      {[...teachers].sort((a, b) => a.name.localeCompare(b.name, 'ko')).map(t => (
                        <option key={t.name} value={t.name}>
                          {t.name} {t.homeroom ? `(${t.homeroom}반)` : ''}
                        </option>
                      ))}
                    </select>
                  </div>
                )}
                <button onClick={() => setEditingTeacher(null)} className="text-gray-400 hover:text-gray-600 p-1 rounded-lg hover:bg-gray-100 transition">
                  <X className="w-6 h-6" />
                </button>
              </div>
            </div>

            <div className="flex flex-wrap items-center gap-4 bg-blue-50/60 p-3.5 rounded-xl border border-blue-100/60">
              <div className="flex items-center gap-2">
                <label className="text-sm font-semibold text-gray-700 shrink-0">담당 과목:</label>
                <input
                  type="text"
                  value={editingTeacher.subject || ''}
                  onChange={(e) => setEditingTeacher({ ...editingTeacher, subject: e.target.value })}
                  placeholder="예: 국어, 수학, 통합과학"
                  className="px-3 py-1.5 border border-gray-300 rounded-lg text-sm bg-white outline-none focus:ring-2 focus:ring-blue-500 w-44 font-medium"
                />
              </div>
              <div className="flex items-center gap-2">
                <label className="text-sm font-semibold text-gray-700 shrink-0">담임 학급:</label>
                <input
                  type="text"
                  value={editingTeacher.homeroom || ''}
                  onChange={(e) => setEditingTeacher({ ...editingTeacher, homeroom: e.target.value })}
                  placeholder="예: 1-1"
                  className="px-3 py-1.5 border border-gray-300 rounded-lg text-sm bg-white outline-none focus:ring-2 focus:ring-blue-500 w-32 font-medium"
                />
                <span className="text-xs text-gray-500">담임이 아닐 경우 비워두세요.</span>
              </div>
            </div>

            {/* Timetable Grid Editor */}
            <div className="flex-1 overflow-x-auto overflow-y-auto border border-gray-200 rounded-xl">
              <table className="w-full border-collapse text-center text-xs sm:text-sm">
                <thead>
                  <tr className="bg-gray-100 text-gray-700 border-b border-gray-200">
                    <th className="p-2 border-r border-gray-200 w-16 font-semibold">교시</th>
                    {weekdays.map(d => (
                      <th key={d.key} className="p-2 border-r border-gray-200 last:border-r-0 font-semibold">{d.label}</th>
                    ))}
                  </tr>
                </thead>
                <tbody className="divide-y divide-gray-200">
                  {periods.map(p => (
                    <tr key={p.period} className="hover:bg-gray-50/50">
                      <td className="p-2 border-r border-gray-200 font-medium bg-gray-50 text-gray-600">
                        {p.period}교시
                      </td>
                      {weekdays.map(d => {
                        const val = editingTeacher.timetable[d.key]?.[p.period] || '';
                        return (
                          <td key={d.key} className="p-1 border-r border-gray-200 last:border-r-0">
                            <input
                              type="text"
                              value={val}
                              onChange={(e) => {
                                const newval = e.target.value;
                                setEditingTeacher(prev => {
                                  if (!prev) return prev;
                                  const updatedTime = { ...prev.timetable };
                                  if (!updatedTime[d.key]) updatedTime[d.key] = {};
                                  if (newval.trim() === '') {
                                    delete updatedTime[d.key][p.period];
                                  } else {
                                    updatedTime[d.key][p.period] = newval;
                                  }
                                  return { ...prev, timetable: updatedTime };
                                });
                              }}
                              placeholder="-"
                              className="w-full text-center px-2 py-1.5 border border-transparent hover:border-gray-300 focus:border-blue-500 focus:ring-1 focus:ring-blue-500 rounded-lg outline-none transition bg-gray-50/50 focus:bg-white"
                            />
                          </td>
                        );
                      })}
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>

            <div className="flex justify-end gap-3 pt-2 border-t">
              <button
                type="button"
                onClick={() => setEditingTeacher(null)}
                className="px-5 py-2.5 bg-gray-100 hover:bg-gray-200 text-gray-700 font-medium rounded-xl transition"
              >
                취소
              </button>
              <button
                type="button"
                onClick={handleSaveTeacherEdit}
                disabled={loading}
                className="flex items-center gap-2 px-6 py-2.5 bg-blue-600 hover:bg-blue-700 text-white font-medium rounded-xl transition shadow-xs"
              >
                <Check className="w-4 h-4" /> 저장하기
              </button>
            </div>
          </div>
        </div>
      )}

      {/* Reset Confirmation Modal */}
      {showResetModal && (
        <div className="fixed inset-0 z-50 bg-black/50 backdrop-blur-xs flex items-center justify-center p-4 animate-in fade-in duration-200">
          <div className="bg-white rounded-2xl max-w-md w-full p-6 shadow-xl border border-gray-100 space-y-4">
            <div className="w-12 h-12 bg-red-50 text-red-600 rounded-full flex items-center justify-center text-xl font-bold mx-auto mb-2">
              ⚠️
            </div>
            <h3 className="text-xl font-bold text-center text-gray-900">모든 데이터 초기화</h3>
            <p className="text-sm text-center text-gray-600 leading-relaxed">
              정말 모든 선생님의 시간표 데이터를 초기화하시겠습니까?<br />
              기존 데이터가 완전히 삭제되며 되돌릴 수 없습니다.
            </p>
            <div className="flex gap-3 pt-4">
              <button
                type="button"
                onClick={() => setShowResetModal(false)}
                className="flex-1 bg-gray-100 hover:bg-gray-200 text-gray-700 font-medium py-2.5 rounded-xl transition"
              >
                취소
              </button>
              <button
                type="button"
                onClick={executeReset}
                className="flex-1 bg-red-600 hover:bg-red-700 text-white font-medium py-2.5 rounded-xl transition shadow-xs"
              >
                확인 (초기화 실행)
              </button>
            </div>
          </div>
        </div>
      )}
      {/* Edit Class Timetable Modal */}
      {editingClass && (
        <div className="fixed inset-0 z-50 bg-black/50 backdrop-blur-xs flex items-center justify-center p-4 animate-in fade-in duration-200">
          <div className="bg-white rounded-2xl max-w-4xl w-full p-6 shadow-xl border border-gray-100 space-y-4 max-h-[90vh] flex flex-col">
            <div className="flex items-center justify-between border-b pb-3">
              <div>
                <h3 className="text-lg font-bold text-gray-900 flex items-center gap-2">
                  <GraduationCap className="w-5 h-5 text-indigo-600" />
                  <span>{formatClassTitle(editingClass.classCode)} 수업시간표 직접 수정</span>
                </h3>
                <p className="text-xs text-gray-500 mt-0.5">
                  각 요일 및 교시의 과목명과 담당 교사를 직접 수정할 수 있습니다.
                </p>
              </div>
              <button
                type="button"
                onClick={() => setEditingClass(null)}
                className="p-1 hover:bg-gray-100 rounded-lg text-gray-400 hover:text-gray-600 transition cursor-pointer"
              >
                <X className="w-5 h-5" />
              </button>
            </div>

            <div className="flex-1 overflow-y-auto pr-1">
              <div className="border border-gray-200 rounded-xl overflow-hidden shadow-2xs">
                <table className="w-full text-center border-collapse text-xs">
                  <thead className="bg-gray-100/90 text-gray-700 sticky top-0 z-10">
                    <tr>
                      <th className="py-2.5 px-2 border-r border-gray-200 w-14 font-bold">교시</th>
                      {weekdays.map(d => (
                        <th key={d.key} className="py-2.5 px-2 border-r border-gray-200 last:border-r-0 font-bold">
                          {d.label}
                        </th>
                      ))}
                    </tr>
                  </thead>
                  <tbody className="divide-y divide-gray-200 bg-white">
                    {periods.map(p => (
                      <tr key={p.period}>
                        <td className="py-2 px-1 border-r border-gray-200 font-bold bg-gray-50 text-gray-700">
                          {p.period}교시
                        </td>
                        {weekdays.map(d => {
                          const currentTeacher = editingClass.timetable[d.key]?.[p.period] || '';
                          return (
                            <td key={d.key} className="p-1.5 border-r border-gray-200 last:border-r-0">
                              <input
                                type="text"
                                placeholder="교사명"
                                value={currentTeacher}
                                onChange={(e) => {
                                  const val = e.target.value;
                                  setEditingClass(prev => {
                                    if (!prev) return null;
                                    const next = { ...prev, timetable: { ...prev.timetable } };
                                    if (!next.timetable[d.key]) next.timetable[d.key] = {};
                                    next.timetable[d.key][p.period] = val;
                                    return next;
                                  });
                                }}
                                className="w-full px-2.5 py-1.5 text-xs border border-gray-300 rounded-lg focus:ring-2 focus:ring-indigo-500 font-medium text-gray-800 placeholder:text-gray-300 bg-white"
                              />
                            </td>
                          );
                        })}
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            </div>

            <div className="flex items-center justify-end gap-2.5 pt-3 border-t">
              <button
                type="button"
                onClick={() => setEditingClass(null)}
                className="px-4 py-2 bg-gray-100 hover:bg-gray-200 text-gray-700 text-xs font-bold rounded-xl transition cursor-pointer"
              >
                취소
              </button>
              <button
                type="button"
                onClick={() => editingClass && handleSaveClassTimetable(editingClass)}
                disabled={loading}
                className="inline-flex items-center gap-1.5 px-5 py-2 bg-indigo-600 hover:bg-indigo-700 text-white text-xs font-bold rounded-xl shadow-xs transition cursor-pointer active:scale-95"
              >
                <Check className="w-4 h-4" />
                <span>시간표 변경사항 저장</span>
              </button>
            </div>
          </div>
        </div>
      )}

      {/* Push Notification Popup Preview Modal (for admin testing) */}
      <TodayScheduleNotificationToast
        teachers={teachers}
        classes={classes}
        bookmarks={[]}
        currentTime={new Date()}
        isOpen={isPreviewPushPopupOpen}
        onClose={() => setIsPreviewPushPopupOpen(false)}
        onSelectTeacher={() => {}}
        onSelectClass={() => {}}
      />

      {/* Subtle Copyright Notice */}
      <div className="print:hidden">
        <Footer />
      </div>
    </div>
  );
};
