'use client'

import { useState, useRef, useCallback, useEffect } from 'react'
import {
  apiBrowse, apiBrowseChunk, apiBrowseGrep, apiBrowseStat,
  DirEntry, GrepMatch, GrepResult, FileStat, FileChunk,
} from '@/lib/api'
import LibViewer from '@/components/LibViewer'
import { useProjectStorage, type ProjectStorage } from '@/lib/useProjectStorage'
import { ProjectScopeBadge, ProjectScopeActions } from '@/components/ProjectScopeBar'

// ── Types ─────────────────────────────────────────────────────────────────────

interface TreeNode extends DirEntry {
  children?: TreeNode[]
  loaded?: boolean
  open?: boolean
}

type Tool = 'tail' | 'head' | 'grep' | 'stats' | 'liberty'

type ToolResult =
  | { tool: 'tail' | 'head'; chunk: FileChunk }
  | { tool: 'grep'; result: GrepResult }
  | { tool: 'stats'; stat: FileStat }

// ── Helpers ───────────────────────────────────────────────────────────────────

function fmtSize(bytes: number) {
  if (bytes < 1024) return `${bytes} B`
  if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(1)} KB`
  if (bytes < 1024 * 1024 * 1024) return `${(bytes / (1024 * 1024)).toFixed(1)} MB`
  return `${(bytes / (1024 * 1024 * 1024)).toFixed(2)} GB`
}

function fmtNum(n: number) {
  return n.toLocaleString()
}

function escapeRegex(s: string) {
  return s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')
}

function HighlightLine({ line, pattern, isRegex }: { line: string; pattern: string; isRegex: boolean }) {
  if (!pattern) return <>{line}</>
  try {
    const rx = new RegExp(isRegex ? pattern : escapeRegex(pattern), 'gi')
    const parts: React.ReactNode[] = []
    let last = 0, m: RegExpExecArray | null, i = 0
    while ((m = rx.exec(line)) !== null) {
      if (m.index > last) parts.push(line.slice(last, m.index))
      parts.push(<mark key={i++} className="bg-yellow-200 text-yellow-900 rounded-sm">{m[0]}</mark>)
      last = m.index + m[0].length
      if (m[0].length === 0) { rx.lastIndex++; break }
    }
    if (last < line.length) parts.push(line.slice(last))
    return <>{parts}</>
  } catch { return <>{line}</> }
}

// ── File icon ─────────────────────────────────────────────────────────────────

function FileIcon({ entry, className = 'w-4 h-4' }: { entry: DirEntry; className?: string }) {
  const isDir = entry.type === 'dir'
  const isLog = entry.ext === '.log' || entry.ext === '.out' || entry.ext === '.rpt'
  return isDir ? (
    <svg className={`${className} text-amber-400`} fill="currentColor" viewBox="0 0 20 20">
      <path d="M2 6a2 2 0 012-2h5l2 2h5a2 2 0 012 2v6a2 2 0 01-2 2H4a2 2 0 01-2-2V6z" />
    </svg>
  ) : isLog ? (
    <svg className={`${className} text-slate-400`} fill="none" stroke="currentColor" viewBox="0 0 24 24">
      <path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2} d="M9 12h6m-6 4h6M5 8h14M5 4h14" />
    </svg>
  ) : (
    <svg className={`${className} text-blue-400`} fill="none" stroke="currentColor" viewBox="0 0 24 24">
      <path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2}
        d="M9 12h6m-6 4h6m2 5H7a2 2 0 01-2-2V5a2 2 0 012-2h5.586a1 1 0 01.707.293l5.414 5.414a1 1 0 01.293.707V19a2 2 0 01-2 2z" />
    </svg>
  )
}

// ── Tree item ─────────────────────────────────────────────────────────────────

function TreeItem({
  node, depth, selectedPath,
  onSelectFile, onToggleDir,
}: {
  node: TreeNode; depth: number; selectedPath: string | null
  onSelectFile: (n: TreeNode) => void; onToggleDir: (n: TreeNode) => void
}) {
  const indent = depth * 14 + 8
  if (node.type === 'dir') {
    return (
      <div>
        <button onClick={() => onToggleDir(node)}
          className="w-full flex items-center gap-1.5 py-1 text-left hover:bg-slate-100 rounded text-xs transition-colors"
          style={{ paddingLeft: indent }}>
          <svg className={`w-3 h-3 text-slate-400 flex-shrink-0 transition-transform ${node.open ? 'rotate-90' : ''}`}
            fill="currentColor" viewBox="0 0 20 20">
            {node.has_children !== false
              ? <path fillRule="evenodd" d="M7.293 14.707a1 1 0 010-1.414L10.586 10 7.293 6.707a1 1 0 011.414-1.414l4 4a1 1 0 010 1.414l-4 4a1 1 0 01-1.414 0z" clipRule="evenodd" />
              : <circle cx="10" cy="10" r="2" />}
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
              <p className="text-slate-400 text-xs italic py-1" style={{ paddingLeft: indent + 20 }}>Empty</p>
            )}
            {node.children.map(child => (
              <TreeItem key={child.path} node={child} depth={depth + 1}
                selectedPath={selectedPath} onSelectFile={onSelectFile} onToggleDir={onToggleDir} />
            ))}
          </div>
        )}
      </div>
    )
  }
  return (
    <button onClick={() => onSelectFile(node)} title={node.path}
      className={`w-full flex items-center gap-1.5 py-1 text-left rounded transition-colors text-xs ${
        selectedPath === node.path ? 'bg-blue-50 text-blue-700' : 'hover:bg-slate-100 text-slate-600'
      }`}
      style={{ paddingLeft: indent + 14 }}>
      <FileIcon entry={node} className="w-3.5 h-3.5 flex-shrink-0" />
      <span className="truncate flex-1">{node.name}</span>
      {node.size !== undefined && (
        <span className="text-slate-400 text-[10px] mr-2 flex-shrink-0">{fmtSize(node.size)}</span>
      )}
    </button>
  )
}

// ── Tool tab button ───────────────────────────────────────────────────────────

function ToolTab({ label, icon, active, onClick }: {
  label: string; icon: React.ReactNode; active: boolean; onClick: () => void
}) {
  return (
    <button onClick={onClick}
      className={`flex items-center gap-1.5 px-3 py-2 text-xs font-semibold border-b-2 transition-all ${
        active
          ? 'border-blue-500 text-blue-700 bg-blue-50/50'
          : 'border-transparent text-slate-500 hover:text-slate-700 hover:border-slate-300'
      }`}>
      {icon}{label}
    </button>
  )
}

// ── Result displays ───────────────────────────────────────────────────────────

function LinesResult({ chunk, label }: { chunk: FileChunk; label: string }) {
  const lines = chunk.lines
  return (
    <div className="flex flex-col h-full min-h-0">
      <div className="flex-shrink-0 flex items-center gap-3 px-4 py-1.5 bg-slate-50 border-b border-slate-100 text-xs text-slate-500">
        <span>{label}</span>
        <span className="text-slate-300">·</span>
        <span>{fmtNum(lines.length)} lines shown</span>
        <span className="text-slate-300">·</span>
        <span>File: {fmtSize(chunk.total_size)}</span>
        {chunk.has_more_before && <span className="text-amber-600 font-medium">↑ file continues above</span>}
        {!chunk.eof && <span className="text-amber-600 font-medium">↓ file continues below</span>}
      </div>
      <div className="flex-1 overflow-auto">
        <table className="w-full text-xs font-mono border-collapse">
          <tbody>
            {lines.map((line, i) => (
              <tr key={i} className="hover:bg-slate-50 group">
                <td className="select-none text-slate-300 text-right pr-3 pl-4 py-0.5 w-16 align-top border-r border-slate-100 group-hover:text-slate-400">
                  {chunk.has_more_before ? `…${i + 1}` : i + 1}
                </td>
                <td className="pl-3 pr-4 py-0.5 text-slate-700 whitespace-pre-wrap break-all">{line || <span className="text-slate-300">&nbsp;</span>}</td>
              </tr>
            ))}
          </tbody>
        </table>
      </div>
    </div>
  )
}

function GrepResultView({ result, pattern, isRegex }: {
  result: GrepResult; pattern: string; isRegex: boolean
}) {
  const scannedPct = result.file_size > 0 ? (result.bytes_scanned / result.file_size * 100).toFixed(1) : '100'

  return (
    <div className="flex flex-col h-full min-h-0">
      {/* Summary bar */}
      <div className="flex-shrink-0 flex flex-wrap items-center gap-x-4 gap-y-1 px-4 py-2 bg-slate-50 border-b border-slate-100 text-xs">
        <span className={`font-semibold ${result.matches.length === 0 ? 'text-slate-400' : 'text-green-700'}`}>
          {fmtNum(result.matches.length)} match{result.matches.length !== 1 ? 'es' : ''}
        </span>
        <span className="text-slate-400">
          Scanned {fmtSize(result.bytes_scanned)} / {fmtSize(result.file_size)} ({scannedPct}%)
          · {fmtNum(result.lines_scanned)} lines
        </span>
        {result.truncated && (
          <span className="px-2 py-0.5 rounded bg-amber-100 text-amber-700 font-medium">
            {result.truncate_reason === 'max_results' ? 'Result limit reached' : 'Scan limit reached'} — results may be incomplete
          </span>
        )}
      </div>

      {result.matches.length === 0 ? (
        <div className="flex-1 flex items-center justify-center text-slate-400 text-sm">
          No matches found
        </div>
      ) : (
        <div className="flex-1 overflow-auto">
          {result.matches.map((m, i) => (
            <GrepMatchCard key={i} match={m} pattern={pattern} isRegex={isRegex} />
          ))}
        </div>
      )}
    </div>
  )
}

function GrepMatchCard({ match, pattern, isRegex }: { match: GrepMatch; pattern: string; isRegex: boolean }) {
  const hasCtx = match.context_before.length > 0 || match.context_after.length > 0
  return (
    <div className="border-b border-slate-100 last:border-0 hover:bg-slate-50/50">
      {/* Context before */}
      {match.context_before.map((line, i) => (
        <div key={`b${i}`} className="flex items-start font-mono text-xs text-slate-400">
          <span className="select-none w-14 text-right pr-3 pl-4 py-0.5 flex-shrink-0 border-r border-slate-100">
            {match.line_num - match.context_before.length + i}
          </span>
          <span className="pl-3 pr-4 py-0.5 whitespace-pre-wrap break-all">{line}</span>
        </div>
      ))}
      {/* Match line */}
      <div className={`flex items-start font-mono text-xs ${hasCtx ? 'bg-yellow-50' : ''}`}>
        <span className="select-none w-14 text-right pr-3 pl-4 py-0.5 flex-shrink-0 border-r border-yellow-200 text-blue-600 font-semibold">
          {match.line_num}
        </span>
        <span className="pl-3 pr-4 py-0.5 text-slate-800 whitespace-pre-wrap break-all">
          <HighlightLine line={match.line} pattern={pattern} isRegex={isRegex} />
        </span>
      </div>
      {/* Context after */}
      {match.context_after.map((line, i) => (
        <div key={`a${i}`} className="flex items-start font-mono text-xs text-slate-400">
          <span className="select-none w-14 text-right pr-3 pl-4 py-0.5 flex-shrink-0 border-r border-slate-100">
            {match.line_num + i + 1}
          </span>
          <span className="pl-3 pr-4 py-0.5 whitespace-pre-wrap break-all">{line}</span>
        </div>
      ))}
    </div>
  )
}

function StatsView({ stat }: { stat: FileStat }) {
  const rows = [
    { label: 'File name', value: stat.name },
    { label: 'Full path', value: stat.path, mono: true, wrap: true },
    { label: 'Size', value: `${fmtSize(stat.size)} (${fmtNum(stat.size)} bytes)` },
    { label: 'Line count', value: stat.line_count !== null ? fmtNum(stat.line_count) : 'Counting…' },
    { label: 'Modified', value: stat.modified_at.replace('T', ' ') },
    { label: 'Extension', value: stat.suffix || '(none)' },
  ]
  return (
    <div className="flex-1 overflow-auto p-6">
      <div className="max-w-xl bg-white rounded-xl border border-slate-200 shadow-sm overflow-hidden">
        <div className="px-5 py-4 bg-slate-50 border-b border-slate-200 flex items-center gap-3">
          <svg className="w-5 h-5 text-blue-500" fill="none" stroke="currentColor" viewBox="0 0 24 24">
            <path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2}
              d="M9 12h6m-6 4h6m2 5H7a2 2 0 01-2-2V5a2 2 0 012-2h5.586a1 1 0 01.707.293l5.414 5.414a1 1 0 01.293.707V19a2 2 0 01-2 2z" />
          </svg>
          <p className="font-semibold text-slate-800">{stat.name}</p>
        </div>
        <div className="divide-y divide-slate-100">
          {rows.map(row => (
            <div key={row.label} className="flex px-5 py-3 gap-4">
              <p className="w-32 flex-shrink-0 text-xs text-slate-500 font-medium pt-0.5">{row.label}</p>
              <p className={`flex-1 text-sm text-slate-800 ${row.mono ? 'font-mono text-xs' : ''} ${row.wrap ? 'break-all' : ''}`}>
                {row.value}
              </p>
            </div>
          ))}
        </div>
      </div>
    </div>
  )
}

// ── Helpers for tree mutation ─────────────────────────────────────────────────

function updateNode(nodes: TreeNode[], path: string, fn: (n: TreeNode) => TreeNode): TreeNode[] {
  return nodes.map(n => {
    if (n.path === path) return fn(n)
    if (n.children) return { ...n, children: updateNode(n.children, path, fn) }
    return n
  })
}

// ── Main page ─────────────────────────────────────────────────────────────────

function loadDataExplorer(storageKey: string) {
  if (typeof window === 'undefined') return null
  try {
    const local = localStorage.getItem(storageKey)
    if (local) return JSON.parse(local)
    // Migration: pull pre-existing sessionStorage state into the 'global' bucket
    if (storageKey === 'dataExplorer:global') {
      const session = sessionStorage.getItem('dataExplorer')
      if (session) return JSON.parse(session)
    }
  } catch { /* ignore */ }
  return null
}

export default function DataPage() {
  const ps = useProjectStorage('dataExplorer')
  return <DataPageInner key={ps.componentKey} ps={ps} />
}

function DataPageInner({ ps }: { ps: ProjectStorage }) {
  const saved = useRef(loadDataExplorer(ps.storageKey))

  const [pathInput, setPathInput] = useState<string>(saved.current?.pathInput ?? '')
  const [activePath, setActivePath] = useState<string>(saved.current?.activePath ?? '')
  const [tree, setTree] = useState<TreeNode[]>(saved.current?.tree ?? [])
  const [loadingTree, setLoadingTree] = useState(false)
  const [treeError, setTreeError] = useState('')
  const [selectedFile, setSelectedFile] = useState<TreeNode | null>(saved.current?.selectedFile ?? null)

  // Tool state
  const [activeTool, setActiveTool] = useState<Tool>(saved.current?.activeTool ?? 'tail')
  const [headN, setHeadN] = useState<number>(saved.current?.headN ?? 200)
  const [tailN, setTailN] = useState<number>(saved.current?.tailN ?? 200)
  const [grepPattern, setGrepPattern] = useState<string>(saved.current?.grepPattern ?? '')
  const [grepRegex, setGrepRegex] = useState<boolean>(saved.current?.grepRegex ?? false)
  const [grepCtx, setGrepCtx] = useState<number>(saved.current?.grepCtx ?? 0)
  const [grepMax, setGrepMax] = useState<number>(saved.current?.grepMax ?? 500)
  const [grepScanMb, setGrepScanMb] = useState<number>(saved.current?.grepScanMb ?? 200)

  // Results
  const [toolResult, setToolResult] = useState<ToolResult | null>(saved.current?.toolResult ?? null)
  const [running, setRunning] = useState(false)
  const [runError, setRunError] = useState('')

  const inputRef = useRef<HTMLInputElement>(null)
  const grepInputRef = useRef<HTMLInputElement>(null)

  // ── Session persistence (save only — state is initialized from storage above) ──

  useEffect(() => {
    localStorage.setItem(ps.storageKey, JSON.stringify({
      pathInput, activePath, tree, selectedFile,
      activeTool, headN, tailN,
      grepPattern, grepRegex, grepCtx, grepMax, grepScanMb,
      toolResult,
    }))
  }, [ps.storageKey, pathInput, activePath, tree, selectedFile, activeTool, headN, tailN,
      grepPattern, grepRegex, grepCtx, grepMax, grepScanMb, toolResult])

  // ── Directory browser ────────────────────────────────────────────────────

  const loadRoot = useCallback(async (path: string) => {
    if (!path.trim()) return
    setTreeError('')
    setLoadingTree(true)
    setTree([])
    setSelectedFile(null)
    setToolResult(null)
    try {
      const data = await apiBrowse(path)
      setActivePath(data.path)
      setPathInput(data.path)
      setTree(data.items.map(i => ({ ...i, open: false, loaded: false, children: [] })))
    } catch (e: unknown) {
      setTreeError(e instanceof Error ? e.message : 'Failed to load directory')
    } finally {
      setLoadingTree(false)
    }
  }, [])

  async function handleToggleDir(node: TreeNode) {
    if (!node.loaded) {
      try {
        const data = await apiBrowse(node.path)
        setTree(prev => updateNode(prev, node.path, n => ({
          ...n, children: data.items.map(i => ({ ...i, open: false, loaded: false, children: [] })), loaded: true, open: true,
        })))
      } catch { setTreeError('Failed to open folder') }
    } else {
      setTree(prev => updateNode(prev, node.path, n => ({ ...n, open: !n.open })))
    }
  }

  function handleSelectFile(node: TreeNode) {
    setSelectedFile(node)
    setToolResult(null)
    setRunError('')
    if (node.ext === '.lib') {
      setActiveTool('liberty')
    } else {
      setActiveTool('tail')
      runTailForFile(node, tailN)
    }
  }

  // ── Tool runners ─────────────────────────────────────────────────────────

  async function runTailForFile(file: TreeNode, n: number) {
    setRunning(true); setRunError('')
    try {
      const chunk = await apiBrowseChunk(file.path, { n })
      setToolResult({ tool: 'tail', chunk })
    } catch (e: unknown) {
      setRunError(e instanceof Error ? e.message : 'Failed to read file')
    } finally { setRunning(false) }
  }

  async function runStats(file?: TreeNode) {
    const target = file ?? selectedFile
    if (!target) return
    setRunning(true); setRunError('')
    try {
      const stat = await apiBrowseStat(target.path)
      setToolResult({ tool: 'stats', stat })
    } catch (e: unknown) {
      setRunError(e instanceof Error ? e.message : 'Failed to get stats')
    } finally { setRunning(false) }
  }

  async function runHead() {
    if (!selectedFile) return
    setRunning(true); setRunError('')
    try {
      const chunk = await apiBrowseChunk(selectedFile.path, { offset: 0, n: headN })
      setToolResult({ tool: 'head', chunk })
    } catch (e: unknown) {
      setRunError(e instanceof Error ? e.message : 'Failed to read file')
    } finally { setRunning(false) }
  }


  async function runTail() {
    if (!selectedFile) return
    runTailForFile(selectedFile, tailN)
  }

  async function runGrep() {
    if (!selectedFile || !grepPattern.trim()) return
    setRunning(true); setRunError('')
    try {
      const result = await apiBrowseGrep(selectedFile.path, grepPattern.trim(), {
        is_regex: grepRegex,
        max_results: grepMax,
        context_lines: grepCtx,
        max_scan_mb: grepScanMb,
      })
      setToolResult({ tool: 'grep', result })
    } catch (e: unknown) {
      setRunError(e instanceof Error ? e.message : 'Grep failed')
    } finally { setRunning(false) }
  }

  function handleToolChange(tool: Tool) {
    setActiveTool(tool)
    setToolResult(null)
    setRunError('')
    if (!selectedFile) return
    if (tool === 'stats') runStats(selectedFile)
    else if (tool === 'tail') runTailForFile(selectedFile, tailN)
    else if (tool === 'head') runHead()
    // 'liberty': LibViewer manages its own loading
    // 'grep': user must type a pattern and press Search
  }

  // ── JSX ──────────────────────────────────────────────────────────────────

  return (
    <div className="flex flex-col h-full overflow-hidden">

      {/* Header */}
      <div className="px-6 pt-5 pb-3 flex-shrink-0 border-b border-gray-100 bg-white">
        <div className="flex items-center justify-between mb-3 gap-3 flex-wrap">
          <div className="flex items-baseline gap-3">
            <h1 className="text-xl font-bold text-gray-900">Data Explorer</h1>
            <ProjectScopeBadge ps={ps} />
          </div>
          <ProjectScopeActions ps={ps} />
        </div>
        <div className="flex items-center gap-2">
          <div className="flex-1 flex items-center gap-2 bg-slate-50 border border-slate-200 rounded-lg px-3 py-2 focus-within:border-blue-400 focus-within:ring-2 focus-within:ring-blue-100 transition-all">
            <svg className="w-4 h-4 text-slate-400 flex-shrink-0" fill="none" stroke="currentColor" viewBox="0 0 24 24">
              <path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2}
                d="M3 7a2 2 0 012-2h3.586a1 1 0 01.707.293L11 7h8a2 2 0 012 2v8a2 2 0 01-2 2H5a2 2 0 01-2-2V7z" />
            </svg>
            <input ref={inputRef} value={pathInput} onChange={e => setPathInput(e.target.value)}
              onKeyDown={e => e.key === 'Enter' && loadRoot(pathInput)}
              placeholder="/path/to/data/directory"
              className="flex-1 bg-transparent text-sm font-mono text-slate-700 placeholder-slate-400 focus:outline-none" />
            {pathInput && (
              <button onClick={() => { setPathInput(''); inputRef.current?.focus() }} className="text-slate-300 hover:text-slate-500">
                <svg className="w-3.5 h-3.5" fill="none" stroke="currentColor" viewBox="0 0 24 24">
                  <path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2} d="M6 18L18 6M6 6l12 12" />
                </svg>
              </button>
            )}
          </div>
          <button onClick={() => loadRoot(pathInput)} disabled={!pathInput.trim() || loadingTree}
            className="flex items-center gap-2 px-4 py-2 rounded-lg bg-blue-600 text-white text-sm font-semibold hover:bg-blue-500 disabled:opacity-40 transition-colors">
            {loadingTree
              ? <span className="w-4 h-4 border-2 border-white border-t-transparent rounded-full animate-spin" />
              : <svg className="w-4 h-4" fill="none" stroke="currentColor" viewBox="0 0 24 24">
                  <path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2} d="M21 21l-6-6m2-5a7 7 0 11-14 0 7 7 0 0114 0z" />
                </svg>}
            Explore
          </button>
        </div>
        {treeError && (
          <div className="mt-2 flex items-center gap-2 bg-red-50 border border-red-200 text-red-700 rounded-lg px-3 py-2 text-sm">
            <span className="flex-1">{treeError}</span>
            <button onClick={() => setTreeError('')} className="text-red-400 hover:text-red-600">✕</button>
          </div>
        )}
      </div>

      {!activePath ? (
        <div className="flex-1 flex items-center justify-center text-slate-400">
          <div className="text-center">
            <svg className="w-12 h-12 mx-auto mb-3 text-slate-200" fill="none" stroke="currentColor" viewBox="0 0 24 24">
              <path strokeLinecap="round" strokeLinejoin="round" strokeWidth={1.5}
                d="M3 7a2 2 0 012-2h3.586a1 1 0 01.707.293L11 7h8a2 2 0 012 2v8a2 2 0 01-2 2H5a2 2 0 01-2-2V7z" />
            </svg>
            <p className="text-sm font-medium">Enter a directory path above to start exploring</p>
          </div>
        </div>
      ) : (
        <div className="flex flex-1 min-h-0">

          {/* ── File tree ────────────────────────────────────────────── */}
          <div className="w-64 flex-shrink-0 flex flex-col border-r border-gray-100 bg-white overflow-hidden">
            <div className="px-3 py-2 border-b border-gray-100 bg-slate-50 flex-shrink-0">
              <p className="text-xs font-semibold text-slate-500 uppercase tracking-wider">Files</p>
            </div>
            <div className="flex-1 overflow-y-auto py-1">
              {tree.length === 0 && !loadingTree && (
                <p className="text-xs text-slate-400 italic px-4 py-3">Empty directory</p>
              )}
              {tree.map(node => (
                <TreeItem key={node.path} node={node} depth={0}
                  selectedPath={selectedFile?.path ?? null}
                  onSelectFile={handleSelectFile} onToggleDir={handleToggleDir} />
              ))}
            </div>
          </div>

          {/* ── Tool panel ───────────────────────────────────────────── */}
          <div className="flex-1 flex flex-col min-w-0 bg-white overflow-hidden">

            {!selectedFile ? (
              <div className="flex-1 flex items-center justify-center text-slate-300">
                <div className="text-center">
                  <svg className="w-10 h-10 mx-auto mb-2 text-slate-200" fill="none" stroke="currentColor" viewBox="0 0 24 24">
                    <path strokeLinecap="round" strokeLinejoin="round" strokeWidth={1.5}
                      d="M15 15l-2 5L9 9l11 4-5 2zm0 0l5 5" />
                  </svg>
                  <p className="text-sm text-slate-400">Select a file from the tree to start</p>
                </div>
              </div>
            ) : (
              <>
                {/* Selected file bar */}
                <div className="flex-shrink-0 flex items-center gap-2 px-4 py-2 border-b border-slate-100 bg-slate-50">
                  <FileIcon entry={selectedFile} className="w-4 h-4 flex-shrink-0" />
                  <p className="text-xs font-mono text-slate-600 truncate flex-1" title={selectedFile.path}>
                    {selectedFile.path}
                  </p>
                  {selectedFile.size !== undefined && (
                    <span className="text-xs text-slate-400 flex-shrink-0 font-semibold">{fmtSize(selectedFile.size)}</span>
                  )}
                </div>

                {/* Tool tabs */}
                <div className="flex-shrink-0 flex border-b border-slate-200 bg-white">
                  <ToolTab label="Tail" active={activeTool === 'tail'} onClick={() => handleToolChange('tail')}
                    icon={<svg className="w-3.5 h-3.5" fill="none" stroke="currentColor" viewBox="0 0 24 24">
                      <path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2} d="M19 9l-7 7-7-7" /></svg>} />
                  <ToolTab label="Head" active={activeTool === 'head'} onClick={() => handleToolChange('head')}
                    icon={<svg className="w-3.5 h-3.5" fill="none" stroke="currentColor" viewBox="0 0 24 24">
                      <path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2} d="M5 15l7-7 7 7" /></svg>} />
                  <ToolTab label="Grep" active={activeTool === 'grep'} onClick={() => handleToolChange('grep')}
                    icon={<svg className="w-3.5 h-3.5" fill="none" stroke="currentColor" viewBox="0 0 24 24">
                      <path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2} d="M21 21l-6-6m2-5a7 7 0 11-14 0 7 7 0 0114 0z" /></svg>} />
                  <ToolTab label="Stats" active={activeTool === 'stats'} onClick={() => handleToolChange('stats')}
                    icon={<svg className="w-3.5 h-3.5" fill="none" stroke="currentColor" viewBox="0 0 24 24">
                      <path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2} d="M9 19v-6a2 2 0 00-2-2H5a2 2 0 00-2 2v6a2 2 0 002 2h2a2 2 0 002-2zm0 0V9a2 2 0 012-2h2a2 2 0 012 2v10m-6 0a2 2 0 002 2h2a2 2 0 002-2m0 0V5a2 2 0 012-2h2a2 2 0 012 2v14a2 2 0 01-2 2h-2a2 2 0 01-2-2z" /></svg>} />
                  {selectedFile?.ext === '.lib' && (
                    <ToolTab label="Liberty" active={activeTool === 'liberty'} onClick={() => handleToolChange('liberty')}
                      icon={<svg className="w-3.5 h-3.5" fill="none" stroke="currentColor" viewBox="0 0 24 24">
                        <path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2} d="M9 3H5a2 2 0 00-2 2v4m6-6h10a2 2 0 012 2v4M9 3v18m0 0h10a2 2 0 002-2V9M9 21H5a2 2 0 01-2-2V9m0 0h18" /></svg>} />
                  )}
                </div>

                {/* Liberty viewer — full panel, no controls bar */}
                {activeTool === 'liberty' && (
                  <div className="flex-1 min-h-0 overflow-hidden">
                    <LibViewer filePath={selectedFile.path} />
                  </div>
                )}

                {/* Tool controls */}
                {activeTool !== 'liberty' && <div className="flex-shrink-0 px-4 py-3 border-b border-slate-100 bg-white">

                  {activeTool === 'tail' && (
                    <div className="flex items-center gap-3">
                      <label className="text-xs text-slate-600 font-medium flex-shrink-0">Last</label>
                      <input type="number" value={tailN} min={1} max={2000}
                        onChange={e => setTailN(Math.max(1, Math.min(2000, +e.target.value)))}
                        className="w-20 px-2 py-1 text-sm border border-slate-200 rounded focus:outline-none focus:border-blue-400" />
                      <label className="text-xs text-slate-600 font-medium flex-shrink-0">lines</label>
                      <button onClick={runTail} disabled={running}
                        className="flex items-center gap-1.5 px-4 py-1.5 rounded-lg bg-blue-600 text-white text-xs font-semibold hover:bg-blue-500 disabled:opacity-50 transition-colors">
                        {running ? <span className="w-3 h-3 border border-white border-t-transparent rounded-full animate-spin" /> : null}
                        Run
                      </button>
                    </div>
                  )}

                  {activeTool === 'head' && (
                    <div className="flex items-center gap-3">
                      <label className="text-xs text-slate-600 font-medium flex-shrink-0">First</label>
                      <input type="number" value={headN} min={1} max={2000}
                        onChange={e => setHeadN(Math.max(1, Math.min(2000, +e.target.value)))}
                        className="w-20 px-2 py-1 text-sm border border-slate-200 rounded focus:outline-none focus:border-blue-400" />
                      <label className="text-xs text-slate-600 font-medium flex-shrink-0">lines</label>
                      <button onClick={runHead} disabled={running}
                        className="flex items-center gap-1.5 px-4 py-1.5 rounded-lg bg-blue-600 text-white text-xs font-semibold hover:bg-blue-500 disabled:opacity-50 transition-colors">
                        {running ? <span className="w-3 h-3 border border-white border-t-transparent rounded-full animate-spin" /> : null}
                        Run
                      </button>
                    </div>
                  )}

                  {activeTool === 'grep' && (
                    <div className="flex flex-col gap-2">
                      <div className="flex items-center gap-2">
                        <input ref={grepInputRef} value={grepPattern}
                          onChange={e => setGrepPattern(e.target.value)}
                          onKeyDown={e => e.key === 'Enter' && runGrep()}
                          placeholder={grepRegex ? 'Regex pattern…' : 'Search text…'}
                          className="flex-1 px-3 py-1.5 text-sm font-mono border border-slate-200 rounded-lg focus:outline-none focus:border-blue-400" />
                        <label className="flex items-center gap-1.5 text-xs text-slate-600 cursor-pointer flex-shrink-0 select-none">
                          <input type="checkbox" checked={grepRegex} onChange={e => setGrepRegex(e.target.checked)}
                            className="rounded" />
                          Regex
                        </label>
                        <button onClick={runGrep} disabled={running || !grepPattern.trim()}
                          className="flex items-center gap-1.5 px-4 py-1.5 rounded-lg bg-blue-600 text-white text-xs font-semibold hover:bg-blue-500 disabled:opacity-50 transition-colors flex-shrink-0">
                          {running ? <span className="w-3 h-3 border border-white border-t-transparent rounded-full animate-spin" /> : null}
                          Search
                        </button>
                      </div>
                      <div className="flex items-center gap-4 text-xs">
                        <label className="flex items-center gap-1.5 text-slate-500">
                          Context
                          <input type="number" value={grepCtx} min={0} max={10}
                            onChange={e => setGrepCtx(Math.max(0, Math.min(10, +e.target.value)))}
                            className="w-12 px-1.5 py-0.5 border border-slate-200 rounded text-xs focus:outline-none focus:border-blue-400" />
                          lines
                        </label>
                        <label className="flex items-center gap-1.5 text-slate-500">
                          Max results
                          <input type="number" value={grepMax} min={1} max={5000}
                            onChange={e => setGrepMax(Math.max(1, Math.min(5000, +e.target.value)))}
                            className="w-16 px-1.5 py-0.5 border border-slate-200 rounded text-xs focus:outline-none focus:border-blue-400" />
                        </label>
                        <label className="flex items-center gap-1.5 text-slate-500">
                          Scan limit
                          <input type="number" value={grepScanMb} min={0} max={50000}
                            onChange={e => setGrepScanMb(Math.max(0, +e.target.value))}
                            className="w-20 px-1.5 py-0.5 border border-slate-200 rounded text-xs focus:outline-none focus:border-blue-400" />
                          MB <span className="text-slate-400">(0=all)</span>
                        </label>
                      </div>
                    </div>
                  )}

                  {activeTool === 'stats' && (
                    <button onClick={() => runStats()} disabled={running}
                      className="flex items-center gap-1.5 px-4 py-1.5 rounded-lg bg-slate-100 text-slate-700 text-xs font-semibold hover:bg-slate-200 disabled:opacity-50 transition-colors">
                      {running ? <span className="w-3 h-3 border border-slate-400 border-t-transparent rounded-full animate-spin" /> : null}
                      Refresh
                    </button>
                  )}
                </div>}

                {/* Error + Results (hidden in liberty mode — LibViewer handles its own UI) */}
                {activeTool !== 'liberty' && (
                  <>
                    {runError && (
                      <div className="flex-shrink-0 mx-4 mt-2 flex items-center gap-2 bg-red-50 border border-red-200 text-red-700 rounded-lg px-3 py-2 text-xs">
                        <span className="flex-1">{runError}</span>
                        <button onClick={() => setRunError('')}>✕</button>
                      </div>
                    )}
                    <div className="flex-1 overflow-hidden flex flex-col min-h-0">
                      {running && (
                        <div className="flex-1 flex items-center justify-center gap-3 text-slate-400 text-sm">
                          <span className="w-5 h-5 border-2 border-slate-300 border-t-blue-500 rounded-full animate-spin" />
                          {activeTool === 'grep'
                            ? `Scanning up to ${grepScanMb === 0 ? 'entire' : grepScanMb + ' MB of'} file…`
                            : activeTool === 'stats' ? 'Counting lines…' : 'Loading…'}
                        </div>
                      )}
                      {!running && !toolResult && !runError && (
                        <div className="flex-1 flex items-center justify-center text-slate-300 text-sm">
                          {activeTool === 'grep' ? 'Enter a pattern and click Search'
                            : activeTool === 'stats' ? 'Click Refresh to load stats'
                            : 'Click Run to load data'}
                        </div>
                      )}
                      {!running && toolResult?.tool === 'head' && activeTool === 'head' && (
                        <LinesResult chunk={toolResult.chunk} label={`First ${headN} lines`} />
                      )}
                      {!running && toolResult?.tool === 'tail' && activeTool === 'tail' && (
                        <LinesResult chunk={toolResult.chunk} label={`Last ${tailN} lines`} />
                      )}
                      {!running && toolResult?.tool === 'grep' && activeTool === 'grep' && (
                        <GrepResultView result={toolResult.result} pattern={grepPattern} isRegex={grepRegex} />
                      )}
                      {!running && toolResult?.tool === 'stats' && activeTool === 'stats' && (
                        <StatsView stat={toolResult.stat} />
                      )}
                    </div>
                  </>
                )}
              </>
            )}
          </div>
        </div>
      )}
    </div>
  )
}
