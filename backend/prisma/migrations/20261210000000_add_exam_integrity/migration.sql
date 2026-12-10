-- 실제 시험 부정행위 감지 기록 (응시 화면에서 수집해 제출 시 함께 저장)
-- 기존 응시 기록은 모두 0 / NULL (기록 없음)
ALTER TABLE "submissions" ADD COLUMN "leaveCount" INTEGER NOT NULL DEFAULT 0;
ALTER TABLE "submissions" ADD COLUMN "leaveSeconds" INTEGER NOT NULL DEFAULT 0;
ALTER TABLE "submissions" ADD COLUMN "blockedCount" INTEGER NOT NULL DEFAULT 0;
ALTER TABLE "submissions" ADD COLUMN "integrityLog" JSONB;
