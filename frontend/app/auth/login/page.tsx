// app/auth/login/page.tsx
'use client';

import { useState, useEffect, FormEvent } from 'react';
import Link from 'next/link';
import { useRouter } from 'next/navigation';
import { authApi } from '@/lib/api/auth';
import { useAuthStore } from '@/lib/store/authStore';
import { Input } from '@/components/ui/Input';
import { Button } from '@/components/ui/Button';
import { ApiError } from '@/lib/api/client';

export default function LoginPage() {
  const router = useRouter();
  const setAuth = useAuthStore((s) => s.setAuth);
  const [form, setForm] = useState({ email: '', password: '' });
  const [error, setError] = useState<string | null>(null);
  const [isLoading, setIsLoading] = useState(false);
  const [notice, setNotice] = useState<string | null>(null);

  // 로그인 만료로 이동해 온 경우 안내
  useEffect(() => {
    if (new URLSearchParams(window.location.search).get('expired') === '1') {
      setNotice('로그인이 만료되었습니다. 다시 로그인해 주세요.');
    }
  }, []);

  const handleSubmit = async (e: FormEvent) => {
    e.preventDefault();
    setError(null);
    setIsLoading(true);
    try {
      const result = await authApi.login(form);
      setAuth(result.user, result.accessToken);
      router.push('/');
    } catch (err) {
      setError(err instanceof ApiError ? err.message : '로그인 중 오류가 발생했습니다.');
    } finally {
      setIsLoading(false);
    }
  };

  return (
    <div className="flex min-h-screen items-center justify-center bg-[var(--bg)] px-4">
      <div className="w-full max-w-sm">
        {/* Logo */}
        <div className="mb-8 text-center">
          <div className="mx-auto mb-4 flex h-10 w-10 items-center justify-center rounded-xl bg-[#5e6ad2] text-lg font-bold text-white">
            M
          </div>
          <h1 className="text-lg font-semibold text-[var(--text-primary)]">모의시험사이트</h1>
          <p className="mt-1 text-sm text-[var(--text-muted)]">계속하려면 로그인하세요</p>
        </div>

        {/* Form card */}
        <div className="rounded-xl border border-[var(--border)] bg-[var(--bg-surface)] p-6">
          {notice && !error && (
            <div className="mb-4 rounded-md border border-[var(--warning-border)] bg-[var(--warning-bg)] px-3 py-2.5 text-xs text-[var(--warning-text)]">
              {notice}
            </div>
          )}
          {error && (
            <div className="mb-4 rounded-md border border-[var(--danger-border)] bg-[var(--danger-bg)] px-3 py-2.5 text-xs text-[var(--danger-text)]">
              {error}
            </div>
          )}

          <form onSubmit={handleSubmit} className="flex flex-col gap-4">
            <Input
              label="이메일"
              type="email"
              value={form.email}
              onChange={(e) => setForm({ ...form, email: e.target.value })}
              placeholder="user@example.com"
              required
              autoFocus
            />
            <Input
              label="비밀번호"
              type="password"
              value={form.password}
              onChange={(e) => setForm({ ...form, password: e.target.value })}
              placeholder="비밀번호 입력"
              required
            />
            <Button type="submit" isLoading={isLoading} className="w-full mt-1">
              로그인
            </Button>
          </form>
        </div>

        <div className="mt-4 text-center text-xs text-[var(--text-faint)]">
          <p>계정이 없으신 경우 관리자에게 문의하세요</p>
          <p className="mt-2">
            ID를 잊으셨나요?{' '}
            <Link href="/auth/find-id" className="font-medium text-[#5e6ad2] hover:underline">
              ID 찾기
            </Link>
          </p>
        </div>
      </div>
    </div>
  );
}
