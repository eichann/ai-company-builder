'use client'

import { GroupsPage } from '@/components/groups/groups-page'

// グループ管理 (formerly 見える人のまとまり) (owners and admins; server.md "Groups"). Reached from 「メンバー」.
export default function Page() {
  return <GroupsPage />
}
