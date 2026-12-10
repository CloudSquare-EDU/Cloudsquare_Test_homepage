// submissionController.ts
// 역할: /submissions 요청 처리

import { Response, NextFunction } from 'express';
import { z } from 'zod';
import { AuthRequest, ErrorCode } from '../types';
import { AppError } from '../middlewares/errorHandler';
import * as submissionService from '../services/submissionService';
import { getAdminUserAssignment } from '../services/userExamAssignmentService';

const submitSchema = z.object({
  examId: z.string().min(1, 'examId가 필요합니다.'),
  // 프론트에서 미응답 문제는 제외하고 전송 — choiceIds는 항상 1개 이상
  answers: z.array(
    z.object({
      questionId: z.string().min(1),
      choiceIds: z.array(z.string().min(1)).min(1),
    }),
  ),
  // 실제 시험 부정행위 감지 기록 (응시 화면이 수집해 보냄)
  integrity: z
    .object({
      leaveCount: z.number().int().min(0).max(100000),
      leaveSeconds: z.number().int().min(0).max(10_000_000),
      blockedCount: z.number().int().min(0).max(100000),
      events: z
        .array(
          z.object({
            type: z.enum(['leave', 're-enter', 'fullscreen-exit', 'multi-monitor', 'copy', 'key', 'contextmenu', 'printscreen']),
            at: z.string().max(40),
            sec: z.number().int().min(0).max(10_000_000).optional(),
            detail: z.string().max(40).optional(),
          }),
        )
        .max(300),
    })
    .optional(),
});

// GET /submissions/check/exam/:examId — 특정 시험의 내 응시 여부 확인 (단건 조회)
export const checkMySubmissionForExam = async (
  req: AuthRequest,
  res: Response,
  next: NextFunction,
): Promise<void> => {
  try {
    if (!req.user) throw new AppError(401, ErrorCode.UNAUTHORIZED, '인증이 필요합니다.');
    const result = await submissionService.checkMySubmissionForExam(
      req.user.userId,
      req.params.examId,
    );
    res.json({ success: true, data: result });
  } catch (err) {
    next(err);
  }
};

export const submitExam = async (
  req: AuthRequest,
  res: Response,
  next: NextFunction,
): Promise<void> => {
  try {
    if (!req.user) throw new AppError(401, ErrorCode.UNAUTHORIZED, '인증이 필요합니다.');
    const input = submitSchema.parse(req.body);
    const result = await submissionService.submitExam({
      userId: req.user.userId,
      ...input,
    });
    res.status(201).json({ success: true, data: result });
  } catch (err) {
    next(err);
  }
};

export const getMySubmissions = async (
  req: AuthRequest,
  res: Response,
  next: NextFunction,
): Promise<void> => {
  try {
    if (!req.user) throw new AppError(401, ErrorCode.UNAUTHORIZED, '인증이 필요합니다.');
    const submissions = await submissionService.getMySubmissions(req.user.userId);
    res.json({ success: true, data: submissions });
  } catch (err) {
    next(err);
  }
};

export const getSubmissionById = async (
  req: AuthRequest,
  res: Response,
  next: NextFunction,
): Promise<void> => {
  try {
    if (!req.user) throw new AppError(401, ErrorCode.UNAUTHORIZED, '인증이 필요합니다.');
    const isAdmin = req.user.role === 'ADMIN';
    const submission = await submissionService.getSubmissionById(
      req.params.id,
      req.user.userId,
      isAdmin,
    );
    res.json({ success: true, data: submission });
  } catch (err) {
    next(err);
  }
};

// GET /submissions/admin/exams/:examId/question-stats — 문제별 정답률 (ADMIN)
export const getExamQuestionStats = async (
  req: AuthRequest,
  res: Response,
  next: NextFunction,
): Promise<void> => {
  try {
    const data = await submissionService.getExamQuestionStats(req.params.examId);
    res.json({ success: true, data });
  } catch (err) {
    next(err);
  }
};

// GET /submissions/admin/exams/:examId — 특정 시험 응시 현황 (ADMIN)
export const getSubmissionsByExam = async (
  req: AuthRequest,
  res: Response,
  next: NextFunction,
): Promise<void> => {
  try {
    const data = await submissionService.getSubmissionsByExam(req.params.examId);
    res.json({ success: true, data });
  } catch (err) {
    console.error('[getSubmissionsByExam] error:', err);
    next(err);
  }
};

// GET /submissions/admin/exams/:examId/users/:userId/assignment — 사용자별 배정 문제 (ADMIN)
export const getUserAssignment = async (
  req: AuthRequest,
  res: Response,
  next: NextFunction,
): Promise<void> => {
  try {
    const { examId, userId } = req.params;
    const attemptParam = parseInt(req.query['attemptNo'] as string);
    const data = await getAdminUserAssignment(
      userId,
      examId,
      Number.isFinite(attemptParam) && attemptParam > 0 ? attemptParam : undefined,
    );
    res.json({ success: true, data });
  } catch (err) {
    next(err);
  }
};

// DELETE /submissions/:id/reset — 재응시 허용 (ADMIN)
export const resetSubmission = async (
  req: AuthRequest,
  res: Response,
  next: NextFunction,
): Promise<void> => {
  try {
    await submissionService.resetSubmission(req.params.id);
    res.json({ success: true, data: { message: '재응시가 허용되었습니다.' } });
  } catch (err) {
    next(err);
  }
};
