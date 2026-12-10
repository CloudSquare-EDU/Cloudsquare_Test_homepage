// examService.ts
// 역할: 시험 관련 비즈니스 로직
// 설계 포인트: getExamById 응답에서 Choice.isCorrect를 제외하여 정답 노출 방지

import { prisma } from '../lib/prisma';
import { AppError } from '../middlewares/errorHandler';
import { ErrorCode } from '../types';
import { getLatestAttemptNo, getOrCreateAssignment, isRetakeAllowed } from './userExamAssignmentService';

interface CreateExamInput {
  title: string;
  description?: string;
  duration: number;
  examType?: 'SELF_STUDY' | 'REAL_EXAM';
  questionBankId?: string;
  questionCount?: number;
  startDate?: Date | null;
  deadline?: Date | null;
}

interface UpdateExamInput {
  title?: string;
  description?: string;
  duration?: number;
  examType?: 'SELF_STUDY' | 'REAL_EXAM';
  questionBankId?: string | null;
  questionCount?: number | null;
  startDate?: Date | null;
  deadline?: Date | null;
}

// 해당 사용자에게 할당된 시험 목록 조회 (USER용)
// 1) 직접 UserExam 매핑된 시험
// 2) 사용자가 속한 과정의 시험
// 두 경우 모두 포함 (중복 제거)
export const getAssignedExamsForUser = async (userId: string) => {
  const user = await prisma.user.findUnique({
    where: { id: userId },
    select: { courseId: true, course: { select: { isArchived: true, allowRetake: true } } },
  });

  // 소속 과정이 보관 처리된 경우 시험 목록을 아예 내려주지 않음 (응시/조회 모두 차단)
  if (user?.course?.isArchived) {
    return [];
  }

  // UserExam 직접 매핑
  const directMappings = await prisma.userExam.findMany({
    where: { userId },
    include: {
      exam: {
        include: {
          _count: { select: { questions: true } },
          course: { select: { id: true, name: true, allowRetake: true } },
        },
      },
    },
    orderBy: { createdAt: 'desc' },
  });

  const directExamIds = new Set(directMappings.map((m) => m.examId));

  // 과정 기반 시험 (직접 매핑된 것 제외)
  const courseExams = user?.courseId
    ? await prisma.exam.findMany({
        where: {
          courseId: user.courseId,
          id: { notIn: [...directExamIds] },
        },
        include: {
          _count: { select: { questions: true } },
          course: { select: { id: true, name: true, allowRetake: true } },
        },
        orderBy: { createdAt: 'desc' },
      })
    : [];

  const toDto = (exam: {
    id: string; title: string; description: string | null; duration: number;
    createdAt: Date; startDate: Date | null; deadline: Date | null;
    examType: string;
    _count: { questions: number };
    course: { id: string; name: string; allowRetake: boolean } | null;
    questionCount?: number | null;
  }) => ({
    id: exam.id,
    title: exam.title,
    description: exam.description,
    duration: exam.duration,
    questionCount: exam.questionCount ?? exam._count.questions,
    startDate: exam.startDate,
    deadline: exam.deadline,
    createdAt: exam.createdAt,
    examType: exam.examType,
    course: exam.course,
    // 재응시 가능 여부: 자기주도학습 시험 + 과정의 allowRetake (시험에 과정이 없으면 사용자의 과정 기준)
    canRetake:
      exam.examType === 'SELF_STUDY' &&
      (exam.course?.allowRetake ?? user?.course?.allowRetake) === true,
  });

  return [
    ...directMappings.map((m) => toDto(m.exam)),
    ...courseExams.map(toDto),
  ];
};

// 사용자 시험 목록 + 응시 여부 통합 조회 (USER 홈 화면용)
// 설계 이유: 기존에는 프론트에서 /exams + /submissions 두 번 호출했으나,
//   DB 쿼리를 서버에서 Promise.all로 병렬 실행 후 합쳐서 한 번에 내려줌 (왕복 1회 감소)
export const getAssignedExamsWithSubmissions = async (userId: string) => {
  const [exams, submissions] = await Promise.all([
    getAssignedExamsForUser(userId),
    prisma.submission.findMany({
      where: { userId },
      orderBy: [{ attemptNo: 'asc' }, { submittedAt: 'asc' }],
      select: { id: true, examId: true, score: true, totalQuestions: true, attemptNo: true, submittedAt: true },
    }),
  ]);

  // 재응시가 있으면 가장 최근 회차(마지막)를 대표 기록으로 사용하고, 응시 횟수도 함께 내려준다
  const subMap = new Map(submissions.map((s) => [s.examId, s]));
  const attemptCountMap = new Map<string, number>();
  for (const s of submissions) attemptCountMap.set(s.examId, (attemptCountMap.get(s.examId) ?? 0) + 1);
  return exams.map((exam) => {
    const sub = subMap.get(exam.id);
    if (!sub) return { ...exam, submission: null };
    // 실제시험(REAL_EXAM)은 수강생 홈 화면에서도 점수를 노출하지 않는다 (운영진만 확인)
    const resultHidden = exam.examType === 'REAL_EXAM';
    return {
      ...exam,
      submission: {
        id: sub.id,
        score: resultHidden ? null : sub.score,
        totalQuestions: sub.totalQuestions,
        attemptNo: sub.attemptNo,
        attemptCount: attemptCountMap.get(exam.id) ?? 1,
        submittedAt: sub.submittedAt,
      },
    };
  });
};

// 전체 시험 목록 (ADMIN용) — 과정 + 문제은행 정보 포함
export const getAllExams = async (params: {
  page?: number;
  limit?: number;
  search?: string;
} = {}) => {
  const page = Math.max(1, params.page ?? 1);
  const limit = Math.min(100, Math.max(1, params.limit ?? 20));
  const skip = (page - 1) * limit;

  // 보관된 과정에 속한 시험은 관리자 목록에서 기본적으로 숨긴다.
  const archivedFilter = { OR: [{ courseId: null }, { course: { isArchived: false } }] };
  const searchFilter = params.search
    ? { title: { contains: params.search, mode: 'insensitive' as const } }
    : null;
  const where = searchFilter ? { AND: [archivedFilter, searchFilter] } : archivedFilter;

  const [total, exams] = await Promise.all([
    prisma.exam.count({ where }),
    prisma.exam.findMany({
      where,
      skip,
      take: limit,
      orderBy: { title: 'asc' },
      include: {
        _count: { select: { questions: true, submissions: true } },
        course: { select: { id: true, name: true, allowRetake: true } },
        questionBank: { select: { id: true, name: true, _count: { select: { questions: true } } } },
      },
    }),
  ]);

  return {
    data: exams,
    total,
    page,
    limit,
    totalPages: Math.ceil(total / limit),
  };
};

// 시험 상세 + 문제 조회
// 설계 포인트:
//   - isCorrect는 DB에서 조회하되 클라이언트에는 노출하지 않음 (정답 노출 방지)
//   - 문제은행 시험: userId가 주어지면 배정된 문제를 assignment 서비스에서 가져옴
//   - 수동 문제 시험: 기존 방식 유지
// opts.retake: 재응시 시작 — 다음 회차로 새 문제를 추첨해서 내려준다 (자기주도학습 + 과정 allowRetake 일 때만)
// 실제 시험: 학생마다 보기 순서를 섞는다 — userId + 문제 id 로 순서를 정해 새로고침해도 같은 순서 유지
const seededShuffle = <T>(arr: T[], seed: string): T[] => {
  let h = 2166136261;
  for (let i = 0; i < seed.length; i++) {
    h ^= seed.charCodeAt(i);
    h = Math.imul(h, 16777619);
  }
  h = h || 1;
  const rand = () => {
    h ^= h << 13;
    h ^= h >>> 17;
    h ^= h << 5;
    return (h >>> 0) / 4294967296;
  };
  const out = [...arr];
  for (let i = out.length - 1; i > 0; i--) {
    const j = Math.floor(rand() * (i + 1));
    [out[i], out[j]] = [out[j], out[i]];
  }
  return out;
};

const shuffleChoicesFor = <Q extends { id: string; choices: unknown[] }>(questions: Q[], userId: string): Q[] =>
  questions.map((q) => ({ ...q, choices: seededShuffle(q.choices, `${userId}:${q.id}`) }) as Q);

export const getExamById = async (id: string, userId?: string, opts: { retake?: boolean } = {}) => {
  const exam = await prisma.exam.findUnique({
    where: { id },
    include: {
      questions: {
        orderBy: { order: 'asc' },
        include: {
          choices: { orderBy: { order: 'asc' } },
        },
      },
      questionBank: { select: { id: true, name: true } },
    },
  });

  if (!exam) {
    throw new AppError(404, ErrorCode.NOT_FOUND, '시험을 찾을 수 없습니다.');
  }

  // 소속 과정이 보관 처리된 경우 시험 조회 자체를 차단 (userId가 있을 때만 — 관리자는 제외)
  if (userId) {
    const requester = await prisma.user.findUnique({
      where: { id: userId },
      select: { course: { select: { isArchived: true } } },
    });
    if (requester?.course?.isArchived) {
      throw new AppError(403, ErrorCode.FORBIDDEN, '소속 과정이 보관 처리되어 시험에 접근할 수 없습니다.');
    }
  }

  // 시작일/마감일 체크 (userId가 있을 때만 — 관리자는 제외)
  if (userId && exam.startDate && new Date() < exam.startDate) {
    throw new AppError(403, ErrorCode.FORBIDDEN, '아직 응시 시작 전인 시험입니다.');
  }
  if (userId && exam.deadline && new Date() > exam.deadline) {
    throw new AppError(403, ErrorCode.FORBIDDEN, '응시 기간이 종료된 시험입니다.');
  }

  // 재응시 시작 요청이면 허용 여부를 검증하고 새 회차 번호를 정한다 (첫 응시 전이면 일반 응시와 동일)
  let retakeAttemptNo: number | undefined;
  if (opts.retake && userId) {
    const latestAttemptNo = await getLatestAttemptNo(userId, id);
    if (latestAttemptNo > 0) {
      if (!(await isRetakeAllowed(userId, id))) {
        throw new AppError(403, ErrorCode.FORBIDDEN, '이 시험은 재응시할 수 없습니다. 관리자에게 문의해주세요.');
      }
      retakeAttemptNo = latestAttemptNo + 1;
    }
  }

  // 문제은행 기반 시험: userId가 있으면 배정 문제 로드
  if (exam.questionBankId && userId) {
    const assignedQuestions = await getOrCreateAssignment(userId, id, retakeAttemptNo);
    return {
      id: exam.id,
      title: exam.title,
      description: exam.description,
      duration: exam.duration,
      isPublished: exam.isPublished,
      examType: exam.examType,
      courseId: exam.courseId,
      questionBankId: exam.questionBankId,
      questionCount: exam.questionCount,
      startDate: exam.startDate,
      deadline: exam.deadline,
      questionBank: exam.questionBank,
      questions:
        exam.examType === 'REAL_EXAM'
          ? shuffleChoicesFor(assignedQuestions ?? [], userId)
          : assignedQuestions ?? [],
      isBankBased: true,
    };
  }

  // 수동 문제 시험 (기존 방식)
  const manualQuestions = exam.questions.map((q) => ({
    ...q,
    answerCount: q.choices.filter((c) => c.isCorrect).length,
    choices: q.choices.map(({ isCorrect: _removed, ...rest }) => rest),
  }));
  return {
    ...exam,
    startDate: exam.startDate,
    deadline: exam.deadline,
    isBankBased: false,
    questions:
      userId && exam.examType === 'REAL_EXAM' ? shuffleChoicesFor(manualQuestions, userId) : manualQuestions,
  };
};

// 시험 생성 (ADMIN)
export const createExam = async (input: CreateExamInput) => {
  return prisma.exam.create({
    data: {
      title: input.title,
      description: input.description,
      duration: input.duration,
      examType: input.examType ?? 'SELF_STUDY',
      questionBankId: input.questionBankId ?? null,
      questionCount: input.questionCount ?? null,
      startDate: input.startDate ?? null,
      deadline: input.deadline ?? null,
    },
  });
};

// 시험 수정 (ADMIN)
export const updateExam = async (id: string, input: UpdateExamInput) => {
  const exam = await prisma.exam.findUnique({ where: { id } });
  if (!exam) throw new AppError(404, ErrorCode.NOT_FOUND, '시험을 찾을 수 없습니다.');

  return prisma.exam.update({ where: { id }, data: input });
};

// 시험 삭제 (ADMIN)
// 설계 이유: Answer 테이블이 Question/Choice를 FK 참조하지만 Cascade가 없어서
//   단순 exam.delete() 시 FK 위반 에러 발생.
//   트랜잭션으로 삭제 순서를 직접 제어하여 해결.
export const deleteExam = async (id: string) => {
  const exam = await prisma.exam.findUnique({ where: { id } });
  if (!exam) throw new AppError(404, ErrorCode.NOT_FOUND, '시험을 찾을 수 없습니다.');

  await prisma.$transaction(async (tx) => {
    // 1. 이 시험의 Submission ID 목록 조회
    const submissions = await tx.submission.findMany({
      where: { examId: id },
      select: { id: true },
    });
    const submissionIds = submissions.map((s) => s.id);

    // 2. Answer 삭제 (Submission FK + Question FK 모두 해소)
    if (submissionIds.length > 0) {
      await tx.answer.deleteMany({ where: { submissionId: { in: submissionIds } } });
    }

    // 3. Submission 삭제
    await tx.submission.deleteMany({ where: { examId: id } });

    // 4. UserExam 매핑 삭제
    await tx.userExam.deleteMany({ where: { examId: id } });

    // 5. 이 시험의 Question ID 목록 조회 후 Choice 삭제
    const questions = await tx.question.findMany({
      where: { examId: id },
      select: { id: true },
    });
    const questionIds = questions.map((q) => q.id);

    if (questionIds.length > 0) {
      await tx.choice.deleteMany({ where: { questionId: { in: questionIds } } });
    }

    // 6. Question 삭제
    await tx.question.deleteMany({ where: { examId: id } });

    // 7. Exam 삭제
    await tx.exam.delete({ where: { id } });
  });
};

