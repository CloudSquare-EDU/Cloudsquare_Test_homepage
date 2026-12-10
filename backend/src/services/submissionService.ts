// submissionService.ts
// 역할: 시험 제출 + 즉시 채점 비즈니스 로직
// 설계 포인트:
//   - 수동 문제 시험: Question/Choice 기반 채점 (기존)
//   - 문제은행 시험: BankQuestion/BankChoice 기반 채점 (신규)
//   - 동일 시험 중복 응시 차단 — 단, 자기주도학습 시험 + 과정의 재응시 허용(allowRetake)일 때는 회차(attemptNo)를 올려 재응시 가능
//   - 재응시는 회차마다 새로 랜덤 추첨하고 이전 회차 기록/문제 세트를 모두 보관 (관리자 reset은 해당 회차만 삭제)

import { Prisma } from '@prisma/client';
import { prisma } from '../lib/prisma';
import { AppError } from '../middlewares/errorHandler';
import { ErrorCode } from '../types';
import { getLatestAttemptNo, isRetakeAllowed, resetAssignment } from './userExamAssignmentService';

interface AnswerInput {
  questionId: string;
  choiceIds: string[]; // 복수 정답 지원 — 단답형이면 길이 1
}

interface IntegrityInput {
  leaveCount: number;
  leaveSeconds: number;
  blockedCount: number;
  events: Array<{ type: string; at: string; sec?: number; detail?: string }>;
}

interface SubmitInput {
  userId: string;
  examId: string;
  answers: AnswerInput[];
  integrity?: IntegrityInput;
}

// 시험 제출 + 즉시 채점
export const submitExam = async (input: SubmitInput) => {
  const { userId, examId, answers, integrity } = input;
  // 부정행위 감지 기록 — 실제 시험에서만 저장 (자기주도학습은 응시 화면에서 수집하지 않음)
  const integrityData = integrity
    ? {
        leaveCount: integrity.leaveCount,
        leaveSeconds: integrity.leaveSeconds,
        blockedCount: integrity.blockedCount,
        integrityLog: integrity.events as Prisma.InputJsonValue,
      }
    : {};

  // 1. 시험 존재 확인
  const exam = await prisma.exam.findUnique({
    where: { id: examId },
    include: {
      questions: { include: { choices: true } },
    },
  });
  if (!exam) throw new AppError(404, ErrorCode.NOT_FOUND, '시험을 찾을 수 없습니다.');

  // 2. 응시 권한 확인: UserExam 직접 할당 OR 과정(course) 기반 접근
  const [directAssignment, user] = await Promise.all([
    prisma.userExam.findUnique({ where: { userId_examId: { userId, examId } } }),
    prisma.user.findUnique({
      where: { id: userId },
      select: { courseId: true, course: { select: { isArchived: true } } },
    }),
  ]);

  // 소속 과정이 보관 처리된 경우 응시 차단
  if (user?.course?.isArchived) {
    throw new AppError(403, ErrorCode.FORBIDDEN, '소속 과정이 보관 처리되어 시험에 응시할 수 없습니다.');
  }

  const hasDirectAccess = !!directAssignment;
  const hasCourseAccess = !!(user?.courseId && exam.courseId && user.courseId === exam.courseId);
  const isBankBased = !!exam.questionBankId;

  // 문제은행 기반 시험은 과정 접근 또는 직접 할당 모두 허용
  if (!hasDirectAccess && !hasCourseAccess) {
    throw new AppError(403, ErrorCode.FORBIDDEN, '이 시험에 대한 응시 권한이 없습니다.');
  }

  // 실제시험(REAL_EXAM)은 채점은 정상적으로 수행하되, 응답에서 점수/정오표를 숨긴다.
  // (운영진만 결과를 확인할 수 있어야 하므로 — 제출 직후 응답에도 노출되면 안 됨)
  const isRealExam = exam.examType === 'REAL_EXAM';

  // 3. 응시 회차 결정 + 중복 응시 차단
  //    - 응시 기록이 없으면 1회차
  //    - 응시 기록이 있으면 "자기주도학습 시험 + 과정 재응시 허용"일 때만 다음 회차로 응시 가능
  //      (실제시험이거나 재응시 불허 과정이면 기존처럼 차단 — 재응시는 관리자가 기록을 초기화해야 가능)
  const latestAttemptNo = await getLatestAttemptNo(userId, examId);
  if (latestAttemptNo > 0 && !(await isRetakeAllowed(userId, examId))) {
    throw new AppError(409, ErrorCode.CONFLICT, '이미 응시한 시험입니다. 재응시하려면 관리자에게 문의하세요.');
  }
  const attemptNo = latestAttemptNo + 1;

  // ── 문제은행 기반 채점 ────────────────────────────────────────
  if (isBankBased) {
    // 사용자에게 배정된 bankQuestionId 목록 확인
    // (이번 회차에 배정된 문제만 — 재응시는 회차마다 새로 추첨된 세트를 사용)
    const assigned = await prisma.userExamQuestion.findMany({
      where: { userId, examId, attemptNo },
      include: {
        bankQuestion: { include: { choices: true } },
      },
    });

    if (assigned.length === 0) {
      throw new AppError(400, ErrorCode.BAD_REQUEST, '배정된 문제가 없습니다. 시험 페이지를 먼저 열어주세요.');
    }

    const totalQuestions = assigned.length;
    // 미응답 허용 (타이머 만료 시 부분 제출 가능)

    // O(1) 조회를 위한 Map 생성 (기존 O(n²) Array.find 루프 제거)
    const assignedMap = new Map(assigned.map((a) => [a.bankQuestionId, a]));

    type BankAnswerRecord = {
      bankQuestionId: string; bankChoiceId: string; isCorrect: boolean;
    };
    const gradedAnswerRecords: BankAnswerRecord[] = [];
    let correctCount = 0;
    const questionResultMap: Record<string, { isCorrect: boolean; correctChoiceIds: string[] }> = {};

    for (const answer of answers) {
      const ueq = assignedMap.get(answer.questionId);
      if (!ueq) {
        throw new AppError(400, ErrorCode.BAD_REQUEST, `배정되지 않은 문제입니다: ${answer.questionId}`);
      }
      const q = ueq.bankQuestion;

      for (const cId of answer.choiceIds) {
        if (!q.choices.some((c) => c.id === cId)) {
          throw new AppError(400, ErrorCode.BAD_REQUEST, `유효하지 않은 선택지: ${cId}`);
        }
      }

      const correctChoiceIds = q.choices.filter((c) => c.isCorrect).map((c) => c.id);
      const selectedSet = new Set(answer.choiceIds);
      const correctSet = new Set(correctChoiceIds);
      const isQuestionCorrect =
        selectedSet.size === correctSet.size && [...correctSet].every((id) => selectedSet.has(id));

      if (isQuestionCorrect) correctCount++;
      questionResultMap[answer.questionId] = { isCorrect: isQuestionCorrect, correctChoiceIds };

      for (const choiceId of answer.choiceIds) {
        gradedAnswerRecords.push({ bankQuestionId: answer.questionId, bankChoiceId: choiceId, isCorrect: isQuestionCorrect });
      }
    }

    const score = Math.round((correctCount / totalQuestions) * 100);

    const submission = await prisma.$transaction(async (tx) => {
      return tx.submission.create({
        data: {
          userId, examId, score, totalQuestions, attemptNo, ...integrityData,
          answers: {
            create: gradedAnswerRecords.map((a) => ({
              bankQuestionId: a.bankQuestionId,
              bankChoiceId: a.bankChoiceId,
              isCorrect: a.isCorrect,
            })),
          },
        },
      });
    });

    if (isRealExam) {
      // 실제시험: 제출은 정상 처리되지만 점수/정오표는 운영진만 확인 가능 (응답에 노출하지 않음)
      return { submissionId: submission.id, resultHidden: true, score: null, totalQuestions, correctCount: null, answers: [] };
    }

    return {
      submissionId: submission.id,
      resultHidden: false,
      score,
      totalQuestions,
      correctCount,
      answers: Object.entries(questionResultMap).map(([questionId, r]) => ({
        questionId,
        choiceIds: gradedAnswerRecords.filter((a) => a.bankQuestionId === questionId).map((a) => a.bankChoiceId),
        isCorrect: r.isCorrect,
        correctChoiceIds: r.correctChoiceIds,
      })),
    };
  }

  // ── 수동 문제 채점 (기존) ──────────────────────────────────────
  const totalQuestions = exam.questions.length;
  // 미응답 허용 (타이머 만료 시 부분 제출 가능)

  // O(1) 조회를 위한 Map 생성
  const questionMap = new Map(exam.questions.map((q) => [q.id, q]));

  type ManualAnswerRecord = { questionId: string; choiceId: string; isCorrect: boolean };
  const gradedAnswerRecords: ManualAnswerRecord[] = [];
  let correctCount = 0;
  const questionResultMap: Record<string, { isCorrect: boolean; correctChoiceIds: string[] }> = {};

  for (const answer of answers) {
    const question = questionMap.get(answer.questionId);
    if (!question) {
      throw new AppError(400, ErrorCode.BAD_REQUEST, `유효하지 않은 questionId: ${answer.questionId}`);
    }
    const choiceSet = new Set(question.choices.map((c) => c.id));
    for (const choiceId of answer.choiceIds) {
      if (!choiceSet.has(choiceId)) {
        throw new AppError(400, ErrorCode.BAD_REQUEST, `유효하지 않은 choiceId: ${choiceId}`);
      }
    }
    const correctChoiceIds = question.choices.filter((c) => c.isCorrect).map((c) => c.id);
    const selectedSet = new Set(answer.choiceIds);
    const correctSet = new Set(correctChoiceIds);
    const isQuestionCorrect =
      selectedSet.size === correctSet.size && [...correctSet].every((id) => selectedSet.has(id));

    if (isQuestionCorrect) correctCount++;
    questionResultMap[answer.questionId] = { isCorrect: isQuestionCorrect, correctChoiceIds };

    for (const choiceId of answer.choiceIds) {
      gradedAnswerRecords.push({ questionId: answer.questionId, choiceId, isCorrect: isQuestionCorrect });
    }
  }

  const score = Math.round((correctCount / totalQuestions) * 100);

  const submission = await prisma.$transaction(async (tx) => {
    return tx.submission.create({
      data: {
        userId, examId, score, totalQuestions, attemptNo, ...integrityData,
        answers: {
          create: gradedAnswerRecords.map((a) => ({
            questionId: a.questionId,
            choiceId: a.choiceId,
            isCorrect: a.isCorrect,
          })),
        },
      },
    });
  });

  const answersByQuestion = new Map<string, string[]>();
  for (const a of gradedAnswerRecords) {
    const ids = answersByQuestion.get(a.questionId) ?? [];
    ids.push(a.choiceId);
    answersByQuestion.set(a.questionId, ids);
  }

  if (isRealExam) {
    // 실제시험: 제출은 정상 처리되지만 점수/정오표는 운영진만 확인 가능 (응답에 노출하지 않음)
    return { submissionId: submission.id, resultHidden: true, score: null, totalQuestions, correctCount: null, answers: [] };
  }

  return {
    submissionId: submission.id,
    resultHidden: false,
    score,
    totalQuestions,
    correctCount,
    answers: Array.from(answersByQuestion.entries()).map(([questionId, choiceIds]) => ({
      questionId,
      choiceIds,
      isCorrect: questionResultMap[questionId]?.isCorrect ?? false,
      correctChoiceIds: questionResultMap[questionId]?.correctChoiceIds ?? [],
    })),
  };
};

// 특정 시험의 내 응시 여부 단일 확인 (기존 getMy() 전체 로드 대체)
// 설계 이유: 시험 응시 페이지 진입 시 기존에는 전체 submission 목록을 내려받아 클라이언트에서 filter했으나,
//   이 엔드포인트로 단건 DB 조회만 수행 → 응시 이력이 많아도 일정한 속도 유지
export const checkMySubmissionForExam = async (userId: string, examId: string) => {
  // 재응시가 있으면 가장 최근 회차의 기록을 돌려준다
  const submission = await prisma.submission.findFirst({
    where: { userId, examId },
    orderBy: [{ attemptNo: 'desc' }, { submittedAt: 'desc' }],
    select: {
      id: true,
      score: true,
      totalQuestions: true,
      attemptNo: true,
      submittedAt: true,
      exam: { select: { id: true, title: true, examType: true } },
    },
  });
  if (!submission) return null;

  // 실제시험(REAL_EXAM)은 본인에게도 점수를 노출하지 않는다 (운영진만 확인 가능)
  const resultHidden = submission.exam.examType === 'REAL_EXAM';
  // 재응시 가능 여부 — 프론트가 "다시 응시" 버튼을 보여줄지 결정하는 데 사용
  const canRetake = await isRetakeAllowed(userId, examId);
  return { ...submission, score: resultHidden ? null : submission.score, resultHidden, canRetake };
};

// 내 응시 목록 조회
export const getMySubmissions = async (userId: string) => {
  const submissions = await prisma.submission.findMany({
    where: { userId },
    orderBy: { submittedAt: 'desc' },
    include: {
      exam: { select: { id: true, title: true, examType: true } },
    },
  });

  // 실제시험(REAL_EXAM)은 본인 응시 기록 목록에서도 점수를 숨긴다 (운영진만 확인 가능)
  return submissions.map((s) => {
    const resultHidden = s.exam.examType === 'REAL_EXAM';
    return { ...s, score: resultHidden ? null : s.score, resultHidden };
  });
};

// 응시 결과 상세 조회
// 설계 포인트: 백엔드에서 answer 레코드를 questionResults 형태로 가공해서 반환
//   → 미응답 문제(타이머 만료 시)도 할당된 문제 순서대로 포함
export const getSubmissionById = async (id: string, userId: string, isAdmin: boolean) => {
  const submission = await prisma.submission.findUnique({
    where: { id },
    include: {
      exam: { select: { id: true, title: true, duration: true, examType: true, course: { select: { name: true } } } },
      user: { select: { name: true, email: true, studentNumber: true, course: { select: { name: true } } } },
      answers: {
        include: {
          question: { include: { choices: { orderBy: { order: 'asc' } } } },
          choice:      { select: { id: true } },
          bankQuestion: { include: { choices: { orderBy: { order: 'asc' } } } },
          bankChoice:   { select: { id: true } },
        },
      },
    },
  });

  if (!submission) throw new AppError(404, ErrorCode.NOT_FOUND, '응시 기록을 찾을 수 없습니다.');

  if (!isAdmin && submission.userId !== userId) {
    throw new AppError(403, ErrorCode.FORBIDDEN, '접근 권한이 없습니다.');
  }

  // 실제시험(REAL_EXAM)은 운영진만 상세 결과(점수·정오표)를 볼 수 있다 — 본인에게도 비공개
  if (!isAdmin && submission.exam.examType === 'REAL_EXAM') {
    return {
      id: submission.id,
      exam: { id: submission.exam.id, title: submission.exam.title, duration: submission.exam.duration, examType: submission.exam.examType },
      score: null,
      totalQuestions: submission.totalQuestions,
      submittedAt: submission.submittedAt,
      questionResults: [],
      resultHidden: true,
    };
  }

  type ChoiceResult = { id: string; content: string; isCorrect: boolean; isSelected: boolean };
  type QuestionResult = { key: string; content: string; isCorrect: boolean; isAnswered: boolean; choices: ChoiceResult[] };

  const questionMap = new Map<string, QuestionResult>();

  for (const answer of submission.answers) {
    const q = answer.question ?? answer.bankQuestion;
    const selectedId = answer.choice?.id ?? answer.bankChoice?.id ?? null;
    const key = answer.questionId ?? answer.bankQuestionId ?? null;

    if (!q || !key) continue;

    if (!questionMap.has(key)) {
      const choices: ChoiceResult[] = (q.choices as Array<{ id: string; content: string; isCorrect: boolean }>).map((ch) => ({
        id: ch.id,
        content: ch.content,
        isCorrect: ch.isCorrect,
        isSelected: false,
      }));
      questionMap.set(key, {
        key,
        content: q.content,
        isCorrect: answer.isCorrect,
        isAnswered: true,
        choices,
      });
    }

    if (selectedId) {
      const qr = questionMap.get(key)!;
      const idx = qr.choices.findIndex((ch) => ch.id === selectedId);
      if (idx !== -1) {
        qr.choices[idx] = { ...qr.choices[idx], isSelected: true };
      }
    }
  }

  // 시험 정보 조회 — 미응답 문제 포함을 위해
  const examDetail = await prisma.exam.findUnique({
    where: { id: submission.examId },
    select: {
      questionBankId: true,
      questions: { include: { choices: { orderBy: { order: 'asc' } } }, orderBy: { order: 'asc' } },
    },
  });

  let orderedKeys: string[] = [];

  if (examDetail?.questionBankId) {
    // 문제은행 기반: 이 수강생에게 배정된 문제 목록 (assignedOrder 순)
    const assigned = await prisma.userExamQuestion.findMany({
      where: { userId: submission.userId, examId: submission.examId, attemptNo: submission.attemptNo },
      include: { bankQuestion: { include: { choices: { orderBy: { order: 'asc' } } } } },
      orderBy: { assignedOrder: 'asc' },
    });

    for (const ueq of assigned) {
      const key = ueq.bankQuestionId;
      orderedKeys.push(key);
      if (!questionMap.has(key)) {
        const q = ueq.bankQuestion;
        questionMap.set(key, {
          key,
          content: q.content,
          isCorrect: false,
          isAnswered: false,
          choices: q.choices.map((ch) => ({
            id: ch.id,
            content: ch.content,
            isCorrect: ch.isCorrect,
            isSelected: false,
          })),
        });
      }
    }
  } else if (examDetail?.questions) {
    // 수동 문제 시험: 시험에 포함된 전체 문제
    for (const q of examDetail.questions) {
      orderedKeys.push(q.id);
      if (!questionMap.has(q.id)) {
        questionMap.set(q.id, {
          key: q.id,
          content: q.content,
          isCorrect: false,
          isAnswered: false,
          choices: q.choices.map((ch) => ({
            id: ch.id,
            content: ch.content,
            isCorrect: ch.isCorrect,
            isSelected: false,
          })),
        });
      }
    }
  }

  // orderedKeys 순서대로 결과 반환 (순서 정보가 없으면 삽입 순서 유지)
  const questionResults = orderedKeys.length > 0
    ? orderedKeys.map((k) => questionMap.get(k)!).filter(Boolean)
    : Array.from(questionMap.values());

  const attemptCount = await prisma.submission.count({
    where: { userId: submission.userId, examId: submission.examId },
  });

  return {
    id: submission.id,
    exam: { id: submission.exam.id, title: submission.exam.title, duration: submission.exam.duration, examType: submission.exam.examType },
    // 결과서(PDF) 헤더용 — 응시자 정보와 과정명 (사용자 과정 우선, 없으면 시험의 과정)
    user: {
      name: submission.user.name,
      email: submission.user.email,
      studentNumber: submission.user.studentNumber,
      courseName: submission.user.course?.name ?? submission.exam.course?.name ?? null,
    },
    score: submission.score,
    totalQuestions: submission.totalQuestions,
    attemptNo: submission.attemptNo,
    attemptCount,
    submittedAt: submission.submittedAt,
    questionResults,
    resultHidden: false,
    // 부정행위 감지 기록 — 관리자에게만
    integrity: isAdmin
      ? {
          leaveCount: submission.leaveCount,
          leaveSeconds: submission.leaveSeconds,
          blockedCount: submission.blockedCount,
          events: (submission.integrityLog ?? []) as Array<{ type: string; at: string; sec?: number; detail?: string }>,
        }
      : undefined,
  };
};

// 특정 시험의 응시 현황 조회 (ADMIN)
// 설계 포인트:
//   - UserExam 직접 할당 사용자 + 과정(course) 기반 사용자 모두 포함
//   - 응시한 사용자는 미할당이더라도 목록에 표시 (edge case 대응)
export const getSubmissionsByExam = async (examId: string) => {
  const exam = await prisma.exam.findUnique({
    where: { id: examId },
    select: { id: true, title: true, duration: true, courseId: true },
  });
  if (!exam) throw new AppError(404, ErrorCode.NOT_FOUND, '시험을 찾을 수 없습니다.');

  // 1) 직접 할당된 사용자
  const directAssignments = await prisma.userExam.findMany({
    where: { examId },
    include: { user: { select: { id: true, name: true, email: true } } },
  });

  // 2) 과정 기반 사용자 (exam.courseId가 있으면 해당 과정에 속한 USER 역할 계정)
  const courseUsers =
    exam.courseId
      ? await prisma.user.findMany({
          where: { courseId: exam.courseId, role: 'USER' },
          select: { id: true, name: true, email: true },
        })
      : [];

  // 3) 이 시험의 제출 목록 (응시한 사람은 무조건 표시)
  // 주의: Prisma에서 include + select 동시 사용 불가 → select만 사용
  const submissions = await prisma.submission.findMany({
    where: { examId },
    orderBy: [{ attemptNo: 'asc' }, { submittedAt: 'asc' }],
    select: {
      id: true,
      userId: true,
      score: true,
      totalQuestions: true,
      attemptNo: true,
      submittedAt: true,
      leaveCount: true,
      leaveSeconds: true,
      blockedCount: true,
      user: { select: { id: true, name: true, email: true } },
    },
  });

  // 4) 사용자 목록 통합 (중복 제거 — userId 기준)
  const userMap = new Map<string, { id: string; name: string; email: string }>();

  for (const a of directAssignments) {
    userMap.set(a.user.id, a.user);
  }
  for (const u of courseUsers) {
    userMap.set(u.id, u);
  }
  // 응시한 사람은 할당 여부와 무관하게 포함
  for (const s of submissions) {
    if (!userMap.has(s.userId)) {
      userMap.set(s.userId, s.user);
    }
  }

  // 사용자별 제출 목록 (회차 오름차순) — 재응시가 있으면 여러 건
  const submissionsByUser = new Map<string, typeof submissions>();
  for (const s of submissions) {
    const list = submissionsByUser.get(s.userId) ?? [];
    list.push(s);
    submissionsByUser.set(s.userId, list);
  }

  const users = Array.from(userMap.values()).map((u) => {
    const userSubs = submissionsByUser.get(u.id) ?? [];
    const sub = userSubs.length > 0 ? userSubs[userSubs.length - 1] : null; // 가장 최근 회차
    return {
      userId: u.id,
      userName: u.name,
      userEmail: u.email,
      submitted: !!sub,
      // 대표 기록 = 가장 최근 회차 (기존 화면/대시보드 집계와 호환)
      submission: sub
        ? {
            id: sub.id,
            score: sub.score,
            totalQuestions: sub.totalQuestions,
            attemptNo: sub.attemptNo,
            submittedAt: sub.submittedAt,
            leaveCount: sub.leaveCount,
            leaveSeconds: sub.leaveSeconds,
            blockedCount: sub.blockedCount,
          }
        : null,
      // 전체 회차 기록 (재응시한 경우 이전 회차도 확인 가능)
      attemptCount: userSubs.length,
      attempts: userSubs.map((s) => ({
        id: s.id,
        attemptNo: s.attemptNo,
        score: s.score,
        totalQuestions: s.totalQuestions,
        submittedAt: s.submittedAt,
        leaveCount: s.leaveCount,
        leaveSeconds: s.leaveSeconds,
        blockedCount: s.blockedCount,
      })),
    };
  });

  // 응시 완료한 사람 → 미응시 사람 순으로 정렬
  users.sort((a, b) => {
    if (a.submitted && !b.submitted) return -1;
    if (!a.submitted && b.submitted) return 1;
    return a.userName.localeCompare(b.userName, 'ko', { numeric: true });
  });

  return { exam, users };
};

// 관리자: 재응시 허용 — submission 삭제 + 문제은행 배정 초기화
export const resetSubmission = async (submissionId: string) => {
  const submission = await prisma.submission.findUnique({ where: { id: submissionId } });
  if (!submission) throw new AppError(404, ErrorCode.NOT_FOUND, '응시 기록을 찾을 수 없습니다.');

  await prisma.$transaction(async (tx) => {
    // Answer 삭제 → Submission 삭제
    await tx.answer.deleteMany({ where: { submissionId } });
    await tx.submission.delete({ where: { id: submissionId } });
  });

  // 문제은행 배정 초기화 — 삭제한 응시 회차의 배정만 지운다 (다른 회차 기록은 보존)
  // (다음 응시 시 새 문제 랜덤 배정)
  await resetAssignment(submission.userId, submission.examId, submission.attemptNo);
};

// 문제별 정답률 (ADMIN) — 학생별 대표 기록(가장 최근 회차) 기준
// 문제은행 시험은 학생마다 실제로 출제된 문제만 집계하므로 문제마다 응시 인원(total)이 다를 수 있다
export const getExamQuestionStats = async (examId: string) => {
  const exam = await prisma.exam.findUnique({
    where: { id: examId },
    select: {
      questionBankId: true,
      questions: { select: { id: true, content: true, order: true }, orderBy: { order: 'asc' } },
    },
  });
  if (!exam) throw new AppError(404, ErrorCode.NOT_FOUND, '시험을 찾을 수 없습니다.');

  const submissions = await prisma.submission.findMany({
    where: { examId },
    orderBy: { attemptNo: 'desc' },
    select: {
      userId: true,
      attemptNo: true,
      answers: { select: { questionId: true, bankQuestionId: true, isCorrect: true } },
    },
  });
  const latest = new Map<string, (typeof submissions)[number]>();
  for (const s of submissions) if (!latest.has(s.userId)) latest.set(s.userId, s);

  // 문제은행 시험: 학생별(최근 회차) 출제 문제 목록
  const assignedByUser = new Map<string, string[]>();
  if (exam.questionBankId) {
    const rows = await prisma.userExamQuestion.findMany({
      where: { examId, userId: { in: [...latest.keys()] } },
      select: { userId: true, attemptNo: true, bankQuestionId: true },
    });
    for (const r of rows) {
      if (latest.get(r.userId)?.attemptNo !== r.attemptNo) continue;
      const list = assignedByUser.get(r.userId) ?? [];
      list.push(r.bankQuestionId);
      assignedByUser.set(r.userId, list);
    }
  }
  const manualIds = exam.questions.map((q) => q.id);

  const stats = new Map<string, { total: number; correct: number; answered: number }>();
  for (const [userId, s] of latest) {
    // 응답한 문제 → 정답 여부 (복수 선택은 보기마다 행이 있으므로 하나라도 정답이면 정답)
    const result = new Map<string, boolean>();
    for (const a of s.answers) {
      const key = a.questionId ?? a.bankQuestionId;
      if (!key) continue;
      result.set(key, (result.get(key) ?? false) || a.isCorrect);
    }
    const keys = exam.questionBankId ? assignedByUser.get(userId) ?? [...result.keys()] : manualIds;
    for (const key of keys) {
      const st = stats.get(key) ?? { total: 0, correct: 0, answered: 0 };
      st.total++;
      if (result.has(key)) st.answered++;
      if (result.get(key)) st.correct++;
      stats.set(key, st);
    }
  }

  // 문제 내용 + 원래 순서(문제은행 순서 / 시험 문제 순서)
  const contents = exam.questionBankId
    ? await prisma.bankQuestion.findMany({
        where: { id: { in: [...stats.keys()] } },
        select: { id: true, content: true, order: true },
        orderBy: { order: 'asc' },
      })
    : exam.questions;

  return {
    participants: latest.size,
    questions: contents
      .filter((q) => stats.has(q.id))
      .map((q, idx) => {
        const st = stats.get(q.id)!;
        return {
          key: q.id,
          order: idx + 1,
          content: q.content,
          total: st.total,
          correct: st.correct,
          wrong: st.answered - st.correct,
          unanswered: st.total - st.answered,
          correctRate: st.total > 0 ? Math.round((st.correct / st.total) * 100) : 0,
        };
      }),
  };
};
