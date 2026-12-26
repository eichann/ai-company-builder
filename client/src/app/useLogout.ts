import { useCallback } from 'react'
import { useAuthStore } from '../stores/authStore'
import { forgetNotices } from '../features/sync/lastingNotice'

/** The one way out for the person on screen: every open tab is saved first (`confirmLeave`), then nothing of theirs stays. */
export function useLogout(confirmLeave: () => Promise<boolean>) {
  return useCallback(async () => {
    if (!await confirmLeave()) return
    const { user, signOut } = useAuthStore.getState()
    try {
      await signOut()
      if (user) forgetNotices(user.id)
    } catch (error) {
      console.error('Logout failed:', error)
    }
  }, [confirmLeave])
}
