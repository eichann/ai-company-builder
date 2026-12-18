import { useCallback, useRef, useState } from 'react'
import { useLatestRef } from '../../../shared/hooks/useLatestRef'
import { draggedRecord, draggedRecordWord, dropEffectAllowed, type DraggedRecord } from '../../../shared/lib/dragTypes'
import { composerDragOf, type ComposerDrag } from '../recordDrop'

const IMAGE_MIME_TYPES = ['image/png', 'image/jpeg', 'image/gif', 'image/webp']
const MAX_IMAGES = 4
const MAX_IMAGE_SIZE = 2 * 1024 * 1024 // 2MB

interface Attachments {
  images: File[]
  filePaths: string[]
}

/**
 * Images and file references dropped on the composer, sent with the next
 * message; a dropped record goes to `onDropRecord` (the conversation's topic and summary). Every change tells `onAttachmentsChange` the count right away
 * (the conversation reads it when the member leaves, to keep a tab with
 * attachments).
 */
export function useComposerAttachments(
  onSend: (text: string, files?: File[], filePaths?: string[], now?: boolean) => void,
  onAttachmentsChange?: (count: number) => void,
  onDropRecord?: (record: DraggedRecord & { word: string }) => void,
) {
  const [attached, setAttached] = useState<Attachments>({ images: [], filePaths: [] })
  // What is dragged over the input (the drop frame says what dropping it does: recordDrop.ts).
  const [drag, setDrag] = useState<ComposerDrag>(null)
  const onDropRecordRef = useLatestRef(onDropRecord)
  const [imageWarning, setImageWarning] = useState('')
  const dragCounterRef = useRef(0)
  const currentRef = useRef(attached)
  const onAttachmentsChangeRef = useLatestRef(onAttachmentsChange)

  const update = useCallback((next: Attachments) => {
    const before = currentRef.current
    currentRef.current = next
    setAttached(next)
    const count = next.images.length + next.filePaths.length
    if (count !== before.images.length + before.filePaths.length) onAttachmentsChangeRef.current?.(count)
  }, [onAttachmentsChangeRef])

  const handleDragEnter = useCallback((e: React.DragEvent) => {
    e.preventDefault()
    e.stopPropagation()
    dragCounterRef.current++
    const over = composerDragOf(e.dataTransfer)
    // A record is taken only where the conversation handles it (not the composer preview without it).
    if (over && (over.kind === 'file' || onDropRecordRef.current)) setDrag(over)
  }, [onDropRecordRef])

  const handleDragLeave = useCallback((e: React.DragEvent) => {
    e.preventDefault()
    e.stopPropagation()
    dragCounterRef.current--
    if (dragCounterRef.current === 0) setDrag(null)
  }, [])

  const handleDragOver = useCallback((e: React.DragEvent) => {
    e.preventDefault()
    e.stopPropagation()
    // An effect the source allows, or the browser fires no drop (a tab or a record allows only link).
    const allowed = e.dataTransfer.effectAllowed
    const effect = (['copy', 'link', 'move'] as const).find(d => dropEffectAllowed(allowed, d))
    if (effect) e.dataTransfer.dropEffect = effect
  }, [])

  const handleDrop = useCallback((e: React.DragEvent) => {
    e.preventDefault()
    e.stopPropagation()
    setDrag(null)
    dragCounterRef.current = 0
    const current = currentRef.current

    // A record (やること, 案件…): the consultation becomes one about it (ChatConversation decides).
    const record = draggedRecord(e.dataTransfer)
    if (record) {
      onDropRecordRef.current?.({ ...record, word: draggedRecordWord(e.dataTransfer) ?? '記録' })
      return
    }

    // File paths from the file tree
    const rawPaths = e.dataTransfer.getData('application/x-file-paths')
    if (rawPaths) {
      try {
        const paths: string[] = JSON.parse(rawPaths)
        const existing = new Set(current.filePaths)
        const newPaths = paths.filter(p => !existing.has(p))
        if (newPaths.length > 0) update({ ...current, filePaths: [...current.filePaths, ...newPaths] })
        return
      } catch { /* fall through to image handling */ }
    }

    // Image files (max 4 attached by dropping, max 2MB each)
    const validFiles = Array.from(e.dataTransfer.files).filter(f => IMAGE_MIME_TYPES.includes(f.type))
    const oversized = validFiles.filter(f => f.size > MAX_IMAGE_SIZE)
    const files = validFiles.filter(f => f.size <= MAX_IMAGE_SIZE)
    const warnings: string[] = []
    if (oversized.length > 0) warnings.push(`${oversized.length}件の画像が2MBを超えています`)
    if (files.length > 0) {
      // The limit applies to what is dropped now: images already attached stay — returned waiting
      // messages may hold more than the limit, and dropping one more must not remove any of them.
      const room = Math.max(0, MAX_IMAGES - current.images.length)
      if (files.length > room) warnings.push(`画像は最大${MAX_IMAGES}枚までです`)
      if (room > 0) update({ ...current, images: [...current.images, ...files.slice(0, room)] })
    }
    if (warnings.length > 0) {
      setImageWarning(warnings.join('、'))
      setTimeout(() => setImageWarning(''), 4000)
    }
  }, [update, onDropRecordRef])

  const removeImage = useCallback((index: number) => {
    const current = currentRef.current
    update({ ...current, images: current.images.filter((_, i) => i !== index) })
  }, [update])

  const removeFilePath = useCallback((index: number) => {
    const current = currentRef.current
    update({ ...current, filePaths: current.filePaths.filter((_, i) => i !== index) })
  }, [update])

  // Read and set by the conversation (ChatInputApi): what a waiting message or a stopped send
  // gives back is set as it was, past the drop limit — it was accepted once, nothing is dropped.
  const getAttachments = useCallback(() => ({ files: [...currentRef.current.images], filePaths: [...currentRef.current.filePaths] }), [])
  const setAttachments = useCallback((value: { files: File[]; filePaths: string[] }) => {
    update({ images: [...value.files], filePaths: [...value.filePaths] })
  }, [update])

  const sendWithAttachments = useCallback((text: string, now = false) => {
    const { images, filePaths } = currentRef.current
    onSend(text, images.length > 0 ? [...images] : undefined, filePaths.length > 0 ? [...filePaths] : undefined, now)
    update({ images: [], filePaths: [] })
  }, [onSend, update])

  return {
    images: attached.images,
    filePaths: attached.filePaths,
    drag,
    imageWarning,
    dropHandlers: { onDragEnter: handleDragEnter, onDragLeave: handleDragLeave, onDragOver: handleDragOver, onDrop: handleDrop },
    removeImage,
    removeFilePath,
    sendWithAttachments,
    getAttachments,
    setAttachments,
  }
}
