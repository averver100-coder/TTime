import React, { useState, useEffect, useCallback } from 'react';
import { Share2, Copy, Check, X, Printer, Link2 } from 'lucide-react';
import { SchoolLogo } from './SchoolLogo';

export interface AppShareOptions {
  title?: string;
  text?: string;
  url?: string;
}

const DEFAULT_TITLE = '쌤타임 - 실시간 수업시간표 조회 시스템';
const DEFAULT_TEXT = '상일미디어고등학교 실시간 수업시간표 조회 시스템';

function getCleanShareUrl(customUrl?: string): string {
  if (customUrl) return customUrl;
  if (typeof window === 'undefined') return '';
  try {
    const { origin, pathname } = window.location;
    return `${origin}${pathname || '/'}`;
  } catch {
    return window.location.href;
  }
}

export async function copyTextToClipboard(text: string): Promise<boolean> {
  if (!text) return false;
  try {
    if (navigator.clipboard && typeof navigator.clipboard.writeText === 'function') {
      await navigator.clipboard.writeText(text);
      return true;
    }
  } catch {
    // Fall through to legacy textarea copy
  }

  try {
    const textarea = document.createElement('textarea');
    textarea.value = text;
    textarea.setAttribute('readonly', '');
    textarea.style.position = 'fixed';
    textarea.style.top = '-9999px';
    textarea.style.opacity = '0';
    document.body.appendChild(textarea);
    textarea.select();
    textarea.setSelectionRange(0, text.length);
    const ok = document.execCommand('copy');
    document.body.removeChild(textarea);
    return ok;
  } catch {
    return false;
  }
}

export function useAppShare(options?: AppShareOptions) {
  const [isFallbackOpen, setIsFallbackOpen] = useState(false);
  const [copied, setCopied] = useState(false);

  const shareTitle = options?.title || DEFAULT_TITLE;
  const shareText = options?.text || DEFAULT_TEXT;
  const shareUrl = getCleanShareUrl(options?.url);

  const triggerShare = useCallback(async () => {
    const targetUrl = getCleanShareUrl(options?.url);
    const payload: ShareData = {
      title: options?.title || DEFAULT_TITLE,
      text: options?.text || DEFAULT_TEXT,
      url: targetUrl,
    };

    if (typeof navigator !== 'undefined' && typeof navigator.share === 'function') {
      try {
        await navigator.share(payload);
        return;
      } catch (err: unknown) {
        // User canceled native share sheet — exit quietly
        if (
          err &&
          typeof err === 'object' &&
          'name' in err &&
          (err as { name?: string }).name === 'AbortError'
        ) {
          return;
        }
        // Other errors (e.g. iframe restriction or unsupported desktop API) fall through to sheet
      }
    }

    setIsFallbackOpen(true);
  }, [options?.title, options?.text, options?.url]);

  const handleCopyLink = useCallback(async () => {
    const ok = await copyTextToClipboard(getCleanShareUrl(options?.url));
    if (ok) {
      setCopied(true);
      setTimeout(() => setCopied(false), 2500);
    }
  }, [options?.url]);

  const closeFallback = useCallback(() => {
    setIsFallbackOpen(false);
  }, []);

  return {
    shareTitle,
    shareText,
    shareUrl,
    isFallbackOpen,
    copied,
    triggerShare,
    handleCopyLink,
    closeFallback,
  };
}

interface ShareFallbackSheetProps {
  isOpen: boolean;
  onClose: () => void;
  title: string;
  url: string;
  copied: boolean;
  onCopy: () => void;
}

export const ShareFallbackSheet: React.FC<ShareFallbackSheetProps> = ({
  isOpen,
  onClose,
  title,
  url,
  copied,
  onCopy,
}) => {
  useEffect(() => {
    if (!isOpen) return;
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key === 'Escape') onClose();
    };
    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, [isOpen, onClose]);

  if (!isOpen) return null;

  const handlePrint = () => {
    onClose();
    setTimeout(() => {
      try {
        window.print();
      } catch {
        // Ignore print errors in restricted environments
      }
    }, 150);
  };

  return (
    <div
      className="fixed inset-0 z-50 flex items-end sm:items-center justify-center bg-slate-900/50 backdrop-blur-[2px] p-0 sm:p-4 animate-in fade-in duration-150"
      onClick={onClose}
      role="dialog"
      aria-modal="true"
      aria-label="링크 공유"
    >
      <div
        className="w-full sm:max-w-md bg-slate-50 rounded-t-3xl sm:rounded-3xl shadow-2xl border border-slate-200/80 overflow-hidden animate-in slide-in-from-bottom-4 sm:zoom-in-95 duration-200"
        onClick={(e) => e.stopPropagation()}
      >
        {/* Drag handle on mobile */}
        <div className="flex justify-center pt-2.5 pb-1 sm:hidden">
          <div className="w-10 h-1 rounded-full bg-slate-300" />
        </div>

        {/* Sheet Header */}
        <div className="flex items-center justify-between px-5 pt-3 pb-3.5 border-b border-slate-200/70">
          <h3 className="text-base font-extrabold text-slate-900 tracking-tight">링크 공유</h3>
          <button
            type="button"
            onClick={onClose}
            className="p-1.5 text-slate-400 hover:text-slate-700 hover:bg-slate-200/60 rounded-xl transition cursor-pointer"
            aria-label="닫기"
          >
            <X className="w-5 h-5" />
          </button>
        </div>

        {/* App Preview Card */}
        <div className="p-4 sm:p-5 space-y-4">
          <div className="bg-white rounded-2xl p-3.5 border border-slate-200/80 shadow-2xs flex items-center gap-3">
            <div className="w-11 h-11 rounded-xl bg-slate-50 border border-slate-200/70 p-1 flex items-center justify-center shrink-0">
              <SchoolLogo className="w-full h-full object-contain" />
            </div>
            <div className="min-w-0 flex-1">
              <div className="text-sm font-bold text-slate-900 truncate">{title}</div>
              <div className="text-xs text-slate-500 truncate mt-0.5">{url}</div>
            </div>
            <button
              type="button"
              onClick={onCopy}
              className={`shrink-0 p-2.5 rounded-xl border transition cursor-pointer active:scale-95 ${
                copied
                  ? 'bg-emerald-50 border-emerald-200 text-emerald-600'
                  : 'bg-slate-50 hover:bg-slate-100 border-slate-200 text-slate-700'
              }`}
              title="링크 복사"
              aria-label="링크 복사"
            >
              {copied ? <Check className="w-4 h-4" /> : <Copy className="w-4 h-4" />}
            </button>
          </div>

          {/* Quick Actions */}
          <div className="grid grid-cols-2 gap-2.5">
            <button
              type="button"
              onClick={onCopy}
              className={`flex items-center justify-center gap-2 py-3 px-4 rounded-2xl text-xs sm:text-sm font-bold border transition cursor-pointer active:scale-98 ${
                copied
                  ? 'bg-emerald-600 border-emerald-600 text-white shadow-xs'
                  : 'bg-blue-600 hover:bg-blue-700 border-blue-600 text-white shadow-xs'
              }`}
            >
              {copied ? <Check className="w-4 h-4 shrink-0" /> : <Link2 className="w-4 h-4 shrink-0" />}
              <span>{copied ? '링크 복사 완료!' : '링크 복사'}</span>
            </button>

            <button
              type="button"
              onClick={handlePrint}
              className="flex items-center justify-center gap-2 py-3 px-4 rounded-2xl text-xs sm:text-sm font-bold bg-white hover:bg-slate-100 text-slate-800 border border-slate-200 transition cursor-pointer active:scale-98"
            >
              <Printer className="w-4 h-4 text-slate-600 shrink-0" />
              <span>인쇄</span>
            </button>
          </div>

          <p className="text-[11px] text-slate-500 text-center leading-relaxed">
            복사한 링크를 카카오톡, 문자, 메신저 등에 붙여넣어 바로 공유할 수 있습니다.
          </p>
        </div>
      </div>
    </div>
  );
};

interface AppShareButtonProps {
  onClick: () => void;
  variant?: 'header' | 'ticker';
  className?: string;
}

export const AppShareButton: React.FC<AppShareButtonProps> = ({
  onClick,
  variant = 'header',
  className = '',
}) => {
  if (variant === 'ticker') {
    return (
      <button
        type="button"
        onClick={onClick}
        className={`inline-flex items-center gap-1 bg-blue-500/80 hover:bg-blue-700 text-white px-2.5 py-0.5 rounded-full text-[11px] font-bold border border-blue-300/40 shadow-2xs transition active:scale-95 cursor-pointer whitespace-nowrap ${className}`}
        title="쌤타임 링크 공유하기"
        aria-label="쌤타임 링크 공유하기"
      >
        <Share2 className="w-3 h-3 text-blue-100 shrink-0" />
        <span>공유</span>
      </button>
    );
  }

  return (
    <button
      type="button"
      onClick={onClick}
      className={`shrink-0 whitespace-nowrap inline-flex items-center justify-center gap-1.5 px-3 py-2 bg-slate-50 hover:bg-blue-50 text-slate-700 hover:text-blue-700 border border-slate-200/90 hover:border-blue-200 rounded-xl text-xs sm:text-sm font-bold transition shadow-2xs active:scale-95 cursor-pointer ${className}`}
      title="쌤타임 링크 공유하기"
      aria-label="쌤타임 링크 공유하기"
    >
      <Share2 className="w-4 h-4 text-blue-600 shrink-0" />
      <span>공유</span>
    </button>
  );
};
