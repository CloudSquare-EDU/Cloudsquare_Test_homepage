// app/admin/users/page.tsx
'use client';

import { useEffect, useState, useRef, FormEvent } from 'react';
import * as XLSX from 'xlsx';
import { usersApi, UserSummary, BulkUserInput, BulkUserResult, ExistingUserInfo } from '@/lib/api/users';
import { coursesApi } from '@/lib/api/courses';
import { CourseSummary } from '@/lib/types';
import { Button } from '@/components/ui/Button';
import { Input } from '@/components/ui/Input';
import { Modal } from '@/components/ui/Modal';
import { Pagination } from '@/components/ui/Pagination';
import { ApiError } from '@/lib/api/client';
import { downloadSampleExcel } from '@/lib/utils';

const handleDownloadUserSample = () => {
  downloadSampleExcel(
    [
      ['이름', '이메일', '비밀번호(8자 이상)', '권한(USER/ADMIN)', '과정명(선택)', '학번(선택)', 'NCP 실습계정(선택)'],
      ['홍길동', 'hong@example.com', 'password123', 'USER', '2025 클라우드 기초', '2019010726', 'hong_ncp@example.com'],
      ['김관리', 'admin@example.com', 'admin1234', 'USER', '', '', ''],
      ['이수강', 'lee@example.com', 'pass5678', 'USER', '2025 클라우드 기초', '2020012345', 'lee_ncp@example.com'],
    ],
    '사용자목록',
    '계정_일괄생성_샘플',
  );
};

interface ExcelUserRow {
  이름: string;
  이메일: string;
  '비밀번호(8자 이상)': string;
  '권한(USER/ADMIN)': string;
  '과정명(선택)'?: string;
  '학번(선택)'?: string | number;
  'NCP 실습계정(선택)'?: string;
}


const PAGE_LIMIT = 20;

export default function AdminUsersPage() {
  const [users, setUsers] = useState<UserSummary[]>([]);
  const [isLoading, setIsLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [page, setPage] = useState(1);
  const [totalPages, setTotalPages] = useState(1);
  const [total, setTotal] = useState(0);
  const [searchInput, setSearchInput] = useState('');
  const [search, setSearch] = useState('');
  // 과정별 보기: '' = 전체, 'none' = 과정 미배정, 그 외 = 과정 ID
  const [courseFilter, setCourseFilter] = useState('');
  const [filterCourses, setFilterCourses] = useState<CourseSummary[]>([]);

  const [createMode, setCreateMode] = useState<'single' | 'excel' | null>(null);
  const [createForm, setCreateForm] = useState({
    name: '', email: '', password: '', role: 'USER' as 'USER' | 'ADMIN',
    studentNumber: '', ncpAccountId: '',
  });
  const [isCreating, setIsCreating] = useState(false);

  const [excelPreview, setExcelPreview] = useState<ExcelUserRow[]>([]);
  const [excelError, setExcelError] = useState<string | null>(null);
  const [isUploading, setIsUploading] = useState(false);
  const [uploadResult, setUploadResult] = useState<BulkUserResult | null>(null);
  // 엑셀에 이미 존재하는 이메일이 있을 때 띄우는 "덮어쓰기 확인" 모달 상태
  const [existingConflicts, setExistingConflicts] = useState<ExistingUserInfo[] | null>(null);
  const [overwritePassword, setOverwritePassword] = useState(false);
  const fileInputRef = useRef<HTMLInputElement>(null);

  const [deleteTargetId, setDeleteTargetId] = useState<string | null>(null);
  const [isDeleting, setIsDeleting] = useState(false);

  // 다중 선택 삭제
  const [selectedIds, setSelectedIds] = useState<Set<string>>(new Set());
  const [isBulkDeleting, setIsBulkDeleting] = useState(false);
  const [showBulkDeleteConfirm, setShowBulkDeleteConfirm] = useState(false);

  const toggleSelect = (id: string) => {
    setSelectedIds((prev) => {
      const next = new Set(prev);
      next.has(id) ? next.delete(id) : next.add(id);
      return next;
    });
  };

  const toggleSelectAll = () => {
    const selectableIds = users.filter((u) => u.role !== 'ADMIN').map((u) => u.id);
    if (selectableIds.every((id) => selectedIds.has(id))) {
      setSelectedIds(new Set());
    } else {
      setSelectedIds(new Set(selectableIds));
    }
  };

  const handleBulkDelete = async () => {
    setIsBulkDeleting(true);
    try {
      await Promise.all(Array.from(selectedIds).map((id) => usersApi.delete(id)));
      setSelectedIds(new Set());
      setShowBulkDeleteConfirm(false);
      loadUsers();
    } catch (err) {
      setError(err instanceof ApiError ? err.message : '일괄 삭제 중 오류가 발생했습니다.');
    } finally {
      setIsBulkDeleting(false);
    }
  };

  // 비밀번호 초기화 모달
  const [pwResetTarget, setPwResetTarget] = useState<UserSummary | null>(null);
  const [pwResetValue, setPwResetValue] = useState('');
  const [pwResetError, setPwResetError] = useState<string | null>(null);
  const [isResettingPw, setIsResettingPw] = useState(false);

  // 과정 배정 모달 (단일 사용자)
  const [courseTarget, setCourseTarget] = useState<UserSummary | null>(null);

  // 사용자 정보 수정(이름/학번/NCP 실습 계정)
  const [profileTarget, setProfileTarget] = useState<UserSummary | null>(null);
  const [profileForm, setProfileForm] = useState({ name: '', studentNumber: '', ncpAccountId: '' });
  const [isSavingProfile, setIsSavingProfile] = useState(false);
  const [profileError, setProfileError] = useState<string | null>(null);
  const [allCourses, setAllCourses] = useState<CourseSummary[]>([]);
  const [isLoadingCourses, setIsLoadingCourses] = useState(false);
  const [isAssigningCourse, setIsAssigningCourse] = useState(false);

  // 과정 일괄 배정 (다중 선택)
  const [showBulkCourseModal, setShowBulkCourseModal] = useState(false);
  const [bulkCourseSelectedId, setBulkCourseSelectedId] = useState<string>('');
  const [isBulkAssigningCourse, setIsBulkAssigningCourse] = useState(false);
  const [bulkCourseSearch, setBulkCourseSearch] = useState('');

  // 과정 배정 모달(단일) 검색어 — 과정이 많아지면 스크롤 대신 검색으로 찾도록
  const [courseModalSearch, setCourseModalSearch] = useState('');

  const loadUsers = (p = page, s = search, cf = courseFilter) => {
    setIsLoading(true);
    usersApi.getAll({ page: p, limit: PAGE_LIMIT, search: s || undefined, courseId: cf || undefined })
      .then((res) => {
        const sorted = [...res.data].sort((a, b) => {
          if (a.role === 'ADMIN' && b.role !== 'ADMIN') return -1;
          if (a.role !== 'ADMIN' && b.role === 'ADMIN') return 1;
          const nameCmp = a.name.localeCompare(b.name, 'ko', { numeric: true });
          if (nameCmp !== 0) return nameCmp;
          return a.email.localeCompare(b.email, 'ko', { numeric: true });
        });
        setUsers(sorted);
        setTotal(res.total);
        setTotalPages(res.totalPages);
      })
      .catch(() => setError('사용자 목록을 불러오는 데 실패했습니다.'))
      .finally(() => setIsLoading(false));
  };

  useEffect(() => { loadUsers(page, search, courseFilter); }, [page, search, courseFilter]);

  // 과정별 보기 드롭다운용 과정 목록 (보관된 과정은 제외)
  useEffect(() => {
    coursesApi.getAll({ limit: 100 })
      .then((res) => setFilterCourses(res.data))
      .catch(() => { /* 필터 목록을 못 불러와도 전체 보기는 가능 */ });
  }, []);

  const handleCourseFilterChange = (value: string) => {
    setCourseFilter(value);
    setPage(1);
    setSelectedIds(new Set());
  };

  const handleSearch = (e: React.FormEvent) => {
    e.preventDefault();
    setPage(1);
    setSearch(searchInput);
  };

  const handlePageChange = (p: number) => {
    setPage(p);
    setSelectedIds(new Set());
  };

  const resetCreateMode = () => {
    setCreateMode(null);
    setCreateForm({ name: '', email: '', password: '', role: 'USER', studentNumber: '', ncpAccountId: '' });
    setExcelPreview([]);
    setExcelError(null);
    setUploadResult(null);
    if (fileInputRef.current) fileInputRef.current.value = '';
  };

  const handleCreate = async (e: FormEvent) => {
    e.preventDefault();
    setIsCreating(true);
    setError(null);
    try {
      await usersApi.create({
        ...createForm,
        studentNumber: createForm.studentNumber.trim() || undefined,
        ncpAccountId: createForm.ncpAccountId.trim() || undefined,
      });
      resetCreateMode();
      loadUsers();
    } catch (err) {
      setError(err instanceof ApiError ? err.message : '생성 중 오류가 발생했습니다.');
    } finally {
      setIsCreating(false);
    }
  };

  const handleFileChange = (e: React.ChangeEvent<HTMLInputElement>) => {
    setExcelError(null);
    setExcelPreview([]);
    setUploadResult(null);
    const file = e.target.files?.[0];
    if (!file) return;
    const reader = new FileReader();
    reader.onload = (ev) => {
      try {
        const data = ev.target?.result;
        const wb = XLSX.read(data, { type: 'array' });
        const ws = wb.Sheets['사용자목록'];
        if (!ws) { setExcelError("'사용자목록' 시트를 찾을 수 없습니다."); return; }
        const rows = XLSX.utils.sheet_to_json<ExcelUserRow>(ws);
        if (rows.length === 0) { setExcelError('데이터가 없습니다.'); return; }
        for (let i = 0; i < rows.length; i++) {
          const r = rows[i];
          if (!r['이름']?.toString().trim()) { setExcelError(`${i + 2}행: 이름이 비어있습니다.`); return; }
          if (!r['이메일']?.toString().trim()) { setExcelError(`${i + 2}행: 이메일이 비어있습니다.`); return; }
          const pw = r['비밀번호(8자 이상)']?.toString();
          if (!pw || pw.length < 8) { setExcelError(`${i + 2}행: 비밀번호는 8자 이상이어야 합니다.`); return; }
          const role = r['권한(USER/ADMIN)']?.toString().toUpperCase();
          if (!['USER', 'ADMIN'].includes(role)) { setExcelError(`${i + 2}행: 권한은 USER 또는 ADMIN이어야 합니다.`); return; }
        }
        setExcelPreview(rows);
      } catch {
        setExcelError('파일을 읽는 중 오류가 발생했습니다.');
      }
    };
    reader.readAsArrayBuffer(file);
  };

  // 엑셀 행 → 서버 전송용 데이터
  const toBulkUser = (r: ExcelUserRow): BulkUserInput => ({
    name: r['이름'].toString().trim(),
    email: r['이메일'].toString().trim(),
    password: r['비밀번호(8자 이상)'].toString(),
    role: r['권한(USER/ADMIN)'].toString().toUpperCase() as 'USER' | 'ADMIN',
    courseName: r['과정명(선택)']?.toString().trim() || undefined,
    studentNumber: r['학번(선택)']?.toString().trim() || undefined,
    ncpAccountId: r['NCP 실습계정(선택)']?.toString().trim() || undefined,
  });

  const finishUpload = (result: BulkUserResult) => {
    setUploadResult(result);
    setExcelPreview([]);
    setExistingConflicts(null);
    setOverwritePassword(false);
    if (fileInputRef.current) fileInputRef.current.value = '';
    loadUsers();
  };

  // "N명 계정 생성" 버튼: 먼저 이미 존재하는 이메일이 있는지 확인하고,
  // 있으면 덮어쓸지 한 번 더 물어본다. 없으면 바로 등록한다.
  const handleExcelUpload = async () => {
    if (excelPreview.length === 0) return;
    setIsUploading(true);
    setError(null);
    try {
      const bulkUsers = excelPreview.map(toBulkUser);
      // 과정명은 서버로 그대로 넘기고, 계정 생성과 동시에 서버에서 과정을 매핑한다.
      // (목록 API의 100건 상한에 걸리지 않도록 서버에서 처리)
      const { existing } = await usersApi.checkExisting(bulkUsers.map((u) => u.email));
      if (existing.length > 0) {
        setOverwritePassword(false);
        setExistingConflicts(existing);
        return;
      }
      finishUpload(await usersApi.bulkCreate(bulkUsers));
    } catch (err) {
      setError(err instanceof ApiError ? err.message : '업로드 중 오류가 발생했습니다.');
    } finally {
      setIsUploading(false);
    }
  };

  // 확인 모달에서 선택 후 실제 등록 실행
  //  - overwrite=true : 기존 계정은 갱신(이름·과정 등), 새 이메일은 신규 생성
  //  - overwrite=false: 기존 이메일 행은 제외하고 새 이메일만 생성
  const handleConfirmExisting = async (overwrite: boolean) => {
    if (!existingConflicts) return;
    setIsUploading(true);
    setError(null);
    try {
      const existingEmails = new Set(existingConflicts.map((u) => u.email));
      const allUsers = excelPreview.map(toBulkUser);
      const targets = overwrite ? allUsers : allUsers.filter((u) => !existingEmails.has(u.email));
      if (targets.length === 0) {
        // 전부 기존 계정이고 덮어쓰지 않기로 한 경우 — 할 일이 없음
        setExistingConflicts(null);
        setError('신규로 등록할 계정이 없습니다. (모두 이미 존재하는 이메일입니다)');
        return;
      }
      const result = await usersApi.bulkCreate(
        targets,
        overwrite ? { overwriteExisting: true, overwritePassword } : undefined,
      );
      finishUpload(result);
    } catch (err) {
      setError(err instanceof ApiError ? err.message : '업로드 중 오류가 발생했습니다.');
    } finally {
      setIsUploading(false);
    }
  };

  const handleRoleChange = async (userId: string, currentRole: 'USER' | 'ADMIN') => {
    const newRole = currentRole === 'USER' ? 'ADMIN' : 'USER';
    try {
      await usersApi.updateRole(userId, newRole);
      loadUsers();
    } catch (err) {
      setError(err instanceof ApiError ? err.message : 'role 변경 중 오류가 발생했습니다.');
    }
  };

  const handleDelete = async () => {
    if (!deleteTargetId) return;
    setIsDeleting(true);
    try {
      await usersApi.delete(deleteTargetId);
      setDeleteTargetId(null);
      loadUsers();
    } catch (err) {
      setError(err instanceof ApiError ? err.message : '삭제 중 오류가 발생했습니다.');
    } finally {
      setIsDeleting(false);
    }
  };

  const handlePwReset = async () => {
    if (!pwResetTarget) return;
    if (pwResetValue.length < 8) { setPwResetError('비밀번호는 8자 이상이어야 합니다.'); return; }
    setIsResettingPw(true);
    setPwResetError(null);
    try {
      await usersApi.resetPassword(pwResetTarget.id, pwResetValue);
      setPwResetTarget(null);
      setPwResetValue('');
    } catch (err) {
      setPwResetError(err instanceof ApiError ? err.message : '비밀번호 초기화 중 오류가 발생했습니다.');
    } finally {
      setIsResettingPw(false);
    }
  };

  // ── 과정 일괄 배정 ─────────────────────────────────────────
  const openBulkCourseModal = () => {
    setBulkCourseSelectedId('');
    setBulkCourseSearch('');
    setShowBulkCourseModal(true);
  };

  // 과정이 많아져 한 번에 다 보여주기 어려우므로, 검색어 입력 시 서버에 재조회(디바운스)
  // — 목록 API가 최대 100건까지만 내려주므로 검색으로 좁혀야 100건 밖의 과정도 찾을 수 있다.
  useEffect(() => {
    if (!showBulkCourseModal) return;
    setIsLoadingCourses(true);
    const t = setTimeout(() => {
      coursesApi.getAll({ limit: 100, search: bulkCourseSearch || undefined })
        .then((res) => setAllCourses(res.data))
        .finally(() => setIsLoadingCourses(false));
    }, 300);
    return () => clearTimeout(t);
  }, [showBulkCourseModal, bulkCourseSearch]);

  const handleBulkAssignCourse = async () => {
    if (!bulkCourseSelectedId) return;
    setIsBulkAssigningCourse(true);
    try {
      await coursesApi.bulkAssignUsers(bulkCourseSelectedId, Array.from(selectedIds));
      setShowBulkCourseModal(false);
      setSelectedIds(new Set());
      loadUsers();
    } catch (err) {
      setError(err instanceof ApiError ? err.message : '과정 일괄 배정 중 오류가 발생했습니다.');
    } finally {
      setIsBulkAssigningCourse(false);
    }
  };

  // ── 과정 배정 ───────────────────────────────────────────────
  const openCourseModal = (user: UserSummary) => {
    setCourseTarget(user);
    setCourseModalSearch('');
  };

  // 검색어 입력 시 서버에 재조회(디바운스) — 과정이 많아졌을 때 스크롤 대신 검색으로 찾도록
  useEffect(() => {
    if (!courseTarget) return;
    setIsLoadingCourses(true);
    const t = setTimeout(() => {
      coursesApi.getAll({ limit: 100, search: courseModalSearch || undefined })
        .then((res) => setAllCourses(res.data))
        .finally(() => setIsLoadingCourses(false));
    }, 300);
    return () => clearTimeout(t);
  }, [courseTarget, courseModalSearch]);

  const handleAssignCourse = async (courseId: string) => {
    if (!courseTarget) return;
    setIsAssigningCourse(true);
    try {
      await coursesApi.assignUser(courseId, courseTarget.id);
      loadUsers();
      // 모달 내 courseTarget 갱신 (배지 업데이트)
      const course = allCourses.find((c) => c.id === courseId);
      if (course) {
        setCourseTarget((prev) => prev ? { ...prev, courseId: courseId, course: { id: courseId, name: course.name } } : prev);
      }
    } catch (err) {
      setError(err instanceof ApiError ? err.message : '과정 배정 중 오류가 발생했습니다.');
    } finally {
      setIsAssigningCourse(false);
    }
  };

  const openProfileModal = (user: UserSummary) => {
    setProfileTarget(user);
    setProfileForm({
      name: user.name,
      studentNumber: user.studentNumber ?? '',
      ncpAccountId: user.ncpAccountId ?? '',
    });
    setProfileError(null);
  };

  const handleSaveProfile = async () => {
    if (!profileTarget) return;
    if (!profileForm.name.trim()) { setProfileError('이름을 입력해주세요.'); return; }
    setIsSavingProfile(true);
    setProfileError(null);
    try {
      // 빈 문자열을 보내면 서버에서 값이 삭제(null)된다
      await usersApi.updateProfile(profileTarget.id, {
        name: profileForm.name.trim(),
        studentNumber: profileForm.studentNumber.trim(),
        ncpAccountId: profileForm.ncpAccountId.trim(),
      });
      setProfileTarget(null);
      loadUsers();
    } catch (err) {
      setProfileError(err instanceof ApiError ? err.message : '저장 중 오류가 발생했습니다.');
    } finally {
      setIsSavingProfile(false);
    }
  };

  const handleRemoveCourse = async () => {
    if (!courseTarget || !courseTarget.courseId) return;
    setIsAssigningCourse(true);
    try {
      await coursesApi.removeUser(courseTarget.courseId, courseTarget.id);
      loadUsers();
      setCourseTarget((prev) => prev ? { ...prev, courseId: null, course: null } : prev);
    } catch (err) {
      setError(err instanceof ApiError ? err.message : '과정 해제 중 오류가 발생했습니다.');
    } finally {
      setIsAssigningCourse(false);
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
      {/* 헤더 */}
      <div className="mb-6 flex flex-col gap-3 sm:flex-row sm:items-start sm:justify-between">
        <div>
          <h1 className="text-xl font-semibold text-[var(--text-primary)]">사용자 관리</h1>
          <p className="mt-0.5 text-sm text-[var(--text-muted)]">계정 생성 및 시험/과정 할당을 관리하세요</p>
        </div>
        <div className="flex flex-wrap gap-2">
          {selectedIds.size > 0 && (
            <>
              <Button
                variant="secondary"
                size="sm"
                onClick={openBulkCourseModal}
              >
                과정 배정 ({selectedIds.size}명)
              </Button>
              <Button
                variant="danger"
                size="sm"
                onClick={() => setShowBulkDeleteConfirm(true)}
              >
                선택 삭제 ({selectedIds.size}명)
              </Button>
            </>
          )}
          <Button
            variant="secondary"
            size="sm"
            onClick={() => createMode === 'excel' ? resetCreateMode() : (resetCreateMode(), setCreateMode('excel'))}
          >
            {createMode === 'excel' ? '취소' : '엑셀 일괄 생성'}
          </Button>
          <Button
            size="sm"
            onClick={() => createMode === 'single' ? resetCreateMode() : (resetCreateMode(), setCreateMode('single'))}
          >
            {createMode === 'single' ? '취소' : '+ 계정 생성'}
          </Button>
        </div>
      </div>

      {error && (
        <div className="mb-4 rounded-md border border-[var(--danger-border)] bg-[var(--danger-bg)] px-3 py-2.5 text-xs text-[var(--danger-text)]">
          {error}
        </div>
      )}

      {/* ── 개별 계정 생성 폼 ── */}
      {createMode === 'single' && (
        <form onSubmit={handleCreate} className="mb-5 rounded-xl border border-[rgba(94,106,210,0.3)] bg-[var(--bg-surface)] p-5">
          <h2 className="mb-4 text-sm font-semibold text-[var(--text-primary)]">새 계정 생성</h2>
          <div className="flex flex-col gap-3">
            <Input label="이름" value={createForm.name} onChange={(e) => setCreateForm({ ...createForm, name: e.target.value })} placeholder="홍길동" required autoFocus />
            <Input label="이메일" type="email" value={createForm.email} onChange={(e) => setCreateForm({ ...createForm, email: e.target.value })} placeholder="user@example.com" required />
            <Input label="비밀번호" type="password" value={createForm.password} onChange={(e) => setCreateForm({ ...createForm, password: e.target.value })} placeholder="8자 이상" required />
            <Input label="학번 (선택)" value={createForm.studentNumber} onChange={(e) => setCreateForm({ ...createForm, studentNumber: e.target.value })} placeholder="ID 찾기에 사용됩니다" />
            <Input label="NCP 실습 계정 ID (선택)" value={createForm.ncpAccountId} onChange={(e) => setCreateForm({ ...createForm, ncpAccountId: e.target.value })} placeholder="배부한 네이버클라우드 계정 ID" />
            <div className="flex flex-col gap-1.5">
              <label className="text-xs font-medium text-[var(--text-secondary)]">권한</label>
              <select
                value={createForm.role}
                onChange={(e) => setCreateForm({ ...createForm, role: e.target.value as 'USER' | 'ADMIN' })}
                className="h-8 rounded-md border border-[var(--border)] bg-[var(--bg-surface)] px-2 text-sm text-[var(--text-primary)] focus:outline-none focus:border-[#5e6ad2]"
              >
                <option value="USER">일반 사용자</option>
                <option value="ADMIN">관리자</option>
              </select>
            </div>
            <div className="flex justify-end pt-1">
              <Button type="submit" isLoading={isCreating} size="sm">생성</Button>
            </div>
          </div>
        </form>
      )}

      {/* ── 엑셀 일괄 생성 섹션 ── */}
      {createMode === 'excel' && (
        <div className="mb-5 rounded-xl border border-[rgba(94,106,210,0.3)] bg-[var(--bg-surface)] p-5">
          <div className="mb-3 flex items-start justify-between gap-3">
            <div>
              <h2 className="text-sm font-semibold text-[var(--text-primary)]">엑셀 일괄 계정 생성</h2>
              <p className="mt-0.5 text-xs text-[var(--text-muted)]">
                샘플 파일 형식에 맞춰 작성한 .xlsx 파일을 업로드하면 계정이 자동으로 생성됩니다.
                학번·NCP 실습계정은 로그인 화면의 &quot;ID 찾기&quot;에 사용되며, 학번은 엑셀에서 &apos;텍스트&apos; 서식으로 입력해 주세요(앞자리 0 유지).
              </p>
            </div>
            <Button variant="secondary" size="sm" onClick={handleDownloadUserSample}>
              📋 샘플 다운로드
            </Button>
          </div>

          {/* 컬럼 형식 안내 */}
          <div className="mb-4 rounded-lg border border-[var(--border)] bg-[var(--bg-inset)] p-3 text-xs">
            <p className="mb-2 font-medium text-[var(--text-secondary)]">엑셀 컬럼 형식</p>
            <div className="overflow-x-auto">
              <table className="w-full text-[var(--text-muted)]">
                <thead>
                  <tr className="border-b border-[var(--border-subtle)]">
                    {['이름', '이메일', '비밀번호(8자 이상)', '권한(USER/ADMIN)', '과정명(선택)', '학번(선택)', 'NCP 실습계정(선택)'].map((h) => (
                      <th key={h} className="pb-1.5 pr-4 text-left font-medium text-[var(--text-secondary)]">{h}</th>
                    ))}
                  </tr>
                </thead>
                <tbody>
                  <tr>
                    <td className="pt-1.5 pr-4">홍길동</td>
                    <td className="pt-1.5 pr-4">hong@example.com</td>
                    <td className="pt-1.5 pr-4">password123</td>
                    <td className="pt-1.5 pr-4 text-[#5e6ad2]">USER</td>
                    <td className="pt-1.5 pr-4 text-[var(--text-faint)]">2025 클라우드 기초</td>
                    <td className="pt-1.5 pr-4 text-[var(--text-faint)]">2019010726</td>
                    <td className="pt-1.5 pr-4 text-[var(--text-faint)]">hong_ncp@example.com</td>
                  </tr>
                </tbody>
              </table>
            </div>
          </div>

          <div className="mb-3">
            <input
              ref={fileInputRef}
              type="file"
              accept=".xlsx,.xls"
              onChange={handleFileChange}
              className="block text-xs text-[var(--text-muted)] file:mr-3 file:rounded-md file:border-0 file:bg-[#5e6ad2] file:px-3 file:py-1.5 file:text-white file:text-xs file:cursor-pointer hover:file:bg-[#6b78e5]"
            />
          </div>

          {excelError && (
            <div className="mb-3 rounded-md border border-[var(--danger-border)] bg-[var(--danger-bg)] px-3 py-2 text-xs text-[var(--danger-text)]">
              {excelError}
            </div>
          )}

          {uploadResult && (
            <div className="mb-3 rounded-md border border-[var(--success-border)] bg-[var(--success-bg)] px-3 py-2 text-xs">
              <p className="font-medium text-[var(--success-text)]">
                {uploadResult.success}명 생성 완료
                {uploadResult.updated > 0 && ` · 기존 계정 ${uploadResult.updated}명 덮어쓰기(갱신) 완료`}
              </p>
              {uploadResult.failed.length > 0 && (
                <div className="mt-1.5">
                  <p className="text-[var(--danger-text)]">{uploadResult.failed.length}명 실패:</p>
                  {uploadResult.failed.map((f, i) => (
                    <p key={i} className="ml-2 text-[var(--danger-text)]">• {f.email}: {f.reason}</p>
                  ))}
                </div>
              )}
              {uploadResult.courseAssigned > 0 && (
                <p className="mt-1.5 text-[var(--text-secondary)]">과정 매핑 {uploadResult.courseAssigned}명 완료</p>
              )}
              {uploadResult.courseFailed.length > 0 && (
                <div className="mt-1.5">
                  <p className="text-[var(--warning-text)]">과정 매핑 실패 {uploadResult.courseFailed.length}명 (계정은 처리됨, 과정만 수동으로 배정해주세요):</p>
                  {uploadResult.courseFailed.map((f, i) => (
                    <p key={i} className="ml-2 text-[var(--warning-text)]">• {f.email}: {f.reason}</p>
                  ))}
                </div>
              )}
            </div>
          )}

          {excelPreview.length > 0 && (
            <div className="mb-3">
              <p className="mb-2 text-xs font-medium text-[var(--text-secondary)]">미리보기 ({excelPreview.length}명)</p>
              <div className="max-h-48 overflow-y-auto rounded-lg border border-[var(--border)] bg-[var(--bg-inset)]">
                {excelPreview.map((row, idx) => {
                  const role = row['권한(USER/ADMIN)']?.toString().toUpperCase();
                  return (
                    <div key={idx} className="flex items-center justify-between border-b border-[var(--border-subtle)] px-4 py-2 text-xs last:border-0">
                      <div className="min-w-0 flex-1">
                        <span className="font-medium text-[var(--text-primary)]">{row['이름']}</span>
                        <span className="ml-2 text-[var(--text-muted)]">{row['이메일']}</span>
                        {row['학번(선택)']?.toString().trim() && (
                          <span className="ml-2 text-[10px] text-[var(--text-faint)]">학번 {row['학번(선택)']}</span>
                        )}
                        {row['과정명(선택)']?.toString().trim() && (
                          <span className="ml-2 rounded px-1.5 py-0.5 text-[10px] font-medium bg-[rgba(94,106,210,0.1)] text-[#5e6ad2]">
                            {row['과정명(선택)']}
                          </span>
                        )}
                      </div>
                      <span className={`ml-2 shrink-0 rounded px-1.5 py-0.5 text-[10px] font-medium ${
                        role === 'ADMIN' ? 'bg-[var(--bg-raised)] text-[#5e6ad2]' : 'bg-[var(--bg-raised)] text-[var(--text-muted)]'
                      }`}>
                        {role === 'ADMIN' ? '관리자' : '일반'}
                      </span>
                    </div>
                  );
                })}
              </div>
              <div className="mt-3 flex justify-end">
                <Button size="sm" isLoading={isUploading} onClick={handleExcelUpload}>
                  {excelPreview.length}명 계정 생성
                </Button>
              </div>
            </div>
          )}
        </div>
      )}

      {/* ── 검색 ── */}
      <form onSubmit={handleSearch} className="mb-4 flex flex-wrap gap-2">
        <Input
          placeholder="이름 또는 이메일 검색..."
          value={searchInput}
          onChange={(e) => setSearchInput(e.target.value)}
          className="max-w-xs"
        />
        <Button type="submit" variant="secondary" size="sm">검색</Button>
        {search && (
          <Button type="button" variant="ghost" size="sm" onClick={() => { setSearchInput(''); setSearch(''); setPage(1); }}>초기화</Button>
        )}
        <select
          value={courseFilter}
          onChange={(e) => handleCourseFilterChange(e.target.value)}
          aria-label="과정별 보기"
          className="h-8 w-full sm:w-auto sm:max-w-[220px] rounded-md border border-[var(--border)] bg-[var(--bg-surface)] px-2 text-sm text-[var(--text-primary)] focus:outline-none focus:border-[#5e6ad2]"
        >
          <option value="">전체 과정</option>
          <option value="none">과정 미배정</option>
          {filterCourses.map((c) => (
            <option key={c.id} value={c.id}>{c.name} ({c._count.users}명)</option>
          ))}
        </select>
      </form>

      <p className="mb-2 text-xs text-[var(--text-muted)]">
        {courseFilter === 'none'
          ? '과정 미배정 '
          : courseFilter
            ? `${filterCourses.find((c) => c.id === courseFilter)?.name ?? '선택한 과정'} `
            : ''}
        총 {total}명
      </p>

      {/* ── 사용자 목록 ── */}
      {isLoading ? (
        <div className="flex items-center justify-center py-16">
          <div className="h-5 w-5 animate-spin rounded-full border-2 border-[#5e6ad2] border-t-transparent" />
        </div>
      ) : users.length === 0 ? (
        <div className="flex flex-col items-center justify-center rounded-xl border border-dashed border-[var(--border)] py-16 text-center">
          <p className="text-sm text-[var(--text-muted)]">{search ? `"${search}" 검색 결과가 없습니다` : '등록된 사용자가 없습니다'}</p>
        </div>
      ) : (
        <div className="flex flex-col gap-2">
          {/* 전체 선택 헤더 */}
          {users.some((u) => u.role !== 'ADMIN') && (
            <div className="flex items-center gap-3 rounded-lg border border-[var(--border-subtle)] bg-[var(--bg-inset)] px-4 py-2">
              <input
                type="checkbox"
                checked={users.filter((u) => u.role !== 'ADMIN').every((u) => selectedIds.has(u.id)) && selectedIds.size > 0}
                onChange={toggleSelectAll}
                className="h-4 w-4 cursor-pointer accent-[#5e6ad2]"
              />
              <span className="text-xs text-[var(--text-muted)]">
                {selectedIds.size > 0 ? `${selectedIds.size}명 선택됨` : '전체 선택 (관리자 제외)'}
              </span>
              {selectedIds.size > 0 && (
                <button
                  onClick={() => setSelectedIds(new Set())}
                  className="ml-auto text-xs text-[var(--text-faint)] hover:text-[var(--text-secondary)]"
                >
                  선택 해제
                </button>
              )}
            </div>
          )}
          {users.map((user) => {
            const isSelected = selectedIds.has(user.id);
            const isAdmin = user.role === 'ADMIN';
            return (
            <div
              key={user.id}
              className={`rounded-lg border bg-[var(--bg-surface)] px-4 py-4 hover:border-[var(--border-hover)] transition-colors sm:px-5 flex flex-col md:flex-row md:items-center md:gap-3 ${
                isSelected ? 'border-[#5e6ad2]/50 bg-[rgba(94,106,210,0.04)]' : 'border-[var(--border)]'
              }`}
            >
              {/* 사용자 정보 */}
              <div className="flex flex-1 min-w-0 items-start gap-3">
                <input
                  type="checkbox"
                  checked={isSelected}
                  disabled={isAdmin}
                  onChange={() => !isAdmin && toggleSelect(user.id)}
                  className="mt-0.5 h-4 w-4 shrink-0 cursor-pointer accent-[#5e6ad2] disabled:cursor-not-allowed disabled:opacity-30"
                />
                <div className="flex h-8 w-8 shrink-0 items-center justify-center rounded-full bg-[var(--bg-raised)] text-sm font-semibold text-[#5e6ad2]">
                  {user.name.charAt(0)}
                </div>
                <div className="min-w-0 flex-1">
                  <div className="flex flex-wrap items-center gap-1.5">
                    <p className="font-medium text-[var(--text-primary)]">{user.name}</p>
                    <span className={`shrink-0 rounded px-1.5 py-0.5 text-[10px] font-medium ${
                      user.role === 'ADMIN' ? 'bg-[var(--bg-raised)] text-[#5e6ad2]' : 'bg-[var(--bg-raised)] text-[var(--text-muted)]'
                    }`}>
                      {user.role === 'ADMIN' ? '관리자' : '일반'}
                    </span>
                    {user.mustChangePassword && (
                      <span className="shrink-0 rounded px-1.5 py-0.5 text-[10px] font-medium bg-[var(--warning-bg)] text-[var(--warning-text)] border border-[var(--warning-border)]">
                        비번 변경 필요
                      </span>
                    )}
                    {user.course && (
                      <span className="shrink-0 rounded px-1.5 py-0.5 text-[10px] font-medium bg-[rgba(94,106,210,0.12)] text-[#5e6ad2] border border-[rgba(94,106,210,0.25)]">
                        {user.course.name}
                      </span>
                    )}
                  </div>
                  <div className="mt-0.5 flex flex-wrap items-center gap-x-2 gap-y-0.5 text-xs text-[var(--text-muted)]">
                    <span>{user.email}</span>
                    <span className="text-[var(--border)]">·</span>
                    <span>응시 {user._count.submissions}회</span>
                    {user.studentNumber && (
                      <>
                        <span className="text-[var(--border)]">·</span>
                        <span>학번 {user.studentNumber}</span>
                      </>
                    )}
                    {user.ncpAccountId && (
                      <>
                        <span className="text-[var(--border)]">·</span>
                        <span>NCP {user.ncpAccountId}</span>
                      </>
                    )}
                  </div>
                </div>
              </div>

              {/* 액션 버튼: 모바일-하단분리 / 데스크탑-우측인라인 */}
              <div className="mt-3 flex flex-wrap gap-2 border-t border-[var(--border-subtle)] pt-3 md:mt-0 md:border-t-0 md:pt-0 md:shrink-0">
                <Button variant="secondary" size="sm" onClick={() => openCourseModal(user)}>
                  과정 배정
                </Button>
                <Button variant="ghost" size="sm" onClick={() => openProfileModal(user)}>
                  정보 수정
                </Button>
                <Button variant="ghost" size="sm" onClick={() => { setPwResetTarget(user); setPwResetValue(''); setPwResetError(null); }}>
                  비번 초기화
                </Button>
                <Button variant="ghost" size="sm" onClick={() => handleRoleChange(user.id, user.role)}>
                  {user.role === 'USER' ? '관리자로' : '일반으로'}
                </Button>
                <Button variant="danger" size="sm" onClick={() => setDeleteTargetId(user.id)}>
                  삭제
                </Button>
              </div>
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
            onPageChange={handlePageChange}
          />
        </div>
      )}

      {/* 단일 삭제 확인 모달 */}
      <Modal
        isOpen={!!deleteTargetId}
        title="사용자를 삭제하시겠습니까?"
        message="삭제된 사용자와 모든 응시 기록은 복구할 수 없습니다."
        confirmLabel="삭제"
        variant="danger"
        onConfirm={handleDelete}
        onCancel={() => setDeleteTargetId(null)}
        isLoading={isDeleting}
      />

      {/* 일괄 삭제 확인 모달 */}
      <Modal
        isOpen={showBulkDeleteConfirm}
        title={`${selectedIds.size}명을 삭제하시겠습니까?`}
        message="선택한 사용자와 모든 응시 기록이 삭제됩니다. 이 작업은 복구할 수 없습니다."
        confirmLabel={`${selectedIds.size}명 삭제`}
        variant="danger"
        onConfirm={handleBulkDelete}
        onCancel={() => setShowBulkDeleteConfirm(false)}
        isLoading={isBulkDeleting}
      />

      {/* ── 사용자 정보 수정 모달 (이름 / 학번 / NCP 실습 계정) ── */}
      {profileTarget && (
        <div className="fixed inset-0 z-50 flex items-center justify-center p-4">
          <div className="absolute inset-0 bg-black/40" onClick={() => !isSavingProfile && setProfileTarget(null)} />
          <div className="relative z-10 w-full max-w-sm rounded-xl border border-[var(--border)] bg-[var(--bg-surface)] shadow-2xl">
            <div className="border-b border-[var(--border-subtle)] px-5 py-4">
              <p className="font-semibold text-[var(--text-primary)]">사용자 정보 수정</p>
              <p className="mt-0.5 text-xs text-[var(--text-muted)]">{profileTarget.email}</p>
            </div>
            <div className="flex flex-col gap-3 px-5 py-4">
              <Input
                label="이름"
                value={profileForm.name}
                onChange={(e) => setProfileForm({ ...profileForm, name: e.target.value })}
                autoFocus
              />
              <Input
                label="학번"
                value={profileForm.studentNumber}
                onChange={(e) => setProfileForm({ ...profileForm, studentNumber: e.target.value })}
                placeholder="ID 찾기(이름+학번)에 사용됩니다"
              />
              <Input
                label="NCP 실습 계정 ID"
                value={profileForm.ncpAccountId}
                onChange={(e) => setProfileForm({ ...profileForm, ncpAccountId: e.target.value })}
                placeholder="이 과정에서 배부한 네이버클라우드 계정 ID"
              />
              <p className="text-[11px] leading-relaxed text-[var(--text-faint)]">
                학번·NCP 계정을 비우면 해당 값이 삭제됩니다. 입력한 값은 로그인 화면의 &quot;ID 찾기&quot;에서 본인에게 그대로 노출됩니다.
              </p>
              {profileError && <p className="text-xs text-[var(--danger-text)]">{profileError}</p>}
            </div>
            <div className="flex justify-end gap-2 border-t border-[var(--border-subtle)] px-5 py-3">
              <Button variant="ghost" size="sm" onClick={() => setProfileTarget(null)} disabled={isSavingProfile}>취소</Button>
              <Button variant="primary" size="sm" onClick={handleSaveProfile} isLoading={isSavingProfile}>저장</Button>
            </div>
          </div>
        </div>
      )}

      {/* ── 비밀번호 초기화 모달 ── */}
      {pwResetTarget && (
        <div className="fixed inset-0 z-50 flex items-center justify-center p-4">
          <div className="absolute inset-0 bg-black/40" onClick={() => setPwResetTarget(null)} />
          <div className="relative z-10 w-full max-w-sm rounded-xl border border-[var(--border)] bg-[var(--bg-surface)] shadow-2xl">
            <div className="border-b border-[var(--border-subtle)] px-5 py-4">
              <p className="font-semibold text-[var(--text-primary)]">비밀번호 초기화</p>
              <p className="mt-0.5 text-xs text-[var(--text-muted)]">{pwResetTarget.name} ({pwResetTarget.email})</p>
            </div>
            <div className="px-5 py-4">
              <Input
                label="새 비밀번호 (8자 이상)"
                type="password"
                value={pwResetValue}
                onChange={(e) => { setPwResetValue(e.target.value); setPwResetError(null); }}
                placeholder="새 비밀번호 입력"
                autoFocus
              />
              {pwResetError && (
                <p className="mt-1.5 text-xs text-[var(--danger-text)]">{pwResetError}</p>
              )}
            </div>
            <div className="flex justify-end gap-2 border-t border-[var(--border-subtle)] px-5 py-3">
              <Button variant="ghost" size="sm" onClick={() => setPwResetTarget(null)}>취소</Button>
              <Button variant="primary" size="sm" onClick={handlePwReset} disabled={isResettingPw}>
                {isResettingPw ? '처리 중...' : '초기화'}
              </Button>
            </div>
          </div>
        </div>
      )}

      {/* ── 엑셀 일괄 등록: 기존 이메일 덮어쓰기 확인 모달 ── */}
      {existingConflicts && (() => {
        const excelByEmail = new Map(excelPreview.map((r) => [r['이메일']?.toString().trim(), r]));
        const overwritableCount = existingConflicts.filter((u) => u.role !== 'ADMIN').length;
        const newCount = excelPreview.length - existingConflicts.length;
        return (
          <div className="fixed inset-0 z-50 flex items-center justify-center p-4">
            <div
              className="absolute inset-0 bg-black/60 backdrop-blur-sm"
              onClick={() => !isUploading && setExistingConflicts(null)}
            />
            <div className="relative z-10 flex max-h-[85vh] w-full max-w-2xl flex-col rounded-xl border border-[var(--border-hover)] bg-[var(--bg-surface)] p-6 shadow-2xl">
              <h2 className="mb-1 text-base font-semibold text-[var(--text-primary)]">
                이미 등록된 이메일이 {existingConflicts.length}건 있습니다
              </h2>
              <p className="mb-4 text-sm leading-relaxed text-[var(--text-muted)]">
                덮어쓰면 기존 계정의 <span className="text-[var(--text-secondary)]">이름</span>이 엑셀 값으로 갱신되고,
                엑셀에 <span className="text-[var(--text-secondary)]">과정명</span>이 있으면 그 과정으로 다시 매핑됩니다.
                과정명이 비어 있으면 기존 과정은 그대로 유지됩니다.
              </p>

              <div className="mb-4 min-h-0 flex-1 overflow-y-auto rounded-lg border border-[var(--border)] bg-[var(--bg-inset)]">
                {existingConflicts.map((u) => {
                  const row = excelByEmail.get(u.email);
                  const newCourse = row?.['과정명(선택)']?.toString().trim();
                  const isAdmin = u.role === 'ADMIN';
                  return (
                    <div key={u.email} className="border-b border-[var(--border-subtle)] px-4 py-2.5 text-xs last:border-0">
                      <div className="flex items-center gap-2">
                        <span className="font-medium text-[var(--text-primary)]">{u.name}</span>
                        <span className="text-[var(--text-muted)]">{u.email}</span>
                        {isAdmin && (
                          <span className="rounded bg-[var(--bg-raised)] px-1.5 py-0.5 text-[10px] font-medium text-[var(--warning-text)]">
                            관리자 계정 · 덮어쓰기 제외
                          </span>
                        )}
                      </div>
                      {!isAdmin && (
                        <p className="mt-1 text-[var(--text-faint)]">
                          과정:{' '}
                          <span className="text-[var(--text-secondary)]">
                            {u.courseName ? `${u.courseName}${u.courseArchived ? ' (보관됨)' : ''}` : '미배정'}
                          </span>
                          {' → '}
                          <span className={newCourse ? 'font-medium text-[#5e6ad2]' : 'text-[var(--text-secondary)]'}>
                            {newCourse ?? '변경 없음'}
                          </span>
                        </p>
                      )}
                    </div>
                  );
                })}
              </div>

              <label className="mb-4 flex cursor-pointer items-start gap-2 text-xs text-[var(--text-secondary)]">
                <input
                  type="checkbox"
                  checked={overwritePassword}
                  onChange={(e) => setOverwritePassword(e.target.checked)}
                  className="mt-0.5"
                />
                <span>
                  비밀번호도 엑셀 값으로 덮어쓰기
                  <span className="block text-[var(--text-faint)]">
                    체크하지 않으면 기존 비밀번호가 유지됩니다. 체크하면 해당 계정은 다음 로그인 때 비밀번호 변경을 요구받습니다.
                  </span>
                </span>
              </label>

              <div className="flex flex-wrap items-center justify-between gap-2">
                <span className="text-xs text-[var(--text-faint)]">
                  덮어쓰기 {overwritableCount}명 · 신규 생성 {newCount}명
                </span>
                <div className="flex gap-2">
                  <Button variant="ghost" size="sm" disabled={isUploading} onClick={() => setExistingConflicts(null)}>
                    취소
                  </Button>
                  <Button variant="secondary" size="sm" disabled={isUploading} onClick={() => handleConfirmExisting(false)}>
                    기존 건 제외하고 신규만 등록
                  </Button>
                  <Button size="sm" isLoading={isUploading} onClick={() => handleConfirmExisting(true)}>
                    덮어쓰고 등록
                  </Button>
                </div>
              </div>
            </div>
          </div>
        );
      })()}

      {/* ── 과정 일괄 배정 모달 ── */}
      {showBulkCourseModal && (
        <div className="fixed inset-0 z-50 flex items-center justify-center">
          <div
            className="absolute inset-0 bg-black/60 backdrop-blur-sm"
            onClick={() => setShowBulkCourseModal(false)}
          />
          <div className="relative z-10 w-full max-w-xl rounded-xl border border-[var(--border-hover)] bg-[var(--bg-surface)] p-6 shadow-2xl">
            <h2 className="mb-1 text-base font-semibold text-[var(--text-primary)]">과정 일괄 배정</h2>
            <p className="mb-4 text-sm text-[var(--text-muted)]">
              선택한 <span className="font-medium text-[var(--text-secondary)]">{selectedIds.size}명</span>을 배정할 과정을 선택하세요.
            </p>

            <Input
              placeholder="과정명 검색..."
              value={bulkCourseSearch}
              onChange={(e) => setBulkCourseSearch(e.target.value)}
              className="mb-3"
              autoFocus
            />

            {isLoadingCourses ? (
              <div className="flex items-center justify-center py-8">
                <div className="h-4 w-4 animate-spin rounded-full border-2 border-[#5e6ad2] border-t-transparent" />
              </div>
            ) : allCourses.length === 0 ? (
              <p className="py-4 text-center text-sm text-[var(--text-muted)]">
                {bulkCourseSearch ? `"${bulkCourseSearch}" 검색 결과가 없습니다.` : '등록된 과정이 없습니다.'}
              </p>
            ) : (
              <div className="flex max-h-64 flex-col gap-1.5 overflow-y-auto pr-1">
                {allCourses.map((course) => {
                  const isSelected = bulkCourseSelectedId === course.id;
                  return (
                    <button
                      key={course.id}
                      onClick={() => setBulkCourseSelectedId(course.id)}
                      className={`flex items-center justify-between rounded-lg border px-4 py-3 text-left text-sm transition-colors ${
                        isSelected
                          ? 'border-[rgba(94,106,210,0.5)] bg-[rgba(94,106,210,0.08)]'
                          : 'border-[var(--border)] bg-[var(--bg-inset)] hover:border-[var(--border-hover)]'
                      }`}
                    >
                      <div>
                        <p className={`font-medium ${isSelected ? 'text-[#5e6ad2]' : 'text-[var(--text-secondary)]'}`}>
                          {course.name}
                        </p>
                        {course.description && (
                          <p className="mt-0.5 text-xs text-[var(--text-faint)] truncate max-w-[240px]">{course.description}</p>
                        )}
                        <p className="mt-0.5 text-xs text-[var(--text-faint)]">현재 {course._count.users}명</p>
                      </div>
                      {isSelected && (
                        <svg className="h-4 w-4 shrink-0 text-[#5e6ad2]" viewBox="0 0 16 16" fill="currentColor">
                          <path d="M13.78 4.22a.75.75 0 0 1 0 1.06l-7.25 7.25a.75.75 0 0 1-1.06 0L2.22 9.28a.75.75 0 0 1 1.06-1.06L6 10.94l6.72-6.72a.75.75 0 0 1 1.06 0z" />
                        </svg>
                      )}
                    </button>
                  );
                })}
              </div>
            )}

            <div className="mt-4 flex justify-end gap-2">
              <Button variant="ghost" size="sm" onClick={() => setShowBulkCourseModal(false)}>취소</Button>
              <Button
                size="sm"
                disabled={!bulkCourseSelectedId || isBulkAssigningCourse}
                isLoading={isBulkAssigningCourse}
                onClick={handleBulkAssignCourse}
              >
                {selectedIds.size}명 배정
              </Button>
            </div>
          </div>
        </div>
      )}

      {/* ── 과정 배정 모달 ── */}
      {courseTarget && (
        <div className="fixed inset-0 z-50 flex items-center justify-center">
          <div
            className="absolute inset-0 bg-black/60 backdrop-blur-sm"
            onClick={() => setCourseTarget(null)}
          />
          <div className="relative z-10 w-full max-w-xl rounded-xl border border-[var(--border-hover)] bg-[var(--bg-surface)] p-6 shadow-2xl">
            <h2 className="mb-1 text-base font-semibold text-[var(--text-primary)]">과정 배정</h2>
            <p className="mb-1 text-sm text-[var(--text-muted)]">
              <span className="text-[var(--text-secondary)]">{courseTarget.name}</span>을(를) 배정할 과정을 선택하세요.
            </p>

            {/* 현재 과정 표시 */}
            <div className="mb-4">
              <span className="text-xs text-[var(--text-faint)]">현재 과정:</span>
              {courseTarget.course ? (
                <div className="mt-1 flex min-w-0 items-start gap-2">
                  <span className="min-w-0 break-words rounded px-2 py-0.5 text-xs font-medium bg-[rgba(94,106,210,0.12)] text-[#5e6ad2] border border-[rgba(94,106,210,0.25)]">
                    {courseTarget.course.name}
                  </span>
                  <button
                    onClick={handleRemoveCourse}
                    disabled={isAssigningCourse}
                    className="shrink-0 text-[10px] text-[var(--danger-text)] hover:underline disabled:opacity-50"
                  >
                    해제
                  </button>
                </div>
              ) : (
                <span className="ml-2 text-xs text-[var(--text-faint)]">없음</span>
              )}
            </div>

            <Input
              placeholder="과정명 검색..."
              value={courseModalSearch}
              onChange={(e) => setCourseModalSearch(e.target.value)}
              className="mb-3"
              autoFocus
            />

            {isLoadingCourses ? (
              <div className="flex items-center justify-center py-8">
                <div className="h-4 w-4 animate-spin rounded-full border-2 border-[#5e6ad2] border-t-transparent" />
              </div>
            ) : allCourses.length === 0 ? (
              <p className="py-4 text-center text-sm text-[var(--text-muted)]">
                {courseModalSearch ? `"${courseModalSearch}" 검색 결과가 없습니다.` : '등록된 과정이 없습니다.'}
              </p>
            ) : (
              <div className="flex max-h-64 flex-col gap-1.5 overflow-y-auto pr-1">
                {allCourses.map((course) => {
                  const isSelected = courseTarget.courseId === course.id;
                  return (
                    <button
                      key={course.id}
                      onClick={() => handleAssignCourse(course.id)}
                      disabled={isAssigningCourse || isSelected}
                      className={`flex items-start justify-between gap-2 rounded-lg border px-4 py-3 text-left text-sm transition-colors disabled:cursor-default ${
                        isSelected
                          ? 'border-[rgba(94,106,210,0.4)] bg-[var(--bg-raised)] opacity-80'
                          : 'border-[var(--border)] bg-[var(--bg-inset)] hover:border-[var(--border-hover)]'
                      }`}
                    >
                      <div className="min-w-0 flex-1">
                        <p className={`break-words font-medium ${isSelected ? 'text-[#5e6ad2]' : 'text-[var(--text-secondary)]'}`}>
                          {course.name}
                        </p>
                        {course.description && (
                          <p className="mt-0.5 text-xs text-[var(--text-faint)] line-clamp-2">{course.description}</p>
                        )}
                        <p className="mt-0.5 text-xs text-[var(--text-faint)]">
                          사용자 {course._count.users}명
                        </p>
                      </div>
                      {isSelected && (
                        <span className="shrink-0 text-xs text-[#5e6ad2]">현재 과정</span>
                      )}
                    </button>
                  );
                })}
              </div>
            )}

            <div className="mt-4 flex justify-end">
              <Button variant="ghost" size="sm" onClick={() => setCourseTarget(null)}>닫기</Button>
            </div>
          </div>
        </div>
      )}
    </div>
  );
}
