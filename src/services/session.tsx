import React, { createContext, useContext, useEffect, useMemo, useState } from 'react';
import { useLiveQuery } from 'dexie-react-hooks';
import { db, LOCAL_ACTOR_KEY } from '@/data/db';
import type { User } from '@/domain/types';
import { hasPermission, type PermissionKey } from '@/domain/permissions';

interface SessionValue {
  currentUser: User | undefined;
  users: User[];
  setCurrentUserId: (id: string) => void;
  can: (permission: PermissionKey) => boolean;
  canConfirmPerio: boolean;
  canSignReport: boolean;
  isAdmin: boolean;
}

const SessionContext = createContext<SessionValue | null>(null);

export function SessionProvider({ children }: { children: React.ReactNode }) {
  const users = useLiveQuery(() => db.users.filter((user) => user.active).toArray(), [], []) ?? [];
  const [currentUserId, setCurrentUserIdState] = useState(() => localStorage.getItem(LOCAL_ACTOR_KEY) ?? 'user-dentist');

  useEffect(() => {
    if (!users.some((user) => user.id === currentUserId) && users[0]) {
      setCurrentUserIdState(users[0].id);
    }
  }, [users, currentUserId]);

  const value = useMemo<SessionValue>(() => {
    const currentUser = users.find((user) => user.id === currentUserId) ?? users[0];
    return {
      currentUser,
      users,
      setCurrentUserId: (id) => {
        localStorage.setItem(LOCAL_ACTOR_KEY, id);
        setCurrentUserIdState(id);
      },
      can: (permission) => hasPermission(currentUser, permission),
      canConfirmPerio: hasPermission(currentUser, 'action.perioConfirm'),
      canSignReport: hasPermission(currentUser, 'action.reportSign'),
      // 仅用于少数仍按“管理员”总称展示的兼容位置；具体业务按钮使用 can(权限键)。
      isAdmin: currentUser?.role === 'ADMIN',
    };
  }, [users, currentUserId]);

  return <SessionContext.Provider value={value}>{children}</SessionContext.Provider>;
}

export function useSession(): SessionValue {
  const value = useContext(SessionContext);
  if (!value) throw new Error('useSession 必须在 SessionProvider 内使用');
  return value;
}
