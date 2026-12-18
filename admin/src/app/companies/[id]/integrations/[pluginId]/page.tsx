'use client'

import { use } from 'react'

import { ConnectorDetailPage } from '../connector-detail'

// One connector on 「つなぎ先」 (管理画面の整理 段1).
export default function ConnectorPage({ params }: { params: Promise<{ pluginId: string }> }) {
  const { pluginId } = use(params)
  return <ConnectorDetailPage pluginId={pluginId} />
}
