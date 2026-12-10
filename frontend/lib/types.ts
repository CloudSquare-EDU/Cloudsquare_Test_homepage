// lib/types.ts
// 역할: Frontend 전반에서 사용하는 타입 정의
// 설계 이유: Backend API 응답 구조와 1:1 대응하는 타입을 중앙 관리

export type Role = 'USER' | 'ADMIN';

// ─── Auth ────────────────────────────────────────────────────
export interface User {
  id: string;
  email: string;
  name: string;
  role: Role;
  mustChangePassword?: boolean;
}

export interface AuthResponse {
  accessToken: string;
  user: User;
}

// ─── Exam ────────────────────────────────────────────────────
export interface ExamSummary {
  id: string;
  title: string;
  description: string | null;
  duration: number;
  questionCount: number | null;
  isPublished?: boolean;
  examType: 'SELF_STUDY' | 'REAL_EXAM';
  canRetake?: boolean; // 자기주도학습 + 과정 재응시 허용일 때 true (수강생 홈 목록에서만 내려옴)
  startDate?: string | null;
  deadline?: string | null;
  createdAt: string;
  course?: { id: string; name: string } | null;
}

export interface Choice {
  id: string;
  content: string;
  order: number;
}

export interface Question {
  id: string;
  content: string;
  order: number;
  answerCount: number; // 정답 선택지 수: 1이면 단답형(radio), 2+이면 선다형(checkbox)
  choices: Choice[];
}

export interface ExamDetail {
  id: string;
  title: string;
  description: string | null;
  duration: number;
  isPublished: boolean;
  examType: 'SELF_STUDY' | 'REAL_EXAM';
  questionBankId: string | null;
  questionCount: number | null;
  questionBank: { id: string; name: string } | null;
  isBankBased: boolean;
  questions: Question[];
}

// ─── Submission ──────────────────────────────────────────────
export interface GradedAnswer {
  questionId: string;
  choiceIds: string[];        // 사용자가 선택한 선택지 ID 목록
  isCorrect: boolean;
  correctChoiceIds: string[]; // 실제 정답 선택지 ID 목록
}

export interface SubmissionResult {
  submissionId: string;
  resultHidden: boolean; // 실제시험(REAL_EXAM)이면 true — 점수/정오표가 응답에 포함되지 않음
  score: number | null;
  totalQuestions: number;
  correctCount: number | null;
  answers: GradedAnswer[];
}

export interface SubmissionSummary {
  id: string;
  score: number | null;
  resultHidden: boolean; // 실제시험(REAL_EXAM) 응시 기록이면 true — score는 항상 null
  totalQuestions: number;
  attemptNo?: number;    // 응시 회차 (재응시 허용 과정에서 1, 2, 3 …)
  canRetake?: boolean;   // checkExamById 응답에서만 — 지금 다시 응시할 수 있는지
  submittedAt: string;
  exam: {
    id: string;
    title: string;
  };
}

// 백엔드에서 문제별로 가공된 응시 결과 (questionResults)
export interface QuestionResult {
  key: string;         // questionId 또는 bankQuestionId
  content: string;     // 문제 내용
  isCorrect: boolean;
  isAnswered: boolean; // 미응답(타이머 만료) 여부
  choices: Array<{
    id: string;
    content: string;
    isCorrect: boolean;  // 정답 여부
    isSelected: boolean; // 사용자 선택 여부
  }>;
}

// 실제 시험 부정행위 감지 기록
export interface IntegrityEventItem {
  type: 'leave' | 're-enter' | 'fullscreen-exit' | 'multi-monitor' | 'copy' | 'key' | 'contextmenu' | 'printscreen';
  at: string;
  sec?: number;
  detail?: string;
}

export interface IntegritySummary {
  leaveCount: number;   // 화면 이탈 횟수 (재접속 포함)
  leaveSeconds: number; // 이탈 시간 합계(초)
  blockedCount: number; // 차단된 시도 횟수
}

export interface SubmissionDetail {
  id: string;
  exam: { id: string; title: string; duration: number; examType?: 'SELF_STUDY' | 'REAL_EXAM' };
  user?: { name: string; email: string; studentNumber: string | null; courseName: string | null }; // 관리자 조회 시 결과서 헤더에 사용
  score: number | null;
  resultHidden: boolean; // 실제시험(REAL_EXAM)이고 본인(비관리자)이 조회한 경우 true — score/questionResults 비공개
  totalQuestions: number;
  attemptNo?: number;     // 이 기록의 응시 회차
  attemptCount?: number;  // 이 시험의 내 전체 응시 횟수
  submittedAt: string;
  questionResults: QuestionResult[];
  integrity?: IntegritySummary & { events: IntegrityEventItem[] }; // 관리자 조회 시에만
}

// 홈 화면용 — 시험 + 응시 여부 통합 타입 (GET /exams/my)
export interface ExamWithSubmission extends ExamSummary {
  submission: {
    id: string;
    score: number | null;
    totalQuestions: number;
    attemptNo?: number;
    attemptCount?: number; // 재응시 포함 전체 응시 횟수 — 대표 기록(id/score)은 가장 최근 회차
    submittedAt: string;
  } | null;
}

// ─── Question Bank ───────────────────────────────────────────
export interface BankChoiceSummary {
  id: string;
  content: string;
  isCorrect: boolean;
  order: number;
}

export interface BankQuestionSummary {
  id: string;
  content: string;
  order: number;
  choices: BankChoiceSummary[];
}

export interface QuestionBankSummary {
  id: string;
  name: string;
  description: string | null;
  createdAt: string;
  _count: { questions: number; exams: number };
}

export interface QuestionBankDetail extends QuestionBankSummary {
  questions: BankQuestionSummary[];
}

// ─── Course ──────────────────────────────────────────────────
export interface CourseSummary {
  id: string;
  name: string;
  description: string | null;
  createdAt: string;
  isArchived: boolean;
  archivedAt: string | null;
  allowRetake: boolean; // 자기주도학습 시험 재응시 허용 여부
  _count: { users: number; exams: number };
}

export interface CourseDetail {
  id: string;
  name: string;
  description: string | null;
  createdAt: string;
  isArchived: boolean;
  archivedAt: string | null;
  allowRetake: boolean;
  users: Array<{ id: string; name: string; email: string; role: Role }>;
  exams: Array<{ id: string; title: string; duration: number; isPublished: boolean }>;
}

// ─── API 응답 공통 래퍼 ──────────────────────────────────────
export interface ApiResponse<T> {
  success: boolean;
  data?: T;
  error?: {
    code: string;
    message: string;
  };
}

// ─── 관리자 시험 목록 ─────────────────────────────────────────
export interface AdminExam extends ExamSummary {
  isPublished: boolean;
  courseId: string | null;
  course: { id: string; name: string } | null;
  questionBankId: string | null;
  questionCount: number | null;
  questionBank: { id: string; name: string; _count: { questions: number } } | null;
  _count: {
    questions: number;
    submissions: number;
  };
}

// ─── 관리자 응시 결과 ─────────────────────────────────────────
// 관리자용: 사용자별 배정 문제
export interface AssignedQuestion {
  order: number;
  id: string;
  content: string;
  choices: Array<{
    id: string;
    content: string;
    isCorrect: boolean;
    order: number;
  }>;
}

// 특정 시험의 사용자별 응시 현황
export interface ExamUserStatus {
  userId: string;
  userName: string;
  userEmail: string;
  submitted: boolean;
  // 대표 기록 = 가장 최근 회차 (점수는 항상 이 값을 기준으로 표시)
  submission: {
    id: string;
    score: number | null;
    totalQuestions: number;
    attemptNo?: number;
    submittedAt: string;
  } & Partial<IntegritySummary> | null;
  // 재응시를 포함한 전체 회차 기록 (오름차순)
  attemptCount?: number;
  attempts?: Array<{
    id: string;
    attemptNo: number;
    score: number | null;
    totalQuestions: number;
    submittedAt: string;
  } & Partial<IntegritySummary>>;
}

// 문제별 정답률 (GET /submissions/admin/exams/:examId/question-stats) — 학생별 최근 회차 기준
export interface QuestionStat {
  key: string;         // questionId 또는 bankQuestionId (QuestionResult.key 와 같음)
  order: number;       // 원래 문제 순서 (문제은행 순서 / 시험 문제 순서)
  content: string;
  total: number;       // 이 문제를 받은 응시자 수
  correct: number;
  wrong: number;
  unanswered: number;
  correctRate: number; // 0~100
}

export interface ExamQuestionStats {
  participants: number; // 응시 완료 인원
  questions: QuestionStat[];
}

export interface ExamSubmissionStatus {
  examId: string;
  examTitle: string;
  users: ExamUserStatus[];
}
