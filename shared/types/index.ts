import type { CompanyFolderKind } from '../core/company-folder'

// Company Types
export interface Company {
  id: string
  name: string
  ownerId: string
  createdAt: Date
  updatedAt: Date
  /** With the shared company folder or without (shared/core/company-folder.ts); absent from an older server = `git`. */
  folderKind?: CompanyFolderKind
}

// Department Types
export interface Department {
  id: string
  companyId: string
  parentId: string | null

  name: string
  nameEn: string | null
  folder: string

  icon: string
  color: string
  description: string | null

  sortOrder: number
  isActive: boolean

  createdAt: string
  updatedAt: string
  createdBy: string | null
}

export interface DepartmentWithChildren extends Department {
  children: DepartmentWithChildren[]
  depth: number
  path: string // Full folder path like "sales/domestic/tokyo"
}

export interface CreateDepartmentInput {
  parentId?: string | null
  name: string
  nameEn?: string
  folder: string
  icon?: string
  color?: string
  description?: string
}

export interface UpdateDepartmentInput {
  name?: string
  /** null clears it (the admin console sends null for an emptied field). */
  nameEn?: string | null
  folder?: string
  icon?: string
  color?: string
  description?: string | null
  sortOrder?: number
  isActive?: boolean
}

export interface ReorderDepartmentItem {
  id: string
  parentId: string | null
  sortOrder: number
}

// Private folders (permission plan stage 3)
export * from './private-folders'

// Read-only company files for the chat AI (permission plan §11)
export * from './company-files'
