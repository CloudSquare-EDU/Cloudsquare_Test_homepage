// app/admin/results/page.tsx
'use client';

import { useEffect, useState } from 'react';
import Link from 'next/link';
import { examsApi } from '@/lib/api/exams';
import { submissionsApi } from '@/lib/api/submissions';
import { AdminExam, ExamSubmissionStatus, ExamUserStatus, AssignedQuestion, ExamQuestionStats } from '@/lib/types';
import * as XLSX from 'xlsx';
import { Button } from '@/components/ui/Button';
import { Modal } from '@/components/ui/Modal';
import { Pagination } from '@/components/ui/Pagination';
import { ApiError } from '@/lib/api/client';
import { formatDuration, scoreColor, formatIntegrity } from '@/lib/utils';
import { downloadResultPdfById, downloadExamResultsZip } from '@/lib/resultPdf';

const PAGE_LIMIT = 20;

const scoreBadge = (score: number | null): string => {
  if (score === null) return 'bg-[var(--bg-raised)] text-[var(--text-muted)]';
  if (score >= 80) return 'bg-[var(--success-bg)] text-[var(--success-text)]';
  if (score >= 60) return 'bg-[var(--warning-bg)] text-[var(--warning-text)]';
  return 'bg-[var(--danger-bg)] text-[var(--danger-text)]';
};

export default function AdminResultsPage() {
  const [exams, setExams] = useState<AdminExam[]>([]);
  const [isLoading, setIsLoading] = useState(true);
  const [page, setPage] = useState(1);
  const [totalPages, setTotalPages] = useState(1);
  const [total, setTotal] = useState(0);
  const [expandedExamId, setExpandedExamId] = useState<string | null>(null);
  const [examStatus, setExamStatus] = useState<Record<string, ExamSubmissionStatus>>({});
  const [loadingExamId, setLoadingExamId] = useState<string | null>(null);
  const [resetTarget, setResetTarget] = useState<{
    submissionId: string;
    userName: string;
    examTitle: string;
    examId: string;
    attemptNo?: number;
    attemptCount?: number;
  } | null>(null);
  // 재응시 이력(회차별 기록) 펼침 상태 — 키: `${examId}:${userId}`
  const [expandedAttempts, setExpandedAttempts] = useState<Set<string>>(new Set());
  const toggleAttempts = (key: string) =>
    setExpandedAttempts((prev) => {
      const next = new Set(prev);
      next.has(key) ? next.delete(key) : next.add(key);
      return next;
    });
  const [isResetting, setIsResetting] = useState(false);
  const [error, setError] = useState<string | null>(null);

  // 결과서 PDF — 개별 다운로드 중인 응시 기록 id / 시험 전체 일괄 저장 진행 상황
  const [pdfBusyId, setPdfBusyId] = useState<string | null>(null);
  const [bulkPdf, setBulkPdf] = useState<{ examId: string; done: number; total: number } | null>(null);
  const [pdfWithStats, setPdfWithStats] = useState(false); // PDF에 문제별 전체 정답률 포함 여부

  // 문제별 정답률 — 시험별로 한 번 불러와 재사용
  const [statsCache, setStatsCache] = useState<Record<string, ExamQuestionStats>>({});
  const [statsModal, setStatsModal] = useState<{ examId: string; examTitle: string } | null>(null);
  const [statsSort, setStatsSort] = useState<'wrong' | 'order'>('wrong');
  const [statsLoading, setStatsLoading] = useState(false);

  const loadStats = async (examId: string): Promise<ExamQuestionStats> => {
    if (statsCache[examId]) return statsCache[examId];
    const data = await submissionsApi.getQuestionStats(examId);
    setStatsCache((prev) => ({ ...prev, [examId]: data }));
    return data;
  };

  const openStats = async (examId: string, examTitle: string) => {
    setStatsModal({ examId, examTitle });
    if (statsCache[examId]) return;
    setStatsLoading(true);
    try {
      await loadStats(examId);
    } catch {
      setStatsModal(null);
      setError('문제별 정답률을 불러오는 데 실패했습니다.');
    } finally {
      setStatsLoading(false);
    }
  };

  const exportStatsToExcel = (examTitle: string, stats: ExamQuestionStats) => {
    const rows = stats.questions.map((q) => ({
      번호: q.order,
      문제: q.content,
      응시인원: q.total,
      정답: q.correct,
      오답: q.wrong,
      미응답: q.unanswered,
      '정답률(%)': q.correctRate,
      '오답률(%)': 100 - q.correctRate,
    }));
    const ws = XLSX.utils.json_to_sheet(rows);
    ws['!cols'] = [{ wch: 6 }, { wch: 70 }, { wch: 8 }, { wch: 6 }, { wch: 6 }, { wch: 7 }, { wch: 9 }, { wch: 9 }];
    const wb = XLSX.utils.book_new();
    XLSX.utils.book_append_sheet(wb, ws, '문제별정답률');
    XLSX.writeFile(wb, `${examTitle}_문제별정답률.xlsx`);
  };

  const downloadOnePdf = async (submissionId: string, examId: string) => {
    setPdfBusyId(submissionId);
    try {
      await downloadResultPdfById(submissionId, pdfWithStats ? await loadStats(examId) : undefined);
    } catch {
      setError('PDF 생성 중 오류가 발생했습니다. 잠시 후 다시 시도해 주세요.');
    } finally {
      setPdfBusyId(null);
    }
  };

  const downloadAllPdf = async (examId: string, examTitle: string, status: ExamSubmissionStatus) => {
    const targets = status.users
      .filter((u) => u.submitted && u.submission)
      .map((u) => ({ submissionId: u.submission!.id, userName: u.userName }));
    if (targets.length === 0) return;
    setError(null);
    setBulkPdf({ examId, done: 0, total: targets.length });
    try {
      const stats = pdfWithStats ? await loadStats(examId) : undefined;
      const { failed } = await downloadExamResultsZip(
        examTitle,
        targets,
        (done, total) => setBulkPdf({ examId, done, total }),
        stats,
      );
      if (failed.length > 0) setError(`결과서를 만들지 못한 학생이 있습니다 (ZIP에서 제외): ${failed.join(', ')}`);
    } catch {
      setError('PDF 일괄 저장 중 오류가 발생했습니다. 잠시 후 다시 시도해 주세요.');
    } finally {
      setBulkPdf(null);
    }
  };

  // 필터/정렬
  type FilterMode = 'all' | 'submitted' | 'not_submitted';
  type SortMode = 'name' | 'score_desc' | 'score_asc' | 'date_desc';
  const [filterMode, setFilterMode] = useState<Record<string, FilterMode>>({});
  const [sortMode, setSortMode] = useState<Record<string, SortMode>>({});

  const getFilteredSorted = (examId: string, users: ExamUserStatus[]) => {
    const filter = filterMode[examId] ?? 'all';
    const sort = sortMode[examId] ?? 'name';
    let result = [...users];
    if (filter === 'submitted') result = result.filter((u) => u.submitted);
    if (filter === 'not_submitted') result = result.filter((u) => !u.submitted);
    result.sort((a, b) => {
      if (sort === 'name') {
        const nameCmp = a.userName.localeCompare(b.userName, 'ko', { numeric: true });
        if (nameCmp !== 0) return nameCmp;
        return a.userEmail.localeCompare(b.userEmail, 'ko', { numeric: true });
      }
      if (sort === 'score_desc') return (b.submission?.score ?? -1) - (a.submission?.score ?? -1);
      if (sort === 'score_asc') return (a.submission?.score ?? 101) - (b.submission?.score ?? 101);
      if (sort === 'date_desc') {
        const da = a.submission ? new Date(a.submission.submittedAt).getTime() : 0;
        const db = b.submission ? new Date(b.submission.submittedAt).getTime() : 0;
        return db - da;
      }
      return 0;
    });
    return result;
  };

  // 배정 문제 모달
  const [assignmentModal, setAssignmentModal] = useState<{
    examId: string;
    userName: string;
    questions: AssignedQuestion[] | null;
    isLoading: boolean;
  } | null>(null);

  const openAssignment = async (examId: string, userId: string, userName: string) => {
    setAssignmentModal({ examId, userName, questions: null, isLoading: true });
    try {
      const questions = await submissionsApi.getUserAssignment(examId, userId);
      setAssignmentModal({ examId, userName, questions, isLoading: false });
    } catch {
      setAssignmentModal({ examId, userName, questions: [], isLoading: false });
    }
  };

  useEffect(() => {
    setIsLoading(true);
    examsApi
      .getAllAdmin({ page, limit: PAGE_LIMIT })
      .then((res) => {
        setExams(res.data);
        setTotal(res.total);
        setTotalPages(res.totalPages);
      })
      .catch(() => setError('시험 목록을 불러오는 데 실패했습니다.'))
      .finally(() => setIsLoading(false));
  }, [page]);

  const toggleExam = async (examId: string) => {
    if (expandedExamId === examId) { setExpandedExamId(null); return; }
    setExpandedExamId(examId);
    if (examStatus[examId]) return;
    setLoadingExamId(examId);
    try {
      const data = await submissionsApi.getByExam(examId);
      setExamStatus((prev) => ({ ...prev, [examId]: data }));
    } catch (err) {
      setError(err instanceof ApiError ? err.message : '응시 현황을 불러오는 데 실패했습니다.');
    } finally {
      setLoadingExamId(null);
    }
  };

  const exportToExcel = (examTitle: string, status: ExamSubmissionStatus) => {
    const rows = status.users.map((u) => ({
      이름: u.userName,
      이메일: u.userEmail,
      응시여부: u.submitted ? '응시' : '미응시',
      점수: u.submitted && u.submission?.score !== null ? u.submission?.score : '',
      정답수: u.submitted && u.submission
        ? Math.round(((u.submission.score ?? 0) / 100) * u.submission.totalQuestions)
        : '',
      총문항: u.submitted && u.submission ? u.submission.totalQuestions : '',
      응시일시: u.submitted && u.submission
        ? new Date(u.submission.submittedAt).toLocaleString('ko-KR')
        : '',
      응시횟수: u.attemptCount ?? (u.submitted ? 1 : 0),
      // 실제 시험 부정행위 감지 기록 (대표 기록 기준)
      '화면이탈(회)': u.submission?.leaveCount ?? '',
      '이탈시간(초)': u.submission?.leaveSeconds ?? '',
      '차단된시도(회)': u.submission?.blockedCount ?? '',
    }));

    const ws = XLSX.utils.json_to_sheet(rows);
    ws['!cols'] = [
      { wch: 12 }, { wch: 24 }, { wch: 8 }, { wch: 6 }, { wch: 8 }, { wch: 8 }, { wch: 18 }, { wch: 8 },
      { wch: 11 }, { wch: 11 }, { wch: 13 },
    ];
    const wb = XLSX.utils.book_new();
    XLSX.utils.book_append_sheet(wb, ws, '응시결과'); // 점수는 가장 최근 회차 기준

    // 재응시한 사람이 있으면 회차별 전체 기록 시트를 추가
    const attemptRows = status.users.flatMap((u) =>
      (u.attempts ?? []).map((a) => ({
        이름: u.userName,
        이메일: u.userEmail,
        회차: a.attemptNo,
        점수: a.score ?? '',
        총문항: a.totalQuestions,
        응시일시: new Date(a.submittedAt).toLocaleString('ko-KR'),
        '화면이탈(회)': a.leaveCount ?? '',
        '이탈시간(초)': a.leaveSeconds ?? '',
        '차단된시도(회)': a.blockedCount ?? '',
      })),
    );
    if (status.users.some((u) => (u.attemptCount ?? 0) > 1)) {
      const ws2 = XLSX.utils.json_to_sheet(attemptRows);
      ws2['!cols'] = [{ wch: 12 }, { wch: 24 }, { wch: 6 }, { wch: 6 }, { wch: 8 }, { wch: 18 }, { wch: 11 }, { wch: 11 }, { wch: 13 }];
      XLSX.utils.book_append_sheet(wb, ws2, '회차별기록');
    }
    XLSX.writeFile(wb, `${examTitle}_응시결과.xlsx`);
  };

  const handleReset = async () => {
    if (!resetTarget) return;
    setIsResetting(true);
    try {
      await submissionsApi.reset(resetTarget.submissionId);
      const data = await submissionsApi.getByExam(resetTarget.examId);
      setExamStatus((prev) => ({ ...prev, [resetTarget.examId]: data }));
      setResetTarget(null);
    } catch (err) {
      setError(err instanceof ApiError ? err.message : '재응시 허용 중 오류가 발생했습니다.');
    } finally {
      setIsResetting(false);
    }
  };

  if (isLoading) {
    return (
      <div className="flex min-h-[40vh] items-center justify-center">
        <div className="h-5 w-5 animate-spin rounded-full border-2 border-[#5e6ad2] border-t-transparent" />
      </div>
    );
  }

  return (
    <div>
      <div className="mb-6">
        <h1 className="text-xl font-semibold text-[var(--text-primary)]">응시 결과</h1>
        <p className="mt-0.5 text-sm text-[var(--text-muted)]">
          시험별 응시 현황 확인 및 재응시 허용
        </p>
      </div>

      {error && (
        <div className="mb-4 rounded-md border border-[var(--danger-border)] bg-[var(--danger-bg)] px-3 py-2.5 text-xs text-[var(--danger-text)]">
          {error}
        </div>
      )}

      {isLoading ? (
        <div className="flex items-center justify-center py-16">
          <div className="h-5 w-5 animate-spin rounded-full border-2 border-[#5e6ad2] border-t-transparent" />
        </div>
      ) : exams.length === 0 ? (
        <div className="flex flex-col items-center justify-center rounded-xl border border-dashed border-[var(--border)] py-16 text-center">
          <p className="text-sm text-[var(--text-muted)]">등록된 시험이 없습니다</p>
        </div>
      ) : (
        <div className="flex flex-col gap-2">
          {exams.map((exam) => {
            const isExpanded = expandedExamId === exam.id;
            const status = examStatus[exam.id];
            const isLoadingThis = loadingExamId === exam.id;
            const submittedCount = status ? status.users.filter((u) => u.submitted).length : null;
            const totalAssigned = status ? status.users.length : null;

            return (
              <div
                key={exam.id}
                className="overflow-hidden rounded-lg border border-[var(--border)] bg-[var(--bg-surface)] transition-colors hover:border-[var(--border-hover)]"
              >
                {/* 시험 헤더 */}
                <button
                  onClick={() => toggleExam(exam.id)}
                  className="flex w-full items-center gap-4 px-5 py-4 text-left"
                >
                  <div className="flex h-9 w-9 shrink-0 items-center justify-center rounded-lg bg-[var(--bg-raised)] text-[#5e6ad2]">
                    <svg className="h-4 w-4" viewBox="0 0 16 16" fill="none" stroke="currentColor" strokeWidth="1.5">
                      <path d="M3 2h7l3 3v9a1 1 0 01-1 1H3a1 1 0 01-1-1V3a1 1 0 011-1z" />
                      <path d="M10 2v3h3M5 8h6M5 11h4" strokeLinecap="round" />
                    </svg>
                  </div>
                  <div className="flex-1 min-w-0">
                    <p className="font-medium text-[var(--text-primary)] truncate">{exam.title}</p>
                  </div>
                  <div className="flex items-center gap-3 shrink-0">
                    {submittedCount !== null && totalAssigned !== null ? (
                      <span className="rounded px-2 py-1 text-xs bg-[var(--bg-raised)] text-[var(--text-secondary)]">
                        <span className="text-[var(--text-primary)] font-medium">{submittedCount}</span>
                        <span className="text-[var(--text-faint)]">/{totalAssigned}</span>
                        <span className="ml-1">명 응시</span>
                      </span>
                    ) : (
                      <span className="text-xs text-[var(--text-faint)]">응시 {exam._count?.submissions ?? 0}회</span>
                    )}
                    <svg
                      className={`h-3.5 w-3.5 text-[var(--text-faint)] transition-transform ${isExpanded ? 'rotate-180' : ''}`}
                      viewBox="0 0 16 16" fill="none" stroke="currentColor" strokeWidth="2"
                    >
                      <path d="M4 6l4 4 4-4" strokeLinecap="round" strokeLinejoin="round" />
                    </svg>
                  </div>
                </button>

                {/* 펼쳐진 사용자 목록 */}
                {isExpanded && (
                  <div className="border-t border-[var(--border-subtle)]">
                    {isLoadingThis ? (
                      <div className="flex items-center justify-center py-8">
                        <div className="h-4 w-4 animate-spin rounded-full border-2 border-[#5e6ad2] border-t-transparent" />
                      </div>
                    ) : !status || status.users.length === 0 ? (
                      <p className="py-6 text-center text-sm text-[var(--text-muted)]">
                        할당된 사용자가 없습니다.
                      </p>
                    ) : (
                      <>
                        {/* 요약 바 */}
                        <div className="flex flex-wrap items-center gap-x-5 gap-y-2 border-b border-[var(--border-subtle)] bg-[var(--bg-inset)] px-5 py-2.5">
                          <div className="flex items-center gap-1.5">
                            <span className="h-1.5 w-1.5 rounded-full bg-green-500" />
                            <span className="text-xs text-[var(--text-muted)]">
                              완료 <span className="text-[var(--text-primary)]">{status.users.filter((u) => u.submitted).length}</span>명
                            </span>
                          </div>
                          <div className="flex items-center gap-1.5">
                            <span className="h-1.5 w-1.5 rounded-full bg-[var(--bg-raised)]" />
                            <span className="text-xs text-[var(--text-muted)]">
                              미응시 <span className="text-[var(--text-secondary)]">{status.users.filter((u) => !u.submitted).length}</span>명
                            </span>
                          </div>
                          {status.users.filter((u) => u.submitted).length > 0 && (
                            <div className="text-xs text-[var(--text-muted)]">
                              평균{' '}
                              <span className="font-semibold text-[var(--text-primary)]">
                                {Math.round(
                                  status.users
                                    .filter((u) => u.submitted && u.submission?.score !== null)
                                    .reduce((sum, u) => sum + (u.submission?.score ?? 0), 0) /
                                    status.users.filter((u) => u.submitted).length,
                                )}
                              </span>
                              점
                            </div>
                          )}
                          <div className="ml-auto flex flex-wrap items-center gap-2">
                            <button
                              onClick={() => openStats(exam.id, exam.title)}
                              disabled={!status.users.some((u) => u.submitted)}
                              className="flex items-center gap-1.5 rounded-md border border-[var(--border)] bg-[var(--bg-surface)] px-2.5 py-1 text-xs text-[var(--text-secondary)] hover:bg-[var(--bg-raised)] hover:text-[var(--text-primary)] transition-colors disabled:cursor-not-allowed disabled:opacity-50"
                            >
                              <svg className="h-3 w-3" viewBox="0 0 16 16" fill="none" stroke="currentColor" strokeWidth="1.8">
                                <path d="M3 13V8M8 13V3M13 13v-7" strokeLinecap="round" />
                              </svg>
                              문제별 정답률
                            </button>
                            <button
                              onClick={() => exportToExcel(exam.title, status)}
                              className="flex items-center gap-1.5 rounded-md border border-[var(--border)] bg-[var(--bg-surface)] px-2.5 py-1 text-xs text-[var(--text-secondary)] hover:bg-[var(--bg-raised)] hover:text-[var(--text-primary)] transition-colors"
                            >
                              <svg className="h-3 w-3" viewBox="0 0 16 16" fill="none" stroke="currentColor" strokeWidth="1.8">
                                <path d="M8 2v8M5 7l3 3 3-3" strokeLinecap="round" strokeLinejoin="round" />
                                <path d="M2 12v1a1 1 0 001 1h10a1 1 0 001-1v-1" strokeLinecap="round" />
                              </svg>
                              엑셀 저장
                            </button>
                            <button
                              onClick={() => downloadAllPdf(exam.id, exam.title, status)}
                              disabled={bulkPdf !== null || !status.users.some((u) => u.submitted)}
                              title="응시한 학생 전원의 결과서를 학생별 PDF 파일로 만들어 ZIP 하나로 저장합니다 (재응시한 학생은 최근 회차 기준)"
                              className="flex items-center gap-1.5 rounded-md border border-[var(--border)] bg-[var(--bg-surface)] px-2.5 py-1 text-xs text-[var(--text-secondary)] hover:bg-[var(--bg-raised)] hover:text-[var(--text-primary)] transition-colors disabled:cursor-not-allowed disabled:opacity-50"
                            >
                              <svg className="h-3 w-3" viewBox="0 0 16 16" fill="none" stroke="currentColor" strokeWidth="1.8">
                                <path d="M8 2v8M5 7l3 3 3-3" strokeLinecap="round" strokeLinejoin="round" />
                                <path d="M2 12v1a1 1 0 001 1h10a1 1 0 001-1v-1" strokeLinecap="round" />
                              </svg>
                              {bulkPdf?.examId === exam.id ? `PDF 생성 중 ${bulkPdf.done}/${bulkPdf.total}` : 'PDF 일괄 저장'}
                            </button>
                            <label
                              className="flex cursor-pointer select-none items-center gap-1.5 text-xs text-[var(--text-secondary)]"
                              title="체크하면 PDF의 문제마다 전체 응시자 정답률을 함께 표시합니다 (개별 PDF·일괄 저장 모두 적용)"
                            >
                              <input
                                type="checkbox"
                                checked={pdfWithStats}
                                onChange={(e) => setPdfWithStats(e.target.checked)}
                                className="h-3.5 w-3.5 accent-[#5e6ad2]"
                              />
                              PDF에 정답률 포함
                            </label>
                          </div>
                        </div>

                        {/* 필터/정렬 바 */}
                        <div className="flex items-center gap-2 border-b border-[var(--border-subtle)] bg-[var(--bg-surface)] px-5 py-2">
                          <div className="flex gap-1">
                            {(['all', 'submitted', 'not_submitted'] as const).map((f) => (
                              <button
                                key={f}
                                onClick={() => setFilterMode((prev) => ({ ...prev, [exam.id]: f }))}
                                className={`rounded px-2 py-0.5 text-[11px] transition-colors ${
                                  (filterMode[exam.id] ?? 'all') === f
                                    ? 'bg-[#5e6ad2] text-white'
                                    : 'bg-[var(--bg-raised)] text-[var(--text-muted)] hover:text-[var(--text-primary)]'
                                }`}
                              >
                                {f === 'all' ? '전체' : f === 'submitted' ? '응시' : '미응시'}
                              </button>
                            ))}
                          </div>
                          <select
                            value={sortMode[exam.id] ?? 'name'}
                            onChange={(e) => setSortMode((prev) => ({ ...prev, [exam.id]: e.target.value as SortMode }))}
                            className="ml-auto h-6 rounded border border-[var(--border)] bg-[var(--bg-surface)] px-1.5 text-[11px] text-[var(--text-secondary)] focus:outline-none"
                          >
                            <option value="name">이름순</option>
                            <option value="score_desc">점수 높은순</option>
                            <option value="score_asc">점수 낮은순</option>
                            <option value="date_desc">최근 응시순</option>
                          </select>
                        </div>

                        {/* 사용자별 행 */}
                        <div className="divide-y divide-[var(--border-subtle)]">
                          {getFilteredSorted(exam.id, status.users).map((userStatus: ExamUserStatus) => (
                            <div
                              key={userStatus.userId}
                              className="px-5 py-3.5 flex flex-col md:flex-row md:flex-wrap md:items-center md:gap-3"
                            >
                              {/* 사용자 정보 + 점수 뱃지 (모바일: 한 행, 데스크탑: 좌측) */}
                              <div className="flex flex-1 min-w-0 items-center justify-between gap-3 md:justify-start">
                                <div className="flex items-center gap-3 min-w-0">
                                  <div className="flex h-7 w-7 shrink-0 items-center justify-center rounded-full bg-[var(--bg-raised)] text-xs font-semibold text-[#5e6ad2]">
                                    {userStatus.userName.charAt(0)}
                                  </div>
                                  <div className="min-w-0">
                                    <p className="text-sm font-medium text-[var(--text-primary)] truncate">{userStatus.userName}</p>
                                    <p className="text-xs text-[var(--text-faint)] truncate">{userStatus.userEmail}</p>
                                    {formatIntegrity(userStatus.submission) && (
                                      <p
                                        className="mt-0.5 truncate text-[11px] font-medium text-[var(--danger-text)]"
                                        title="실제 시험 응시 중 감지된 기록 — 결과 보기에서 상세 확인"
                                      >
                                        ⚠ {formatIntegrity(userStatus.submission)}
                                      </p>
                                    )}
                                  </div>
                                </div>

                                {/* 점수 뱃지 — 모바일: 우측 고정 / 데스크탑: 인라인 */}
                                {userStatus.submitted && userStatus.submission ? (
                                  <div className="flex items-center gap-2 shrink-0">
                                    <span className={`rounded px-2 py-0.5 text-sm font-bold ${scoreBadge(userStatus.submission.score)}`}>
                                      {userStatus.submission.score}점
                                    </span>
                                    <span className="hidden sm:inline text-xs text-[var(--text-faint)]">
                                      {Math.round(((userStatus.submission.score ?? 0) / 100) * userStatus.submission.totalQuestions)}
                                      /{userStatus.submission.totalQuestions}
                                    </span>
                                    {(userStatus.attemptCount ?? 1) > 1 && (
                                      <span className="rounded px-1.5 py-0.5 text-[10px] font-medium bg-[rgba(94,106,210,0.1)] text-[#5e6ad2]">
                                        최근 {userStatus.submission.attemptNo ?? userStatus.attemptCount}회차 · 총 {userStatus.attemptCount}회
                                      </span>
                                    )}
                                  </div>
                                ) : (
                                  <span className="rounded px-2 py-0.5 text-xs bg-[var(--bg-raised)] text-[var(--text-faint)] shrink-0">
                                    미응시
                                  </span>
                                )}
                              </div>

                              {/* 액션 영역: 모바일-하단분리 / 데스크탑-우측인라인 */}
                              <div className="mt-2.5 flex flex-wrap items-center gap-1.5 border-t border-[var(--border-subtle)] pt-2.5 md:mt-0 md:gap-2 md:border-t-0 md:pt-0 md:shrink-0">
                                {userStatus.submitted && userStatus.submission ? (
                                  <>
                                    <span className="w-full text-xs text-[var(--text-faint)] md:mr-1 md:w-auto">
                                      {new Date(userStatus.submission.submittedAt).toLocaleDateString('ko-KR', { month: '2-digit', day: '2-digit' })}
                                      {' '}
                                      {new Date(userStatus.submission.submittedAt).toLocaleTimeString('ko-KR', { hour: '2-digit', minute: '2-digit' })}
                                    </span>
                                    {(userStatus.attemptCount ?? 1) > 1 && (
                                      <Button
                                        variant="ghost"
                                        size="sm"
                                        onClick={() => toggleAttempts(`${exam.id}:${userStatus.userId}`)}
                                      >
                                        응시 이력 {expandedAttempts.has(`${exam.id}:${userStatus.userId}`) ? '닫기' : `(${userStatus.attemptCount})`}
                                      </Button>
                                    )}
                                    <Button
                                      variant="ghost"
                                      size="sm"
                                      onClick={() => openAssignment(exam.id, userStatus.userId, userStatus.userName)}
                                    >
                                      문제 목록
                                    </Button>
                                    <Link href={`/submissions/${userStatus.submission.id}`}>
                                      <Button variant="secondary" size="sm">결과 보기</Button>
                                    </Link>
                                    <Button
                                      variant="ghost"
                                      size="sm"
                                      isLoading={pdfBusyId === userStatus.submission.id}
                                      disabled={pdfBusyId !== null}
                                      onClick={() => downloadOnePdf(userStatus.submission!.id, exam.id)}
                                    >
                                      PDF
                                    </Button>
                                    <Button
                                      variant="ghost"
                                      size="sm"
                                      onClick={() =>
                                        setResetTarget({
                                          submissionId: userStatus.submission!.id,
                                          userName: userStatus.userName,
                                          examTitle: exam.title,
                                          examId: exam.id,
                                          attemptNo: userStatus.submission!.attemptNo,
                                          attemptCount: userStatus.attemptCount,
                                        })
                                      }
                                    >
                                      재응시
                                    </Button>
                                  </>
                                ) : (
                                  <Button
                                    variant="ghost"
                                    size="sm"
                                    onClick={() => openAssignment(exam.id, userStatus.userId, userStatus.userName)}
                                  >
                                    문제 목록
                                  </Button>
                                )}
                              </div>

                              {/* 재응시 이력 — 모든 회차의 기록을 확인할 수 있다 (대표 점수는 가장 최근 회차) */}
                              {expandedAttempts.has(`${exam.id}:${userStatus.userId}`) && (userStatus.attempts?.length ?? 0) > 0 && (
                                <div className="mt-2.5 w-full basis-full rounded-lg border border-[var(--border)] bg-[var(--bg-inset)]">
                                  {[...(userStatus.attempts ?? [])].reverse().map((a, i) => (
                                    <div
                                      key={a.id}
                                      className="flex items-center justify-between gap-3 border-b border-[var(--border-subtle)] px-4 py-2 text-xs last:border-0"
                                    >
                                      <div className="flex min-w-0 flex-wrap items-center gap-x-3 gap-y-0.5">
                                        <span className="font-medium text-[var(--text-primary)]">{a.attemptNo}회차</span>
                                        {i === 0 && (
                                          <span className="rounded bg-[rgba(94,106,210,0.1)] px-1.5 py-0.5 text-[10px] font-medium text-[#5e6ad2]">
                                            최근 (대표 점수)
                                          </span>
                                        )}
                                        <span className={`rounded px-1.5 py-0.5 font-bold ${scoreBadge(a.score)}`}>{a.score ?? '-'}점</span>
                                        <span className="text-[var(--text-faint)]">
                                          {new Date(a.submittedAt).toLocaleString('ko-KR', { month: '2-digit', day: '2-digit', hour: '2-digit', minute: '2-digit' })}
                                        </span>
                                        {formatIntegrity(a) && (
                                          <span className="font-medium text-[var(--danger-text)]">⚠ {formatIntegrity(a)}</span>
                                        )}
                                      </div>
                                      <div className="flex shrink-0 items-center gap-1">
                                        <Link href={`/submissions/${a.id}`}>
                                          <Button variant="ghost" size="sm">결과 보기</Button>
                                        </Link>
                                        <Button
                                          variant="ghost"
                                          size="sm"
                                          isLoading={pdfBusyId === a.id}
                                          disabled={pdfBusyId !== null}
                                          onClick={() => downloadOnePdf(a.id, exam.id)}
                                        >
                                          PDF
                                        </Button>
                                      </div>
                                    </div>
                                  ))}
                                </div>
                              )}
                            </div>
                          ))}
                        </div>
                      </>
                    )}
                  </div>
                )}
              </div>
            );
          })}
        </div>
      )}

      {/* 페이지네이션 */}
      {!isLoading && totalPages > 1 && (
        <div className="mt-2 rounded-xl border border-[var(--border)] bg-[var(--bg-surface)]">
          <Pagination
            page={page}
            totalPages={totalPages}
            total={total}
            limit={PAGE_LIMIT}
            onPageChange={(p) => { setPage(p); setExpandedExamId(null); }}
          />
        </div>
      )}

      <Modal
        isOpen={!!resetTarget}
        title="재응시를 허용하시겠습니까?"
        message={
          resetTarget
            ? (resetTarget.attemptCount ?? 1) > 1
              ? `[${resetTarget.examTitle}] 시험에서 ${resetTarget.userName}의 가장 최근 기록(${resetTarget.attemptNo ?? resetTarget.attemptCount}회차)만 삭제됩니다. 이전 회차 기록은 그대로 유지됩니다.`
              : `[${resetTarget.examTitle}] 시험에서 ${resetTarget.userName}의 응시 기록이 삭제되어 재응시가 가능해집니다.`
            : ''
        }
        confirmLabel="재응시 허용"
        onConfirm={handleReset}
        onCancel={() => setResetTarget(null)}
        isLoading={isResetting}
      />

      {/* 배정 문제 목록 모달 */}
      {/* 문제별 정답률 모달 */}
      {statsModal && (() => {
        const stats = statsCache[statsModal.examId];
        const list = stats
          ? [...stats.questions].sort((a, b) =>
              statsSort === 'wrong' ? a.correctRate - b.correctRate || a.order - b.order : a.order - b.order,
            )
          : [];
        const rateColor = (r: number) =>
          r >= 80 ? 'var(--success-text)' : r >= 50 ? 'var(--warning-text)' : 'var(--danger-text)';
        return (
          <div className="fixed inset-0 z-50 flex items-center justify-center p-4">
            <div className="absolute inset-0 bg-black/40" onClick={() => setStatsModal(null)} />
            <div className="relative z-10 flex max-h-[85vh] w-full max-w-3xl flex-col overflow-hidden rounded-xl border border-[var(--border)] bg-[var(--bg-surface)] shadow-2xl">
              <div className="flex items-start justify-between gap-3 border-b border-[var(--border-subtle)] px-5 py-4">
                <div className="min-w-0">
                  <p className="font-semibold text-[var(--text-primary)]">문제별 정답률</p>
                  <p className="mt-0.5 truncate text-xs text-[var(--text-muted)]">
                    {statsModal.examTitle}
                    {stats && ` · 응시자 ${stats.participants}명 기준 (재응시는 최근 회차)`}
                  </p>
                </div>
                <button
                  onClick={() => setStatsModal(null)}
                  className="flex h-7 w-7 shrink-0 items-center justify-center rounded-md text-[var(--text-faint)] hover:bg-[var(--bg-raised)] hover:text-[var(--text-primary)]"
                  aria-label="닫기"
                >
                  <svg className="h-4 w-4" viewBox="0 0 16 16" fill="none" stroke="currentColor" strokeWidth="2">
                    <path d="M4 4l8 8M12 4l-8 8" strokeLinecap="round" />
                  </svg>
                </button>
              </div>

              {stats && (
                <div className="flex flex-wrap items-center gap-2 border-b border-[var(--border-subtle)] bg-[var(--bg-inset)] px-5 py-2">
                  <select
                    value={statsSort}
                    onChange={(e) => setStatsSort(e.target.value as 'wrong' | 'order')}
                    className="h-7 rounded border border-[var(--border)] bg-[var(--bg-surface)] px-1.5 text-xs text-[var(--text-secondary)] focus:outline-none"
                  >
                    <option value="wrong">오답률 높은순</option>
                    <option value="order">문제 순서</option>
                  </select>
                  <span className="text-xs text-[var(--text-faint)]">총 {stats.questions.length}문제</span>
                  <button
                    onClick={() => exportStatsToExcel(statsModal.examTitle, stats)}
                    className="ml-auto flex items-center gap-1.5 rounded-md border border-[var(--border)] bg-[var(--bg-surface)] px-2.5 py-1 text-xs text-[var(--text-secondary)] hover:bg-[var(--bg-raised)] hover:text-[var(--text-primary)] transition-colors"
                  >
                    엑셀 저장
                  </button>
                </div>
              )}

              <div className="overflow-y-auto">
                {statsLoading || !stats ? (
                  <div className="flex items-center justify-center py-12">
                    <div className="h-5 w-5 animate-spin rounded-full border-2 border-[#5e6ad2] border-t-transparent" />
                  </div>
                ) : list.length === 0 ? (
                  <p className="py-12 text-center text-sm text-[var(--text-muted)]">집계할 응시 기록이 없습니다.</p>
                ) : (
                  <div className="divide-y divide-[var(--border-subtle)]">
                    {list.map((q) => (
                      <div key={q.key} className="flex flex-col gap-2 px-5 py-3 sm:flex-row sm:items-center sm:gap-4">
                        <div className="flex min-w-0 flex-1 items-start gap-2.5">
                          <span className="mt-0.5 w-7 shrink-0 text-right text-xs font-medium text-[var(--text-faint)]">{q.order}</span>
                          <p className="line-clamp-2 text-sm text-[var(--text-primary)] break-words" title={q.content}>{q.content}</p>
                        </div>
                        <div className="flex shrink-0 items-center gap-3 pl-9 sm:w-80 sm:pl-0">
                          <div className="h-1.5 flex-1 overflow-hidden rounded-full bg-[var(--bg-raised)]">
                            <div className="h-full rounded-full" style={{ width: `${q.correctRate}%`, background: rateColor(q.correctRate) }} />
                          </div>
                          <div className="w-40 shrink-0 text-right">
                            <p className="text-sm font-semibold" style={{ color: rateColor(q.correctRate) }}>
                              정답률 {q.correctRate}%
                            </p>
                            <p className="whitespace-nowrap text-[11px] text-[var(--text-faint)]">
                              {q.correct}/{q.total}명 · 오답 {q.wrong}{q.unanswered > 0 ? ` · 미응답 ${q.unanswered}` : ''}
                            </p>
                          </div>
                        </div>
                      </div>
                    ))}
                  </div>
                )}
              </div>
            </div>
          </div>
        );
      })()}

      {assignmentModal && (
        <div className="fixed inset-0 z-50 flex items-center justify-center p-4">
          <div
            className="absolute inset-0 bg-black/40"
            onClick={() => setAssignmentModal(null)}
          />
          <div className="relative z-10 flex max-h-[80vh] w-full max-w-2xl flex-col overflow-hidden rounded-xl border border-[var(--border)] bg-[var(--bg-surface)] shadow-2xl">
            {/* 헤더 */}
            <div className="flex items-center justify-between border-b border-[var(--border-subtle)] px-5 py-4">
              <div>
                <p className="font-semibold text-[var(--text-primary)]">
                  배정 문제 목록
                </p>
                <p className="mt-0.5 text-xs text-[var(--text-muted)]">
                  {assignmentModal.userName}
                </p>
              </div>
              <button
                onClick={() => setAssignmentModal(null)}
                className="flex h-7 w-7 items-center justify-center rounded-md text-[var(--text-faint)] hover:bg-[var(--bg-raised)] hover:text-[var(--text-primary)]"
              >
                <svg className="h-4 w-4" viewBox="0 0 16 16" fill="none" stroke="currentColor" strokeWidth="2">
                  <path d="M4 4l8 8M12 4l-8 8" strokeLinecap="round" />
                </svg>
              </button>
            </div>

            {/* 본문 */}
            <div className="overflow-y-auto">
              {assignmentModal.isLoading ? (
                <div className="flex items-center justify-center py-12">
                  <div className="h-5 w-5 animate-spin rounded-full border-2 border-[#5e6ad2] border-t-transparent" />
                </div>
              ) : !assignmentModal.questions || assignmentModal.questions.length === 0 ? (
                <div className="flex flex-col items-center justify-center py-12 text-center">
                  <p className="text-sm text-[var(--text-muted)]">배정된 문제가 없습니다.</p>
                  <p className="mt-1 text-xs text-[var(--text-faint)]">시험 응시 시 문제가 자동으로 배정됩니다.</p>
                </div>
              ) : (
                <div className="divide-y divide-[var(--border-subtle)]">
                  {assignmentModal.questions.map((q) => (
                    <div key={q.id} className="px-5 py-4">
                      {/* 문제 */}
                      <div className="flex gap-3">
                        <span className="mt-0.5 shrink-0 text-xs font-semibold text-[#5e6ad2]">
                          Q{q.order}
                        </span>
                        <p className="text-sm leading-relaxed text-[var(--text-primary)]">
                          {q.content}
                        </p>
                      </div>
                      {/* 선택지 */}
                      <div className="mt-2.5 flex flex-col gap-1.5 pl-6">
                        {q.choices.map((choice) => (
                          <div
                            key={choice.id}
                            className={`flex items-start gap-2 rounded-md px-2.5 py-1.5 text-xs ${
                              choice.isCorrect
                                ? 'bg-[var(--success-bg)] text-[var(--success-text)]'
                                : 'text-[var(--text-secondary)]'
                            }`}
                          >
                            {choice.isCorrect ? (
                              <svg className="mt-0.5 h-3 w-3 shrink-0" viewBox="0 0 16 16" fill="none" stroke="currentColor" strokeWidth="2.5">
                                <path d="M3 8l4 4 6-7" strokeLinecap="round" strokeLinejoin="round" />
                              </svg>
                            ) : (
                              <span className="mt-0.5 h-3 w-3 shrink-0 rounded-full border border-current opacity-30" />
                            )}
                            <span>{choice.content}</span>
                          </div>
                        ))}
                      </div>
                    </div>
                  ))}
                </div>
              )}
            </div>

            {/* 푸터 */}
            <div className="flex justify-end border-t border-[var(--border-subtle)] px-5 py-3">
              <Button size="sm" onClick={() => setAssignmentModal(null)}>닫기</Button>
            </div>
          </div>
        </div>
      )}
    </div>
  );
}
