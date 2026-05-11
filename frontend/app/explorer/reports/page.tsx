'use client'

import { useState, useEffect, useRef, useCallback, useMemo } from 'react'
import { useApp } from '@/lib/store'
import { apiListRuns, apiBrowse, apiFetchFileText, apiBrowseViewUrl, apiBrowseChunk, apiBrowseDiff, apiBrowseSearch, DirEntry, DiffHunk, SearchResult } from '@/lib/api'

// ── Types ─────────────────────────────────────────────────────────────────────

interface Run { id: number; run_job_path: string; created_at: string }

interface TreeNode extends DirEntry {
  children?: TreeNode[]
  loaded?: boolean
  open?: boolean
}

interface ChunkState {
  lines: string[]
  byteOffset: number
  nextOffset: number
  totalSize: number
  eof: boolean
  hasMoreBefore: boolean
}

interface Tab {
  file: TreeNode
  content: string | null   // null=loading, '__binary__', '__error__', or text
  loading: boolean
  chunks?: ChunkState       // set for large text files (chunked streaming mode)
}

interface PaneState {
  tabs: Tab[]
  activeTabIdx: number
}

// ── Helpers ───────────────────────────────────────────────────────────────────

function fmtSize(bytes: number) {
  if (bytes < 1024) return `${bytes} B`
  if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(1)} KB`
  return `${(bytes / (1024 * 1024)).toFixed(1)} MB`
}

const LARGE_FILE_THRESHOLD = 512 * 1024  // 512 KB — above this use chunked loading

const TEXT_EXTS = new Set([
  '.txt', '.log', '.rpt', '.out', '.csv', '.tsv', '.md',
  '.sh', '.py', '.tcl', '.v', '.sv', '.sdc', '.lef',
  '.json', '.yaml', '.yml', '.xml', '.cfg', '.ini', '.env',
])

function isHtml(e: DirEntry) { return e.ext === '.html' || e.ext === '.htm' }
function isText(e: DirEntry) { return TEXT_EXTS.has(e.ext ?? '') }
function canPreview(e: DirEntry) { return isHtml(e) || isText(e) }

function escapeRegex(s: string) {
  return s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')
}

// Renders text with all occurrences of `query` highlighted.
// `activeIdx` (0-based) gets a stronger highlight colour and a data attribute for scrolling.
function HighlightText({ text, query, activeIdx = -1, idPrefix = 'hl' }: {
  text: string; query: string; activeIdx?: number; idPrefix?: string
}) {
  if (!query) return <>{text}</>
  let re: RegExp
  try { re = new RegExp(escapeRegex(query), 'gi') } catch { return <>{text}</> }

  const parts: React.ReactNode[] = []
  let last = 0, matchNum = 0, m: RegExpExecArray | null
  while ((m = re.exec(text)) !== null) {
    if (m.index > last) parts.push(text.slice(last, m.index))
    const isActive = matchNum === activeIdx
    parts.push(
      <mark
        key={matchNum}
        id={`${idPrefix}-${matchNum}`}
        className={isActive
          ? 'bg-orange-300 text-orange-900 rounded-sm outline outline-1 outline-orange-500'
          : 'bg-yellow-200 text-yellow-900 rounded-sm'}
      >
        {m[0]}
      </mark>
    )
    last = m.index + m[0].length
    matchNum++
  }
  if (last < text.length) parts.push(text.slice(last))
  return <>{parts}</>
}

// ── File icon ─────────────────────────────────────────────────────────────────

function FileIcon({ entry, className = 'w-4 h-4' }: { entry: DirEntry; className?: string }) {
  if (entry.type === 'dir') return (
    <svg className={`${className} text-amber-400`} fill="currentColor" viewBox="0 0 20 20">
      <path d="M2 6a2 2 0 012-2h5l2 2h5a2 2 0 012 2v6a2 2 0 01-2 2H4a2 2 0 01-2-2V6z" />
    </svg>
  )
  if (isHtml(entry)) return (
    <svg className={`${className} text-orange-400`} fill="none" stroke="currentColor" viewBox="0 0 24 24">
      <path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2} d="M10 20l4-16m4 4l4 4-4 4M6 16l-4-4 4-4" />
    </svg>
  )
  if (entry.ext === '.log' || entry.ext === '.out') return (
    <svg className={`${className} text-slate-400`} fill="none" stroke="currentColor" viewBox="0 0 24 24">
      <path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2} d="M9 12h6m-6 4h6M5 8h14M5 4h14" />
    </svg>
  )
  return (
    <svg className={`${className} text-blue-400`} fill="none" stroke="currentColor" viewBox="0 0 24 24">
      <path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2}
        d="M9 12h6m-6 4h6m2 5H7a2 2 0 01-2-2V5a2 2 0 012-2h5.586a1 1 0 01.707.293l5.414 5.414a1 1 0 01.293.707V19a2 2 0 01-2 2z" />
    </svg>
  )
}

// ── Tree node (lazy) ──────────────────────────────────────────────────────────

function TreeItem({
  node, depth, selectedPath, openPaths, onSelectFile, onToggleDir,
}: {
  node: TreeNode
  depth: number
  selectedPath: string | null
  openPaths: Set<string>
  onSelectFile: (n: TreeNode) => void
  onToggleDir: (n: TreeNode) => void
}) {
  const isSelected = selectedPath === node.path
  const isOpen = openPaths.has(node.path)
  const indent = depth * 14 + 8

  if (node.type === 'dir') {
    return (
      <div>
        <button
          onClick={() => onToggleDir(node)}
          className="w-full flex items-center gap-1.5 py-1 text-left hover:bg-slate-100 rounded transition-colors text-xs"
          style={{ paddingLeft: indent }}
        >
          <svg
            className={`w-3 h-3 text-slate-400 flex-shrink-0 transition-transform duration-150 ${node.open ? 'rotate-90' : ''}`}
            fill="currentColor" viewBox="0 0 20 20"
          >
            {node.has_children !== false
              ? <path fillRule="evenodd" d="M7.293 14.707a1 1 0 010-1.414L10.586 10 7.293 6.707a1 1 0 011.414-1.414l4 4a1 1 0 010 1.414l-4 4a1 1 0 01-1.414 0z" clipRule="evenodd" />
              : <circle cx="10" cy="10" r="2" />
            }
          </svg>
          <FileIcon entry={node} className="w-3.5 h-3.5 flex-shrink-0" />
          <span className="text-slate-700 font-medium truncate">{node.name}</span>
          {!node.loaded && node.open && (
            <span className="ml-auto mr-2 w-3 h-3 border border-slate-300 border-t-slate-500 rounded-full animate-spin flex-shrink-0" />
          )}
        </button>
        {node.open && node.loaded && node.children && (
          <div>
            {node.children.length === 0 && (
              <p className="text-slate-400 text-xs italic py-1" style={{ paddingLeft: indent + 20 }}>Empty folder</p>
            )}
            {node.children.map(child => (
              <TreeItem key={child.path} node={child} depth={depth + 1}
                selectedPath={selectedPath} openPaths={openPaths}
                onSelectFile={onSelectFile} onToggleDir={onToggleDir} />
            ))}
          </div>
        )}
      </div>
    )
  }

  return (
    <button
      onClick={() => onSelectFile(node)}
      title={node.path}
      className={`w-full flex items-center gap-1.5 py-1 text-left rounded transition-colors text-xs ${
        isSelected ? 'bg-blue-50 text-blue-700'
          : isOpen ? 'text-slate-700 hover:bg-slate-100'
          : 'hover:bg-slate-100 text-slate-600'
      }`}
      style={{ paddingLeft: indent + 14 }}
    >
      <FileIcon entry={node} className="w-3.5 h-3.5 flex-shrink-0" />
      <span className="truncate flex-1">{node.name}</span>
      {isOpen && !isSelected && <span className="w-1.5 h-1.5 rounded-full bg-blue-400 flex-shrink-0 mr-1" />}
      {node.size !== undefined && !isOpen && (
        <span className="text-slate-400 text-[10px] mr-2 flex-shrink-0">{fmtSize(node.size)}</span>
      )}
    </button>
  )
}

// ── Breadcrumb ────────────────────────────────────────────────────────────────

function Breadcrumb({ path, onNavigate }: { path: string; onNavigate: (p: string) => void }) {
  const parts = path.split('/').filter(Boolean)
  return (
    <div className="flex items-center gap-0.5 text-xs text-slate-500 flex-wrap min-w-0">
      <button onClick={() => onNavigate('/')} className="hover:text-blue-600 font-mono flex-shrink-0">/</button>
      {parts.map((part, i) => {
        const partPath = '/' + parts.slice(0, i + 1).join('/')
        const isLast = i === parts.length - 1
        return (
          <span key={partPath} className="flex items-center gap-0.5 min-w-0">
            <span className="text-slate-300">/</span>
            {isLast
              ? <span className="font-semibold text-slate-700 truncate">{part}</span>
              : <button onClick={() => onNavigate(partPath)} className="hover:text-blue-600 font-mono truncate">{part}</button>
            }
          </span>
        )
      })}
    </div>
  )
}

// ── Chunked viewer (for large text files) ─────────────────────────────────────

function ChunkedViewer({ filePath, initialChunks, searchQuery = '', searchActiveIdx = -1, idPrefix = 'chunk-hl' }: {
  filePath: string
  initialChunks: ChunkState
  searchQuery?: string
  searchActiveIdx?: number
  idPrefix?: string
}) {
  const [lines, setLines] = useState<string[]>(initialChunks.lines)
  const [byteOffset, setByteOffset] = useState(initialChunks.byteOffset)
  const [nextOffset, setNextOffset] = useState(initialChunks.nextOffset)
  const [eof, setEof] = useState(initialChunks.eof)
  const [hasMoreBefore, setHasMoreBefore] = useState(initialChunks.hasMoreBefore)
  const [loadingBefore, setLoadingBefore] = useState(false)
  const [loadingAfter, setLoadingAfter] = useState(false)

  async function loadBefore() {
    if (loadingBefore || !hasMoreBefore) return
    setLoadingBefore(true)
    try {
      const chunk = await apiBrowseChunk(filePath, { offset: Math.max(0, byteOffset - 1_000_000) })
      setLines(prev => [...chunk.lines, ...prev])
      setByteOffset(chunk.byte_offset)
      setHasMoreBefore(chunk.has_more_before)
    } catch { } finally {
      setLoadingBefore(false)
    }
  }

  async function loadAfter() {
    if (loadingAfter || eof) return
    setLoadingAfter(true)
    try {
      const chunk = await apiBrowseChunk(filePath, { offset: nextOffset })
      setLines(prev => [...prev, ...chunk.lines])
      setNextOffset(chunk.next_offset)
      setEof(chunk.eof)
    } catch { } finally {
      setLoadingAfter(false)
    }
  }

  const totalSize = initialChunks.totalSize

  return (
    <div className="flex flex-col h-full min-h-0">
      {/* Status bar */}
      <div className="flex-shrink-0 flex items-center gap-3 px-4 py-1.5 bg-slate-50 border-b border-slate-100 text-xs text-slate-500">
        <span>{fmtSize(totalSize)} file</span>
        <span className="text-slate-300">·</span>
        <span>Showing {lines.length} lines</span>
        {hasMoreBefore && <span className="text-amber-500 ml-1">↑ more before</span>}
        {!eof && <span className="text-amber-500 ml-1">↓ more after</span>}
      </div>

      {/* Load earlier */}
      {hasMoreBefore && (
        <div className="flex-shrink-0 flex justify-center py-2 border-b border-slate-100 bg-white">
          <button
            onClick={loadBefore}
            disabled={loadingBefore}
            className="flex items-center gap-1.5 px-3 py-1 rounded bg-slate-100 text-slate-600 text-xs hover:bg-slate-200 disabled:opacity-50 transition-colors"
          >
            {loadingBefore
              ? <span className="w-3 h-3 border border-slate-400 border-t-transparent rounded-full animate-spin" />
              : <svg className="w-3 h-3" fill="none" stroke="currentColor" viewBox="0 0 24 24">
                  <path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2} d="M5 15l7-7 7 7" />
                </svg>
            }
            Load earlier
          </button>
        </div>
      )}

      {/* File content */}
      <div className="flex-1 overflow-auto">
        <pre className="text-xs font-mono text-gray-700 leading-relaxed p-5 whitespace-pre-wrap break-words">
          <HighlightText text={lines.join('\n')} query={searchQuery} activeIdx={searchActiveIdx} idPrefix={idPrefix} />
        </pre>

        {/* Load more */}
        {!eof ? (
          <div className="flex justify-center py-3 border-t border-slate-100">
            <button
              onClick={loadAfter}
              disabled={loadingAfter}
              className="flex items-center gap-1.5 px-3 py-1 rounded bg-slate-100 text-slate-600 text-xs hover:bg-slate-200 disabled:opacity-50 transition-colors"
            >
              {loadingAfter
                ? <span className="w-3 h-3 border border-slate-400 border-t-transparent rounded-full animate-spin" />
                : <svg className="w-3 h-3" fill="none" stroke="currentColor" viewBox="0 0 24 24">
                    <path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2} d="M19 9l-7 7-7-7" />
                  </svg>
              }
              Load more
            </button>
          </div>
        ) : (
          <div className="text-center text-xs text-slate-300 py-2 pb-4">— end of file —</div>
        )}
      </div>
    </div>
  )
}

// ── Viewer pane ───────────────────────────────────────────────────────────────

function ViewerPane({
  pane, paneIdx, isActive, isSplit,
  onFocus, onSetActiveTab, onCloseTab, onMoveTab,
  onDragStart, onDrop,
}: {
  pane: PaneState
  paneIdx: 0 | 1
  isActive: boolean
  isSplit: boolean
  onFocus: () => void
  onSetActiveTab: (idx: number) => void
  onCloseTab: (idx: number, e: React.MouseEvent) => void
  onMoveTab: (idx: number) => void
  onDragStart: (paneIdx: 0 | 1, tabIdx: number) => void
  onDrop: (toPaneIdx: 0 | 1) => void
}) {
  const activeTab = pane.tabs[pane.activeTabIdx] ?? null
  const [dragOver, setDragOver] = useState(false)
  const [fileSearch, setFileSearch] = useState({ open: false, query: '', activeIdx: 0 })
  const searchInputRef = useRef<HTMLInputElement>(null)
  const idPrefix = `p${paneIdx}-hl`

  // Text content eligible for in-file search (null for HTML / binary / not loaded)
  const searchableContent = !activeTab ? null
    : activeTab.chunks ? activeTab.chunks.lines.join('\n')
    : activeTab.content && !isHtml(activeTab.file)
        && activeTab.content !== '__binary__' && activeTab.content !== '__error__'
      ? activeTab.content : null

  const totalMatches = useMemo(() => {
    if (!fileSearch.open || !fileSearch.query || !searchableContent) return 0
    try { return (searchableContent.match(new RegExp(escapeRegex(fileSearch.query), 'gi')) ?? []).length }
    catch { return 0 }
  }, [fileSearch.open, fileSearch.query, searchableContent])

  // Clamp activeIdx when results change
  useEffect(() => {
    if (totalMatches > 0 && fileSearch.activeIdx >= totalMatches)
      setFileSearch(s => ({ ...s, activeIdx: totalMatches - 1 }))
  }, [totalMatches]) // eslint-disable-line

  // Scroll to active match
  useEffect(() => {
    if (!fileSearch.open || !fileSearch.query || totalMatches === 0) return
    document.getElementById(`${idPrefix}-${fileSearch.activeIdx}`)
      ?.scrollIntoView({ behavior: 'smooth', block: 'center' })
  }, [fileSearch.activeIdx, fileSearch.open, fileSearch.query, totalMatches]) // eslint-disable-line

  // Ctrl+F shortcut for the active pane
  useEffect(() => {
    function onKey(e: KeyboardEvent) {
      if ((e.ctrlKey || e.metaKey) && e.key === 'f' && isActive && searchableContent) {
        e.preventDefault()
        setFileSearch(s => ({ ...s, open: true }))
        setTimeout(() => searchInputRef.current?.focus(), 30)
      }
      if (e.key === 'Escape' && fileSearch.open && isActive)
        setFileSearch({ open: false, query: '', activeIdx: 0 })
    }
    window.addEventListener('keydown', onKey)
    return () => window.removeEventListener('keydown', onKey)
  }, [isActive, fileSearch.open, searchableContent]) // eslint-disable-line

  function navigate(dir: 1 | -1) {
    if (totalMatches === 0) return
    setFileSearch(s => ({ ...s, activeIdx: (s.activeIdx + dir + totalMatches) % totalMatches }))
  }

  function openSearch() {
    setFileSearch(s => ({ ...s, open: true }))
    setTimeout(() => searchInputRef.current?.focus(), 30)
  }

  function closeSearch() { setFileSearch({ open: false, query: '', activeIdx: 0 }) }

  function openInNewTab(file: TreeNode) {
    window.open(apiBrowseViewUrl(file.path), '_blank', 'noopener')
  }

  function handleDragOver(e: React.DragEvent) {
    e.preventDefault(); e.dataTransfer.dropEffect = 'move'; setDragOver(true)
  }
  function handleDrop(e: React.DragEvent) {
    e.preventDefault(); setDragOver(false); onDrop(paneIdx)
  }

  return (
    <div
      className={`flex flex-col flex-1 min-w-0 overflow-hidden border-t-2 transition-colors relative ${
        dragOver ? 'border-blue-400' : isActive && isSplit ? 'border-blue-500' : 'border-transparent'
      }`}
      onClick={onFocus}
      onDragOver={handleDragOver}
      onDragLeave={e => { if (!e.currentTarget.contains(e.relatedTarget as Node)) setDragOver(false) }}
      onDrop={handleDrop}
    >
      {/* Drop overlay */}
      {dragOver && (
        <div className="absolute inset-0 z-20 pointer-events-none rounded border-2 border-blue-400 bg-blue-50/40 flex items-center justify-center">
          <div className="flex items-center gap-2 bg-blue-600 text-white text-sm font-semibold px-4 py-2 rounded-lg shadow-lg">
            <svg className="w-4 h-4" fill="none" stroke="currentColor" viewBox="0 0 24 24">
              <path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2} d="M12 4v16m8-8H4" />
            </svg>
            Drop to open here
          </div>
        </div>
      )}

      {/* Tab bar */}
      {pane.tabs.length > 0 ? (
        <div className="flex-shrink-0 flex items-end overflow-x-auto border-b border-gray-200 bg-slate-50" style={{ scrollbarWidth: 'thin' }}>
          {pane.tabs.map((tab, idx) => {
            const active = idx === pane.activeTabIdx
            return (
              <button
                key={tab.file.path}
                draggable={isSplit}
                onDragStart={e => { e.stopPropagation(); onDragStart(paneIdx, idx) }}
                onClick={e => { e.stopPropagation(); onSetActiveTab(idx) }}
                className={`group flex items-center gap-1.5 px-3 py-2 text-xs border-r border-gray-200 flex-shrink-0 max-w-[180px] transition-colors relative cursor-grab active:cursor-grabbing ${
                  active ? 'bg-white text-gray-800 font-medium' : 'bg-slate-50 text-slate-500 hover:bg-slate-100 hover:text-slate-700'
                }`}
              >
                {active && <span className="absolute top-0 left-0 right-0 h-0.5 bg-blue-500 rounded-b" />}
                {tab.loading
                  ? <span className="w-3 h-3 border border-slate-300 border-t-slate-500 rounded-full animate-spin flex-shrink-0" />
                  : <FileIcon entry={tab.file} className="w-3.5 h-3.5 flex-shrink-0" />
                }
                <span className="truncate">{tab.file.name}</span>
                {isSplit && (
                  <span onClick={e => { e.stopPropagation(); onMoveTab(idx) }} role="button" title="Move to other pane"
                    className={`ml-0.5 flex-shrink-0 rounded p-0.5 transition-colors ${
                      active ? 'text-gray-300 hover:text-gray-600 hover:bg-gray-100' : 'text-transparent group-hover:text-slate-300 hover:!text-slate-500 hover:bg-slate-200'
                    }`}>
                    <svg className="w-3 h-3" fill="none" stroke="currentColor" viewBox="0 0 24 24">
                      <path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2}
                        d={paneIdx === 0 ? 'M13 5l7 7-7 7M5 12h15' : 'M11 19l-7-7 7-7M19 12H4'} />
                    </svg>
                  </span>
                )}
                <span onClick={e => onCloseTab(idx, e)} role="button"
                  className={`ml-0.5 flex-shrink-0 rounded p-0.5 transition-colors ${
                    active ? 'text-gray-400 hover:text-gray-700 hover:bg-gray-100' : 'text-transparent group-hover:text-slate-400 hover:!text-slate-600 hover:bg-slate-200'
                  }`}>
                  <svg className="w-3 h-3" fill="none" stroke="currentColor" viewBox="0 0 24 24">
                    <path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2.5} d="M6 18L18 6M6 6l12 12" />
                  </svg>
                </span>
              </button>
            )
          })}
        </div>
      ) : (
        <div className="flex-shrink-0 h-9 border-b border-gray-200 bg-slate-50 flex items-center px-4">
          <p className="text-xs text-slate-400 italic">
            {isActive || !isSplit ? 'Click files in the tree to open them here' : 'Click to focus, then drag or open files here'}
          </p>
        </div>
      )}

      {/* File path bar */}
      {activeTab && (
        <div className="flex items-center gap-2 px-3 py-1.5 border-b border-gray-100 bg-white flex-shrink-0">
          <p className="text-xs text-gray-400 font-mono truncate flex-1">{activeTab.file.path}</p>
          {activeTab.file.size !== undefined && (
            <span className="text-xs text-slate-400 flex-shrink-0">{fmtSize(activeTab.file.size)}</span>
          )}
          {/* Search toggle */}
          {searchableContent && (
            <button
              onClick={e => { e.stopPropagation(); fileSearch.open ? closeSearch() : openSearch() }}
              title="Search in file (Ctrl+F)"
              className={`flex items-center gap-1 px-2 py-1 rounded text-xs font-semibold border transition-colors flex-shrink-0 ${
                fileSearch.open
                  ? 'bg-yellow-100 text-yellow-700 border-yellow-300'
                  : 'bg-white text-slate-500 border-slate-200 hover:bg-slate-50 hover:text-slate-700'
              }`}
            >
              <svg className="w-3 h-3" fill="none" stroke="currentColor" viewBox="0 0 24 24">
                <path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2} d="M21 21l-6-6m2-5a7 7 0 11-14 0 7 7 0 0114 0z" />
              </svg>
              Find
            </button>
          )}
          <button
            onClick={e => { e.stopPropagation(); openInNewTab(activeTab.file) }}
            className="flex items-center gap-1 px-2 py-1 rounded text-xs font-semibold bg-blue-600 text-white hover:bg-blue-500 transition-colors flex-shrink-0"
          >
            <svg className="w-3 h-3" fill="none" stroke="currentColor" viewBox="0 0 24 24">
              <path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2} d="M10 6H6a2 2 0 00-2 2v10a2 2 0 002 2h10a2 2 0 002-2v-4M14 4h6m0 0v6m0-6L10 14" />
            </svg>
            New tab
          </button>
        </div>
      )}

      {/* In-file search bar */}
      {fileSearch.open && searchableContent && (
        <div className="flex-shrink-0 flex items-center gap-2 px-3 py-1.5 border-b border-yellow-200 bg-yellow-50">
          <svg className="w-3.5 h-3.5 text-yellow-600 flex-shrink-0" fill="none" stroke="currentColor" viewBox="0 0 24 24">
            <path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2} d="M21 21l-6-6m2-5a7 7 0 11-14 0 7 7 0 0114 0z" />
          </svg>
          <input
            ref={searchInputRef}
            value={fileSearch.query}
            onChange={e => setFileSearch(s => ({ ...s, query: e.target.value, activeIdx: 0 }))}
            onKeyDown={e => {
              if (e.key === 'Enter') navigate(e.shiftKey ? -1 : 1)
              if (e.key === 'Escape') closeSearch()
            }}
            placeholder="Search in file… (Enter = next, Shift+Enter = prev)"
            className="flex-1 bg-transparent text-xs font-mono text-slate-700 placeholder-slate-400 focus:outline-none min-w-0"
          />
          {fileSearch.query && (
            <span className="text-xs text-slate-500 flex-shrink-0 tabular-nums">
              {totalMatches === 0 ? 'No matches' : `${fileSearch.activeIdx + 1} / ${totalMatches}`}
            </span>
          )}
          <button onClick={() => navigate(-1)} disabled={totalMatches === 0} title="Previous (Shift+Enter)"
            className="p-1 rounded hover:bg-yellow-200 disabled:opacity-30 text-slate-600 transition-colors">
            <svg className="w-3 h-3" fill="none" stroke="currentColor" viewBox="0 0 24 24">
              <path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2} d="M5 15l7-7 7 7" />
            </svg>
          </button>
          <button onClick={() => navigate(1)} disabled={totalMatches === 0} title="Next (Enter)"
            className="p-1 rounded hover:bg-yellow-200 disabled:opacity-30 text-slate-600 transition-colors">
            <svg className="w-3 h-3" fill="none" stroke="currentColor" viewBox="0 0 24 24">
              <path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2} d="M19 9l-7 7-7-7" />
            </svg>
          </button>
          <button onClick={closeSearch} className="p-1 rounded hover:bg-yellow-200 text-slate-400 hover:text-slate-600 transition-colors">
            <svg className="w-3 h-3" fill="none" stroke="currentColor" viewBox="0 0 24 24">
              <path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2} d="M6 18L18 6M6 6l12 12" />
            </svg>
          </button>
        </div>
      )}

      {/* Content */}
      <div className="flex-1 overflow-auto flex flex-col min-h-0">
        {!activeTab ? (
          <div className="flex-1 flex items-center justify-center text-slate-300">
            <svg className="w-8 h-8" fill="none" stroke="currentColor" viewBox="0 0 24 24">
              <path strokeLinecap="round" strokeLinejoin="round" strokeWidth={1.5}
                d="M9 12h6m-6 4h6m2 5H7a2 2 0 01-2-2V5a2 2 0 012-2h5.586a1 1 0 01.707.293l5.414 5.414a1 1 0 01.293.707V19a2 2 0 01-2 2z" />
            </svg>
          </div>
        ) : activeTab.loading ? (
          <div className="flex items-center gap-2 text-slate-400 text-sm p-6">
            <span className="w-4 h-4 border-2 border-slate-300 border-t-slate-500 rounded-full animate-spin" />
            Loading…
          </div>
        ) : activeTab.content === '__binary__' ? (
          <div className="flex flex-col items-center justify-center flex-1 gap-3 text-slate-400">
            <svg className="w-10 h-10 text-slate-200" fill="none" stroke="currentColor" viewBox="0 0 24 24">
              <path strokeLinecap="round" strokeLinejoin="round" strokeWidth={1.5}
                d="M9 3H5a2 2 0 00-2 2v14a2 2 0 002 2h14a2 2 0 002-2V9l-6-6zM9 3v6h6" />
            </svg>
            <p className="text-sm">Binary file — use &ldquo;New tab&rdquo; to download.</p>
          </div>
        ) : activeTab.content === '__error__' ? (
          <div className="flex flex-col items-center justify-center flex-1 gap-2 text-red-400">
            <p className="text-sm">Failed to load file.</p>
          </div>
        ) : activeTab.chunks ? (
          <ChunkedViewer
            filePath={activeTab.file.path}
            initialChunks={activeTab.chunks}
            searchQuery={fileSearch.open ? fileSearch.query : ''}
            searchActiveIdx={fileSearch.activeIdx}
            idPrefix={idPrefix}
          />
        ) : activeTab.content !== null && isHtml(activeTab.file) ? (
          <iframe
            srcDoc={activeTab.content}
            sandbox="allow-scripts allow-same-origin"
            className="flex-1 w-full border-0"
            style={{ minHeight: '100%' }}
            title={activeTab.file.name}
          />
        ) : activeTab.content !== null ? (
          <pre className="text-xs font-mono text-gray-700 leading-relaxed p-5 whitespace-pre-wrap break-words">
            <HighlightText
              text={activeTab.content}
              query={fileSearch.open ? fileSearch.query : ''}
              activeIdx={fileSearch.activeIdx}
              idPrefix={idPrefix}
            />
          </pre>
        ) : null}
      </div>
    </div>
  )
}

// ── Main page ─────────────────────────────────────────────────────────────────

type ReportsSessionData = {
  activePath: string
  activePaneIdx: 0 | 1
  splitMode: boolean
  splitPct: number
  panes: Array<{ activeTabIdx: number; tabs: Array<{ file: DirEntry }> }>
}

// In-memory cache (navigate away/back in the same JS context).
// localStorage backs it up so HMR module reloads and page refreshes also work.
const REPORTS_LS_KEY = 'kit_explorer_reports_session'
let _mem: ReportsSessionData | null = null

function saveReportsSession(s: ReportsSessionData) {
  _mem = s
  try { localStorage.setItem(REPORTS_LS_KEY, JSON.stringify(s)) } catch {}
}

function loadReportsSession(): ReportsSessionData | null {
  if (_mem) return _mem
  try {
    const raw = localStorage.getItem(REPORTS_LS_KEY)
    if (raw) { _mem = JSON.parse(raw); return _mem }
  } catch {}
  return null
}

const EMPTY_PANE: PaneState = { tabs: [], activeTabIdx: 0 }

export default function ReportsPage() {
  const { state, dispatch } = useApp()

  const [runs, setRuns] = useState<Run[]>([])
  const [pathInput, setPathInput] = useState('')
  const [activePath, setActivePath] = useState('')
  const [tree, setTree] = useState<TreeNode[]>([])
  const [loadingTree, setLoadingTree] = useState(false)
  const [panes, setPanes] = useState<[PaneState, PaneState]>([EMPTY_PANE, EMPTY_PANE])
  const [activePaneIdx, setActivePaneIdx] = useState<0 | 1>(0)
  const [splitMode, setSplitMode] = useState(false)
  const [splitPct, setSplitPct] = useState(50)
  const [compareOpen, setCompareOpen] = useState(false)
  const [error, setError] = useState('')
  const [dirSearch, setDirSearch] = useState<{
    query: string; results: SearchResult[] | null; loading: boolean; truncated: boolean
  }>({ query: '', results: null, loading: false, truncated: false })
  const dirSearchTimer = useRef<ReturnType<typeof setTimeout> | null>(null)
  const inputRef = useRef<HTMLInputElement>(null)
  const dragSrc = useRef<{ paneIdx: 0 | 1; tabIdx: number } | null>(null)
  const viewerRef = useRef<HTMLDivElement>(null)
  const draggingDivider = useRef(false)
  // ── Pane helpers ────────────────────────────────────────────────────────────

  function updatePane(paneIdx: 0 | 1, updater: (p: PaneState) => PaneState) {
    setPanes(prev => {
      const next = [...prev] as [PaneState, PaneState]
      next[paneIdx] = updater(prev[paneIdx])
      return next
    })
  }

  // ── Sync active file to global AI context ──────────────────────────────────

  useEffect(() => {
    const tab = panes[activePaneIdx].tabs[panes[activePaneIdx].activeTabIdx]
    if (!tab || tab.loading || tab.content === '__binary__' || tab.content === '__error__') {
      dispatch({ type: 'CLEAR_FILE_CONTEXT' })
      return
    }
    const content = tab.chunks
      ? tab.chunks.lines.join('\n')
      : tab.content && !isHtml(tab.file) ? tab.content : null
    dispatch({
      type: 'SET_FILE_CONTEXT',
      payload: {
        filePath: tab.file.path,
        fileName: tab.file.name,
        content,
        isPartial: !!tab.chunks && tab.chunks.hasMoreBefore,
      },
    })
  }, [panes, activePaneIdx]) // eslint-disable-line

  // Persist tab metadata (not content) on every meaningful change
  useEffect(() => {
    if (!activePath) return
    saveReportsSession({
      activePath, activePaneIdx, splitMode, splitPct,
      panes: panes.map(pane => ({
        activeTabIdx: pane.activeTabIdx,
        tabs: pane.tabs.map(tab => ({ file: tab.file })),
      })),
    })
  }, [panes, activePath, activePaneIdx, splitMode, splitPct])

  // Restore session on mount (re-fetches file content); clear AI context on unmount
  useEffect(() => {
    const snap = loadReportsSession()
    if (snap?.activePath) {
      setActivePath(snap.activePath)
      setPathInput(snap.activePath)
      if (snap.activePaneIdx === 0 || snap.activePaneIdx === 1) setActivePaneIdx(snap.activePaneIdx)
      if (typeof snap.splitMode === 'boolean') setSplitMode(snap.splitMode)
      if (typeof snap.splitPct === 'number') setSplitPct(snap.splitPct)

      apiBrowse(snap.activePath)
        .then(data => setTree(data.items.map((i: DirEntry) => ({ ...i, open: false, loaded: false, children: [] }))))
        .catch(() => {})

      if (Array.isArray(snap.panes)) {
        const restoredPanes: [PaneState, PaneState] = [
          { tabs: [], activeTabIdx: 0 },
          { tabs: [], activeTabIdx: 0 },
        ]
        snap.panes.slice(0, 2).forEach((paneSnap, pi) => {
          const tabs: Tab[] = paneSnap.tabs.map(t => ({
            file: t.file as TreeNode,
            content: canPreview(t.file) ? null : '__binary__',
            loading: canPreview(t.file),
          }))
          restoredPanes[pi as 0 | 1] = {
            tabs,
            activeTabIdx: Math.min(paneSnap.activeTabIdx ?? 0, Math.max(tabs.length - 1, 0)),
          }
        })
        setPanes(restoredPanes)

        snap.panes.slice(0, 2).forEach((paneSnap, pi) => {
          paneSnap.tabs.forEach(tabSnap => {
            const file = tabSnap.file as TreeNode
            if (!canPreview(file)) return
            const useChunked = !isHtml(file) && (file.size ?? 0) > LARGE_FILE_THRESHOLD
            if (useChunked) {
              apiBrowseChunk(file.path)
                .then(chunk => {
                  const chunks: ChunkState = {
                    lines: chunk.lines, byteOffset: chunk.byte_offset,
                    nextOffset: chunk.next_offset, totalSize: chunk.total_size,
                    eof: chunk.eof, hasMoreBefore: chunk.has_more_before,
                  }
                  updatePane(pi as 0 | 1, p => ({
                    ...p,
                    tabs: p.tabs.map(t => t.file.path === file.path ? { ...t, content: null, chunks, loading: false } : t),
                  }))
                })
                .catch(() => updatePane(pi as 0 | 1, p => ({
                  ...p,
                  tabs: p.tabs.map(t => t.file.path === file.path ? { ...t, content: '__error__', loading: false } : t),
                })))
            } else {
              apiFetchFileText(file.path)
                .then(content => updatePane(pi as 0 | 1, p => ({
                  ...p,
                  tabs: p.tabs.map(t => t.file.path === file.path ? { ...t, content, loading: false } : t),
                })))
                .catch(() => updatePane(pi as 0 | 1, p => ({
                  ...p,
                  tabs: p.tabs.map(t => t.file.path === file.path ? { ...t, content: '__error__', loading: false } : t),
                })))
            }
          })
        })
      }
    }
    return () => { dispatch({ type: 'CLEAR_FILE_CONTEXT' }) }
  }, []) // eslint-disable-line

  // ── Directory search ────────────────────────────────────────────────────────

  function handleDirSearchChange(q: string) {
    setDirSearch(s => ({ ...s, query: q }))
    if (dirSearchTimer.current) clearTimeout(dirSearchTimer.current)
    if (!q.trim()) {
      setDirSearch(s => ({ ...s, results: null, loading: false }))
      return
    }
    setDirSearch(s => ({ ...s, loading: true }))
    dirSearchTimer.current = setTimeout(async () => {
      try {
        const data = await apiBrowseSearch(activePath, q.trim())
        setDirSearch(s => ({ ...s, results: data.results, truncated: data.truncated, loading: false }))
      } catch {
        setDirSearch(s => ({ ...s, results: [], loading: false }))
      }
    }, 400)
  }

  // ── Load runs ───────────────────────────────────────────────────────────────

  useEffect(() => {
    if (!state.projectId) return
    apiListRuns(state.projectId)
      .then((data: Run[]) => {
        setRuns(data)
        const latest = data.find(r => r.run_job_path)
        if (latest && !activePath) setPathInput(latest.run_job_path)
      })
      .catch(() => {})
  }, [state.projectId]) // eslint-disable-line

  // ── Load root directory ─────────────────────────────────────────────────────

  const loadRoot = useCallback(async (path: string) => {
    if (!path.trim()) return
    setError('')
    setLoadingTree(true)
    setTree([])
    setPanes([EMPTY_PANE, EMPTY_PANE])
    setDirSearch({ query: '', results: null, loading: false, truncated: false })
    try {
      const data = await apiBrowse(path)
      setActivePath(data.path)
      setPathInput(data.path)
      setTree(data.items.map(item => ({ ...item, open: false, loaded: false, children: [] })))
    } catch (e: unknown) {
      setError(e instanceof Error ? e.message : 'Failed to load directory')
    } finally {
      setLoadingTree(false)
    }
  }, [])

  // ── Tree expand ─────────────────────────────────────────────────────────────

  async function handleToggleDir(node: TreeNode) {
    if (!node.loaded) {
      try {
        const data = await apiBrowse(node.path)
        const children: TreeNode[] = data.items.map(item => ({
          ...item, open: false, loaded: false, children: [],
        }))
        setTree(prev => updateNode(prev, node.path, n => ({ ...n, children, loaded: true, open: true })))
      } catch (e: unknown) {
        setError(e instanceof Error ? e.message : 'Failed to open folder')
      }
    } else {
      setTree(prev => updateNode(prev, node.path, n => ({ ...n, open: !n.open })))
    }
  }

  // ── Open file in active pane ────────────────────────────────────────────────

  async function handleSelectFile(node: TreeNode) {
    const pi = activePaneIdx
    const existing = panes[pi].tabs.findIndex(t => t.file.path === node.path)
    if (existing !== -1) {
      updatePane(pi, p => ({ ...p, activeTabIdx: existing }))
      return
    }

    const newTab: Tab = { file: node, content: null, loading: true }
    updatePane(pi, p => ({
      tabs: [...p.tabs, newTab],
      activeTabIdx: p.tabs.length,
    }))

    if (!canPreview(node)) {
      updatePane(pi, p => ({
        ...p,
        tabs: p.tabs.map(t => t.file.path === node.path ? { ...t, content: '__binary__', loading: false } : t),
      }))
      return
    }

    // Large text files use chunked tail loading; HTML and small files load fully
    const useChunked = !isHtml(node) && (node.size ?? 0) > LARGE_FILE_THRESHOLD

    if (useChunked) {
      try {
        const chunk = await apiBrowseChunk(node.path)
        const chunks: ChunkState = {
          lines: chunk.lines,
          byteOffset: chunk.byte_offset,
          nextOffset: chunk.next_offset,
          totalSize: chunk.total_size,
          eof: chunk.eof,
          hasMoreBefore: chunk.has_more_before,
        }
        updatePane(pi, p => ({
          ...p,
          tabs: p.tabs.map(t => t.file.path === node.path ? { ...t, content: null, chunks, loading: false } : t),
        }))
      } catch {
        updatePane(pi, p => ({
          ...p,
          tabs: p.tabs.map(t => t.file.path === node.path ? { ...t, content: '__error__', loading: false } : t),
        }))
      }
    } else {
      const content = await apiFetchFileText(node.path).catch(() => '__error__')
      updatePane(pi, p => ({
        ...p,
        tabs: p.tabs.map(t => t.file.path === node.path ? { ...t, content, loading: false } : t),
      }))
    }
  }

  // ── Tab management ──────────────────────────────────────────────────────────

  function handleSetActiveTab(pi: 0 | 1, idx: number) {
    updatePane(pi, p => ({ ...p, activeTabIdx: idx }))
  }

  function handleCloseTab(pi: 0 | 1, idx: number, e: React.MouseEvent) {
    e.stopPropagation()
    updatePane(pi, p => {
      const tabs = p.tabs.filter((_, i) => i !== idx)
      return { tabs, activeTabIdx: Math.min(p.activeTabIdx, Math.max(tabs.length - 1, 0)) }
    })
  }

  function handleMoveTab(fromPane: 0 | 1, tabIdx: number) {
    const toPane = fromPane === 0 ? 1 : 0
    const tab = panes[fromPane].tabs[tabIdx]
    if (!tab) return
    // Check if already open in target pane
    const alreadyOpen = panes[toPane].tabs.some(t => t.file.path === tab.file.path)
    // Remove from source
    updatePane(fromPane, p => {
      const tabs = p.tabs.filter((_, i) => i !== tabIdx)
      return { tabs, activeTabIdx: Math.min(p.activeTabIdx, Math.max(tabs.length - 1, 0)) }
    })
    // Add to target (unless already there)
    if (!alreadyOpen) {
      updatePane(toPane, p => ({
        tabs: [...p.tabs, tab],
        activeTabIdx: p.tabs.length,
      }))
    }
    setActivePaneIdx(toPane)
  }

  // ── Tab drag-and-drop between panes ────────────────────────────────────────

  function handleDragStart(paneIdx: 0 | 1, tabIdx: number) {
    dragSrc.current = { paneIdx, tabIdx }
  }

  function handleDrop(toPaneIdx: 0 | 1) {
    const src = dragSrc.current
    dragSrc.current = null
    if (!src || src.paneIdx === toPaneIdx) return
    handleMoveTab(src.paneIdx, src.tabIdx)
  }

  // ── Divider resize ──────────────────────────────────────────────────────────

  function startDividerDrag(e: React.MouseEvent) {
    e.preventDefault()
    draggingDivider.current = true

    function onMove(ev: MouseEvent) {
      if (!draggingDivider.current || !viewerRef.current) return
      const rect = viewerRef.current.getBoundingClientRect()
      const pct = Math.min(80, Math.max(20, ((ev.clientX - rect.left) / rect.width) * 100))
      setSplitPct(pct)
    }

    function onUp() {
      draggingDivider.current = false
      window.removeEventListener('mousemove', onMove)
      window.removeEventListener('mouseup', onUp)
    }

    window.addEventListener('mousemove', onMove)
    window.addEventListener('mouseup', onUp)
  }

  // ── Toggle split ────────────────────────────────────────────────────────────

  function toggleSplit() {
    setSplitMode(s => {
      if (s) {
        // Closing split: merge pane 1 tabs into pane 0 (skip duplicates)
        setPanes(prev => {
          const existing = new Set(prev[0].tabs.map(t => t.file.path))
          const merged = [...prev[0].tabs, ...prev[1].tabs.filter(t => !existing.has(t.file.path))]
          return [{ tabs: merged, activeTabIdx: prev[0].activeTabIdx }, EMPTY_PANE]
        })
        setActivePaneIdx(0)
      }
      return !s
    })
  }

  // ── Derived ─────────────────────────────────────────────────────────────────

  const allOpenPaths = new Set([
    ...panes[0].tabs.map(t => t.file.path),
    ...panes[1].tabs.map(t => t.file.path),
  ])
  const activeFilePath = panes[activePaneIdx].tabs[panes[activePaneIdx].activeTabIdx]?.file.path ?? null

  // ── No project ──────────────────────────────────────────────────────────────

  if (!state.projectId) {
    return (
      <div className="p-8">
        <h1 className="text-2xl font-bold text-gray-900 mb-1">Reports</h1>
        <p className="text-sm text-gray-500 mb-8">Directory explorer for run output files</p>
        <div className="flex flex-col items-center justify-center py-20 bg-white rounded-2xl border-2 border-dashed border-gray-200">
          <p className="text-gray-700 font-semibold mb-1">No project loaded</p>
          <p className="text-gray-400 text-sm">Open a project from the Projects page first.</p>
        </div>
      </div>
    )
  }

  return (
    <div className="flex flex-col h-full overflow-hidden">

      {/* ── Header / path bar ───────────────────────────────────────────────── */}
      <div className="px-6 pt-5 pb-3 flex-shrink-0 border-b border-gray-100 bg-white">
        <div className="flex items-center justify-between mb-3">
          <div>
            <h1 className="text-xl font-bold text-gray-900">Reports</h1>
            {state.projectName && <p className="text-xs text-gray-400 mt-0.5">{state.projectName}</p>}
          </div>
          {activePath && (
            <div className="flex items-center gap-2">
              {/* Compare toggle */}
              <button
                onClick={() => setCompareOpen(o => !o)}
                title="Compare two files"
                className={`flex items-center gap-2 px-3 py-1.5 rounded-lg text-xs font-semibold border transition-all ${
                  compareOpen
                    ? 'bg-violet-600 text-white border-violet-600'
                    : 'bg-white text-slate-600 border-slate-200 hover:bg-slate-50 hover:border-slate-300'
                }`}
              >
                <svg className="w-4 h-4" fill="none" stroke="currentColor" viewBox="0 0 24 24">
                  <path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2}
                    d="M8 7h12m0 0l-4-4m4 4l-4 4m0 6H4m0 0l4 4m-4-4l4-4" />
                </svg>
                Compare
              </button>
              {/* Split toggle */}
              <button
                onClick={toggleSplit}
                title={splitMode ? 'Close split view' : 'Open split view'}
                className={`flex items-center gap-2 px-3 py-1.5 rounded-lg text-xs font-semibold border transition-all ${
                  splitMode
                    ? 'bg-blue-600 text-white border-blue-600'
                    : 'bg-white text-slate-600 border-slate-200 hover:bg-slate-50 hover:border-slate-300'
                }`}
              >
                <svg className="w-4 h-4" fill="none" stroke="currentColor" viewBox="0 0 24 24">
                  <path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2} d="M9 3H5a2 2 0 00-2 2v14a2 2 0 002 2h4M15 3h4a2 2 0 012 2v14a2 2 0 01-2 2h-4M12 3v18" />
                </svg>
                {splitMode ? 'Single view' : 'Split view'}
              </button>
            </div>
          )}
        </div>

        {/* Path input */}
        <div className="flex items-center gap-2">
          <div className="flex-1 flex items-center gap-2 bg-slate-50 border border-slate-200 rounded-lg px-3 py-2 focus-within:border-blue-400 focus-within:ring-2 focus-within:ring-blue-100 transition-all">
            <svg className="w-4 h-4 text-slate-400 flex-shrink-0" fill="none" stroke="currentColor" viewBox="0 0 24 24">
              <path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2}
                d="M3 7a2 2 0 012-2h3.586a1 1 0 01.707.293L11 7h8a2 2 0 012 2v8a2 2 0 01-2 2H5a2 2 0 01-2-2V7z" />
            </svg>
            <input
              ref={inputRef}
              value={pathInput}
              onChange={e => setPathInput(e.target.value)}
              onKeyDown={e => e.key === 'Enter' && loadRoot(pathInput)}
              placeholder="/path/to/run_job_folder"
              className="flex-1 bg-transparent text-sm font-mono text-slate-700 placeholder-slate-400 focus:outline-none"
            />
            {pathInput && (
              <button onClick={() => { setPathInput(''); inputRef.current?.focus() }} className="text-slate-300 hover:text-slate-500">
                <svg className="w-3.5 h-3.5" fill="none" stroke="currentColor" viewBox="0 0 24 24">
                  <path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2} d="M6 18L18 6M6 6l12 12" />
                </svg>
              </button>
            )}
          </div>
          <button
            onClick={() => loadRoot(pathInput)}
            disabled={!pathInput.trim() || loadingTree}
            className="flex items-center gap-2 px-4 py-2 rounded-lg bg-blue-600 text-white text-sm font-semibold hover:bg-blue-500 disabled:opacity-40 transition-colors"
          >
            {loadingTree
              ? <span className="w-4 h-4 border-2 border-white border-t-transparent rounded-full animate-spin" />
              : <svg className="w-4 h-4" fill="none" stroke="currentColor" viewBox="0 0 24 24">
                  <path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2} d="M21 21l-6-6m2-5a7 7 0 11-14 0 7 7 0 0114 0z" />
                </svg>
            }
            Explore
          </button>
        </div>

        {/* Quick-fill run buttons */}
        {runs.filter(r => r.run_job_path).length > 0 && (
          <div className="flex items-center gap-2 mt-2 flex-wrap">
            <span className="text-xs text-slate-400 flex-shrink-0">Quick fill:</span>
            {runs.filter(r => r.run_job_path).slice(0, 5).map(r => (
              <button
                key={r.id}
                onClick={() => { setPathInput(r.run_job_path); loadRoot(r.run_job_path) }}
                className="text-xs px-2.5 py-1 rounded-full bg-slate-100 text-slate-600 hover:bg-blue-50 hover:text-blue-700 border border-slate-200 hover:border-blue-200 transition-colors font-mono"
              >
                Run #{r.id}
              </button>
            ))}
          </div>
        )}

        {error && (
          <div className="mt-3 flex items-start gap-2 bg-red-50 border border-red-200 text-red-700 rounded-lg px-3 py-2 text-sm">
            <svg className="w-4 h-4 mt-0.5 flex-shrink-0" fill="currentColor" viewBox="0 0 20 20">
              <path fillRule="evenodd" d="M18 10a8 8 0 11-16 0 8 8 0 0116 0zm-7 4a1 1 0 11-2 0 1 1 0 012 0zm-1-9a1 1 0 00-1 1v4a1 1 0 102 0V6a1 1 0 00-1-1z" clipRule="evenodd" />
            </svg>
            <span className="flex-1">{error}</span>
            <button onClick={() => setError('')} className="text-red-400 hover:text-red-600">✕</button>
          </div>
        )}
      </div>

      {/* ── Body ────────────────────────────────────────────────────────────── */}
      {!activePath ? (
        <div className="flex-1 flex items-center justify-center text-slate-400">
          <div className="text-center">
            <svg className="w-12 h-12 mx-auto mb-3 text-slate-200" fill="none" stroke="currentColor" viewBox="0 0 24 24">
              <path strokeLinecap="round" strokeLinejoin="round" strokeWidth={1.5}
                d="M3 7a2 2 0 012-2h3.586a1 1 0 01.707.293L11 7h8a2 2 0 012 2v8a2 2 0 01-2 2H5a2 2 0 01-2-2V7z" />
            </svg>
            <p className="text-sm font-medium">Enter a run job folder path above to start browsing</p>
          </div>
        </div>
      ) : (
        <div className="flex flex-1 min-h-0">

          {/* ── File tree + directory search ──────────────────────────── */}
          <div className="w-64 flex-shrink-0 flex flex-col border-r border-gray-100 bg-white overflow-hidden">
            {/* Search input */}
            <div className="px-2 py-2 border-b border-gray-100 bg-slate-50 flex items-center gap-1.5">
              <svg className="w-3.5 h-3.5 text-slate-400 flex-shrink-0" fill="none" stroke="currentColor" viewBox="0 0 24 24">
                <path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2} d="M21 21l-6-6m2-5a7 7 0 11-14 0 7 7 0 0114 0z" />
              </svg>
              <input
                value={dirSearch.query}
                onChange={e => handleDirSearchChange(e.target.value)}
                onKeyDown={e => e.key === 'Escape' && handleDirSearchChange('')}
                placeholder="Search files & content…"
                className="flex-1 bg-transparent text-xs text-slate-700 placeholder-slate-400 focus:outline-none min-w-0"
              />
              {dirSearch.loading && (
                <span className="w-3 h-3 border border-slate-300 border-t-slate-500 rounded-full animate-spin flex-shrink-0" />
              )}
              {dirSearch.query && !dirSearch.loading && (
                <button onClick={() => handleDirSearchChange('')} className="text-slate-300 hover:text-slate-500 flex-shrink-0">
                  <svg className="w-3 h-3" fill="none" stroke="currentColor" viewBox="0 0 24 24">
                    <path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2} d="M6 18L18 6M6 6l12 12" />
                  </svg>
                </button>
              )}
            </div>

            {dirSearch.query ? (
              /* ── Search results ─────────────────────────────────── */
              <div className="flex-1 overflow-y-auto">
                {dirSearch.results === null && !dirSearch.loading && (
                  <p className="text-xs text-slate-400 italic px-3 py-3">Searching…</p>
                )}
                {dirSearch.results !== null && dirSearch.results.length === 0 && (
                  <p className="text-xs text-slate-400 italic px-3 py-3">No results found</p>
                )}
                {dirSearch.results !== null && dirSearch.results.length > 0 && (
                  <div className="py-1">
                    {dirSearch.truncated && (
                      <p className="text-[10px] text-amber-500 px-3 py-1">Showing first 200 results</p>
                    )}
                    {dirSearch.results.map(result => (
                      <div key={result.path} className="border-b border-slate-50 last:border-0">
                        {/* File name row */}
                        <button
                          onClick={() => handleSelectFile({ ...result, type: 'file', ext: result.name.includes('.') ? `.${result.name.split('.').pop()}` : '' } as TreeNode)}
                          className={`w-full flex items-start gap-1.5 px-3 py-1.5 text-left hover:bg-slate-50 transition-colors ${
                            result.name_match ? 'bg-yellow-50 hover:bg-yellow-100' : ''
                          }`}
                        >
                          <FileIcon entry={{ type: 'file', name: result.name, path: result.path, ext: result.name.includes('.') ? `.${result.name.split('.').pop()}` : '' }} className="w-3.5 h-3.5 flex-shrink-0 mt-0.5" />
                          <div className="min-w-0 flex-1">
                            <p className="text-xs font-medium text-slate-700 truncate">
                              {result.name_match
                                ? <HighlightText text={result.name} query={dirSearch.query} idPrefix={`dsr-name-${result.path}`} />
                                : result.name
                              }
                            </p>
                            <p className="text-[10px] text-slate-400 truncate font-mono">{result.path.replace(activePath, '').slice(1)}</p>
                          </div>
                        </button>
                        {/* Matching lines */}
                        {result.matches.map(m => (
                          <button
                            key={m.line_num}
                            onClick={() => handleSelectFile({ ...result, type: 'file', ext: result.name.includes('.') ? `.${result.name.split('.').pop()}` : '' } as TreeNode)}
                            className="w-full flex items-start gap-2 px-3 py-0.5 pb-1 text-left hover:bg-blue-50 transition-colors"
                          >
                            <span className="text-[10px] text-slate-300 tabular-nums flex-shrink-0 mt-0.5 w-6 text-right">{m.line_num}</span>
                            <span className="text-[10px] font-mono text-slate-500 truncate flex-1">
                              <HighlightText text={m.line.trim()} query={dirSearch.query} idPrefix={`dsr-line-${result.path}-${m.line_num}`} />
                            </span>
                          </button>
                        ))}
                      </div>
                    ))}
                  </div>
                )}
              </div>
            ) : (
              /* ── File tree ──────────────────────────────────────── */
              <>
                <div className="px-3 py-1.5 border-b border-gray-100 bg-slate-50 min-w-0">
                  <Breadcrumb path={activePath} onNavigate={loadRoot} />
                </div>
                <div className="flex-1 overflow-y-auto py-1.5 px-1">
                  {loadingTree && (
                    <div className="flex items-center gap-2 text-slate-400 text-xs px-3 py-3">
                      <span className="w-3 h-3 border border-slate-300 border-t-slate-500 rounded-full animate-spin" />Loading…
                    </div>
                  )}
                  {!loadingTree && tree.length === 0 && (
                    <p className="text-slate-400 text-xs px-3 py-3 italic">Directory is empty</p>
                  )}
                  {tree.map(node => (
                    <TreeItem
                      key={node.path} node={node} depth={0}
                      selectedPath={activeFilePath}
                      openPaths={allOpenPaths}
                      onSelectFile={handleSelectFile}
                      onToggleDir={handleToggleDir}
                    />
                  ))}
                </div>
              </>
            )}
          </div>

          {/* ── Compare view (overlays viewer when open) ──────────────── */}
          {compareOpen && (
            <div className="flex flex-col flex-1 min-w-0 min-h-0 overflow-hidden bg-white border-l border-gray-100">
              <CompareView
                allPaths={[...panes[0].tabs, ...panes[1].tabs].map(t => t.file.path)}
                onClose={() => setCompareOpen(false)}
              />
            </div>
          )}

          {/* ── Viewer area ───────────────────────────────────────────────── */}
          <div ref={viewerRef} className={`flex min-w-0 min-h-0 overflow-hidden ${compareOpen ? 'hidden' : 'flex-1'}`}>
            <div style={{ width: splitMode ? `${splitPct}%` : '100%' }} className="flex flex-col min-w-0 overflow-hidden">
              <ViewerPane
                pane={panes[0]} paneIdx={0}
                isActive={activePaneIdx === 0} isSplit={splitMode}
                onFocus={() => setActivePaneIdx(0)}
                onSetActiveTab={idx => handleSetActiveTab(0, idx)}
                onCloseTab={(idx, e) => handleCloseTab(0, idx, e)}
                onMoveTab={idx => handleMoveTab(0, idx)}
                onDragStart={handleDragStart}
                onDrop={handleDrop}
              />
            </div>
            {splitMode && (
              <>
                {/* Draggable divider */}
                <div
                  onMouseDown={startDividerDrag}
                  className="w-1 flex-shrink-0 bg-gray-200 hover:bg-blue-400 active:bg-blue-500 cursor-col-resize transition-colors group flex items-center justify-center"
                  title="Drag to resize"
                >
                  <div className="w-0.5 h-8 rounded-full bg-gray-400 group-hover:bg-blue-500 transition-colors" />
                </div>
                <div style={{ width: `${100 - splitPct}%` }} className="flex flex-col min-w-0 overflow-hidden">
                  <ViewerPane
                    pane={panes[1]} paneIdx={1}
                    isActive={activePaneIdx === 1} isSplit={splitMode}
                    onFocus={() => setActivePaneIdx(1)}
                    onSetActiveTab={idx => handleSetActiveTab(1, idx)}
                    onCloseTab={(idx, e) => handleCloseTab(1, idx, e)}
                    onMoveTab={idx => handleMoveTab(1, idx)}
                    onDragStart={handleDragStart}
                    onDrop={handleDrop}
                  />
                </div>
              </>
            )}
          </div>
        </div>
      )}
    </div>
  )
}

// ── Immutable tree update ─────────────────────────────────────────────────────

function updateNode(nodes: TreeNode[], targetPath: string, updater: (n: TreeNode) => TreeNode): TreeNode[] {
  return nodes.map(node => {
    if (node.path === targetPath) return updater(node)
    if (node.children) return { ...node, children: updateNode(node.children, targetPath, updater) }
    return node
  })
}

// ── Compare view ──────────────────────────────────────────────────────────────

function CompareView({
  allPaths,
  onClose,
}: {
  allPaths: string[]
  onClose: () => void
}) {
  const [pathA, setPathA] = useState(allPaths[0] ?? '')
  const [pathB, setPathB] = useState(allPaths[1] ?? '')
  type DiffResult = Awaited<ReturnType<typeof apiBrowseDiff>>
  const [result, setResult] = useState<DiffResult | null>(null)
  const [loading, setLoading] = useState(false)
  const [error, setError] = useState('')
  const [showUnchanged, setShowUnchanged] = useState(true)

  async function runCompare() {
    if (!pathA || !pathB) return
    setLoading(true); setError(''); setResult(null)
    try {
      setResult(await apiBrowseDiff(pathA, pathB))
    } catch (e: unknown) {
      setError(e instanceof Error ? e.message : 'Failed to compare files')
    } finally {
      setLoading(false)
    }
  }

  const added   = result?.hunks.filter(h => h.type === 'add').length ?? 0
  const removed = result?.hunks.filter(h => h.type === 'remove').length ?? 0
  const same    = result?.hunks.filter(h => h.type === 'same').length ?? 0

  // Build side-by-side rows: pair removes with adds within each hunk group
  const rows: { a: DiffHunk | null; b: DiffHunk | null }[] = []
  if (result) {
    let qi = 0
    const h = result.hunks
    while (qi < h.length) {
      if (h[qi].type === 'same') {
        if (showUnchanged) rows.push({ a: h[qi], b: h[qi] })
        qi++
      } else {
        const removes: DiffHunk[] = []
        const adds: DiffHunk[] = []
        while (qi < h.length && h[qi].type === 'remove') { removes.push(h[qi]); qi++ }
        while (qi < h.length && h[qi].type === 'add')    { adds.push(h[qi]);    qi++ }
        const len = Math.max(removes.length, adds.length)
        for (let k = 0; k < len; k++)
          rows.push({ a: removes[k] ?? null, b: adds[k] ?? null })
      }
    }
  }

  return (
    <div className="flex flex-col flex-1 min-h-0 overflow-hidden">
      {/* Toolbar */}
      <div className="flex-shrink-0 flex items-center gap-2 px-4 py-2.5 border-b border-gray-200 bg-slate-50 flex-wrap">
        <svg className="w-4 h-4 text-slate-500 flex-shrink-0" fill="none" stroke="currentColor" viewBox="0 0 24 24">
          <path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2}
            d="M8 7h12m0 0l-4-4m4 4l-4 4m0 6H4m0 0l4 4m-4-4l4-4" />
        </svg>
        <span className="text-xs font-semibold text-slate-600 flex-shrink-0">Compare</span>

        <div className="flex items-center gap-1 flex-1 min-w-0">
          {allPaths.length > 0 ? (
            <select value={pathA} onChange={e => setPathA(e.target.value)}
              className="flex-1 text-xs font-mono border border-slate-200 rounded px-2 py-1 bg-white min-w-0 truncate">
              <option value="">— File A —</option>
              {allPaths.map(p => <option key={p} value={p}>{p.split('/').pop()}</option>)}
            </select>
          ) : (
            <input value={pathA} onChange={e => setPathA(e.target.value)} placeholder="File A path"
              className="flex-1 text-xs font-mono border border-slate-200 rounded px-2 py-1 bg-white min-w-0" />
          )}
          <span className="text-slate-400 text-xs flex-shrink-0">vs</span>
          {allPaths.length > 0 ? (
            <select value={pathB} onChange={e => setPathB(e.target.value)}
              className="flex-1 text-xs font-mono border border-slate-200 rounded px-2 py-1 bg-white min-w-0 truncate">
              <option value="">— File B —</option>
              {allPaths.map(p => <option key={p} value={p}>{p.split('/').pop()}</option>)}
            </select>
          ) : (
            <input value={pathB} onChange={e => setPathB(e.target.value)} placeholder="File B path"
              className="flex-1 text-xs font-mono border border-slate-200 rounded px-2 py-1 bg-white min-w-0" />
          )}
        </div>

        <button onClick={runCompare} disabled={!pathA || !pathB || loading}
          className="flex items-center gap-1.5 px-3 py-1.5 rounded-lg bg-blue-600 text-white text-xs font-semibold hover:bg-blue-500 disabled:opacity-40 transition-colors flex-shrink-0">
          {loading
            ? <span className="w-3 h-3 border-2 border-white border-t-transparent rounded-full animate-spin" />
            : <svg className="w-3.5 h-3.5" fill="none" stroke="currentColor" viewBox="0 0 24 24">
                <path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2} d="M8 7h12m0 0l-4-4m4 4l-4 4m0 6H4m0 0l4 4m-4-4l4-4" />
              </svg>}
          Diff
        </button>

        {result && (
          <>
            <span className="text-xs text-emerald-600 font-semibold flex-shrink-0">+{added}</span>
            <span className="text-xs text-red-500 font-semibold flex-shrink-0">−{removed}</span>
            <span className="text-xs text-slate-400 flex-shrink-0">{same} unchanged</span>
            <button onClick={() => setShowUnchanged(s => !s)}
              className="text-xs px-2 py-1 rounded border border-slate-200 bg-white hover:bg-slate-50 text-slate-500 flex-shrink-0">
              {showUnchanged ? 'Hide unchanged' : 'Show unchanged'}
            </button>
            {(result.truncated_a || result.truncated_b) && (
              <span className="text-xs text-amber-500 flex-shrink-0">
                ⚠ Truncated at 10k lines{result.truncated_a && result.truncated_b ? '' : result.truncated_a ? ' (A)' : ' (B)'}
              </span>
            )}
          </>
        )}

        <button onClick={onClose} className="ml-auto text-slate-400 hover:text-slate-600 flex-shrink-0 p-1">
          <svg className="w-4 h-4" fill="none" stroke="currentColor" viewBox="0 0 24 24">
            <path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2} d="M6 18L18 6M6 6l12 12" />
          </svg>
        </button>
      </div>

      {/* Error */}
      {error && (
        <div className="flex-shrink-0 mx-4 mt-2 bg-red-50 border border-red-200 text-red-700 rounded px-3 py-2 text-xs">
          {error}
        </div>
      )}

      {/* Empty state */}
      {!result && !loading && (
        <div className="flex-1 flex items-center justify-center text-slate-400">
          <div className="text-center">
            <svg className="w-10 h-10 mx-auto mb-3 text-slate-200" fill="none" stroke="currentColor" viewBox="0 0 24 24">
              <path strokeLinecap="round" strokeLinejoin="round" strokeWidth={1.5}
                d="M8 7h12m0 0l-4-4m4 4l-4 4m0 6H4m0 0l4 4m-4-4l4-4" />
            </svg>
            <p className="text-sm">Select two files and click Diff</p>
          </div>
        </div>
      )}

      {/* Diff table */}
      {result && rows.length > 0 && (
        <div className="flex-1 overflow-auto">
          {/* Column headers */}
          <div className="flex sticky top-0 z-10 border-b border-gray-200 bg-white text-xs font-semibold text-slate-500">
            <div className="w-10 flex-shrink-0 border-r border-gray-100 bg-slate-50" />
            <div className="flex-1 min-w-0 px-3 py-1.5 border-r border-gray-200 truncate" title={pathA}>
              A: {pathA.split('/').pop()}
            </div>
            <div className="w-10 flex-shrink-0 border-r border-gray-100 bg-slate-50" />
            <div className="flex-1 min-w-0 px-3 py-1.5 truncate" title={pathB}>
              B: {pathB.split('/').pop()}
            </div>
          </div>

          <table className="w-full border-collapse text-xs font-mono" style={{ tableLayout: 'fixed' }}>
            <colgroup>
              <col style={{ width: '2.5rem' }} />
              <col style={{ width: '50%' }} />
              <col style={{ width: '2.5rem' }} />
              <col style={{ width: '50%' }} />
            </colgroup>
            <tbody>
              {rows.map((row, ri) => {
                const bgA = !row.a ? 'bg-white' : row.a.type === 'remove' ? 'bg-red-50' : 'bg-white'
                const bgB = !row.b ? 'bg-white' : row.b.type === 'add' ? 'bg-emerald-50' : 'bg-white'
                const textA = !row.a ? 'text-transparent' : row.a.type === 'remove' ? 'text-red-600' : 'text-slate-600'
                const textB = !row.b ? 'text-transparent' : row.b.type === 'add' ? 'text-emerald-700' : 'text-slate-600'
                const numA = row.a?.lineA ?? null
                const numB = row.b?.lineB ?? null
                return (
                  <tr key={ri} className="group">
                    {/* Line number A */}
                    <td className={`${bgA} border-r border-gray-100 text-right pr-2 text-slate-300 select-none align-top py-px`}>
                      {numA ?? ''}
                    </td>
                    {/* Content A */}
                    <td className={`${bgA} ${textA} border-r border-gray-200 px-2 py-px whitespace-pre-wrap break-all align-top`}>
                      {row.a ? (
                        <span>
                          {row.a.type === 'remove' && <span className="text-red-400 select-none mr-1">−</span>}
                          {row.a.type === 'same'   && <span className="text-slate-300 select-none mr-1"> </span>}
                          {row.a.line}
                        </span>
                      ) : null}
                    </td>
                    {/* Line number B */}
                    <td className={`${bgB} border-r border-gray-100 text-right pr-2 text-slate-300 select-none align-top py-px`}>
                      {numB ?? ''}
                    </td>
                    {/* Content B */}
                    <td className={`${bgB} ${textB} px-2 py-px whitespace-pre-wrap break-all align-top`}>
                      {row.b ? (
                        <span>
                          {row.b.type === 'add'  && <span className="text-emerald-500 select-none mr-1">+</span>}
                          {row.b.type === 'same' && <span className="text-slate-300 select-none mr-1"> </span>}
                          {row.b.line}
                        </span>
                      ) : null}
                    </td>
                  </tr>
                )
              })}
            </tbody>
          </table>
        </div>
      )}

      {result && rows.length === 0 && (
        <div className="flex-1 flex items-center justify-center text-emerald-600">
          <div className="text-center">
            <svg className="w-10 h-10 mx-auto mb-3 text-emerald-300" fill="none" stroke="currentColor" viewBox="0 0 24 24">
              <path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2} d="M5 13l4 4L19 7" />
            </svg>
            <p className="text-sm font-semibold">Files are identical</p>
          </div>
        </div>
      )}
    </div>
  )
}
