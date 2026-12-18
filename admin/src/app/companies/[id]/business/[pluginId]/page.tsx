'use client'

import { use } from 'react'

import { BusinessDetailPage } from '@/components/business/business-pages'

// One business on 「業務」 (管理画面の整理 段1).
export default function BusinessPage({ params }: { params: Promise<{ pluginId: string }> }) {
  const { pluginId } = use(params)
  return <BusinessDetailPage pluginId={pluginId} />
}
