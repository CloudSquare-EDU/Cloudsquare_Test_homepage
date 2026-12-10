// lib/hooks/useExamIntegrity.ts
// 역할: 실제 시험(REAL_EXAM) 부정행위 방지·감지
//   - 화면 이탈(다른 창·앱·탭 이동, 모바일 홈 화면) → 문제를 가리고 횟수·시간 기록
//   - 전체화면 해제(PC), 모니터 2대 이상 연결(Chrome·Edge) → 문제를 가리고 기록
//   - 복사·잘라내기·우클릭·드래그·F12 등 개발자 도구/저장/인쇄 단축키 차단 → 기록
// 기록은 localStorage에 보관(새로고침해도 유지)했다가 제출할 때 함께 서버로 보낸다.
// 한계: 휴대폰 카메라·스마트 안경 촬영, 브라우저 메뉴로 여는 개발자 도구, OS 캡처 도구는 웹에서 막을 수 없다.
'use client';

import { useCallback, useEffect, useRef, useState } from 'react';

export type IntegrityEventType =
  | 'leave' | 're-enter' | 'fullscreen-exit' | 'multi-monitor' | 'copy' | 'key' | 'contextmenu' | 'printscreen';

export interface IntegrityEvent {
  type: IntegrityEventType;
  at: string;      // ISO 시각
  sec?: number;    // 이탈 시간(초) — leave
  detail?: string; // 눌린 단축키 등
}

export interface IntegrityState {
  started: boolean; // 시험을 시작한 적 있음 (다시 들어오면 재접속으로 기록)
  leaveCount: number;
  leaveSeconds: number;
  blockedCount: number;
  events: IntegrityEvent[];
}

export type IntegrityCover = 'away' | 'returned' | 'fullscreen' | 'multi-monitor' | null;

const MAX_EVENTS = 300;
const empty = (): IntegrityState => ({ started: false, leaveCount: 0, leaveSeconds: 0, blockedCount: 0, events: [] });

// 모니터 2대 이상(확장 모드) 여부 — Chrome·Edge만 지원, 그 외 브라우저는 null(확인 불가)
export const isMultiScreen = (): boolean | null => {
  if (typeof window === 'undefined') return null;
  const s = window.screen as Screen & { isExtended?: boolean };
  return typeof s.isExtended === 'boolean' ? s.isExtended : null;
};

// 마우스를 쓰는 기기(PC·노트북) 여부 — 전체화면·모니터 확인은 PC에서만 적용
export const isDesktopPointer = () =>
  typeof window !== 'undefined' && window.matchMedia('(pointer: fine)').matches;

// 차단할 단축키 → 기록용 이름 (해당 없으면 null)
const blockedKeyName = (e: KeyboardEvent): string | null => {
  const k = e.key.toLowerCase();
  const mod = e.ctrlKey || e.metaKey;
  if (e.key === 'F12') return 'F12';
  if (mod && e.shiftKey && ['i', 'j', 'c', 'k'].includes(k)) return `Ctrl+Shift+${k.toUpperCase()}`; // 개발자 도구
  if (mod && e.altKey && ['i', 'j', 'c'].includes(k)) return `Cmd+Option+${k.toUpperCase()}`;       // macOS 개발자 도구
  if (mod && ['c', 'x', 'a', 'u', 's', 'p'].includes(k)) return `Ctrl+${k.toUpperCase()}`;           // 복사·전체선택·소스보기·저장·인쇄
  return null;
};

export const useExamIntegrity = (examId: string, enabled: boolean) => {
  const storageKey = `exam_integrity_${examId}`;
  const [state, setState] = useState<IntegrityState>(empty);
  const [cover, setCover] = useState<IntegrityCover>(null);
  const [notice, setNotice] = useState<string | null>(null);
  const awayAtRef = useRef<number | null>(null);
  const fullscreenRef = useRef(false); // 시험 중 전체화면을 쓰고 있는지 (PC)
  const multiRef = useRef(false);
  const noticeTimer = useRef<ReturnType<typeof setTimeout> | null>(null);

  // 이전 기록 복원 (새로고침·재접속 대비)
  useEffect(() => {
    try {
      const saved = localStorage.getItem(storageKey);
      if (saved) setState({ ...empty(), ...JSON.parse(saved) });
    } catch { /* ignore */ }
  }, [storageKey]);

  const save = (next: IntegrityState) => {
    try { localStorage.setItem(storageKey, JSON.stringify(next)); } catch { /* ignore */ }
    return next;
  };

  const record = useCallback((type: IntegrityEventType, extra?: { sec?: number; detail?: string }) => {
    setState((prev) => {
      const isLeave = type === 'leave' || type === 're-enter';
      return save({
        ...prev,
        leaveCount: prev.leaveCount + (isLeave ? 1 : 0),
        leaveSeconds: prev.leaveSeconds + (extra?.sec ?? 0),
        blockedCount: prev.blockedCount + (isLeave ? 0 : 1),
        events: [...prev.events, { type, at: new Date().toISOString(), ...extra }].slice(-MAX_EVENTS),
      });
    });
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [storageKey]);

  const flash = (msg: string) => {
    setNotice(msg);
    if (noticeTimer.current) clearTimeout(noticeTimer.current);
    noticeTimer.current = setTimeout(() => setNotice(null), 2500);
  };

  // 시험 시작 — 시작 버튼 클릭 안에서 호출해야 전체화면 요청이 허용된다
  const begin = useCallback(async () => {
    setState((prev) => {
      // 이미 시작했던 시험에 다시 들어옴(새로고침·창 닫았다 열기) → 화면 이탈 1회로 기록
      const reentered = prev.started;
      return save({
        ...prev,
        started: true,
        leaveCount: prev.leaveCount + (reentered ? 1 : 0),
        events: reentered
          ? [...prev.events, { type: 're-enter' as const, at: new Date().toISOString() }].slice(-MAX_EVENTS)
          : prev.events,
      });
    });
    if (isDesktopPointer() && document.documentElement.requestFullscreen && !document.fullscreenElement) {
      try {
        await document.documentElement.requestFullscreen();
        fullscreenRef.current = true;
      } catch { /* 브라우저가 거부하면 전체화면 없이 진행 */ }
    } else if (document.fullscreenElement) {
      fullscreenRef.current = true;
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [storageKey]);

  // 제출 완료 — 감시 중지, 전체화면 해제, 기록 삭제
  const finish = useCallback(() => {
    fullscreenRef.current = false;
    if (document.fullscreenElement) document.exitFullscreen().catch(() => {});
    try { localStorage.removeItem(storageKey); } catch { /* ignore */ }
  }, [storageKey]);

  // 가림 화면 닫기 — 원인이 해소됐을 때만 닫힌다
  const dismissCover = useCallback(async () => {
    if (cover === 'multi-monitor') {
      if (isMultiScreen()) {
        flash('아직 모니터가 2대 이상 연결되어 있습니다.');
        return;
      }
      multiRef.current = false;
    }
    if (cover === 'fullscreen' || (fullscreenRef.current && !document.fullscreenElement)) {
      try {
        await document.documentElement.requestFullscreen();
      } catch {
        fullscreenRef.current = false; // 다시 들어가지 못하면 전체화면 없이 진행
      }
    }
    setCover(null);
  }, [cover]);

  useEffect(() => {
    if (!enabled) return;

    // ── 화면 이탈 ──
    const goAway = () => {
      if (awayAtRef.current !== null) return;
      awayAtRef.current = Date.now();
      setCover('away');
    };
    const comeBack = () => {
      if (awayAtRef.current === null) return;
      const sec = Math.max(1, Math.round((Date.now() - awayAtRef.current) / 1000));
      awayAtRef.current = null;
      record('leave', { sec });
      setCover('returned');
    };
    const onVisibility = () => (document.hidden ? goAway() : comeBack());
    const onBlur = () => goAway();
    const onFocus = () => comeBack();

    // ── 전체화면 해제 (PC) ──
    const onFullscreen = () => {
      if (fullscreenRef.current && !document.fullscreenElement) {
        record('fullscreen-exit');
        setCover((c) => (c === 'away' || c === 'multi-monitor' ? c : 'fullscreen'));
      }
    };

    // ── 모니터 2대 이상 ──
    const checkScreens = () => {
      const multi = isMultiScreen();
      if (multi && !multiRef.current) {
        multiRef.current = true;
        record('multi-monitor');
        setCover('multi-monitor');
      }
    };
    checkScreens();
    const screenTimer = setInterval(checkScreens, 3000);

    // ── 복사·우클릭·드래그·단축키 ──
    const onCopy = (e: ClipboardEvent) => {
      e.preventDefault();
      e.clipboardData?.setData('text/plain', '시험 중에는 문제를 복사할 수 없습니다. (복사 시도가 기록되었습니다)');
      record('copy', e.type === 'cut' ? { detail: '잘라내기' } : undefined);
      flash('시험 중에는 복사할 수 없습니다. 시도가 기록되었습니다.');
    };
    const onContextMenu = (e: MouseEvent) => {
      e.preventDefault();
      record('contextmenu');
      flash('시험 중에는 마우스 오른쪽 버튼을 사용할 수 없습니다.');
    };
    const prevent = (e: Event) => e.preventDefault();
    const onKeyDown = (e: KeyboardEvent) => {
      const name = blockedKeyName(e);
      if (name) {
        e.preventDefault();
        e.stopPropagation();
        record('key', { detail: name });
        flash('시험 중에는 사용할 수 없는 단축키입니다. 시도가 기록되었습니다.');
      }
    };
    const onKeyUp = (e: KeyboardEvent) => {
      if (e.key === 'PrintScreen') {
        record('printscreen');
        flash('화면 캡처 시도가 기록되었습니다.');
        navigator.clipboard?.writeText('').catch(() => {}); // 캡처본을 클립보드에서 지우기 시도 (브라우저에 따라 안 될 수 있음)
      }
    };

    document.addEventListener('visibilitychange', onVisibility);
    window.addEventListener('blur', onBlur);
    window.addEventListener('focus', onFocus);
    document.addEventListener('fullscreenchange', onFullscreen);
    document.addEventListener('copy', onCopy);
    document.addEventListener('cut', onCopy);
    document.addEventListener('contextmenu', onContextMenu);
    document.addEventListener('selectstart', prevent);
    document.addEventListener('dragstart', prevent);
    window.addEventListener('keydown', onKeyDown, true);
    window.addEventListener('keyup', onKeyUp, true);

    return () => {
      clearInterval(screenTimer);
      document.removeEventListener('visibilitychange', onVisibility);
      window.removeEventListener('blur', onBlur);
      window.removeEventListener('focus', onFocus);
      document.removeEventListener('fullscreenchange', onFullscreen);
      document.removeEventListener('copy', onCopy);
      document.removeEventListener('cut', onCopy);
      document.removeEventListener('contextmenu', onContextMenu);
      document.removeEventListener('selectstart', prevent);
      document.removeEventListener('dragstart', prevent);
      window.removeEventListener('keydown', onKeyDown, true);
      window.removeEventListener('keyup', onKeyUp, true);
    };
  }, [enabled, record]);

  return { state, cover, notice, begin, finish, dismissCover };
};
