// app/submissions/[id]/page.tsx
'use client';

import { useEffect, useState } from 'react';
import { useParams } from 'next/navigation';
import Link from 'next/link';
import { submissionsApi } from '@/lib/api/submissions';
import { ExamQuestionStats, SubmissionDetail, IntegrityEventItem } from '@/lib/types';
import { Button } from '@/components/ui/Button';
import { useAuthStore } from '@/lib/store/authStore';
import { downloadResultPdf } from '@/lib/resultPdf';

// 부정행위 감지 기록 종류 → 표시 이름
const INTEGRITY_LABEL: Record<IntegrityEventItem['type'], string> = {
  leave: '화면 이탈',
  're-enter': '재접속 (새로고침·창 닫았다 열기)',
  'fullscreen-exit': '전체화면 해제',
  'multi-monitor': '모니터 2대 이상 감지',
  copy: '복사 시도',
  key: '차단된 단축키',
  contextmenu: '마우스 오른쪽 버튼',
  printscreen: '화면 캡처 키',
};

export default function SubmissionDetailPage() {
  const { id } = useParams<{ id: string }>();
  const [submission, setSubmission] = useState<SubmissionDetail | null>(null);
  const [isLoading, setIsLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const isAdmin = useAuthStore((st) => st.user?.role === 'ADMIN');
  const [pdfBusy, setPdfBusy] = useState(false);
  const [pdfWithStats, setPdfWithStats] = useState(false);
  // 관리자: 이 시험의 문제별 전체 정답률 (문제마다 함께 표시)
  const [stats, setStats] = useState<ExamQuestionStats | null>(null);

  useEffect(() => {
    submissionsApi
      .getById(id)
      .then(setSubmission)
      .catch(() => setError('결과를 불러오는 데 실패했습니다.'))
      .finally(() => setIsLoading(false));
  }, [id]);

  useEffect(() => {
    if (!isAdmin || !submission || submission.resultHidden) return;
    submissionsApi.getQuestionStats(submission.exam.id).then(setStats).catch(() => setStats(null));
  }, [isAdmin, submission]);

  // 브라우저 인쇄(Ctrl+P)로 저장할 때 기본 파일명이 되도록 문서 제목 설정
  useEffect(() => {
    if (!submission || submission.resultHidden) return;
    const prevTitle = document.title;
    const who = submission.user?.name ? `_${submission.user.name}` : '';
    const nth = (submission.attemptCount ?? 1) > 1 && submission.attemptNo ? `_${submission.attemptNo}회차` : '';
    document.title = `${submission.exam.title}${who}${nth}_결과`;
    return () => {
      document.title = prevTitle;
    };
  }, [submission]);

  if (isLoading) {
    return (
      <div className="flex min-h-[40vh] items-center justify-center">
        <div className="h-5 w-5 animate-spin rounded-full border-2 border-[#5e6ad2] border-t-transparent" />
      </div>
    );
  }

  if (error || !submission) {
    return (
      <div className="rounded-md border border-[var(--danger-border)] bg-[var(--danger-bg)] p-3 text-sm text-[var(--danger-text)]">
        {error ?? '결과를 찾을 수 없습니다.'}
      </div>
    );
  }

  const { questionResults, score, totalQuestions, submittedAt, exam, resultHidden, attemptNo, attemptCount, user: student } = submission;

  // 실제시험(REAL_EXAM): 운영진만 결과를 확인할 수 있으므로 점수/정오표 대신 안내만 표시
  if (resultHidden) {
    return (
      <div>
        <div className="mb-6 flex items-start justify-between gap-3">
          <div className="min-w-0 flex-1">
            <p className="text-xs text-[var(--text-muted)] mb-1">
              {new Date(submittedAt).toLocaleString('ko-KR')} 제출
            </p>
            <h1 className="text-xl font-semibold text-[var(--text-primary)] break-words">{exam.title}</h1>
          </div>
          <Link href="/submissions" className="shrink-0">
            <Button variant="ghost" size="sm">← 기록 목록</Button>
          </Link>
        </div>

        <div className="flex flex-col items-center rounded-xl border border-[var(--border)] bg-[var(--bg-surface)] px-6 py-10 text-center">
          <div className="mb-3 flex h-12 w-12 items-center justify-center rounded-full bg-[var(--bg-raised)] text-2xl">🔒</div>
          <p className="text-base font-semibold text-[var(--text-primary)]">제출이 완료되었습니다</p>
          <p className="mt-1.5 max-w-sm text-sm text-[var(--text-muted)]">
            이 시험은 실제 시험으로, 점수와 정오표는 운영진만 확인할 수 있습니다.
          </p>
          <p className="mt-3 text-xs text-[var(--text-faint)]">총 {totalQuestions}문제 제출됨</p>
        </div>

        <div className="mt-8 flex justify-center gap-3">
          <Link href="/">
            <Button variant="secondary">시험 목록</Button>
          </Link>
          <Link href="/submissions">
            <Button variant="ghost">내 기록 보기</Button>
          </Link>
        </div>
      </div>
    );
  }

  const statMap = new Map((stats?.questions ?? []).map((st) => [st.key, st]));
  const correctCount = questionResults.filter((q) => q.isCorrect).length;
  const unansweredCount = questionResults.filter((q) => q.isAnswered === false).length;
  const wrongCount = totalQuestions - correctCount - unansweredCount;
  const finalScore = score ?? Math.round((correctCount / totalQuestions) * 100);
  const scoreColor =
    finalScore >= 80
      ? 'text-[var(--success-text)]'
      : finalScore >= 60
      ? 'text-[var(--warning-text)]'
      : 'text-[var(--danger-text)]';

  // 결과서(PDF) 상단 정보표 — 인쇄할 때만 보인다
  const nthLabel = (attemptCount ?? 1) > 1 && attemptNo ? ` · ${attemptNo}회차 (총 ${attemptCount}회 응시)` : '';
  const info: Array<[string, string]> = [
    ['응시자', student?.name ?? '-'],
    ['학번', student?.studentNumber || '-'],
    ['이메일', student?.email ?? '-'],
    ['과정', student?.courseName || '-'],
    ['응시일시', new Date(submittedAt).toLocaleString('ko-KR')],
    ['시험 구분', `${exam.examType === 'REAL_EXAM' ? '실제 시험' : '모의시험(자기주도학습)'}${nthLabel}`],
    ['점수', `${finalScore}점`],
    ['정오 현황', `정답 ${correctCount} · 오답 ${wrongCount}${unansweredCount > 0 ? ` · 미응답 ${unansweredCount}` : ''} (총 ${totalQuestions}문제)`],
  ];

  return (
    <div>
      {/* 결과서(PDF) 머리말 — 인쇄 전용 */}
      <div className="mb-5 hidden print:block">
        <h1 className="mb-1 text-center text-xl font-bold text-[var(--text-primary)]">시험 결과서</h1>
        <p className="mb-4 text-center text-xs text-[var(--text-muted)]">클라우드스퀘어㈜ 모의시험 사이트</p>
        <table className="w-full table-fixed border-collapse text-xs text-[var(--text-primary)]">
          <tbody>
            <tr>
              <th className="w-[15%] border border-[var(--border)] bg-[var(--bg-raised)] px-2 py-1.5 text-left font-semibold">시험명</th>
              <td colSpan={3} className="border border-[var(--border)] px-2 py-1.5 font-semibold break-words">{exam.title}</td>
            </tr>
            {[0, 2, 4, 6].map((i) => (
              <tr key={i}>
                <th className="w-[15%] border border-[var(--border)] bg-[var(--bg-raised)] px-2 py-1.5 text-left font-semibold">{info[i][0]}</th>
                <td className="w-[35%] border border-[var(--border)] px-2 py-1.5 break-words">{info[i][1]}</td>
                <th className="w-[15%] border border-[var(--border)] bg-[var(--bg-raised)] px-2 py-1.5 text-left font-semibold">{info[i + 1][0]}</th>
                <td className="w-[35%] border border-[var(--border)] px-2 py-1.5 break-words">{info[i + 1][1]}</td>
              </tr>
            ))}
          </tbody>
        </table>
      </div>

      {/* 헤더 */}
      <div className="mb-6 flex items-start justify-between gap-3 print:hidden">
        <div className="min-w-0 flex-1">
          <p className="text-xs text-[var(--text-muted)] mb-1">
            {isAdmin && student ? `${student.name} · ` : ''}
            {(attemptCount ?? 1) > 1 && attemptNo ? `${attemptNo}회차 · ` : ''}
            {new Date(submittedAt).toLocaleString('ko-KR')} 제출
          </p>
          <h1 className="text-xl font-semibold text-[var(--text-primary)] break-words">{exam.title}</h1>
        </div>
        <div className="flex shrink-0 flex-col items-end gap-1.5 sm:flex-row sm:items-center">
          {isAdmin && stats && (
            <label className="flex cursor-pointer select-none items-center gap-1.5 text-xs text-[var(--text-secondary)]">
              <input
                type="checkbox"
                checked={pdfWithStats}
                onChange={(e) => setPdfWithStats(e.target.checked)}
                className="h-3.5 w-3.5 accent-[#5e6ad2]"
              />
              정답률 포함
            </label>
          )}
          {isAdmin && (
            <Button
              variant="secondary"
              size="sm"
              isLoading={pdfBusy}
              disabled={pdfBusy}
              onClick={async () => {
                setPdfBusy(true);
                try {
                  await downloadResultPdf(submission, pdfWithStats && stats ? stats : undefined);
                } catch {
                  window.alert('PDF 생성에 실패했습니다. 잠시 후 다시 시도해 주세요.');
                } finally {
                  setPdfBusy(false);
                }
              }}
            >
              PDF 저장
            </Button>
          )}
          <Link href="/submissions">
            <Button variant="ghost" size="sm">← 기록 목록</Button>
          </Link>
        </div>
      </div>

      {/* 점수 요약 */}
      <div className="mb-6 flex items-center gap-6 rounded-xl border border-[var(--border)] bg-[var(--bg-surface)] px-6 py-5 print:hidden">
        <div>
          <p className="text-xs text-[var(--text-muted)] mb-1">최종 점수</p>
          <p className={`text-5xl font-black ${scoreColor}`}>
            {finalScore}
            <span className="text-xl font-normal text-[var(--text-muted)]">점</span>
          </p>
        </div>
        <div className="h-12 w-px bg-[var(--border)]" />
        <div className="flex flex-col gap-1">
          <div className="flex items-center gap-2 text-sm">
            <span className="h-2 w-2 rounded-full bg-green-500" />
            <span className="text-[var(--text-primary)]">정답 {correctCount}문제</span>
          </div>
          <div className="flex items-center gap-2 text-sm">
            <span className="h-2 w-2 rounded-full bg-red-500" />
            <span className="text-[var(--text-secondary)]">오답 {wrongCount}문제</span>
          </div>
          {unansweredCount > 0 && (
            <div className="flex items-center gap-2 text-sm">
              <span className="h-2 w-2 rounded-full bg-gray-400" />
              <span className="text-[var(--text-faint)]">미응답 {unansweredCount}문제</span>
            </div>
          )}
          <div className="text-xs text-[var(--text-muted)]">총 {totalQuestions}문제</div>
        </div>
      </div>

      {/* 실제 시험 부정행위 감지 기록 — 관리자에게만 */}
      {submission.integrity && exam.examType === 'REAL_EXAM' && (
        <div
          className={`mb-6 rounded-xl border px-5 py-4 ${
            submission.integrity.leaveCount + submission.integrity.blockedCount > 0
              ? 'border-[var(--danger-border)] bg-[var(--danger-bg)]'
              : 'border-[var(--border)] bg-[var(--bg-surface)]'
          }`}
        >
          <div className="flex flex-wrap items-center gap-x-4 gap-y-1">
            <p className="text-sm font-semibold text-[var(--text-primary)]">부정행위 감지 기록</p>
            <span className="text-xs text-[var(--text-secondary)]">
              화면 이탈 <b>{submission.integrity.leaveCount}</b>회 (누적 {submission.integrity.leaveSeconds}초) · 차단된 시도{' '}
              <b>{submission.integrity.blockedCount}</b>회
            </span>
          </div>
          {submission.integrity.events.length === 0 ? (
            <p className="mt-1.5 text-xs text-[var(--text-muted)]">감지된 기록이 없습니다.</p>
          ) : (
            <details className="mt-2">
              <summary className="cursor-pointer text-xs text-[var(--text-muted)] hover:text-[var(--text-primary)]">
                상세 기록 {submission.integrity.events.length}건 보기
              </summary>
              <div className="mt-2 max-h-64 overflow-y-auto rounded-md border border-[var(--border)] bg-[var(--bg-surface)]">
                {submission.integrity.events.map((ev, i) => (
                  <div
                    key={i}
                    className="flex flex-wrap items-center gap-x-3 gap-y-0.5 border-b border-[var(--border-subtle)] px-3 py-1.5 text-xs last:border-0"
                  >
                    <span className="w-16 shrink-0 tabular-nums text-[var(--text-faint)]">
                      {new Date(ev.at).toLocaleTimeString('ko-KR', { hour: '2-digit', minute: '2-digit', second: '2-digit', hour12: false })}
                    </span>
                    <span className="font-medium text-[var(--text-primary)]">{INTEGRITY_LABEL[ev.type] ?? ev.type}</span>
                    {ev.sec !== undefined && <span className="text-[var(--text-muted)]">{ev.sec}초</span>}
                    {ev.detail && <span className="text-[var(--text-muted)]">{ev.detail}</span>}
                  </div>
                ))}
              </div>
            </details>
          )}
        </div>
      )}

      {/* 정답 검수 관련 안내 */}
      <div className="mb-6 rounded-md border border-[var(--warning-border)] bg-[var(--warning-bg)] px-4 py-3 text-xs leading-relaxed text-[var(--warning-text)] print:hidden">
        ⚠ 이 시험 문제는 문제은행에서 무작위로 출제되며, 아직 정답에 대한 전수 검수가 완료되지 않았습니다. 일부 문제는 정답이 잘못 등록되었거나, 네이버클라우드 서비스 사양 변경으로 최신 정답과 달라졌을 수 있습니다.
        실제 자격시험을 준비하실 때는 여기 표시된 정답을 그대로 믿지 마시고 <span className="font-medium">반드시 본인이 직접 정답을 검수</span>하시고, 헷갈리는 문제는{' '}
        <a
          href="https://api.ncloud-docs.com/docs/home"
          target="_blank"
          rel="noopener noreferrer"
          className="font-medium underline underline-offset-2 hover:opacity-80"
        >
          네이버클라우드 API 문서
        </a>
        를 참고해 확인해 주세요.
      </div>

      {/* 정오표 */}
      <div className="mb-2 flex flex-wrap items-center gap-2">
        <h2 className="text-sm font-semibold text-[var(--text-primary)]">문제별 결과</h2>
        <span className="hidden sm:inline text-xs text-[var(--text-faint)] print:hidden">— 정답은 ✓, 내가 선택한 오답은 취소선</span>
        <span className="hidden text-xs text-[var(--text-muted)] print:inline">■ 응시자 선택 · □ 미선택 · ✓ 정답 · ✗ 선택한 오답</span>
        {stats && (
          <span className="ml-auto text-xs text-[var(--text-faint)] print:hidden">
            전체 정답률: 응시자 {stats.participants}명 기준
          </span>
        )}
      </div>
      <div className="flex flex-col gap-2">
        {questionResults.map((qr, idx) => {
          const isMulti = qr.choices.filter((c) => c.isCorrect).length > 1;
          const isUnanswered = qr.isAnswered === false;
          return (
            <div
              key={qr.key}
              className={`break-inside-avoid rounded-lg border px-4 py-4 ${
                isUnanswered
                  ? 'border-[var(--border-subtle)] bg-[var(--bg-surface)]'
                  : qr.isCorrect
                  ? 'border-[var(--success-border)] bg-[var(--success-bg)]'
                  : 'border-[rgba(248,113,113,0.15)] bg-[var(--danger-bg)]'
              }`}
            >
              <div className="mb-3 flex items-start gap-2">
                <span
                  className={`shrink-0 rounded px-1.5 py-0.5 text-[10px] font-bold ${
                    isUnanswered
                      ? 'bg-[var(--bg-raised)] text-[var(--text-faint)]'
                      : qr.isCorrect
                      ? 'bg-green-900/50 text-[var(--success-text)] print:border print:border-[var(--success-border)] print:bg-[var(--success-bg)]'
                      : 'bg-red-900/50 text-[var(--danger-text)] print:border print:border-[var(--danger-border)] print:bg-[var(--danger-bg)]'
                  }`}
                >
                  {isUnanswered ? '미응답' : qr.isCorrect ? '정답' : '오답'}
                </span>
                {isMulti && (
                  <span className="shrink-0 rounded px-1.5 py-0.5 text-[10px] bg-[var(--bg-raised)] text-[#8090d8]">
                    복수정답
                  </span>
                )}
                <p className="text-sm font-medium text-[var(--text-primary)] break-words">
                  Q{idx + 1}. {qr.content}
                </p>
                {statMap.has(qr.key) && (
                  <span
                    className="ml-auto shrink-0 whitespace-nowrap rounded bg-[var(--bg-raised)] px-1.5 py-0.5 text-[10px] font-medium text-[var(--text-secondary)]"
                    title={`전체 응시자 ${statMap.get(qr.key)!.total}명 중 ${statMap.get(qr.key)!.correct}명 정답`}
                  >
                    정답률 {statMap.get(qr.key)!.correctRate}%
                    <span className="hidden sm:inline"> ({statMap.get(qr.key)!.correct}/{statMap.get(qr.key)!.total})</span>
                  </span>
                )}
              </div>
              <div className="flex flex-col gap-1.5 pl-4">
                {qr.choices.map((choice) => {
                  let cls = 'text-sm text-[var(--text-muted)]';
                  let suffix = '';
                  if (choice.isCorrect && choice.isSelected) {
                    cls = 'text-sm font-medium text-[var(--success-text)]';
                    suffix = ' ✓';
                  } else if (choice.isCorrect && !choice.isSelected) {
                    cls = 'text-sm font-medium text-green-600';
                    suffix = isUnanswered ? ' ✓ (정답)' : ' ✓ (정답)';
                  } else if (!choice.isCorrect && choice.isSelected) {
                    cls = 'text-sm text-red-500 line-through';
                    suffix = ' ✗';
                  }
                  return (
                    <p key={choice.id} className={cls}>
                      <span className="hidden print:inline">{choice.isSelected ? '■ ' : '□ '}</span>
                      {choice.content}{suffix}
                    </p>
                  );
                })}
              </div>
            </div>
          );
        })}
      </div>

      <p className="mt-6 hidden text-right text-[10px] text-[var(--text-faint)] print:block">
        출력일시: {new Date().toLocaleString('ko-KR')}
      </p>

      <div className="mt-8 flex justify-center gap-3 print:hidden">
        <Link href="/">
          <Button variant="secondary">시험 목록</Button>
        </Link>
        <Link href="/submissions">
          <Button variant="ghost">내 기록 보기</Button>
        </Link>
      </div>
    </div>
  );
}
