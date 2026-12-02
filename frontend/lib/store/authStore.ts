// lib/store/authStore.ts
// 역할: 전역 인증 상태 관리 (Zustand)
// 설계 이유: Context API 대신 Zustand 사용 — 컴포넌트 외부에서도 상태 접근 가능

'use client';

import { create } from 'zustand';
import { User } from '../types';

interface AuthState {
  user: User | null;
  accessToken: string | null;
  isInitialized: boolean;

  setAuth: (user: User, token: string) => void;
  clearAuth: () => void;
  initialize: () => void;
  updateUser: (partial: Partial<User>) => void;
}

// JWT 만료 시각(exp) 확인 — 만료된 토큰이면 앱을 열 때 바로 로그아웃 상태로 시작한다
const isTokenExpired = (token: string): boolean => {
  try {
    const payload = JSON.parse(atob(token.split('.')[1].replace(/-/g, '+').replace(/_/g, '/')));
    return typeof payload.exp === 'number' && payload.exp * 1000 <= Date.now();
  } catch {
    return false; // 형식을 알 수 없으면 서버 판단(401 처리)에 맡긴다
  }
};

export const useAuthStore = create<AuthState>((set) => ({
  user: null,
  accessToken: null,
  isInitialized: false,

  // 로그인 성공 시 호출 — localStorage에 토큰 저장
  setAuth: (user, token) => {
    if (typeof window !== 'undefined') {
      localStorage.setItem('accessToken', token);
      localStorage.setItem('user', JSON.stringify(user));
    }
    set({ user, accessToken: token });
  },

  // 사용자 정보 부분 업데이트 (예: mustChangePassword 해제)
  updateUser: (partial) => {
    set((state) => {
      if (!state.user) return {};
      const updated = { ...state.user, ...partial };
      if (typeof window !== 'undefined') {
        localStorage.setItem('user', JSON.stringify(updated));
      }
      return { user: updated };
    });
  },

  // 로그아웃 시 호출
  clearAuth: () => {
    if (typeof window !== 'undefined') {
      localStorage.removeItem('accessToken');
      localStorage.removeItem('user');
    }
    set({ user: null, accessToken: null });
  },

  // 앱 시작 시 localStorage에서 복원
  initialize: () => {
    if (typeof window !== 'undefined') {
      const token = localStorage.getItem('accessToken');
      const userStr = localStorage.getItem('user');
      // 저장된 로그인이 이미 만료됨 → 지우고 로그인 화면으로 (안내 문구 표시)
      if (token && isTokenExpired(token)) {
        localStorage.removeItem('accessToken');
        localStorage.removeItem('user');
        set({ isInitialized: true });
        if (!window.location.pathname.startsWith('/auth/')) {
          window.location.replace('/auth/login?expired=1');
        }
        return;
      }
      if (token && userStr) {
        try {
          const user = JSON.parse(userStr) as User;
          set({ user, accessToken: token, isInitialized: true });
          return;
        } catch {
          localStorage.removeItem('accessToken');
          localStorage.removeItem('user');
        }
      }
    }
    set({ isInitialized: true });
  },
}));
