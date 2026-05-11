'use client'

import React, { useState, useEffect, useRef, useMemo } from 'react'
import { useSearchParams, useRouter, usePathname } from 'next/navigation'
import { apiLibCells, apiLibCell } from '@/lib/api'
import type { LibCellEntry, LibCellDetail, LibGroup, LibTable } from '@/lib/api'
import { useProjectStorage, type ProjectStorage } from '@/lib/useProjectStorage'
import { useApp } from '@/lib/store'
import { ProjectScopeBadge, ProjectScopeActions } from '@/components/ProjectScopeBar'

// ── Types ─────────────────────────────────────────────────────────────────────

interface Corner {
  id: string
  filePath: string
  label: string
  color: string
  // Side-by-side: when true, this panel forces itself onto a new row.
  newline?: boolean
}

interface CornerResult {
  loading: boolean
  error: string
  detail: LibCellDetail | null
}

type ViewMode = 'sidebyside' | 'interleaved' | 'heatmap' | 'interpolate'
type CompareTab = 'attrs' | 'timing' | 'power' | 'noise' | 'family'

/** The three kinds of arc-bearing data we can compare cell-to-cell. */
type ArcKind = 'timing' | 'power' | 'noise'

interface ColorThresholds {
  low: number    // neutral below this %
  mid: number    // medium above this %
  high: number   // strong above this %
  invert: boolean // true = higher is better (green)
}

interface TableRowData {
  origI: number
  origJ: number
  idx1: number
  idx2: number
  refVal: number | undefined
  cornerData: Record<string, { val: number | undefined; pct: number | null }>
  maxAbsDelta: number
}

// ── Notes ─────────────────────────────────────────────────────────────────────

type NoteKind = 'text' | 'snapshot'

interface NoteSnapshotTable {
  caption: string
  columns: string[]
  rows: (string | number | null)[][]
}

interface NoteContext {
  cell?: string
  arc?: string
  metricLabel?: string
  kindArc?: 'timing' | 'power'
  viewMode?: ViewMode | 'attrs'
  cornersLabels?: string[]
  refCornerLabel?: string
  whens?: string[]
  combineMode?: string
}

interface Note {
  id: string
  kind: NoteKind
  title: string
  body: string
  context?: NoteContext
  tables?: NoteSnapshotTable[]
  createdAt: string
}

// ── Constants ─────────────────────────────────────────────────────────────────

const PALETTE = ['#3B82F6', '#10B981', '#F59E0B', '#EF4444', '#8B5CF6', '#06B6D4']
const MAX_CORNERS = 6
const PAGE_SIZE = 200
const DEFAULT_THRESHOLDS: ColorThresholds = { low: 2, mid: 15, high: 30, invert: false }

const TIMING_METRICS = [
  // NLDM
  'cell_rise', 'cell_fall', 'rise_transition', 'fall_transition',
  'rise_constraint', 'fall_constraint',
  // LVF / OCV sigma — backend exposes slice 0 ("early") in `values`, so these
  // can be compared with the same heat-grid plumbing.
  'ocv_sigma_cell_rise', 'ocv_sigma_cell_fall',
  'ocv_sigma_rise_transition', 'ocv_sigma_fall_transition',
  'ocv_sigma_rise_constraint', 'ocv_sigma_fall_constraint',
]
const TIMING_METRIC_LABELS: Record<string, string> = {
  cell_rise: 'Cell Rise', cell_fall: 'Cell Fall',
  rise_transition: 'Rise Trans.', fall_transition: 'Fall Trans.',
  rise_constraint: 'Rise Const.', fall_constraint: 'Fall Const.',
  ocv_sigma_cell_rise: 'σ Cell Rise', ocv_sigma_cell_fall: 'σ Cell Fall',
  ocv_sigma_rise_transition: 'σ Rise Trans.', ocv_sigma_fall_transition: 'σ Fall Trans.',
  ocv_sigma_rise_constraint: 'σ Rise Const.', ocv_sigma_fall_constraint: 'σ Fall Const.',
}
const POWER_METRICS = ['rise_power', 'fall_power']
const POWER_METRIC_LABELS: Record<string, string> = {
  rise_power: 'Rise Power', fall_power: 'Fall Power',
}

// CCS noise — 2D tables on ccsn_first_stage / ccsn_last_stage groups.
// Vector-shaped tables (output_voltage_rise/fall) are intentionally NOT in this
// list; the dispatcher handles them separately.
const NOISE_METRICS = [
  'dc_current',
  'propagated_noise_height_above_low', 'propagated_noise_height_below_high',
  'propagated_noise_width_above_low',  'propagated_noise_width_below_high',
  'propagated_noise_peak_time_ratio_above_low', 'propagated_noise_peak_time_ratio_below_high',
  'noise_immunity_above_low', 'noise_immunity_below_high',
  'noise_immunity_low', 'noise_immunity_high',
]
const NOISE_METRIC_LABELS: Record<string, string> = {
  dc_current: 'DC Current',
  propagated_noise_height_above_low: 'PN Height — Above Low',
  propagated_noise_height_below_high: 'PN Height — Below High',
  propagated_noise_width_above_low: 'PN Width — Above Low',
  propagated_noise_width_below_high: 'PN Width — Below High',
  propagated_noise_peak_time_ratio_above_low: 'PN Peak T-Ratio — Above Low',
  propagated_noise_peak_time_ratio_below_high: 'PN Peak T-Ratio — Below High',
  noise_immunity_above_low: 'Immunity — Above Low',
  noise_immunity_below_high: 'Immunity — Below High',
  noise_immunity_low: 'Immunity — Low',
  noise_immunity_high: 'Immunity — High',
}

function metricsFor(kind: ArcKind): string[] {
  return kind === 'timing' ? TIMING_METRICS
       : kind === 'power'  ? POWER_METRICS
       : NOISE_METRICS
}
function metricLabelsFor(kind: ArcKind): Record<string, string> {
  return kind === 'timing' ? TIMING_METRIC_LABELS
       : kind === 'power'  ? POWER_METRIC_LABELS
       : NOISE_METRIC_LABELS
}
function defaultMetricFor(kind: ArcKind): string {
  return kind === 'timing' ? 'cell_rise'
       : kind === 'power'  ? 'rise_power'
       : 'dc_current'
}

// ── Helpers ───────────────────────────────────────────────────────────────────

function labelFromPath(p: string) {
  return (p.split('/').pop() ?? p).replace(/\.lib$/i, '')
}

function nextColor(existing: Corner[]) {
  const used = new Set(existing.map(c => c.color))
  return PALETTE.find(c => !used.has(c)) ?? PALETTE[existing.length % PALETTE.length]
}

function uid() { return Math.random().toString(36).slice(2, 9) }

function fmtVal(v: number) {
  if (Math.abs(v) >= 1e4 || (Math.abs(v) < 1e-3 && v !== 0)) return v.toExponential(3)
  return parseFloat(v.toPrecision(4)).toString()
}

function deltaPct(val: number, ref: number): number | null {
  if (ref === 0) return null
  return ((val - ref) / Math.abs(ref)) * 100
}

function deltaStyle(pct: number, t: ColorThresholds = DEFAULT_THRESHOLDS): { bg: string; cls: string } {
  const a = Math.abs(pct)
  if (a < t.low) return { bg: '', cls: 'text-slate-600' }
  const worse = t.invert ? pct < 0 : pct > 0
  if (worse) {
    if (a > t.high) return { bg: 'hsl(0,65%,90%)',    cls: 'text-red-900 font-semibold' }
    if (a > t.mid)  return { bg: 'hsl(5,60%,93%)',     cls: 'text-red-700' }
    return                 { bg: 'hsl(30,70%,95%)',    cls: 'text-orange-700' }
  }
  if (a > t.high)   return { bg: 'hsl(130,55%,88%)',  cls: 'text-green-900 font-semibold' }
  if (a > t.mid)    return { bg: 'hsl(130,45%,92%)',  cls: 'text-green-700' }
  return                   { bg: 'hsl(100,40%,95%)',  cls: 'text-green-700' }
}

// Parse "0.01, 0.1, 0.5" or "0.01:1.0:5" (linspace start:end:count) into a list of numbers.
function parsePointList(s: string): number[] {
  const trimmed = s.trim()
  if (!trimmed) return []
  const parts = trimmed.split(':')
  if (parts.length === 3) {
    const start = parseFloat(parts[0]), end = parseFloat(parts[1]), n = parseInt(parts[2])
    if (!isNaN(start) && !isNaN(end) && !isNaN(n) && n >= 1)
      return n === 1 ? [start] : Array.from({ length: n }, (_, i) => start + (end - start) * i / (n - 1))
  }
  return trimmed.split(/[\s,;]+/).map(parseFloat).filter(n => !isNaN(n) && isFinite(n))
}

// Bilinear interpolation on a 2D table. Extrapolates linearly from the nearest
// boundary segment when (x, y) lies outside the index ranges.
function bilinearInterp(table: LibTable, x: number, y: number): number {
  const { index_1, index_2, values } = table
  if (!index_1.length || !index_2.length) return NaN
  const bracket = (arr: number[], v: number): [number, number, number] => {
    if (arr.length === 1) return [0, 0, 0]
    let i0 = 0
    if (v <= arr[0]) i0 = 0
    else if (v >= arr[arr.length - 1]) i0 = arr.length - 2
    else { for (let i = 0; i < arr.length - 1; i++) if (arr[i] <= v && v <= arr[i + 1]) { i0 = i; break } }
    const i1 = i0 + 1
    const t = arr[i1] === arr[i0] ? 0 : (v - arr[i0]) / (arr[i1] - arr[i0])
    return [i0, i1, t]
  }
  const [i0, i1, tx] = bracket(index_1, x)
  const [j0, j1, ty] = bracket(index_2, y)
  const v00 = values[i0]?.[j0] ?? 0, v01 = values[i0]?.[j1] ?? 0
  const v10 = values[i1]?.[j0] ?? 0, v11 = values[i1]?.[j1] ?? 0
  return v00 * (1 - tx) * (1 - ty) + v01 * (1 - tx) * ty + v10 * tx * (1 - ty) + v11 * tx * ty
}

function isExtrapolated(table: LibTable, x: number, y: number): boolean {
  const n1 = table.index_1.length, n2 = table.index_2.length
  return (n1 > 1 && (x < table.index_1[0] || x > table.index_1[n1 - 1]))
      || (n2 > 1 && (y < table.index_2[0] || y > table.index_2[n2 - 1]))
}

function timingArcKey(pinName: string, arc: LibGroup) {
  return `${pinName}|${arc.attrs.related_pin ?? ''}|${arc.attrs.timing_type ?? ''}|${arc.attrs.timing_sense ?? ''}`
}

/** Noise "arc" key — there are at most 2 per pin, one per CCS noise stage. */
function noiseArcKey(pinName: string, stage: 'first_stage' | 'last_stage') {
  return `${pinName}|${stage}`
}

function noiseArcLabel(key: string) {
  const [pin, stage] = key.split('|')
  const tag = stage === 'last_stage' ? 'last' : 'first'
  return `${pin}  (${tag} stage)`
}

// Power arc key intentionally drops the `when` clause: a single logical arc
// (pin/related_pin) may have multiple internal_power groups distinguished by
// `when`, and we let the user pick which whens to combine and how.
function powerArcKey(pinName: string, ip: LibGroup) {
  return `${pinName}|${ip.attrs.related_pin ?? ''}`
}

function timingArcLabel(key: string) {
  const [pin, rp, tt, ts] = key.split('|')
  const parts = [rp && `← ${rp}`, ts && ts.replace('_unate', ''), tt].filter(Boolean)
  return `${pin}${parts.length ? ' · ' + parts.join(' · ') : ''}`
}

function powerArcLabel(key: string) {
  const [pin, rp] = key.split('|')
  return `${pin}${rp ? ` ← ${rp}` : ''}`
}

function collectArcs(
  results: Record<string, CornerResult>,
  ids: string[],
  kind: ArcKind,
): string[] {
  const seen = new Set<string>()
  const order: string[] = []
  for (const id of ids) {
    for (const pin of results[id]?.detail?.groups.pin ?? []) {
      const pn = pin.args[0] ?? ''
      if (kind === 'noise') {
        for (const stage of ['first_stage', 'last_stage'] as const) {
          const groupName = stage === 'first_stage' ? 'ccsn_first_stage' : 'ccsn_last_stage'
          if ((pin.groups[groupName] ?? []).length === 0) continue
          const k = noiseArcKey(pn, stage)
          if (!seen.has(k)) { seen.add(k); order.push(k) }
        }
        continue
      }
      const arcs = kind === 'timing' ? (pin.groups.timing ?? []) : (pin.groups.internal_power ?? [])
      for (const arc of arcs) {
        const k = kind === 'timing' ? timingArcKey(pn, arc) : powerArcKey(pn, arc)
        if (!seen.has(k)) { seen.add(k); order.push(k) }
      }
    }
  }
  return order
}

function findArc(detail: LibCellDetail, key: string, kind: ArcKind): LibGroup | null {
  const [pinName, stageOrRel] = key.split('|')
  for (const pin of detail.groups.pin ?? []) {
    if ((pin.args[0] ?? '') !== pinName) continue
    if (kind === 'noise') {
      const groupName = stageOrRel === 'last_stage' ? 'ccsn_last_stage' : 'ccsn_first_stage'
      return pin.groups[groupName]?.[0] ?? null
    }
    const arcs = kind === 'timing' ? (pin.groups.timing ?? []) : (pin.groups.internal_power ?? [])
    for (const arc of arcs) {
      const k = kind === 'timing' ? timingArcKey(pinName, arc) : powerArcKey(pinName, arc)
      if (k === key) return arc
    }
  }
  return null
}

function getTable(arc: LibGroup, metric: string): LibTable | null {
  return arc.groups[metric]?.[0]?.table ?? null
}

// ── Power-arc combination ─────────────────────────────────────────────────────

type CombineMode = 'sum' | 'max' | 'avg' | 'min'

const COMBINE_MODES: CombineMode[] = ['sum', 'max', 'avg', 'min']
const COMBINE_LABEL: Record<CombineMode, string> = {
  sum: 'Sum', max: 'Max', avg: 'Avg', min: 'Min',
}

// All distinct `when` clauses for a logical power arc in this corner.
function powerWhensFor(detail: LibCellDetail, logicalKey: string): string[] {
  const [pinName, related] = logicalKey.split('|')
  const whens = new Set<string>()
  for (const pin of detail.groups.pin ?? []) {
    if ((pin.args[0] ?? '') !== pinName) continue
    for (const ip of pin.groups.internal_power ?? []) {
      if ((ip.attrs.related_pin ?? '') === (related ?? ''))
        whens.add(ip.attrs.when ?? '')
    }
  }
  return Array.from(whens)
}

// All internal_power groups for a logical power arc, optionally filtered to a
// subset of `when` clauses.
function findPowerArcs(detail: LibCellDetail, logicalKey: string, whens?: Set<string>): LibGroup[] {
  const [pinName, related] = logicalKey.split('|')
  const arcs: LibGroup[] = []
  for (const pin of detail.groups.pin ?? []) {
    if ((pin.args[0] ?? '') !== pinName) continue
    for (const ip of pin.groups.internal_power ?? []) {
      if ((ip.attrs.related_pin ?? '') !== (related ?? '')) continue
      if (whens && !whens.has(ip.attrs.when ?? '')) continue
      arcs.push(ip)
    }
  }
  return arcs
}

// Cell-wise combination of multiple tables with the same shape. Tables are
// expected to share the same index_1 / index_2 axes (true for arcs of the same
// pin/related_pin pair in standard liberty files). Vector-shaped tables
// (CCS waveforms) are dropped — combining time-series across `when` clauses
// has no defined semantics here.
function combineTables(tables: LibTable[], mode: CombineMode): LibTable | null {
  const flat = tables.filter(t => t.kind !== 'vector')
  if (!flat.length) return null
  if (flat.length === 1) return flat[0]
  const tablesUsed = flat
  const ref = tablesUsed[0]
  const values: number[][] = ref.values.map((row, i) => row.map((_, j) => {
    const vs: number[] = []
    for (const t of tablesUsed) {
      const v = t.values[i]?.[j]
      if (v !== undefined && !isNaN(v)) vs.push(v)
    }
    if (!vs.length) return NaN
    switch (mode) {
      case 'sum': return vs.reduce((s, v) => s + v, 0)
      case 'max': return Math.max(...vs)
      case 'min': return Math.min(...vs)
      case 'avg': return vs.reduce((s, v) => s + v, 0) / vs.length
    }
  }))
  return { index_1: ref.index_1, index_2: ref.index_2, values }
}

// Unified table lookup. For power, may combine across multiple `when` arcs.
// For noise, returns the named CCS table from the chosen ccsn_*_stage group.
function getArcTable(
  detail: LibCellDetail,
  arcKey: string | null,
  kind: ArcKind,
  metric: string,
  whens?: Set<string>,
  combineMode: CombineMode = 'sum',
): LibTable | null {
  if (!arcKey) return null
  if (kind === 'timing' || kind === 'noise') {
    const arc = findArc(detail, arcKey, kind)
    if (!arc) return null
    const t = getTable(arc, metric)
    // CCS vectors aren't comparable in the heat-grid plumbing — surface null
    // here and let the view show the "vector compare not supported" hint.
    if (t && t.kind === 'vector') return null
    return t
  }
  const arcs = findPowerArcs(detail, arcKey, whens)
  const tables: LibTable[] = []
  for (const a of arcs) {
    const t = getTable(a, metric)
    if (t) tables.push(t)
  }
  return combineTables(tables, combineMode)
}

// Metrics for the selected arc that actually have a group present in at least
// one loaded corner. Returned in the canonical order of metricsFor(kind), so
// pill order stays stable across cells. Returns [] when no arc is selected or
// nothing is loaded yet.
function availableMetricsFor(
  results: Record<string, CornerResult>,
  ids: string[],
  arcKey: string | null,
  kind: ArcKind,
): string[] {
  if (!arcKey) return []
  const present = new Set<string>()
  for (const id of ids) {
    const detail = results[id]?.detail
    if (!detail) continue
    if (kind === 'power') {
      for (const arc of findPowerArcs(detail, arcKey)) {
        for (const k of Object.keys(arc.groups)) present.add(k)
      }
    } else {
      const arc = findArc(detail, arcKey, kind)
      if (!arc) continue
      for (const k of Object.keys(arc.groups)) present.add(k)
    }
  }
  return metricsFor(kind).filter(m => present.has(m))
}

// ── Note export helpers ───────────────────────────────────────────────────────

function csvCell(s: string): string {
  if (s.includes(',') || s.includes('"') || s.includes('\n')) {
    return `"${s.replace(/"/g, '""')}"`
  }
  return s
}

function notesToMarkdown(notes: Note[]): string {
  const lines: string[] = []
  lines.push('# Lib Compare Notes')
  lines.push('')
  lines.push(`_Generated: ${new Date().toLocaleString()}_`)
  lines.push('')
  notes.forEach((n, i) => {
    lines.push(`## ${i + 1}. ${n.title}`)
    if (n.context) {
      const c = n.context, meta: string[] = []
      if (c.cell)            meta.push(`**Cell**: \`${c.cell}\``)
      if (c.arc)             meta.push(`**Arc**: ${c.arc}`)
      if (c.metricLabel)     meta.push(`**Metric**: ${c.metricLabel}`)
      if (c.viewMode)        meta.push(`**View**: ${c.viewMode}`)
      if (c.cornersLabels?.length) meta.push(`**Corners**: ${c.cornersLabels.join(', ')}`)
      if (c.refCornerLabel)  meta.push(`**Ref**: ${c.refCornerLabel}`)
      if (c.whens?.length)   meta.push(`**When**: ${c.whens.join(' · ')}`)
      if (c.combineMode)     meta.push(`**Combine**: ${c.combineMode}`)
      if (meta.length) { lines.push(meta.join(' · ')); lines.push('') }
    }
    if (n.body.trim()) { lines.push(n.body); lines.push('') }
    if (n.tables?.length) {
      for (const t of n.tables) {
        if (t.caption) { lines.push(`### ${t.caption}`); lines.push('') }
        if (t.columns.length) {
          lines.push('| ' + t.columns.join(' | ') + ' |')
          lines.push('| ' + t.columns.map(() => '---').join(' | ') + ' |')
          for (const row of t.rows) {
            lines.push('| ' + row.map(c => c == null ? '—' : String(c)).join(' | ') + ' |')
          }
          lines.push('')
        }
      }
    }
    lines.push('---')
    lines.push('')
  })
  return lines.join('\n')
}

function notesToJson(notes: Note[]): string {
  return JSON.stringify(notes, null, 2)
}

function notesToCsv(notes: Note[]): string {
  const lines: string[] = []
  notes.forEach((n, i) => {
    lines.push(`# Note ${i + 1}: ${n.title}`)
    if (n.body.trim()) lines.push(`# ${n.body.replace(/\n/g, ' ')}`)
    if (n.tables) {
      for (const t of n.tables) {
        if (t.caption) lines.push(`# ${t.caption}`)
        lines.push(t.columns.map(c => csvCell(String(c))).join(','))
        for (const row of t.rows) {
          lines.push(row.map(cell => cell == null ? '' : csvCell(String(cell))).join(','))
        }
        lines.push('')
      }
    }
    lines.push('')
  })
  return lines.join('\n')
}

function downloadBlob(content: string, filename: string, mimeType: string) {
  const blob = new Blob([content], { type: mimeType })
  const url = URL.createObjectURL(blob)
  const a = document.createElement('a')
  a.href = url
  a.download = filename
  a.click()
  URL.revokeObjectURL(url)
}

// ── Color dot ─────────────────────────────────────────────────────────────────

function ColorDot({ color }: { color: string }) {
  return <span className="inline-block w-2.5 h-2.5 rounded-full flex-shrink-0" style={{ backgroundColor: color }} />
}

// ── Metric pills ──────────────────────────────────────────────────────────────

function MetricPills({ metrics, labels, selected, onSelect }: {
  metrics: string[]
  labels: Record<string, string>
  selected: string
  onSelect: (m: string) => void
}) {
  return (
    <div className="flex flex-wrap gap-1">
      {metrics.map(m => (
        <button key={m} onClick={() => onSelect(m)}
          className={`px-2.5 py-1 rounded-full text-[11px] font-semibold transition-colors ${
            m === selected ? 'bg-blue-600 text-white' : 'bg-slate-100 text-slate-600 hover:bg-slate-200'
          }`}>
          {labels[m] ?? m}
        </button>
      ))}
    </div>
  )
}

// ── Arc selector (left panel within timing/power) ─────────────────────────────

function ArcSelector({ arcs, selected, onSelect, kind }: {
  arcs: string[]
  selected: string | null
  onSelect: (k: string) => void
  kind: 'timing' | 'power'
}) {
  if (!arcs.length) return (
    <div className="w-48 flex-shrink-0 border-r border-slate-200 flex items-center justify-center text-slate-400 text-xs italic p-4 text-center">
      No {kind} arcs
    </div>
  )
  return (
    <div className="w-48 flex-shrink-0 flex flex-col border-r border-slate-200 bg-white overflow-hidden">
      <p className="px-3 py-2 text-[10px] font-semibold text-slate-500 uppercase tracking-wider border-b border-slate-100 flex-shrink-0">
        {kind === 'timing' ? 'Timing Arcs' : 'Power Arcs'}
      </p>
      <div className="flex-1 overflow-y-auto">
        {arcs.map(k => (
          <button key={k} onClick={() => onSelect(k)}
            className={`w-full text-left px-3 py-1.5 text-[11px] font-mono border-b border-transparent transition-colors ${
              selected === k ? 'bg-blue-600 text-white' : 'hover:bg-slate-50 text-slate-600 hover:border-slate-100'
            }`}
            title={kind === 'timing' ? timingArcLabel(k) : powerArcLabel(k)}>
            <span className="block truncate">
              {kind === 'timing' ? timingArcLabel(k) : powerArcLabel(k)}
            </span>
          </button>
        ))}
      </div>
    </div>
  )
}

// ── Shared heat-map grid (for a single table, single corner) ──────────────────

function TableGrid({ table }: { table: LibTable }) {
  const flat = table.values.flat()
  if (!flat.length) return null
  const min = Math.min(...flat), max = Math.max(...flat)
  function heatBg(v: number) {
    if (max <= min) return ''
    const t = (v - min) / (max - min)
    return `hsl(${Math.round(120 * (1 - t))},55%,${Math.round(94 - 14 * t)}%)`
  }
  return (
    <div className="overflow-auto rounded-lg border border-slate-200">
      <table className="text-[11px] font-mono border-collapse">
        <thead>
          <tr>
            <th className="sticky left-0 px-2.5 py-1.5 bg-slate-100 border-b border-r border-slate-200 text-slate-400 font-normal text-right whitespace-nowrap">↓\→</th>
            {table.index_2.map((v, j) => (
              <th key={j} className="px-2.5 py-1.5 bg-slate-100 border-b border-r border-slate-200 text-slate-600 font-medium text-right whitespace-nowrap min-w-[54px]">
                {fmtVal(v)}
              </th>
            ))}
          </tr>
        </thead>
        <tbody>
          {table.values.map((row, i) => (
            <tr key={i}>
              <td className="sticky left-0 px-2.5 py-1 bg-slate-100 border-b border-r border-slate-200 text-slate-600 font-medium text-right whitespace-nowrap">
                {table.index_1[i] !== undefined ? fmtVal(table.index_1[i]) : ''}
              </td>
              {row.map((v, j) => (
                <td key={j} className="px-2.5 py-1 border-b border-r border-slate-100 text-right"
                  style={{ backgroundColor: heatBg(v) }}>
                  {fmtVal(v)}
                </td>
              ))}
            </tr>
          ))}
        </tbody>
      </table>
    </div>
  )
}

// ── Side-by-side view ─────────────────────────────────────────────────────────

function SideBySideView({ corners, results, arcKey, metric, kind, onReorder, onToggleNewline, whens, combineMode, onCapture, layout = 'grid', maxCols = 3, highlightMembers }: {
  corners: Corner[]
  results: Record<string, CornerResult>
  arcKey: string | null
  metric: string
  kind: 'timing' | 'power'
  onReorder: (fromId: string, toId: string) => void
  onToggleNewline: (id: string) => void
  whens?: Set<string>
  combineMode?: CombineMode
  onCapture?: (args: { tables: NoteSnapshotTable[]; viewLabel?: string }) => void
  // 'grid' = wrapping grid capped at maxCols (default).
  // 'scroll' = single horizontally-scrolling row.
  layout?: 'grid' | 'scroll'
  // Maximum panels per row in 'grid' layout. Default 3 for cross-corner;
  // FamilyView passes 2.
  maxCols?: number
  // Optional ring/badge highlight of the panels with the min and max
  // representative metric value (used by FamilyView's min/max toggle).
  highlightMembers?: { min?: string; max?: string }
}) {
  const [dragId, setDragId] = useState<string | null>(null)
  const [hoverId, setHoverId] = useState<string | null>(null)

  if (!arcKey) return (
    <div className="flex-1 flex items-center justify-center text-slate-400 text-sm">Select an arc</div>
  )
  const metricLabel = (kind === 'timing' ? TIMING_METRIC_LABELS : POWER_METRIC_LABELS)[metric] ?? metric
  const canReorder = corners.length > 1

  // Cap at maxCols columns. Each track is at least 360px (so panels stay
  // readable on narrow screens) but never wider than 1/N of the row when N
  // panels per row fit — this prevents a (N+1)th panel sneaking in on wide
  // screens.
  const colCount = Math.min(corners.length, Math.max(1, maxCols))
  const minTrack = colCount <= 1
    ? '360px'
    : `max(360px, calc((100% - ${(colCount - 1) * 16}px) / ${colCount}))`

  function captureTables(): NoteSnapshotTable[] {
    const tables: NoteSnapshotTable[] = []
    for (const corner of corners) {
      const r = results[corner.id]
      const t = r?.detail ? getArcTable(r.detail, arcKey, kind, metric, whens, combineMode) : null
      if (!t) continue
      tables.push({
        caption: `${corner.label} · ${metricLabel}`,
        columns: ['idx₁ \\ idx₂', ...t.index_2.map(v => fmtVal(v))],
        rows: t.values.map((row, i) => [
          fmtVal(t.index_1[i] ?? 0),
          ...row.map(v => fmtVal(v)),
        ]),
      })
    }
    return tables
  }

  return (
    <div className="flex-1 flex flex-col overflow-hidden">
      {onCapture && (
        <div className="flex-shrink-0 flex items-center gap-2 px-4 py-1.5 border-b border-slate-100 bg-white">
          <span className="text-[10px] text-slate-400">{metricLabel} · {corners.length} corner{corners.length === 1 ? '' : 's'}</span>
          <button onClick={() => {
            const tables = captureTables()
            if (tables.length) onCapture({ tables, viewLabel: 'sidebyside' })
          }}
            title="Save all corner tables to notes"
            className="ml-auto px-2.5 py-1 text-[11px] font-semibold rounded-lg border border-blue-200 bg-blue-50 text-blue-700 hover:bg-blue-100 transition-colors">
            📌 Save
          </button>
        </div>
      )}
      <div className="flex-1 overflow-auto p-4">
      <div className={layout === 'scroll' ? 'flex flex-row gap-4 items-start' : 'grid gap-4 items-start'}
        style={layout === 'scroll' ? undefined : { gridTemplateColumns: `repeat(auto-fit, minmax(${minTrack}, 1fr))` }}>
        {corners.map((corner, idx) => {
          const r = results[corner.id]
          const table = r?.detail ? getArcTable(r.detail, arcKey, kind, metric, whens, combineMode) : null
          const isDragging = dragId === corner.id
          const isHover = !!dragId && hoverId === corner.id && dragId !== corner.id
          const isMin = highlightMembers?.min === corner.id
          const isMax = highlightMembers?.max === corner.id
          return (
            <div key={corner.id}
              draggable={canReorder}
              onDragStart={e => {
                if (!canReorder) return
                setDragId(corner.id)
                e.dataTransfer.effectAllowed = 'move'
                e.dataTransfer.setData('text/plain', corner.id)
              }}
              onDragEnd={() => { setDragId(null); setHoverId(null) }}
              onDragOver={e => {
                if (!dragId || dragId === corner.id) return
                e.preventDefault()
                e.dataTransfer.dropEffect = 'move'
                if (hoverId !== corner.id) setHoverId(corner.id)
              }}
              onDragLeave={() => setHoverId(p => p === corner.id ? null : p)}
              onDrop={e => {
                e.preventDefault()
                if (dragId && dragId !== corner.id) onReorder(dragId, corner.id)
                setDragId(null); setHoverId(null)
              }}
              style={
                layout === 'scroll'
                  ? { flex: '0 0 auto', minWidth: '360px' }
                  : (corner.newline && idx > 0 ? { gridColumnStart: 1 } : undefined)
              }
              className={`bg-white border rounded-xl shadow-sm overflow-hidden transition-all ${
                isDragging ? 'opacity-40 scale-[0.98]' : ''
              } ${
                isHover ? 'border-blue-400 ring-2 ring-blue-200'
                  : isMin ? 'border-green-400 ring-2 ring-green-200'
                  : isMax ? 'border-red-400 ring-2 ring-red-200'
                  : 'border-slate-200'
              }`}>
              <div className={`flex items-center gap-2 px-4 py-2.5 bg-slate-50 border-b border-slate-200 ${canReorder ? 'cursor-move' : ''}`}
                title={canReorder ? 'Drag header to reorder' : ''}>
                {canReorder && (
                  <svg className="w-3.5 h-3.5 text-slate-300 flex-shrink-0" fill="none" stroke="currentColor" viewBox="0 0 24 24">
                    <path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2} d="M4 6h16M4 12h16M4 18h16" />
                  </svg>
                )}
                <ColorDot color={corner.color} />
                <span className="text-xs font-bold" style={{ color: corner.color }}>{corner.label}</span>
                {isMin && <span className="text-[9px] font-bold text-green-700 px-1 py-0.5 rounded bg-green-50">▼ min</span>}
                {isMax && <span className="text-[9px] font-bold text-red-700 px-1 py-0.5 rounded bg-red-50">▲ max</span>}
                {layout !== 'scroll' && idx === 0 && <span className="text-[10px] text-slate-400 font-normal">(list)</span>}
                <span className="text-[10px] text-slate-400 ml-auto">{metricLabel}</span>
                {layout !== 'scroll' && idx > 0 && (
                  <button
                    onClick={(e) => { e.stopPropagation(); onToggleNewline(corner.id) }}
                    onPointerDown={(e) => e.stopPropagation()}
                    onMouseDown={(e) => e.stopPropagation()}
                    onDragStart={(e) => e.preventDefault()}
                    title={corner.newline ? 'Place inline (remove row break)' : 'Force this panel to a new row'}
                    className={`flex-shrink-0 w-6 h-6 flex items-center justify-center rounded-md text-[12px] leading-none transition-colors cursor-pointer ${
                      corner.newline
                        ? 'bg-blue-600 text-white hover:bg-blue-500'
                        : 'text-slate-400 hover:text-slate-700 hover:bg-slate-200'
                    }`}>
                    ↵
                  </button>
                )}
              </div>
              <div className="p-3">
                {r?.loading ? (
                  <div className="flex items-center gap-2 py-4 text-slate-400 text-xs">
                    <span className="w-3.5 h-3.5 border-2 border-slate-200 border-t-blue-500 rounded-full animate-spin" />
                    Loading…
                  </div>
                ) : r?.error ? (
                  <p className="text-xs text-red-500 italic py-2">{r.error}</p>
                ) : !table ? (
                  <p className="text-xs text-slate-400 italic py-2">No {metric} data for this arc</p>
                ) : (
                  <TableGrid table={table} />
                )}
              </div>
            </div>
          )
        })}
      </div>
      {canReorder && (
        <p className="mt-3 text-[10px] text-slate-400 italic text-center">
          Drag a panel by its header to reorder · click <span className="font-mono px-1 py-0.5 bg-slate-100 rounded">↵</span> to push a panel onto a new row
        </p>
      )}
      </div>
    </div>
  )
}

// ── Interleaved Δ view ────────────────────────────────────────────────────────

function InterleavedView({ corners, results, arcKey, metric, refCornerId, kind, whens, combineMode, onCapture }: {
  corners: Corner[]
  results: Record<string, CornerResult>
  arcKey: string | null
  metric: string
  refCornerId: string
  kind: 'timing' | 'power'
  whens?: Set<string>
  combineMode?: CombineMode
  onCapture?: (args: { tables: NoteSnapshotTable[]; viewLabel?: string }) => void
}) {
  const [search, setSearch] = useState('')
  const [deltaFilter, setDeltaFilter] = useState(0)
  const [sort, setSort] = useState<{ col: string; dir: 'asc' | 'desc' } | null>(null)
  const [showMinMax, setShowMinMax] = useState(false)
  const [thresholds, setThresholds] = useState<ColorThresholds>(DEFAULT_THRESHOLDS)
  const [showColorPanel, setShowColorPanel] = useState(false)

  const refCorner = corners.find(c => c.id === refCornerId) ?? corners[0]
  const refTable = refCorner && arcKey && results[refCorner.id]?.detail
    ? getArcTable(results[refCorner.id].detail!, arcKey, kind, metric, whens, combineMode)
    : null
  const metricLabel = (kind === 'timing' ? TIMING_METRIC_LABELS : POWER_METRIC_LABELS)[metric] ?? metric

  const nonRef = useMemo(
    () => corners.filter(c => c.id !== refCornerId),
    [corners, refCornerId],
  )

  const allRows = useMemo<TableRowData[]>(() => {
    if (!refTable || !arcKey) return []
    const rows: TableRowData[] = []
    for (let i = 0; i < refTable.index_1.length; i++) {
      for (let j = 0; j < refTable.index_2.length; j++) {
        const refVal = refTable.values[i]?.[j]
        const cornerData: Record<string, { val: number | undefined; pct: number | null }> = {}
        let maxAbsDelta = 0
        for (const c of nonRef) {
          const t = results[c.id]?.detail ? getArcTable(results[c.id].detail!, arcKey, kind, metric, whens, combineMode) : null
          const val = t?.values?.[i]?.[j]
          const pct = val !== undefined && refVal !== undefined ? deltaPct(val, refVal) : null
          cornerData[c.id] = { val, pct }
          if (pct !== null) maxAbsDelta = Math.max(maxAbsDelta, Math.abs(pct))
        }
        rows.push({
          origI: i, origJ: j,
          idx1: refTable.index_1[i] ?? 0, idx2: refTable.index_2[j] ?? 0,
          refVal, cornerData, maxAbsDelta,
        })
      }
    }
    return rows
  }, [refTable, arcKey, nonRef, results, metric, kind, whens, combineMode])

  const filteredRows = useMemo(() => {
    let r = allRows
    if (search.trim()) {
      const q = search.trim().toLowerCase()
      r = r.filter(row => fmtVal(row.idx1).toLowerCase().includes(q) || fmtVal(row.idx2).toLowerCase().includes(q))
    }
    if (deltaFilter > 0) r = r.filter(row => row.maxAbsDelta >= deltaFilter)
    return r
  }, [allRows, search, deltaFilter])

  const sortedRows = useMemo(() => {
    if (!sort) return filteredRows
    return [...filteredRows].sort((a, b) => {
      let av: number, bv: number
      if (sort.col === 'idx1')             { av = a.idx1; bv = b.idx1 }
      else if (sort.col === 'idx2')        { av = a.idx2; bv = b.idx2 }
      else if (sort.col === 'ref')         { av = a.refVal ?? -Infinity; bv = b.refVal ?? -Infinity }
      else if (sort.col.startsWith('val:'))  { const id = sort.col.slice(4);  av = a.cornerData[id]?.val ?? -Infinity; bv = b.cornerData[id]?.val ?? -Infinity }
      else if (sort.col.startsWith('delta:')) { const id = sort.col.slice(6); av = a.cornerData[id]?.pct ?? -Infinity; bv = b.cornerData[id]?.pct ?? -Infinity }
      else return 0
      return sort.dir === 'asc' ? av - bv : bv - av
    })
  }, [filteredRows, sort])

  const minMaxMap = useMemo(() => {
    const map: Record<string, { minIdx: number; maxIdx: number }> = {}
    if (!showMinMax || !sortedRows.length) return map
    const cols = ['ref', ...nonRef.flatMap(c => [`val:${c.id}`, `delta:${c.id}`])]
    for (const col of cols) {
      let minV = Infinity, maxV = -Infinity, minIdx = -1, maxIdx = -1
      sortedRows.forEach((row, ri) => {
        let v: number | undefined
        if (col === 'ref') v = row.refVal
        else if (col.startsWith('val:'))   v = row.cornerData[col.slice(4)]?.val
        else { const p = row.cornerData[col.slice(6)]?.pct; v = p !== null && p !== undefined ? p : undefined }
        if (v !== undefined) {
          if (v < minV) { minV = v; minIdx = ri }
          if (v > maxV) { maxV = v; maxIdx = ri }
        }
      })
      if (minIdx >= 0 && minIdx !== maxIdx) map[col] = { minIdx, maxIdx }
    }
    return map
  }, [showMinMax, sortedRows, nonRef])

  function toggleSort(col: string) {
    setSort(p => p?.col === col ? (p.dir === 'asc' ? { col, dir: 'desc' } : null) : { col, dir: 'asc' })
  }

  const sortIcon = (col: string) =>
    sort?.col !== col
      ? <span className="text-slate-300 ml-0.5 text-[10px]">⇅</span>
      : <span className="ml-0.5 text-[10px]">{sort.dir === 'asc' ? '↑' : '↓'}</span>

  if (!arcKey) return (
    <div className="flex-1 flex items-center justify-center text-slate-400 text-sm">Select an arc</div>
  )
  if (!refTable) return (
    <div className="flex-1 flex items-center justify-center text-slate-400 text-sm">
      {results[refCorner?.id]?.loading ? 'Loading reference corner…' : `Reference has no ${metricLabel} table for this arc`}
    </div>
  )

  return (
    <div className="flex-1 flex flex-col min-h-0 overflow-hidden">

      {/* ── Toolbar ── */}
      <div className="flex-shrink-0 flex flex-wrap items-center gap-2 px-4 py-2 border-b border-slate-100 bg-white">
        <span className="text-xs font-semibold text-slate-500">
          {metricLabel} Δ vs{' '}
          <span style={{ color: refCorner.color }} className="font-bold">{refCorner.label}</span>
        </span>

        <div className="flex items-center gap-1.5 bg-slate-50 border border-slate-200 rounded-lg px-2 py-1 focus-within:border-blue-400 transition-all">
          <svg className="w-3 h-3 text-slate-400 flex-shrink-0" fill="none" stroke="currentColor" viewBox="0 0 24 24">
            <path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2} d="M21 21l-6-6m2-5a7 7 0 11-14 0 7 7 0 0114 0z" />
          </svg>
          <input value={search} onChange={e => setSearch(e.target.value)} placeholder="Filter idx…"
            className="w-20 text-[11px] bg-transparent focus:outline-none text-slate-700 placeholder-slate-400" />
        </div>

        <div className="flex items-center gap-1">
          <span className="text-[11px] text-slate-500 whitespace-nowrap">Min |Δ%|</span>
          <input type="number" min={0} max={100} step={1} value={deltaFilter}
            onChange={e => setDeltaFilter(Math.max(0, Number(e.target.value)))}
            className="w-14 text-[11px] border border-slate-200 rounded-lg px-2 py-1 text-center focus:outline-none focus:border-blue-400 bg-white" />
        </div>

        <button onClick={() => setShowMinMax(p => !p)}
          className={`px-2.5 py-1 text-[11px] font-semibold rounded-lg border transition-colors ${
            showMinMax ? 'bg-violet-600 text-white border-violet-600' : 'bg-slate-50 border-slate-200 text-slate-600 hover:bg-slate-100'
          }`}>
          ▲▼ Min/Max
        </button>

        <button onClick={() => setShowColorPanel(p => !p)}
          className={`px-2.5 py-1 text-[11px] font-semibold rounded-lg border transition-colors ${
            showColorPanel ? 'bg-slate-700 text-white border-slate-700' : 'bg-slate-50 border-slate-200 text-slate-600 hover:bg-slate-100'
          }`}>
          ⚙ Colors
        </button>

        {onCapture && sortedRows.length > 0 && (
          <button onClick={() => {
            const columns = ['idx₁', 'idx₂', refCorner.label]
            for (const c of nonRef) columns.push(c.label, 'Δ%')
            const rows: (string | number | null)[][] = sortedRows.map(row => {
              const r: (string | number | null)[] = [fmtVal(row.idx1), fmtVal(row.idx2)]
              r.push(row.refVal !== undefined ? fmtVal(row.refVal) : null)
              for (const c of nonRef) {
                const cd = row.cornerData[c.id]
                r.push(cd?.val !== undefined ? fmtVal(cd.val) : null)
                r.push(cd?.pct != null ? `${cd.pct > 0 ? '+' : ''}${cd.pct.toFixed(1)}%` : null)
              }
              return r
            })
            onCapture({
              tables: [{ caption: `${metricLabel} — Δ vs ${refCorner.label}`, columns, rows }],
              viewLabel: 'interleaved',
            })
          }}
            title="Save current table to notes"
            className="px-2.5 py-1 text-[11px] font-semibold rounded-lg border border-blue-200 bg-blue-50 text-blue-700 hover:bg-blue-100 transition-colors">
            📌 Save
          </button>
        )}

        <span className="ml-auto text-[10px] text-slate-400">
          {sortedRows.length}{filteredRows.length < allRows.length ? ` / ${allRows.length}` : ''} rows
        </span>
      </div>

      {/* ── Color panel ── */}
      {showColorPanel && (
        <div className="flex-shrink-0 flex flex-wrap items-center gap-3 px-4 py-2.5 border-b border-amber-100 bg-amber-50/60">
          <span className="text-[11px] font-semibold text-slate-600">Color thresholds:</span>
          {(['low', 'mid', 'high'] as const).map(k => (
            <label key={k} className="flex items-center gap-1 text-[11px] text-slate-600">
              <span className="w-6 text-right capitalize text-slate-500">{k}</span>
              <input type="number" min={0} max={100} step={1} value={thresholds[k]}
                onChange={e => setThresholds(p => ({ ...p, [k]: Math.max(0, Number(e.target.value)) }))}
                className="w-14 border border-slate-200 rounded-md px-1.5 py-0.5 text-center focus:outline-none focus:border-blue-400 bg-white text-[11px]" />
              <span className="text-slate-400 text-[10px]">%</span>
            </label>
          ))}
          <label className="flex items-center gap-1.5 text-[11px] text-slate-600">
            <input type="checkbox" checked={thresholds.invert}
              onChange={e => setThresholds(p => ({ ...p, invert: e.target.checked }))} />
            Invert (↓ = worse)
          </label>
          <button onClick={() => setThresholds(DEFAULT_THRESHOLDS)}
            className="px-2 py-0.5 text-[11px] bg-slate-200 text-slate-600 rounded-md hover:bg-slate-300 transition-colors">
            Reset
          </button>
          {/* Live preview swatches */}
          <div className="ml-2 flex items-center gap-1">
            {[thresholds.low / 2, (thresholds.low + thresholds.mid) / 2, (thresholds.mid + thresholds.high) / 2, thresholds.high + 5].map((pct, i) => {
              const ds = deltaStyle(thresholds.invert ? -pct : pct, thresholds)
              return (
                <span key={i} className={`px-1.5 py-0.5 rounded text-[10px] font-mono ${ds.cls}`}
                  style={{ backgroundColor: ds.bg || '#f1f5f9' }}>
                  {thresholds.invert ? '-' : '+'}{pct.toFixed(1)}%
                </span>
              )
            })}
          </div>
        </div>
      )}

      {/* ── Table ── */}
      <div className="flex-1 overflow-auto">
        <table className="text-[11px] font-mono border-collapse w-max">
          <thead className="sticky top-0 z-10">
            <tr>
              <th onClick={() => toggleSort('idx1')}
                className="cursor-pointer select-none sticky left-0 px-3 py-2 bg-slate-100 border-b border-r border-slate-200 text-slate-500 text-right whitespace-nowrap hover:bg-slate-200 transition-colors">
                idx₁ {sortIcon('idx1')}
              </th>
              <th onClick={() => toggleSort('idx2')}
                className="cursor-pointer select-none px-3 py-2 bg-slate-100 border-b border-r border-slate-200 text-slate-500 text-right whitespace-nowrap hover:bg-slate-200 transition-colors">
                idx₂ {sortIcon('idx2')}
              </th>
              <th onClick={() => toggleSort('ref')}
                className="cursor-pointer select-none px-3 py-2 bg-slate-100 border-b border-r border-slate-200 text-center whitespace-nowrap min-w-[72px] hover:bg-slate-200 transition-colors">
                <div className="flex items-center gap-1 justify-center">
                  <ColorDot color={refCorner.color} />
                  <span style={{ color: refCorner.color }}>{refCorner.label}</span>
                  {sortIcon('ref')}
                </div>
              </th>
              {nonRef.flatMap(c => [
                <th key={`v-${c.id}`} onClick={() => toggleSort(`val:${c.id}`)}
                  className="cursor-pointer select-none px-3 py-2 bg-slate-100 border-b border-r border-slate-200 text-center whitespace-nowrap min-w-[72px] hover:bg-slate-200 transition-colors">
                  <div className="flex items-center gap-1 justify-center">
                    <ColorDot color={c.color} />
                    <span style={{ color: c.color }}>{c.label}</span>
                    {sortIcon(`val:${c.id}`)}
                  </div>
                </th>,
                <th key={`d-${c.id}`} onClick={() => toggleSort(`delta:${c.id}`)}
                  className="cursor-pointer select-none px-3 py-2 bg-slate-100 border-b border-r border-slate-200 text-center whitespace-nowrap min-w-[52px] text-slate-400 hover:bg-slate-200 transition-colors">
                  Δ% {sortIcon(`delta:${c.id}`)}
                </th>,
              ])}
            </tr>
          </thead>
          <tbody>
            {sortedRows.length === 0 ? (
              <tr>
                <td colSpan={3 + nonRef.length * 2} className="px-4 py-8 text-center text-slate-400 italic">
                  No rows match filter
                </td>
              </tr>
            ) : sortedRows.map((row, ri) => {
              const refMin = minMaxMap['ref']?.minIdx === ri
              const refMax = minMaxMap['ref']?.maxIdx === ri
              return (
                <tr key={`${row.origI}-${row.origJ}`} className="hover:bg-blue-50/30">
                  <td className="sticky left-0 px-3 py-1 bg-slate-50 border-b border-r border-slate-200 text-slate-600 text-right whitespace-nowrap">
                    {fmtVal(row.idx1)}
                  </td>
                  <td className="px-3 py-1 border-b border-r border-slate-200 text-slate-600 text-right whitespace-nowrap">
                    {fmtVal(row.idx2)}
                  </td>
                  <td className={`px-3 py-1 border-b border-r border-slate-100 text-right font-semibold ${refMin ? 'text-green-700' : refMax ? 'text-red-700' : 'text-slate-700'}`}
                    style={{ backgroundColor: refMin ? 'hsl(130,55%,88%)' : refMax ? 'hsl(0,65%,90%)' : undefined }}>
                    {row.refVal !== undefined ? fmtVal(row.refVal) : '—'}
                    {refMin && <span className="ml-1 text-[9px]">▼</span>}
                    {refMax && <span className="ml-1 text-[9px]">▲</span>}
                  </td>
                  {nonRef.flatMap(c => {
                    const cd = row.cornerData[c.id]
                    const pct = cd?.pct ?? null
                    const val = cd?.val
                    const ds = pct !== null ? deltaStyle(pct, thresholds) : null
                    const valMin = minMaxMap[`val:${c.id}`]?.minIdx === ri
                    const valMax = minMaxMap[`val:${c.id}`]?.maxIdx === ri
                    const dMin   = minMaxMap[`delta:${c.id}`]?.minIdx === ri
                    const dMax   = minMaxMap[`delta:${c.id}`]?.maxIdx === ri
                    return [
                      <td key={`v-${c.id}`}
                        className={`px-3 py-1 border-b border-r border-slate-100 text-right ${valMin ? 'text-green-700' : valMax ? 'text-red-700' : 'text-slate-700'}`}
                        style={{ backgroundColor: valMin ? 'hsl(130,55%,88%)' : valMax ? 'hsl(0,65%,90%)' : undefined }}>
                        {results[c.id]?.loading
                          ? <span className="text-slate-300">…</span>
                          : val !== undefined
                            ? <>{fmtVal(val)}{valMin && <span className="ml-1 text-[9px]">▼</span>}{valMax && <span className="ml-1 text-[9px]">▲</span>}</>
                            : <span className="text-slate-300">—</span>}
                      </td>,
                      <td key={`d-${c.id}`}
                        className={`px-3 py-1 border-b border-r border-slate-200 text-right ${ds?.cls ?? 'text-slate-300'}`}
                        style={{ backgroundColor: ds?.bg }}>
                        {pct !== null
                          ? <>{pct > 0 ? '+' : ''}{pct.toFixed(1)}%{dMin && <span className="ml-1 text-[9px] text-green-600 font-bold">▼</span>}{dMax && <span className="ml-1 text-[9px] text-red-600 font-bold">▲</span>}</>
                          : '—'}
                      </td>,
                    ]
                  })}
                </tr>
              )
            })}
          </tbody>
        </table>
      </div>
    </div>
  )
}

// ── Interpolation view ────────────────────────────────────────────────────────

function InterpolationView({ corners, results, arcKey, metric, refCornerId, kind, whens, combineMode, onCapture }: {
  corners: Corner[]
  results: Record<string, CornerResult>
  arcKey: string | null
  metric: string
  refCornerId: string
  kind: 'timing' | 'power'
  whens?: Set<string>
  combineMode?: CombineMode
  onCapture?: (args: { tables: NoteSnapshotTable[]; viewLabel?: string }) => void
}) {
  const [slewInput, setSlewInput] = useState('')
  const [capInput, setCapInput] = useState('')
  const [thresholds, setThresholds] = useState<ColorThresholds>(DEFAULT_THRESHOLDS)
  const [showColorPanel, setShowColorPanel] = useState(false)

  const refCorner = corners.find(c => c.id === refCornerId) ?? corners[0]
  const refTable = refCorner && arcKey && results[refCorner.id]?.detail
    ? getArcTable(results[refCorner.id].detail!, arcKey, kind, metric, whens, combineMode)
    : null
  const metricLabel = (kind === 'timing' ? TIMING_METRIC_LABELS : POWER_METRIC_LABELS)[metric] ?? metric
  const nonRef = useMemo(
    () => corners.filter(c => c.id !== refCornerId),
    [corners, refCornerId],
  )

  const slews = useMemo(() => parsePointList(slewInput), [slewInput])
  const caps  = useMemo(() => parsePointList(capInput),  [capInput])

  const points = useMemo(() => {
    if (!refTable || !arcKey || !slews.length || !caps.length) return [] as {
      slew: number; cap: number
      refVal: number; extrap: boolean
      cornerData: Record<string, { val: number; pct: number | null; extrap: boolean }>
    }[]
    return slews.flatMap(slew =>
      caps.map(cap => {
        const refVal = bilinearInterp(refTable, slew, cap)
        const refExtrap = isExtrapolated(refTable, slew, cap)
        const cornerData: Record<string, { val: number; pct: number | null; extrap: boolean }> = {}
        for (const c of nonRef) {
          const t = results[c.id]?.detail ? getArcTable(results[c.id].detail!, arcKey, kind, metric, whens, combineMode) : null
          if (t) {
            const val = bilinearInterp(t, slew, cap)
            cornerData[c.id] = { val, pct: deltaPct(val, refVal), extrap: isExtrapolated(t, slew, cap) }
          } else {
            cornerData[c.id] = { val: NaN, pct: null, extrap: false }
          }
        }
        return { slew, cap, refVal, extrap: refExtrap, cornerData }
      })
    )
  }, [refTable, arcKey, slews, caps, nonRef, results, metric, kind, whens, combineMode])

  const hasExtrap = points.some(p => p.extrap || Object.values(p.cornerData).some(cd => cd.extrap))

  // Apply quick range ⅓/½/⅔ helper based on the ref table indices
  function quickFill(axis: 'slew' | 'cap') {
    if (!refTable) return
    const arr = axis === 'slew' ? refTable.index_1 : refTable.index_2
    if (!arr.length) return
    const n = Math.min(arr.length, 5)
    const lo = arr[0], hi = arr[arr.length - 1]
    const vals = n === 1 ? [lo] : Array.from({ length: n }, (_, i) => lo + (hi - lo) * i / (n - 1))
    const formatted = vals.map(fmtVal).join(', ')
    if (axis === 'slew') setSlewInput(formatted)
    else setCapInput(formatted)
  }

  return (
    <div className="flex-1 flex flex-col min-h-0 overflow-hidden">

      {/* ── Input panel ── */}
      <div className="flex-shrink-0 px-4 py-3 border-b border-slate-100 bg-white">
        <div className="flex flex-wrap gap-4 items-end">

          <div className="flex flex-col gap-1 min-w-0">
            <span className="flex items-baseline gap-2 text-[11px] font-semibold text-slate-600">
              Slew / Input Transition — idx₁
              {refTable && (
                <span className="font-normal font-mono text-slate-400 text-[10px]">
                  range [{fmtVal(refTable.index_1[0])} … {fmtVal(refTable.index_1[refTable.index_1.length - 1])}]
                </span>
              )}
              <button onClick={() => quickFill('slew')} disabled={!refTable}
                className="text-[10px] text-blue-500 hover:text-blue-700 underline disabled:opacity-40 disabled:no-underline">
                fill grid
              </button>
            </span>
            <input value={slewInput} onChange={e => setSlewInput(e.target.value)}
              placeholder="0.01, 0.1, 0.5  or  0.01:1.0:5"
              className="w-72 text-[11px] font-mono border border-slate-200 rounded-lg px-3 py-1.5 focus:outline-none focus:border-blue-400 bg-white placeholder-slate-300" />
          </div>

          <div className="flex flex-col gap-1 min-w-0">
            <span className="flex items-baseline gap-2 text-[11px] font-semibold text-slate-600">
              Cap / Output Load — idx₂
              {refTable && (
                <span className="font-normal font-mono text-slate-400 text-[10px]">
                  range [{fmtVal(refTable.index_2[0])} … {fmtVal(refTable.index_2[refTable.index_2.length - 1])}]
                </span>
              )}
              <button onClick={() => quickFill('cap')} disabled={!refTable}
                className="text-[10px] text-blue-500 hover:text-blue-700 underline disabled:opacity-40 disabled:no-underline">
                fill grid
              </button>
            </span>
            <input value={capInput} onChange={e => setCapInput(e.target.value)}
              placeholder="0.001, 0.01, 0.1  or  0.001:0.1:5"
              className="w-72 text-[11px] font-mono border border-slate-200 rounded-lg px-3 py-1.5 focus:outline-none focus:border-blue-400 bg-white placeholder-slate-300" />
          </div>

          <button onClick={() => setShowColorPanel(p => !p)}
            className={`px-2.5 py-1.5 text-[11px] font-semibold rounded-lg border transition-colors self-end ${
              showColorPanel ? 'bg-slate-700 text-white border-slate-700' : 'bg-slate-50 border-slate-200 text-slate-600 hover:bg-slate-100'
            }`}>
            ⚙ Colors
          </button>

          {onCapture && points.length > 0 && (
            <button onClick={() => {
              const columns = ['Slew', 'Cap', refCorner.label]
              for (const c of nonRef) columns.push(c.label, 'Δ%')
              const rows: (string | number | null)[][] = points.map(pt => {
                const r: (string | number | null)[] = [
                  fmtVal(pt.slew) + (pt.extrap ? '*' : ''),
                  fmtVal(pt.cap)  + (pt.extrap ? '*' : ''),
                  isNaN(pt.refVal) ? null : fmtVal(pt.refVal),
                ]
                for (const c of nonRef) {
                  const cd = pt.cornerData[c.id]
                  r.push((cd?.val === undefined || isNaN(cd.val))
                    ? null
                    : fmtVal(cd.val) + (cd.extrap ? '*' : ''))
                  r.push((cd?.pct == null || isNaN(cd.pct))
                    ? null
                    : `${cd.pct > 0 ? '+' : ''}${cd.pct.toFixed(1)}%`)
                }
                return r
              })
              onCapture({
                tables: [{ caption: `${metricLabel} — interpolated (vs ${refCorner.label})`, columns, rows }],
                viewLabel: 'interpolate',
              })
            }}
              title="Save interpolated points to notes"
              className="px-2.5 py-1.5 text-[11px] font-semibold rounded-lg border border-blue-200 bg-blue-50 text-blue-700 hover:bg-blue-100 transition-colors self-end">
              📌 Save
            </button>
          )}

          {points.length > 0 && (
            <span className="self-end ml-auto text-[10px] text-slate-400">
              {slews.length} × {caps.length} = {points.length} point{points.length !== 1 ? 's' : ''}
              {hasExtrap && <span className="ml-2 text-amber-600">· some extrapolated</span>}
            </span>
          )}
        </div>

        {showColorPanel && (
          <div className="mt-2.5 flex flex-wrap items-center gap-3 pt-2.5 border-t border-slate-100">
            <span className="text-[11px] font-semibold text-slate-600">Color thresholds:</span>
            {(['low', 'mid', 'high'] as const).map(k => (
              <label key={k} className="flex items-center gap-1 text-[11px] text-slate-600">
                <span className="w-6 text-right capitalize text-slate-500">{k}</span>
                <input type="number" min={0} max={100} step={1} value={thresholds[k]}
                  onChange={e => setThresholds(p => ({ ...p, [k]: Math.max(0, Number(e.target.value)) }))}
                  className="w-14 border border-slate-200 rounded-md px-1.5 py-0.5 text-center focus:outline-none focus:border-blue-400 bg-white text-[11px]" />
                <span className="text-slate-400 text-[10px]">%</span>
              </label>
            ))}
            <label className="flex items-center gap-1.5 text-[11px] text-slate-600">
              <input type="checkbox" checked={thresholds.invert}
                onChange={e => setThresholds(p => ({ ...p, invert: e.target.checked }))} />
              Invert (↓ = worse)
            </label>
            <button onClick={() => setThresholds(DEFAULT_THRESHOLDS)}
              className="px-2 py-0.5 text-[11px] bg-slate-200 text-slate-600 rounded-md hover:bg-slate-300 transition-colors">
              Reset
            </button>
          </div>
        )}
      </div>

      {/* ── Results ── */}
      {!arcKey ? (
        <div className="flex-1 flex items-center justify-center text-slate-400 text-sm">Select an arc</div>
      ) : !refTable ? (
        <div className="flex-1 flex items-center justify-center text-slate-400 text-sm">
          {results[refCorner?.id]?.loading ? 'Loading reference corner…' : `Reference has no ${metricLabel} table for this arc`}
        </div>
      ) : points.length === 0 ? (
        <div className="flex-1 flex items-center justify-center text-slate-400">
          <div className="text-center space-y-1">
            <p className="text-sm font-medium">Enter slew and cap values above</p>
            <p className="text-xs text-slate-300">Comma-separated · or use <span className="font-mono">start:end:N</span> for a linear sweep</p>
            <p className="text-xs text-slate-300">Values outside the table range will be linearly extrapolated</p>
          </div>
        </div>
      ) : (
        <div className="flex-1 overflow-auto p-4">
          <div className="overflow-auto rounded-xl border border-slate-200 shadow-sm bg-white">
            <table className="text-[11px] font-mono border-collapse w-max">
              <thead className="sticky top-0 z-10">
                <tr>
                  <th className="px-3 py-2 bg-slate-100 border-b border-r border-slate-200 text-slate-500 text-right whitespace-nowrap">Slew (idx₁)</th>
                  <th className="px-3 py-2 bg-slate-100 border-b border-r border-slate-200 text-slate-500 text-right whitespace-nowrap">Cap (idx₂)</th>
                  <th className="px-3 py-2 bg-slate-100 border-b border-r border-slate-200 text-center whitespace-nowrap min-w-[80px]">
                    <div className="flex items-center gap-1 justify-center">
                      <ColorDot color={refCorner.color} />
                      <span style={{ color: refCorner.color }}>{refCorner.label}</span>
                    </div>
                  </th>
                  {nonRef.flatMap(c => [
                    <th key={`v-${c.id}`} className="px-3 py-2 bg-slate-100 border-b border-r border-slate-200 text-center whitespace-nowrap min-w-[80px]">
                      <div className="flex items-center gap-1 justify-center">
                        <ColorDot color={c.color} />
                        <span style={{ color: c.color }}>{c.label}</span>
                      </div>
                    </th>,
                    <th key={`d-${c.id}`} className="px-3 py-2 bg-slate-100 border-b border-r border-slate-200 text-center whitespace-nowrap min-w-[52px] text-slate-400">
                      Δ%
                    </th>,
                  ])}
                </tr>
              </thead>
              <tbody>
                {points.map((pt, pi) => {
                  const isNewSlew = pi === 0 || points[pi - 1].slew !== pt.slew
                  const slewGroupSize = isNewSlew ? points.filter(p => p.slew === pt.slew).length : 0
                  return (
                    <tr key={pi} className={`hover:bg-blue-50/30 ${isNewSlew && pi > 0 ? 'border-t-2 border-slate-200' : ''}`}>
                      {isNewSlew && (
                        <td rowSpan={slewGroupSize}
                          className={`px-3 py-1.5 border-b border-r border-slate-200 text-right align-middle font-semibold ${pt.extrap ? 'text-amber-700 italic bg-amber-50/60' : 'text-slate-700 bg-slate-50'}`}>
                          {fmtVal(pt.slew)}{pt.extrap ? '*' : ''}
                        </td>
                      )}
                      <td className={`px-3 py-1.5 border-b border-r border-slate-200 text-right ${pt.extrap ? 'text-amber-700 italic' : 'text-slate-600'}`}>
                        {fmtVal(pt.cap)}{pt.extrap ? '*' : ''}
                      </td>
                      <td className={`px-3 py-1.5 border-b border-r border-slate-100 text-right ${pt.extrap ? 'text-slate-500 italic' : 'font-semibold text-slate-700'}`}
                        title={pt.extrap ? 'Extrapolated' : 'Interpolated'}>
                        {isNaN(pt.refVal) ? '—' : fmtVal(pt.refVal)}
                      </td>
                      {nonRef.flatMap(c => {
                        const cd = pt.cornerData[c.id]
                        const pct = cd?.pct ?? null
                        const val = cd?.val
                        const ds = pct !== null && !isNaN(pct) ? deltaStyle(pct, thresholds) : null
                        return [
                          <td key={`v-${c.id}`}
                            className={`px-3 py-1.5 border-b border-r border-slate-100 text-right ${cd?.extrap ? 'italic text-slate-500' : 'text-slate-700'}`}
                            title={cd?.extrap ? 'Extrapolated for this corner' : 'Interpolated'}>
                            {results[c.id]?.loading ? <span className="text-slate-300">…</span>
                              : val === undefined || isNaN(val!) ? <span className="text-slate-300">—</span>
                              : <>{fmtVal(val!)}{cd?.extrap ? '*' : ''}</>}
                          </td>,
                          <td key={`d-${c.id}`}
                            className={`px-3 py-1.5 border-b border-r border-slate-200 text-right ${cd?.extrap ? 'italic' : ''} ${ds?.cls ?? 'text-slate-300'}`}
                            style={{ backgroundColor: ds?.bg }}>
                            {pct !== null && !isNaN(pct) ? `${pct > 0 ? '+' : ''}${pct.toFixed(1)}%` : '—'}
                          </td>,
                        ]
                      })}
                    </tr>
                  )
                })}
              </tbody>
            </table>
          </div>

          <div className="mt-2 flex items-center justify-between gap-3 text-[10px] text-slate-400">
            <span>
              {metricLabel} · bilinear interpolation · Δ% relative to{' '}
              <span style={{ color: refCorner.color }} className="font-semibold">{refCorner.label}</span>
            </span>
            {hasExtrap && (
              <span className="text-amber-600 italic">
                * = extrapolated (linear extension from the nearest boundary segment)
              </span>
            )}
          </div>
        </div>
      )}
    </div>
  )
}

// ── Heatmap Δ view ────────────────────────────────────────────────────────────

function HeatmapView({ corners, results, arcKey, metric, refCornerId, kind, whens, combineMode, onCapture }: {
  corners: Corner[]
  results: Record<string, CornerResult>
  arcKey: string | null
  metric: string
  refCornerId: string
  kind: 'timing' | 'power'
  whens?: Set<string>
  combineMode?: CombineMode
  onCapture?: (args: { tables: NoteSnapshotTable[]; viewLabel?: string }) => void
}) {
  if (!arcKey) return (
    <div className="flex-1 flex items-center justify-center text-slate-400 text-sm">Select an arc</div>
  )

  const refCorner = corners.find(c => c.id === refCornerId) ?? corners[0]
  const refTable = results[refCorner?.id]?.detail
    ? getArcTable(results[refCorner.id].detail!, arcKey, kind, metric, whens, combineMode)
    : null
  const metricLabel = (kind === 'timing' ? TIMING_METRIC_LABELS : POWER_METRIC_LABELS)[metric] ?? metric
  const nonRef = corners.filter(c => c.id !== refCorner?.id)

  if (!refTable) return (
    <div className="flex-1 flex items-center justify-center text-slate-400 text-sm">
      {results[refCorner?.id]?.loading ? 'Loading reference corner…' : `Reference has no ${metricLabel} table for this arc`}
    </div>
  )

  function captureTables(): NoteSnapshotTable[] {
    const tables: NoteSnapshotTable[] = []
    if (refTable) {
      tables.push({
        caption: `${refCorner.label} · ${metricLabel} (reference)`,
        columns: ['idx₁ \\ idx₂', ...refTable.index_2.map(v => fmtVal(v))],
        rows: refTable.values.map((row, i) => [
          fmtVal(refTable.index_1[i] ?? 0),
          ...row.map(v => fmtVal(v)),
        ]),
      })
    }
    for (const corner of nonRef) {
      const t = results[corner.id]?.detail
        ? getArcTable(results[corner.id].detail!, arcKey, kind, metric, whens, combineMode)
        : null
      if (!t || !refTable) continue
      tables.push({
        caption: `${corner.label} · Δ% from ${refCorner.label}`,
        columns: ['idx₁ \\ idx₂', ...refTable.index_2.map(v => fmtVal(v))],
        rows: refTable.values.map((refRow, i) => [
          fmtVal(refTable.index_1[i] ?? 0),
          ...refRow.map((rv, j) => {
            const v = t.values?.[i]?.[j]
            if (v === undefined) return null
            const pct = deltaPct(v, rv)
            return pct === null ? null : `${pct > 0 ? '+' : ''}${pct.toFixed(1)}%`
          }),
        ]),
      })
    }
    return tables
  }

  return (
    <div className="flex-1 overflow-auto p-4">
      <div className="flex items-center justify-between mb-4 gap-3">
        <p className="text-xs font-semibold text-slate-500">
          {metricLabel} Δ% relative to{' '}
          <span style={{ color: refCorner.color }} className="font-bold">{refCorner.label}</span>
          <span className="ml-3 font-normal text-slate-400">
            (green = lower/better · red = higher/worse)
          </span>
        </p>
        {onCapture && (
          <button onClick={() => {
            const tables = captureTables()
            if (tables.length) onCapture({ tables, viewLabel: 'heatmap' })
          }}
            title="Save reference table + delta tables to notes"
            className="flex-shrink-0 px-2.5 py-1 text-[11px] font-semibold rounded-lg border border-blue-200 bg-blue-50 text-blue-700 hover:bg-blue-100 transition-colors">
            📌 Save
          </button>
        )}
      </div>

      {/* Reference table (absolute values) */}
      <div className="mb-6 bg-white border border-slate-200 rounded-xl shadow-sm overflow-hidden">
        <div className="flex items-center gap-2 px-4 py-2.5 bg-slate-50 border-b border-slate-200">
          <ColorDot color={refCorner.color} />
          <span className="text-xs font-bold" style={{ color: refCorner.color }}>{refCorner.label}</span>
          <span className="text-[10px] text-slate-400 ml-1">{metricLabel} · reference values</span>
        </div>
        <div className="p-3"><TableGrid table={refTable} /></div>
      </div>

      {/* Delta grids for each non-ref corner */}
      <div className="flex flex-wrap gap-4">
        {nonRef.map(corner => {
          const table = results[corner.id]?.detail
            ? getArcTable(results[corner.id].detail!, arcKey, kind, metric, whens, combineMode)
            : null
          return (
            <div key={corner.id} className="bg-white border border-slate-200 rounded-xl shadow-sm overflow-hidden">
              <div className="flex items-center gap-2 px-4 py-2.5 bg-slate-50 border-b border-slate-200">
                <ColorDot color={corner.color} />
                <span className="text-xs font-bold" style={{ color: corner.color }}>{corner.label}</span>
                <span className="text-[10px] text-slate-400 ml-1">Δ% from {refCorner.label}</span>
                {results[corner.id]?.loading && (
                  <span className="ml-auto w-3 h-3 border-2 border-slate-200 border-t-blue-500 rounded-full animate-spin" />
                )}
              </div>
              {!table ? (
                <p className="px-4 py-3 text-xs text-slate-400 italic">
                  {results[corner.id]?.error || (results[corner.id]?.loading ? 'Loading…' : 'Arc not found')}
                </p>
              ) : (
                <div className="p-3 overflow-auto">
                  <table className="text-[11px] font-mono border-collapse">
                    <thead>
                      <tr>
                        <th className="sticky left-0 px-2.5 py-1.5 bg-slate-100 border-b border-r border-slate-200 text-slate-400 font-normal text-right">↓\→</th>
                        {refTable.index_2.map((v, j) => (
                          <th key={j} className="px-2.5 py-1.5 bg-slate-100 border-b border-r border-slate-200 text-slate-600 font-medium text-right whitespace-nowrap min-w-[52px]">
                            {fmtVal(v)}
                          </th>
                        ))}
                      </tr>
                    </thead>
                    <tbody>
                      {refTable.values.map((refRow, i) => (
                        <tr key={i}>
                          <td className="sticky left-0 px-2.5 py-1 bg-slate-100 border-b border-r border-slate-200 text-slate-600 font-medium text-right whitespace-nowrap">
                            {refTable.index_1[i] !== undefined ? fmtVal(refTable.index_1[i]) : ''}
                          </td>
                          {refRow.map((refVal, j) => {
                            const val = table.values?.[i]?.[j]
                            const pct = val !== undefined ? deltaPct(val, refVal) : null
                            const ds = pct !== null ? deltaStyle(pct) : null
                            return (
                              <td key={j}
                                className={`px-2.5 py-1 border-b border-r border-slate-100 text-right ${ds?.cls ?? 'text-slate-300'}`}
                                style={{ backgroundColor: ds?.bg }}
                                title={val !== undefined ? `${fmtVal(val)} vs ${fmtVal(refVal)}` : 'N/A'}>
                                {pct !== null ? `${pct > 0 ? '+' : ''}${pct.toFixed(1)}%` : '—'}
                              </td>
                            )
                          })}
                        </tr>
                      ))}
                    </tbody>
                  </table>
                </div>
              )}
            </div>
          )
        })}
      </div>
    </div>
  )
}

// ── Attributes comparison ─────────────────────────────────────────────────────

function AttributesTable({ corners, results, refCornerId, onCapture }: {
  corners: Corner[]
  results: Record<string, CornerResult>
  refCornerId: string
  onCapture?: (args: { tables: NoteSnapshotTable[]; viewLabel?: string }) => void
}) {
  const refCorner = corners.find(c => c.id === refCornerId) ?? corners[0]
  const nonRef = corners.filter(c => c.id !== refCorner?.id)

  const allKeys = useMemo(() => {
    const keys = new Set<string>()
    for (const c of corners)
      for (const k of Object.keys(results[c.id]?.detail?.attrs ?? {})) keys.add(k)
    return Array.from(keys).sort()
  }, [corners, results])

  const anyLoading = corners.some(c => results[c.id]?.loading)

  if (!allKeys.length) return (
    <div className="flex-1 flex items-center justify-center text-slate-400 text-sm">
      {anyLoading ? 'Loading…' : 'No attributes found'}
    </div>
  )

  function captureTables(): NoteSnapshotTable[] {
    const cols = ['Attribute', ...corners.map(c => c.label)]
    for (const c of nonRef) cols.push(`Δ ${c.label}`)
    const rows: (string | number | null)[][] = allKeys.map(key => {
      const refVal = results[refCorner?.id]?.detail?.attrs?.[key]
      const refNum = refVal !== undefined ? parseFloat(refVal) : NaN
      const r: (string | number | null)[] = [key]
      for (const c of corners) r.push(results[c.id]?.detail?.attrs?.[key] ?? null)
      for (const c of nonRef) {
        const v = results[c.id]?.detail?.attrs?.[key]
        if (v == null || refVal == null) { r.push(null); continue }
        const num = parseFloat(v)
        if (!isNaN(num) && !isNaN(refNum)) {
          const pct = deltaPct(num, refNum)
          r.push(pct === null ? null : `${pct > 0 ? '+' : ''}${pct.toFixed(1)}%`)
        } else {
          r.push(v === refVal ? '=' : 'differ')
        }
      }
      return r
    })
    return [{ caption: 'Attributes', columns: cols, rows }]
  }

  return (
    <div className="flex-1 flex flex-col overflow-hidden">
      {onCapture && (
        <div className="flex-shrink-0 flex items-center gap-2 px-4 py-1.5 border-b border-slate-100 bg-white">
          <span className="text-[10px] text-slate-400">{allKeys.length} attribute{allKeys.length === 1 ? '' : 's'} · {corners.length} corner{corners.length === 1 ? '' : 's'}</span>
          <button onClick={() => onCapture({ tables: captureTables(), viewLabel: 'attrs' })}
            title="Save attributes table to notes"
            className="ml-auto px-2.5 py-1 text-[11px] font-semibold rounded-lg border border-blue-200 bg-blue-50 text-blue-700 hover:bg-blue-100 transition-colors">
            📌 Save
          </button>
        </div>
      )}
      <div className="flex-1 overflow-auto p-4">
      <div className="bg-white rounded-xl border border-slate-200 shadow-sm overflow-hidden">
        <table className="w-full text-xs">
          <thead>
            <tr className="border-b border-slate-200 bg-slate-50">
              <th className="sticky left-0 px-4 py-2.5 text-left font-semibold text-slate-600 bg-slate-50 min-w-[180px] border-r border-slate-200">
                Attribute
              </th>
              {corners.map(c => (
                <th key={c.id} className="px-4 py-2.5 text-center font-semibold min-w-[110px] border-r border-slate-100">
                  <div className="flex items-center gap-1.5 justify-center">
                    <ColorDot color={c.color} />
                    <span style={{ color: c.color }}>{c.label}</span>
                    {c.id === refCorner?.id && <span className="text-[9px] text-slate-400">(ref)</span>}
                  </div>
                </th>
              ))}
              {nonRef.map(c => (
                <th key={`d-${c.id}`} className="px-4 py-2.5 text-center font-semibold text-slate-500 min-w-[70px]">
                  Δ <span style={{ color: c.color }}>{c.label.slice(0, 8)}</span>
                </th>
              ))}
            </tr>
          </thead>
          <tbody className="divide-y divide-slate-50">
            {allKeys.map(key => {
              const refAttrVal = results[refCorner?.id]?.detail?.attrs?.[key]
              const refNum = refAttrVal !== undefined ? parseFloat(refAttrVal) : NaN
              return (
                <tr key={key} className="hover:bg-slate-50/60">
                  <td className="sticky left-0 px-4 py-1.5 font-mono text-slate-500 bg-white border-r border-slate-100 whitespace-nowrap">
                    {key}
                  </td>
                  {corners.map(c => {
                    const v = results[c.id]?.detail?.attrs?.[key]
                    return (
                      <td key={c.id} className="px-4 py-1.5 font-mono text-center text-slate-700 border-r border-slate-50">
                        {results[c.id]?.loading ? <span className="text-slate-300">…</span>
                          : v ?? <span className="text-slate-300">—</span>}
                      </td>
                    )
                  })}
                  {nonRef.map(c => {
                    const v = results[c.id]?.detail?.attrs?.[key]
                    if (!v || !refAttrVal) return <td key={`d-${c.id}`} className="px-4 py-1.5 text-center text-slate-300">—</td>
                    const num = parseFloat(v)
                    const pct = !isNaN(num) && !isNaN(refNum) ? deltaPct(num, refNum) : null
                    if (pct === null) {
                      const same = v === refAttrVal
                      return (
                        <td key={`d-${c.id}`} className={`px-4 py-1.5 text-center text-xs ${same ? 'text-slate-300' : 'text-amber-600 font-semibold'}`}>
                          {same ? '=' : 'differ'}
                        </td>
                      )
                    }
                    const ds = deltaStyle(pct)
                    return (
                      <td key={`d-${c.id}`}
                        className={`px-4 py-1.5 text-center font-mono ${ds.cls}`}
                        style={{ backgroundColor: ds.bg }}>
                        {pct > 0 ? '+' : ''}{pct.toFixed(1)}%
                      </td>
                    )
                  })}
                </tr>
              )
            })}
          </tbody>
        </table>
      </div>
      </div>
    </div>
  )
}

// ── Arc + view panel (shared by timing and power tabs) ────────────────────────

function ArcViewPanel({
  corners, results, arcs, arcKey, onArcSelect, metric, onMetricSelect,
  metrics, metricLabels, viewMode, refCornerId, kind, onReorder, onToggleNewline,
  availableWhens = [], selectedWhens = null, onChangeSelectedWhens,
  combineMode = 'sum', onChangeCombineMode,
  onCapture,
  sideBySideLayout = 'grid',
  sideBySideMaxCols,
  highlightMembers,
}: {
  corners: Corner[]
  results: Record<string, CornerResult>
  arcs: string[]
  arcKey: string | null
  onArcSelect: (k: string) => void
  metric: string
  onMetricSelect: (m: string) => void
  metrics: string[]
  metricLabels: Record<string, string>
  viewMode: ViewMode
  refCornerId: string
  kind: 'timing' | 'power'
  onReorder: (fromId: string, toId: string) => void
  onToggleNewline: (id: string) => void
  availableWhens?: string[]
  selectedWhens?: string[] | null
  onChangeSelectedWhens?: (whens: string[] | null) => void
  combineMode?: CombineMode
  onChangeCombineMode?: (mode: CombineMode) => void
  onCapture?: (args: { tables: NoteSnapshotTable[]; viewLabel?: string }) => void
  sideBySideLayout?: 'grid' | 'scroll'
  sideBySideMaxCols?: number
  highlightMembers?: { min?: string; max?: string }
}) {
  // Effective whens passed into the child views.
  const effectiveWhens = useMemo(() => {
    if (kind !== 'power') return undefined
    if (selectedWhens === null) return new Set(availableWhens)
    return new Set(selectedWhens.filter(w => availableWhens.includes(w)))
  }, [kind, selectedWhens, availableWhens])

  function toggleWhen(w: string) {
    const current = selectedWhens === null ? availableWhens.slice() : selectedWhens.slice()
    const idx = current.indexOf(w)
    const next = idx >= 0 ? current.filter(x => x !== w) : [...current, w]
    const allSelected = availableWhens.length > 0 && availableWhens.every(x => next.includes(x))
    onChangeSelectedWhens?.(allSelected ? null : next)
  }

  const showWhensBar = kind === 'power' && availableWhens.length > 1
  const effectiveSize = effectiveWhens?.size ?? 0
  const childWhens = kind === 'power' ? effectiveWhens : undefined
  const childCombine = kind === 'power' ? combineMode : undefined

  return (
    <div className="flex flex-1 min-h-0 overflow-hidden">
      <ArcSelector arcs={arcs} selected={arcKey} onSelect={onArcSelect} kind={kind} />
      <div className="flex-1 flex flex-col min-w-0 overflow-hidden">
        <div className="flex-shrink-0 flex items-center gap-2 px-4 py-2 border-b border-slate-100 bg-white">
          <span className="text-[10px] font-semibold text-slate-400 uppercase tracking-wider">Metric</span>
          <MetricPills metrics={metrics} labels={metricLabels} selected={metric} onSelect={onMetricSelect} />
        </div>

        {showWhensBar && (
          <div className="flex-shrink-0 flex flex-wrap items-center gap-2 px-4 py-2 border-b border-slate-100 bg-amber-50/40">
            <span className="text-[10px] font-semibold text-slate-500 uppercase tracking-wider">When</span>

            <div className="flex gap-1">
              <button onClick={() => onChangeSelectedWhens?.(null)}
                className={`px-2 py-0.5 text-[11px] font-semibold rounded-md transition-colors ${
                  selectedWhens === null ? 'bg-blue-600 text-white' : 'bg-slate-100 text-slate-600 hover:bg-slate-200'
                }`}>
                all
              </button>
              <button onClick={() => onChangeSelectedWhens?.([])}
                className={`px-2 py-0.5 text-[11px] font-semibold rounded-md transition-colors ${
                  selectedWhens?.length === 0 ? 'bg-slate-700 text-white' : 'bg-slate-100 text-slate-600 hover:bg-slate-200'
                }`}>
                none
              </button>
            </div>

            <div className="flex flex-wrap gap-1 max-w-[60%]">
              {availableWhens.map(w => {
                const isSelected = selectedWhens === null ? true : selectedWhens.includes(w)
                return (
                  <button key={w}
                    onClick={() => toggleWhen(w)}
                    title={w || '(no when clause)'}
                    className={`px-2 py-0.5 text-[11px] font-mono rounded-md border transition-colors ${
                      isSelected
                        ? 'bg-blue-100 border-blue-300 text-blue-800 hover:bg-blue-200'
                        : 'bg-slate-50 border-slate-200 text-slate-400 line-through hover:bg-slate-100'
                    }`}>
                    {w || '(none)'}
                  </button>
                )
              })}
            </div>

            <span className="text-slate-300 select-none">|</span>
            <span className="text-[10px] font-semibold text-slate-500 uppercase tracking-wider">Combine</span>
            <div className="flex gap-1">
              {COMBINE_MODES.map(m => (
                <button key={m} onClick={() => onChangeCombineMode?.(m)}
                  title={
                    m === 'sum' ? 'Sum across selected when conditions (total)' :
                    m === 'max' ? 'Max across selected when conditions (worst-case)' :
                    m === 'min' ? 'Min across selected when conditions (best-case)' :
                    'Average across selected when conditions (typical)'
                  }
                  className={`px-2 py-0.5 text-[11px] font-semibold rounded-md transition-colors ${
                    combineMode === m ? 'bg-violet-600 text-white' : 'bg-slate-100 text-slate-600 hover:bg-slate-200'
                  }`}>
                  {COMBINE_LABEL[m]}
                </button>
              ))}
            </div>

            <span className="ml-auto text-[10px] text-slate-400">
              {effectiveSize}/{availableWhens.length} when{availableWhens.length === 1 ? '' : 's'} · {COMBINE_LABEL[combineMode]}
            </span>
          </div>
        )}

        {viewMode === 'sidebyside' && (
          <SideBySideView corners={corners} results={results} arcKey={arcKey} metric={metric} kind={kind} onReorder={onReorder} onToggleNewline={onToggleNewline} whens={childWhens} combineMode={childCombine} onCapture={onCapture} layout={sideBySideLayout} maxCols={sideBySideMaxCols} highlightMembers={highlightMembers} />
        )}
        {viewMode === 'interleaved' && (
          <InterleavedView corners={corners} results={results} arcKey={arcKey} metric={metric} refCornerId={refCornerId} kind={kind} whens={childWhens} combineMode={childCombine} onCapture={onCapture} />
        )}
        {viewMode === 'heatmap' && (
          <HeatmapView corners={corners} results={results} arcKey={arcKey} metric={metric} refCornerId={refCornerId} kind={kind} whens={childWhens} combineMode={childCombine} onCapture={onCapture} />
        )}
        {viewMode === 'interpolate' && (
          <InterpolationView corners={corners} results={results} arcKey={arcKey} metric={metric} refCornerId={refCornerId} kind={kind} whens={childWhens} combineMode={childCombine} onCapture={onCapture} />
        )}
      </div>
    </div>
  )
}

// ── Cell-family comparison ────────────────────────────────────────────────────

// Compare members of a cell family (e.g. INV_X1/X2/X4/X8) within a single
// loaded corner. Reuses ArcViewPanel by synthesizing a virtual Corner per
// family member, so all four view modes (side-by-side / interleaved / heatmap /
// interpolate) work as in the cross-corner flow.

type FamilySort = 'manual' | 'name-asc' | 'name-desc' | 'drive-asc' | 'drive-desc' | 'metric-asc' | 'metric-desc'

// Drive-strength suffix _X<digits>; returns 0 when missing so unmatched cells
// land at the front of a drive-strength sort.
function extractDriveStrength(name: string): number {
  const m = name.match(/_X(\d+)$/i)
  return m ? parseInt(m[1], 10) : 0
}

// Single representative value for sorting / min-max highlighting. We use max
// of the NLDM table (worst case) — meaningful for both delay and power.
function representativeValue(
  detail: LibCellDetail | null | undefined,
  arcKey: string | null,
  kind: 'timing' | 'power',
  metric: string,
): number | null {
  if (!detail || !arcKey) return null
  const t = getArcTable(detail, arcKey, kind, metric)
  if (!t || !t.values?.length) return null
  let max = -Infinity
  for (const row of t.values) {
    for (const v of row) {
      if (v !== undefined && !isNaN(v) && v > max) max = v
    }
  }
  return max === -Infinity ? null : max
}

// Member picker dropdown used by FamilyView. Lets users select an arbitrary
// subset of the regex-matched cells. `pickedMembers === null` means "all".
function MemberPicker({
  allMatches, pickedMembers, pickerSearch, setPickerSearch, onChange, onClose,
}: {
  allMatches: string[]
  pickedMembers: Set<string> | null
  pickerSearch: string
  setPickerSearch: (s: string) => void
  onChange: (next: Set<string> | null) => void
  onClose: () => void
}) {
  const ref = useRef<HTMLDivElement>(null)

  useEffect(() => {
    function handleClick(e: MouseEvent) {
      if (ref.current && !ref.current.contains(e.target as Node)) onClose()
    }
    function handleKey(e: KeyboardEvent) {
      if (e.key === 'Escape') onClose()
    }
    document.addEventListener('mousedown', handleClick)
    document.addEventListener('keydown', handleKey)
    return () => {
      document.removeEventListener('mousedown', handleClick)
      document.removeEventListener('keydown', handleKey)
    }
  }, [onClose])

  const isPicked = (name: string) => pickedMembers === null || pickedMembers.has(name)

  function toggle(name: string) {
    const current = pickedMembers === null ? new Set(allMatches) : new Set(pickedMembers)
    if (current.has(name)) current.delete(name)
    else current.add(name)
    // Collapse to "all" when every match is selected.
    if (current.size === allMatches.length) onChange(null)
    else onChange(current)
  }

  function selectAll()  { onChange(null) }
  function selectNone() { onChange(new Set()) }
  function invert() {
    const next = new Set<string>()
    for (const n of allMatches) if (!isPicked(n)) next.add(n)
    if (next.size === allMatches.length) onChange(null)
    else onChange(next)
  }

  const q = pickerSearch.trim().toLowerCase()
  const visibleNames = q ? allMatches.filter(n => n.toLowerCase().includes(q)) : allMatches
  const pickedCount = pickedMembers === null ? allMatches.length : pickedMembers.size

  return (
    <div ref={ref}
      className="absolute left-0 top-full mt-1 z-30 w-72 bg-white border border-slate-200 rounded-lg shadow-xl overflow-hidden">
      <div className="px-3 py-2 border-b border-slate-100 flex items-center gap-1.5">
        <span className="text-[11px] font-semibold text-slate-700">{pickedCount}/{allMatches.length} selected</span>
        <div className="ml-auto flex gap-1">
          <button onClick={selectAll}
            className="px-2 py-0.5 text-[10px] font-semibold rounded bg-blue-100 text-blue-700 hover:bg-blue-200 transition-colors">
            All
          </button>
          <button onClick={selectNone}
            className="px-2 py-0.5 text-[10px] font-semibold rounded bg-slate-100 text-slate-600 hover:bg-slate-200 transition-colors">
            None
          </button>
          <button onClick={invert}
            className="px-2 py-0.5 text-[10px] font-semibold rounded bg-slate-100 text-slate-600 hover:bg-slate-200 transition-colors">
            Invert
          </button>
        </div>
      </div>
      <div className="px-3 py-2 border-b border-slate-100">
        <div className="flex items-center gap-1.5 bg-slate-50 border border-slate-200 rounded px-2 py-1 focus-within:border-blue-400 transition-all">
          <svg className="w-3 h-3 text-slate-400 flex-shrink-0" fill="none" stroke="currentColor" viewBox="0 0 24 24">
            <path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2} d="M21 21l-6-6m2-5a7 7 0 11-14 0 7 7 0 0114 0z" />
          </svg>
          <input
            value={pickerSearch}
            onChange={e => setPickerSearch(e.target.value)}
            placeholder="Search matches…"
            autoFocus
            className="flex-1 text-[11px] bg-transparent focus:outline-none text-slate-700 placeholder-slate-400"
          />
          {pickerSearch && (
            <button onClick={() => setPickerSearch('')}
              className="text-slate-300 hover:text-slate-500 leading-none text-sm">×</button>
          )}
        </div>
      </div>
      <div className="max-h-72 overflow-y-auto">
        {visibleNames.length === 0 ? (
          <p className="px-3 py-4 text-[11px] text-slate-400 italic text-center">No matches</p>
        ) : visibleNames.map(name => (
          <label key={name}
            className="flex items-center gap-2 px-3 py-1 hover:bg-slate-50 cursor-pointer">
            <input
              type="checkbox"
              checked={isPicked(name)}
              onChange={() => toggle(name)}
              className="rounded"
            />
            <span className="text-[11px] font-mono text-slate-700 truncate" title={name}>{name}</span>
          </label>
        ))}
      </div>
      {q && visibleNames.length > 0 && (
        <div className="px-3 py-1.5 border-t border-slate-100 flex gap-2 text-[10px]">
          <button
            onClick={() => {
              const current = pickedMembers === null ? new Set(allMatches) : new Set(pickedMembers)
              for (const n of visibleNames) current.add(n)
              if (current.size === allMatches.length) onChange(null)
              else onChange(current)
            }}
            className="px-1.5 py-0.5 rounded bg-blue-50 text-blue-700 hover:bg-blue-100 transition-colors">
            Select {visibleNames.length} visible
          </button>
          <button
            onClick={() => {
              const current = pickedMembers === null ? new Set(allMatches) : new Set(pickedMembers)
              for (const n of visibleNames) current.delete(n)
              onChange(current)
            }}
            className="px-1.5 py-0.5 rounded bg-slate-100 text-slate-600 hover:bg-slate-200 transition-colors">
            Deselect {visibleNames.length} visible
          </button>
        </div>
      )}
    </div>
  )
}

function FamilyView({ corners, selectedCell, onCapture }: {
  corners: Corner[]
  selectedCell: string | null
  onCapture?: (args: { tables: NoteSnapshotTable[]; viewLabel?: string; familyContext?: { source: string; members: string[] } }) => void
}) {
  const [sourceCornerId, setSourceCornerId] = useState<string>(corners[0]?.id ?? '')
  const [regexInput, setRegexInput]         = useState<string>('')
  const [debRegex, setDebRegex]             = useState<string>('')
  const [allCells, setAllCells]             = useState<LibCellEntry[]>([])
  const [loadingCellList, setLoadingCellList] = useState(false)
  const [memberResults, setMemberResults]   = useState<Record<string, CornerResult>>({})
  const [kind, setKind]         = useState<'timing' | 'power'>('timing')
  const [arcKey, setArcKey]     = useState<string | null>(null)
  const [metric, setMetric]     = useState<string>('cell_rise')
  const [viewMode, setViewMode] = useState<ViewMode>('sidebyside')
  const [refMemberId, setRefMemberId] = useState<string | null>(null)

  // Member-level controls (apply across view modes).
  const [memberSearch, setMemberSearch]   = useState<string>('')
  const [sortBy, setSortBy]               = useState<FamilySort>('manual')
  const [showMinMax, setShowMinMax]       = useState<boolean>(false)
  const [customOrder, setCustomOrder]     = useState<string[]>([])

  // Picker: which of the regex matches the user actually wants to compare.
  // null means "all matches selected" — convenient default that auto-includes
  // newly matching cells when the regex is widened.
  const [pickedMembers, setPickedMembers] = useState<Set<string> | null>(null)
  const [pickerOpen, setPickerOpen]       = useState<boolean>(false)
  const [pickerSearch, setPickerSearch]   = useState<string>('')

  // Soft warning threshold; we still render everything the user picks, but
  // we surface a hint once it grows past this.
  const HEAVY_THRESHOLD = 30

  // Keep source corner selection valid as the loaded corners change.
  useEffect(() => {
    if (!corners.length) return
    if (!sourceCornerId || !corners.find(c => c.id === sourceCornerId)) {
      setSourceCornerId(corners[0].id)
    }
  }, [corners, sourceCornerId])

  // Debounce the regex so we don't recompute matches on every keystroke.
  useEffect(() => {
    const t = setTimeout(() => setDebRegex(regexInput), 300)
    return () => clearTimeout(t)
  }, [regexInput])

  // Load the entire cell list of the source corner so we can filter client-side.
  useEffect(() => {
    if (!sourceCornerId) return
    const corner = corners.find(c => c.id === sourceCornerId)
    if (!corner) return
    let cancelled = false
    setLoadingCellList(true)
    apiLibCells(corner.filePath, { limit: 5000 })
      .then(d => { if (!cancelled) setAllCells(d.cells) })
      .catch(() => { if (!cancelled) setAllCells([]) })
      .finally(() => { if (!cancelled) setLoadingCellList(false) })
    return () => { cancelled = true }
  }, [sourceCornerId, corners])

  // Compile the regex and find matching cells.
  const { regexError, matches } = useMemo(() => {
    if (!debRegex.trim()) return { regexError: null as string | null, matches: [] as LibCellEntry[] }
    try {
      const r = new RegExp(debRegex)
      return { regexError: null as string | null, matches: allCells.filter(c => r.test(c.name)) }
    } catch (e) {
      return { regexError: e instanceof Error ? e.message : 'Invalid regex', matches: [] as LibCellEntry[] }
    }
  }, [allCells, debRegex])

  const matchingNames = useMemo(() => matches.map(c => c.name), [matches])
  const matchingNamesKey = useMemo(() => matchingNames.join('|'), [matchingNames])

  // Apply the picker. null = all matches included.
  const activeNames = useMemo(() => {
    if (pickedMembers === null) return matchingNames
    return matchingNames.filter(n => pickedMembers.has(n))
  }, [matchingNames, pickedMembers])
  const activeNamesKey = useMemo(() => activeNames.join('|'), [activeNames])

  // When the regex (and therefore matchingNames) changes, reset the picker
  // back to "all" so the new matches are auto-included.
  useEffect(() => { setPickedMembers(null) }, [matchingNamesKey])

  // Cell details are corner-scoped — when the source corner changes, the
  // cached results no longer apply.
  useEffect(() => { setMemberResults({}) }, [sourceCornerId])

  // Fetch the cell detail for each picked family member. We refetch any cell
  // that doesn't have a `detail` yet (including cells that are still tagged
  // `loading: true` from a fetch whose effect-cleanup cancelled the state
  // update — without this, a re-run could leave them stuck loading forever).
  useEffect(() => {
    const corner = corners.find(c => c.id === sourceCornerId)
    if (!corner || !activeNames.length) return
    const toLoad = activeNames.filter(n => !memberResults[n]?.detail)
    if (!toLoad.length) return
    setMemberResults(p => {
      const n = { ...p }
      for (const name of toLoad) n[name] = { loading: true, error: '', detail: null }
      return n
    })
    let cancelled = false
    for (const name of toLoad) {
      apiLibCell(corner.filePath, name)
        .then(d => { if (!cancelled) setMemberResults(p => ({ ...p, [name]: { loading: false, error: '', detail: d } })) })
        .catch(e => { if (!cancelled) setMemberResults(p => ({ ...p, [name]: { loading: false, error: e.message, detail: null } })) })
    }
    return () => { cancelled = true }
    // activeNamesKey intentionally captures array contents.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [sourceCornerId, activeNamesKey, corners])

  // Drop loaded results that are no longer matches (e.g., regex narrowed). Keep
  // unselected-but-still-matching results so that re-picking is instant.
  useEffect(() => {
    setMemberResults(p => {
      const keepSet = new Set(matchingNames)
      const next: Record<string, CornerResult> = {}
      for (const k of Object.keys(p)) if (keepSet.has(k)) next[k] = p[k]
      return next
    })
  }, [matchingNamesKey, matchingNames])

  // Reset manual order whenever the regex changes the matching set.
  useEffect(() => { setCustomOrder(matchingNames) }, [matchingNamesKey, matchingNames])

  // Apply sort over the picked subset only.
  const sortedNames = useMemo(() => {
    if (sortBy === 'manual') {
      const inOrder = customOrder.filter(n => activeNames.includes(n))
      const missing = activeNames.filter(n => !inOrder.includes(n))
      return [...inOrder, ...missing]
    }
    const names = activeNames.slice()
    if (sortBy === 'name-asc')   return names.sort((a, b) => a.localeCompare(b))
    if (sortBy === 'name-desc')  return names.sort((a, b) => b.localeCompare(a))
    if (sortBy === 'drive-asc')  return names.sort((a, b) => extractDriveStrength(a) - extractDriveStrength(b) || a.localeCompare(b))
    if (sortBy === 'drive-desc') return names.sort((a, b) => extractDriveStrength(b) - extractDriveStrength(a) || a.localeCompare(b))
    if (sortBy === 'metric-asc' || sortBy === 'metric-desc') {
      const dir = sortBy === 'metric-asc' ? 1 : -1
      return names.sort((a, b) => {
        const va = representativeValue(memberResults[a]?.detail, arcKey, kind, metric)
        const vb = representativeValue(memberResults[b]?.detail, arcKey, kind, metric)
        if (va === null && vb === null) return a.localeCompare(b)
        if (va === null) return 1
        if (vb === null) return -1
        return (va - vb) * dir
      })
    }
    return names
  }, [sortBy, customOrder, activeNames, memberResults, arcKey, kind, metric])

  // Apply name search.
  const displayedNames = useMemo(() => {
    const q = memberSearch.trim().toLowerCase()
    if (!q) return sortedNames
    return sortedNames.filter(n => n.toLowerCase().includes(q))
  }, [sortedNames, memberSearch])

  // Compute min/max member by representative value over the displayed set.
  const minMaxIds = useMemo(() => {
    if (!showMinMax || displayedNames.length < 2) return undefined
    let minId: string | undefined, maxId: string | undefined
    let minV = Infinity, maxV = -Infinity
    for (const name of displayedNames) {
      const v = representativeValue(memberResults[name]?.detail, arcKey, kind, metric)
      if (v === null) continue
      if (v < minV) { minV = v; minId = name }
      if (v > maxV) { maxV = v; maxId = name }
    }
    return minId === maxId ? undefined : { min: minId, max: maxId }
  }, [showMinMax, displayedNames, memberResults, arcKey, kind, metric])

  // Synthetic "corners" derived from the displayed (sorted + filtered) members.
  const memberCorners = useMemo<Corner[]>(
    () => displayedNames.map((name, i) => ({
      id: name, filePath: '', label: name, color: PALETTE[i % PALETTE.length],
    })),
    [displayedNames],
  )

  useEffect(() => {
    if (!displayedNames.length) return
    if (!refMemberId || !displayedNames.includes(refMemberId)) setRefMemberId(displayedNames[0])
  }, [displayedNames, refMemberId])

  // Drag-reorder updates customOrder and switches sort to manual.
  function handleMemberReorder(fromId: string, toId: string) {
    setCustomOrder(prev => {
      // Build full order from the current displayed sequence; preserve hidden
      // members at the end to avoid losing them when search is active.
      const visible = displayedNames.slice()
      const fi = visible.indexOf(fromId)
      const ti = visible.indexOf(toId)
      if (fi < 0 || ti < 0 || fi === ti) return prev
      const next = visible.slice()
      const [moved] = next.splice(fi, 1)
      next.splice(ti, 0, moved)
      const visibleSet = new Set(next)
      const hidden = (prev.length ? prev : matchingNames).filter(n => !visibleSet.has(n))
      return [...next, ...hidden]
    })
    setSortBy('manual')
  }

  const arcs = useMemo(() => collectArcs(memberResults, activeNames, kind), [memberResults, activeNames, kind])

  useEffect(() => {
    if (arcs.length && (!arcKey || !arcs.includes(arcKey))) setArcKey(arcs[0])
  }, [arcs, arcKey])

  // Reset metric to a sensible default when switching kind.
  useEffect(() => {
    const valid = kind === 'timing' ? TIMING_METRICS : POWER_METRICS
    if (!valid.includes(metric)) setMetric(kind === 'timing' ? 'cell_rise' : 'rise_power')
  }, [kind, metric])

  // Metrics present on the selected arc across loaded family members. Drives
  // the pills so only meaningful choices appear.
  const availableMetrics = useMemo(
    () => availableMetricsFor(memberResults, activeNames, arcKey, kind),
    [memberResults, activeNames, arcKey, kind],
  )
  useEffect(() => {
    if (availableMetrics.length && !availableMetrics.includes(metric)) {
      setMetric(availableMetrics[0])
    }
  }, [availableMetrics, metric])

  function detectFromSelected() {
    if (!selectedCell) return
    // Strip a trailing _X<digits> drive-strength suffix and rebuild a regex
    // matching that base + any drive strength.
    const base = selectedCell.replace(/_X\d+$/i, '')
    const escaped = base.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')
    setRegexInput(`^${escaped}_X\\d+$`)
  }

  // Wrap onCapture so the captured note's tables and family context are
  // preserved even though the page-level captureSnapshot only knows about
  // corners.
  const wrappedCapture = onCapture ? (args: { tables: NoteSnapshotTable[]; viewLabel?: string }) => {
    onCapture({
      ...args,
      familyContext: {
        source: corners.find(c => c.id === sourceCornerId)?.label ?? '',
        members: matchingNames,
      },
    })
  } : undefined

  const sourceLabel = corners.find(c => c.id === sourceCornerId)?.label ?? ''

  return (
    <div className="flex-1 flex flex-col min-h-0 overflow-hidden">

      {/* ── Family controls ── */}
      <div className="flex-shrink-0 flex flex-wrap items-center gap-2 px-4 py-2 border-b border-slate-200 bg-white">
        <span className="text-[10px] font-semibold text-slate-500 uppercase tracking-wider">Source</span>
        <select value={sourceCornerId} onChange={e => setSourceCornerId(e.target.value)}
          className="text-xs border border-slate-200 rounded-lg px-2 py-1 focus:outline-none focus:border-blue-400 bg-white">
          {corners.map(c => <option key={c.id} value={c.id}>{c.label}</option>)}
        </select>

        <span className="text-slate-300 select-none">|</span>

        <span className="text-[10px] font-semibold text-slate-500 uppercase tracking-wider">Regex</span>
        <input value={regexInput} onChange={e => setRegexInput(e.target.value)}
          placeholder="^INV_X\d+$"
          className={`flex-1 max-w-xs text-[11px] font-mono border rounded-lg px-2 py-1 focus:outline-none focus:border-blue-400 ${
            regexError ? 'border-red-300 bg-red-50' : 'border-slate-200 bg-white'
          }`} />
        {selectedCell && (
          <button onClick={detectFromSelected}
            title={`Build a regex from selected cell '${selectedCell}'`}
            className="px-2 py-1 text-[11px] font-semibold rounded-md bg-slate-100 text-slate-600 hover:bg-slate-200 transition-colors">
            Detect from <span className="font-mono">{selectedCell}</span>
          </button>
        )}

        <span className="text-slate-300 select-none">|</span>

        <div className="flex gap-1">
          {(['timing', 'power'] as const).map(k => (
            <button key={k} onClick={() => setKind(k)}
              className={`px-2.5 py-1 text-[11px] font-semibold rounded-md transition-colors ${
                kind === k ? 'bg-slate-800 text-white' : 'bg-slate-100 text-slate-600 hover:bg-slate-200'
              }`}>
              {k.charAt(0).toUpperCase() + k.slice(1)}
            </button>
          ))}
        </div>

        <span className="text-slate-300 select-none">|</span>

        <div className="flex gap-1">
          {(['sidebyside', 'interleaved', 'heatmap', 'interpolate'] as const).map(m => (
            <button key={m} onClick={() => setViewMode(m)}
              className={`px-2.5 py-1 text-[11px] font-semibold rounded-md transition-colors ${
                viewMode === m ? 'bg-blue-600 text-white' : 'bg-slate-100 text-slate-600 hover:bg-slate-200'
              }`}>
              {m === 'sidebyside' ? 'Side-by-side'
                : m === 'interleaved' ? 'Interleaved Δ'
                : m === 'heatmap' ? 'Heatmap Δ'
                : 'Interpolate'}
            </button>
          ))}
        </div>

        {viewMode !== 'sidebyside' && matchingNames.length > 1 && (
          <>
            <span className="text-slate-300 select-none">|</span>
            <span className="text-[10px] font-semibold text-slate-500 uppercase tracking-wider">Ref</span>
            <select value={refMemberId ?? ''} onChange={e => setRefMemberId(e.target.value)}
              className="text-xs border border-slate-200 rounded-lg px-2 py-1 focus:outline-none focus:border-blue-400 bg-white">
              {matchingNames.map(n => <option key={n} value={n}>{n}</option>)}
            </select>
          </>
        )}

        <span className="ml-auto text-[10px] text-slate-400">
          {regexError ? <span className="text-red-500" title={regexError}>{regexError}</span>
            : !debRegex.trim() ? <span>Enter a regex above</span>
            : loadingCellList ? <span>loading {sourceLabel}…</span>
            : matches.length === 0 ? <span>no matches</span>
            : <span>{matches.length} match{matches.length === 1 ? '' : 'es'}{activeNames.length < matches.length ? ` · ${activeNames.length} picked` : ''}</span>
          }
        </span>
      </div>

      {/* ── Member-level controls (picker / search / sort / min-max) ── */}
      {!!matchingNames.length && (
        <div className="flex-shrink-0 flex flex-wrap items-center gap-2 px-4 py-1.5 border-b border-slate-100 bg-white relative">

          {/* Member picker */}
          <div className="relative">
            <button onClick={() => setPickerOpen(p => !p)}
              title="Pick which matching cells to compare"
              className={`flex items-center gap-1 px-2.5 py-1 text-[11px] font-semibold rounded-md border transition-colors ${
                pickerOpen ? 'bg-blue-600 text-white border-blue-600'
                  : pickedMembers !== null ? 'bg-blue-50 text-blue-700 border-blue-200 hover:bg-blue-100'
                  : 'bg-slate-50 text-slate-600 border-slate-200 hover:bg-slate-100'
              }`}>
              <svg className="w-3 h-3" fill="none" stroke="currentColor" viewBox="0 0 24 24">
                <path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2} d="M9 12l2 2 4-4m6 2a9 9 0 11-18 0 9 9 0 0118 0z" />
              </svg>
              Members {activeNames.length}/{matchingNames.length}
              <span className="opacity-60">▾</span>
            </button>
            {pickerOpen && (
              <MemberPicker
                allMatches={matchingNames}
                pickedMembers={pickedMembers}
                pickerSearch={pickerSearch}
                setPickerSearch={setPickerSearch}
                onChange={(next) => setPickedMembers(next)}
                onClose={() => { setPickerOpen(false); setPickerSearch('') }}
              />
            )}
          </div>

          <span className="text-slate-300 select-none">|</span>

          <div className="flex items-center gap-1.5 bg-slate-50 border border-slate-200 rounded-lg px-2 py-1 focus-within:border-blue-400 transition-all">
            <svg className="w-3 h-3 text-slate-400 flex-shrink-0" fill="none" stroke="currentColor" viewBox="0 0 24 24">
              <path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2} d="M21 21l-6-6m2-5a7 7 0 11-14 0 7 7 0 0114 0z" />
            </svg>
            <input value={memberSearch} onChange={e => setMemberSearch(e.target.value)}
              placeholder="Filter members…"
              className="w-32 text-[11px] bg-transparent focus:outline-none text-slate-700 placeholder-slate-400" />
            {memberSearch && (
              <button onClick={() => setMemberSearch('')}
                className="text-slate-300 hover:text-slate-500 leading-none text-sm">×</button>
            )}
          </div>

          <span className="text-[10px] font-semibold text-slate-500 uppercase tracking-wider">Sort</span>
          <select value={sortBy} onChange={e => setSortBy(e.target.value as FamilySort)}
            className="text-[11px] border border-slate-200 rounded-md px-2 py-1 focus:outline-none focus:border-blue-400 bg-white">
            <option value="manual">Manual / drag order</option>
            <option value="name-asc">Name ↑</option>
            <option value="name-desc">Name ↓</option>
            <option value="drive-asc">Drive strength ↑</option>
            <option value="drive-desc">Drive strength ↓</option>
            <option value="metric-asc">{(kind === 'timing' ? TIMING_METRIC_LABELS : POWER_METRIC_LABELS)[metric] ?? metric} ↑</option>
            <option value="metric-desc">{(kind === 'timing' ? TIMING_METRIC_LABELS : POWER_METRIC_LABELS)[metric] ?? metric} ↓</option>
          </select>

          <button onClick={() => setShowMinMax(p => !p)}
            title="Highlight the panels with the lowest and highest representative metric value"
            className={`px-2.5 py-1 text-[11px] font-semibold rounded-md border transition-colors ${
              showMinMax ? 'bg-violet-600 text-white border-violet-600' : 'bg-slate-50 border-slate-200 text-slate-600 hover:bg-slate-100'
            }`}>
            ▲▼ Min/Max
          </button>

          <span className="ml-auto text-[10px] text-slate-400">
            {displayedNames.length}{displayedNames.length < activeNames.length ? ` of ${activeNames.length}` : ''} shown
            {sortBy !== 'manual' && <span className="ml-1 text-slate-300">· sorted</span>}
            {activeNames.length > HEAVY_THRESHOLD && (
              <span className="ml-1 text-amber-600" title="Lots of cells loaded — consider deselecting some in the picker">
                · {activeNames.length} loaded
              </span>
            )}
          </span>
        </div>
      )}

      {/* ── Body ── */}
      {!matchingNames.length ? (
        <div className="flex-1 flex items-center justify-center text-slate-400">
          <div className="text-center space-y-2 max-w-md px-4">
            <p className="text-sm font-medium">Define a cell family</p>
            <p className="text-xs text-slate-300 leading-relaxed">
              Type a JavaScript regex above to match cells in <span className="font-semibold text-slate-500">{sourceLabel || 'the source corner'}</span>.
              {selectedCell && ' Or click "Detect from …" to start from the currently selected cell.'}
            </p>
            <p className="text-[11px] text-slate-300">
              Examples: <span className="font-mono px-1 py-0.5 bg-slate-100 rounded">^INV_X\d+$</span>
              {' '}<span className="font-mono px-1 py-0.5 bg-slate-100 rounded">^DFF</span>
              {' '}<span className="font-mono px-1 py-0.5 bg-slate-100 rounded">_X[48]$</span>
            </p>
          </div>
        </div>
      ) : !displayedNames.length ? (
        <div className="flex-1 flex items-center justify-center text-slate-400 text-sm italic">
          No members match the filter
        </div>
      ) : (
        <ArcViewPanel
          corners={memberCorners}
          results={memberResults}
          arcs={arcs}
          arcKey={arcKey}
          onArcSelect={setArcKey}
          metric={metric}
          onMetricSelect={setMetric}
          metrics={availableMetrics}
          metricLabels={kind === 'timing' ? TIMING_METRIC_LABELS : POWER_METRIC_LABELS}
          viewMode={viewMode}
          refCornerId={refMemberId ?? displayedNames[0] ?? ''}
          kind={kind}
          onReorder={handleMemberReorder}
          onToggleNewline={() => { /* row-break toggle isn't exposed in family mode */ }}
          onCapture={wrappedCapture}
          sideBySideLayout="grid"
          sideBySideMaxCols={2}
          highlightMembers={minMaxIds}
        />
      )}
    </div>
  )
}

// ── Notes panel ───────────────────────────────────────────────────────────────

function NotesPanel({
  notes, onAddTextNote, onUpdate, onDelete, onReorder, onClose,
}: {
  notes: Note[]
  onAddTextNote: () => void
  onUpdate: (id: string, patch: Partial<Note>) => void
  onDelete: (id: string) => void
  onReorder: (fromId: string, toId: string) => void
  onClose: () => void
}) {
  const [dragId, setDragId] = useState<string | null>(null)
  const [hoverId, setHoverId] = useState<string | null>(null)
  const [downloadOpen, setDownloadOpen] = useState(false)
  const [expanded, setExpanded] = useState<Record<string, boolean>>({})

  const stamp = () => new Date().toISOString().replace(/[:.]/g, '-').slice(0, 19)
  function handleDownload(format: 'md' | 'json' | 'csv') {
    if (!notes.length) return
    if (format === 'md')   downloadBlob(notesToMarkdown(notes), `lib-compare-notes-${stamp()}.md`,   'text/markdown;charset=utf-8')
    if (format === 'json') downloadBlob(notesToJson(notes),     `lib-compare-notes-${stamp()}.json`, 'application/json;charset=utf-8')
    if (format === 'csv')  downloadBlob(notesToCsv(notes),      `lib-compare-notes-${stamp()}.csv`,  'text/csv;charset=utf-8')
    setDownloadOpen(false)
  }

  return (
    <div className="w-80 flex-shrink-0 flex flex-col border-l border-slate-200 bg-slate-50 overflow-hidden">

      {/* Header */}
      <div className="flex-shrink-0 flex items-center gap-2 px-4 py-2.5 bg-white border-b border-slate-200">
        <svg className="w-4 h-4 text-slate-400" fill="none" stroke="currentColor" viewBox="0 0 24 24">
          <path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2} d="M9 5H7a2 2 0 00-2 2v12a2 2 0 002 2h10a2 2 0 002-2V7a2 2 0 00-2-2h-2M9 5a2 2 0 002 2h2a2 2 0 002-2M9 5a2 2 0 012-2h2a2 2 0 012 2" />
        </svg>
        <span className="text-sm font-bold text-slate-700">Notes</span>
        <span className="text-[10px] text-slate-400">{notes.length}</span>
        <button onClick={onClose}
          title="Close notes panel"
          className="ml-auto w-6 h-6 flex items-center justify-center rounded-md text-slate-400 hover:bg-slate-100 hover:text-slate-600 transition-colors">
          ×
        </button>
      </div>

      {/* Toolbar */}
      <div className="flex-shrink-0 flex items-center gap-1.5 px-3 py-2 bg-white border-b border-slate-100">
        <button onClick={onAddTextNote}
          className="flex items-center gap-1 px-2.5 py-1 text-[11px] font-semibold rounded-md bg-blue-600 text-white hover:bg-blue-500 transition-colors">
          <svg className="w-3 h-3" fill="none" stroke="currentColor" viewBox="0 0 24 24">
            <path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2} d="M12 4v16m8-8H4" />
          </svg>
          Add note
        </button>

        <div className="relative ml-auto">
          <button onClick={() => setDownloadOpen(p => !p)}
            disabled={!notes.length}
            className="flex items-center gap-1 px-2.5 py-1 text-[11px] font-semibold rounded-md border border-slate-200 bg-white text-slate-600 hover:bg-slate-100 transition-colors disabled:opacity-40 disabled:cursor-not-allowed">
            <svg className="w-3 h-3" fill="none" stroke="currentColor" viewBox="0 0 24 24">
              <path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2} d="M4 16v2a2 2 0 002 2h12a2 2 0 002-2v-2M7 10l5 5 5-5M12 15V3" />
            </svg>
            Download ▾
          </button>
          {downloadOpen && (
            <div className="absolute right-0 mt-1 z-30 bg-white border border-slate-200 rounded-lg shadow-lg overflow-hidden text-[11px]"
                 onMouseLeave={() => setDownloadOpen(false)}>
              <button onClick={() => handleDownload('md')}
                className="block w-full text-left px-3 py-1.5 hover:bg-slate-50 text-slate-700 whitespace-nowrap">
                Markdown (<span className="text-slate-400">.md</span>)
              </button>
              <button onClick={() => handleDownload('json')}
                className="block w-full text-left px-3 py-1.5 hover:bg-slate-50 text-slate-700 whitespace-nowrap border-t border-slate-100">
                JSON (<span className="text-slate-400">.json</span>)
              </button>
              <button onClick={() => handleDownload('csv')}
                className="block w-full text-left px-3 py-1.5 hover:bg-slate-50 text-slate-700 whitespace-nowrap border-t border-slate-100">
                CSV (<span className="text-slate-400">.csv</span>)
              </button>
            </div>
          )}
        </div>
      </div>

      {/* Notes list */}
      <div className="flex-1 overflow-y-auto p-3 space-y-2">
        {notes.length === 0 ? (
          <div className="text-center py-10 px-4">
            <p className="text-xs text-slate-400 font-medium">No notes yet</p>
            <p className="text-[11px] text-slate-300 mt-1.5 leading-relaxed">
              Click <span className="font-mono px-1 py-0.5 bg-slate-200 rounded text-slate-500">📌</span> in any view
              to capture the current data, or <span className="font-mono px-1 py-0.5 bg-blue-100 rounded text-blue-600">+ Add note</span> for free-form remarks.
            </p>
          </div>
        ) : notes.map(note => {
          const isDragging = dragId === note.id
          const isHover = !!dragId && hoverId === note.id && dragId !== note.id
          const isExpanded = expanded[note.id] ?? false
          return (
            <div key={note.id}
              draggable
              onDragStart={e => {
                setDragId(note.id)
                e.dataTransfer.effectAllowed = 'move'
                e.dataTransfer.setData('text/plain', note.id)
              }}
              onDragEnd={() => { setDragId(null); setHoverId(null) }}
              onDragOver={e => {
                if (!dragId || dragId === note.id) return
                e.preventDefault()
                e.dataTransfer.dropEffect = 'move'
                if (hoverId !== note.id) setHoverId(note.id)
              }}
              onDragLeave={() => setHoverId(p => p === note.id ? null : p)}
              onDrop={e => {
                e.preventDefault()
                if (dragId && dragId !== note.id) onReorder(dragId, note.id)
                setDragId(null); setHoverId(null)
              }}
              className={`bg-white border rounded-lg shadow-sm overflow-hidden transition-all ${
                isDragging ? 'opacity-40' : ''
              } ${
                isHover ? 'border-blue-400 ring-2 ring-blue-200' : 'border-slate-200'
              }`}>

              {/* Title row */}
              <div className="flex items-start gap-1 px-2.5 pt-2 pb-1">
                <svg className="w-3 h-3 text-slate-300 flex-shrink-0 mt-1 cursor-move" fill="none" stroke="currentColor" viewBox="0 0 24 24">
                  <path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2} d="M4 6h16M4 12h16M4 18h16" />
                </svg>
                <input
                  value={note.title}
                  onChange={e => onUpdate(note.id, { title: e.target.value })}
                  onPointerDown={e => e.stopPropagation()}
                  onDragStart={e => e.preventDefault()}
                  draggable={false}
                  className="flex-1 text-[12px] font-semibold text-slate-700 bg-transparent border-0 focus:outline-none focus:bg-slate-50 rounded px-1"
                />
                <button onClick={() => onDelete(note.id)}
                  title="Delete this note"
                  className="flex-shrink-0 w-5 h-5 flex items-center justify-center rounded text-slate-400 hover:text-red-500 hover:bg-red-50 transition-colors leading-none">
                  ×
                </button>
              </div>

              {/* Context badges */}
              {note.context && (
                <div className="flex flex-wrap gap-1 px-2.5 pb-1.5 text-[9px]">
                  {note.context.cell        && <span className="px-1.5 py-0.5 bg-slate-100 text-slate-600 rounded font-mono">{note.context.cell}</span>}
                  {note.context.arc         && <span className="px-1.5 py-0.5 bg-slate-100 text-slate-600 rounded">{note.context.arc}</span>}
                  {note.context.metricLabel && <span className="px-1.5 py-0.5 bg-blue-50 text-blue-700 rounded">{note.context.metricLabel}</span>}
                  {note.context.viewMode    && <span className="px-1.5 py-0.5 bg-violet-50 text-violet-700 rounded">{note.context.viewMode}</span>}
                  {note.context.combineMode && note.context.kindArc === 'power' && (
                    <span className="px-1.5 py-0.5 bg-amber-50 text-amber-700 rounded">{note.context.combineMode}</span>
                  )}
                </div>
              )}

              {/* Body */}
              <textarea
                value={note.body}
                onChange={e => onUpdate(note.id, { body: e.target.value })}
                onPointerDown={e => e.stopPropagation()}
                onDragStart={e => e.preventDefault()}
                draggable={false}
                placeholder="Add remarks…"
                rows={2}
                className="w-full px-2.5 py-1 text-[11px] text-slate-700 bg-transparent border-0 border-t border-slate-100 focus:outline-none focus:bg-slate-50 resize-y placeholder-slate-300"
              />

              {/* Tables */}
              {note.tables?.length ? (
                <div className="border-t border-slate-100 bg-slate-50/50">
                  <button onClick={() => setExpanded(p => ({ ...p, [note.id]: !isExpanded }))}
                    className="w-full text-left px-2.5 py-1 text-[10px] font-semibold text-slate-500 hover:bg-slate-100 transition-colors flex items-center gap-1">
                    <span className={`inline-block transition-transform ${isExpanded ? 'rotate-90' : ''}`}>▸</span>
                    {note.tables.length} table{note.tables.length === 1 ? '' : 's'}
                    {!isExpanded && note.tables.map(t => (
                      <span key={t.caption} className="ml-1 font-normal text-slate-400">· {t.rows.length} rows</span>
                    ))}
                  </button>
                  {isExpanded && (
                    <div className="px-2.5 pb-2 space-y-2">
                      {note.tables.map((t, ti) => (
                        <div key={ti} className="text-[10px]">
                          {t.caption && <p className="font-semibold text-slate-600 mb-0.5">{t.caption}</p>}
                          <div className="overflow-auto max-h-48 rounded border border-slate-200 bg-white">
                            <table className="font-mono border-collapse">
                              <thead className="sticky top-0 bg-slate-100">
                                <tr>{t.columns.map((c, ci) => (
                                  <th key={ci} className="px-1.5 py-0.5 text-right border-b border-r border-slate-200 text-slate-500 whitespace-nowrap">{c}</th>
                                ))}</tr>
                              </thead>
                              <tbody>
                                {t.rows.slice(0, 50).map((row, ri) => (
                                  <tr key={ri}>{row.map((cell, ci) => (
                                    <td key={ci} className="px-1.5 py-0.5 text-right border-b border-r border-slate-100 text-slate-700 whitespace-nowrap">
                                      {cell == null ? '—' : String(cell)}
                                    </td>
                                  ))}</tr>
                                ))}
                                {t.rows.length > 50 && (
                                  <tr><td colSpan={t.columns.length} className="px-1.5 py-1 text-center text-slate-400 italic">
                                    … {t.rows.length - 50} more rows (full data preserved in download)
                                  </td></tr>
                                )}
                              </tbody>
                            </table>
                          </div>
                        </div>
                      ))}
                    </div>
                  )}
                </div>
              ) : null}
            </div>
          )
        })}
      </div>
    </div>
  )
}

// ── Session persistence ────────────────────────────────────────────────────────

function loadSaved(storageKey: string) {
  if (typeof window === 'undefined') return null
  try {
    const local = localStorage.getItem(storageKey)
    if (local) return JSON.parse(local)
    // Migration: pull any pre-existing sessionStorage state into the 'global'
    // bucket so users don't lose work when they upgrade.
    if (storageKey === 'libCompare:global') {
      const session = sessionStorage.getItem('libCompare')
      if (session) return JSON.parse(session)
    }
  } catch { /* ignore */ }
  return null
}

// ── Main page ─────────────────────────────────────────────────────────────────

export default function LibComparePage() {
  const ps = useProjectStorage('libCompare')
  return <LibComparePageInner key={ps.componentKey} ps={ps} />
}

function LibComparePageInner({ ps }: { ps: ProjectStorage }) {
  const s = useRef(loadSaved(ps.storageKey))

  const [corners, setCorners]         = useState<Corner[]>(s.current?.corners ?? [])
  const [addingCorner, setAddingCorner] = useState(false)
  const [addPath, setAddPath]         = useState('')
  const [addLabel, setAddLabel]       = useState('')

  const [cells, setCells]             = useState<LibCellEntry[]>([])
  const [cellTotal, setCellTotal]     = useState(0)
  const [cellSearch, setCellSearch]   = useState<string>(s.current?.cellSearch ?? '')
  const [debSearch, setDebSearch]     = useState<string>(s.current?.cellSearch ?? '')
  const [cellsLoading, setCellsLoading] = useState(false)

  const [selectedCell, setSelectedCell] = useState<string | null>(s.current?.selectedCell ?? null)
  const [results, setResults]         = useState<Record<string, CornerResult>>({})

  const [tab, setTab]                 = useState<CompareTab>(s.current?.tab ?? 'attrs')
  const [viewMode, setViewMode]       = useState<ViewMode>(s.current?.viewMode ?? 'sidebyside')
  const [refCornerId, setRefCornerId] = useState<string | null>(s.current?.refCornerId ?? null)
  const [timingArc, setTimingArc]     = useState<string | null>(s.current?.timingArc ?? null)
  const [powerArc, setPowerArc]       = useState<string | null>(s.current?.powerArc ?? null)
  const [timingMetric, setTimingMetric] = useState<string>(s.current?.timingMetric ?? 'cell_rise')
  const [powerMetric, setPowerMetric] = useState<string>(s.current?.powerMetric ?? 'rise_power')
  const [powerSelectedWhens, setPowerSelectedWhens] = useState<string[] | null>(s.current?.powerSelectedWhens ?? null)
  const [powerCombineMode, setPowerCombineMode]     = useState<CombineMode>(s.current?.powerCombineMode ?? 'sum')

  const [notes, setNotes]                 = useState<Note[]>(s.current?.notes ?? [])
  const [notesPanelOpen, setNotesPanelOpen] = useState<boolean>(s.current?.notesPanelOpen ?? false)

  const addPathRef = useRef<HTMLInputElement>(null)

  // Persist
  useEffect(() => {
    localStorage.setItem(ps.storageKey, JSON.stringify({
      corners, cellSearch: debSearch, selectedCell,
      tab, viewMode, refCornerId,
      timingArc, powerArc, timingMetric, powerMetric,
      powerSelectedWhens, powerCombineMode,
      notes, notesPanelOpen,
    }))
  }, [ps.storageKey, corners, debSearch, selectedCell, tab, viewMode, refCornerId, timingArc, powerArc, timingMetric, powerMetric, powerSelectedWhens, powerCombineMode, notes, notesPanelOpen])

  // Debounce search
  useEffect(() => {
    const t = setTimeout(() => setDebSearch(cellSearch), 300)
    return () => clearTimeout(t)
  }, [cellSearch])

  // Cell list from first corner
  useEffect(() => {
    if (!corners.length) { setCells([]); setCellTotal(0); return }
    let cancelled = false
    setCellsLoading(true)
    apiLibCells(corners[0].filePath, { search: debSearch, offset: 0, limit: PAGE_SIZE })
      .then(d => { if (!cancelled) { setCells(d.cells); setCellTotal(d.total) } })
      .catch(() => { if (!cancelled) { setCells([]); setCellTotal(0) } })
      .finally(() => { if (!cancelled) setCellsLoading(false) })
    return () => { cancelled = true }
  }, [corners, debSearch])

  // Load cell from all corners when selected
  useEffect(() => {
    if (!selectedCell || !corners.length) return
    const init: Record<string, CornerResult> = {}
    for (const c of corners) init[c.id] = { loading: true, error: '', detail: null }
    setResults(init)
    for (const corner of corners) {
      let cancelled = false
      apiLibCell(corner.filePath, selectedCell)
        .then(d => { if (!cancelled) setResults(p => ({ ...p, [corner.id]: { loading: false, error: '', detail: d } })) })
        .catch(e => { if (!cancelled) setResults(p => ({ ...p, [corner.id]: { loading: false, error: e.message, detail: null } })) })
      // No cancel needed here since we just ignore stale results via the cancelled flag
      void cancelled // TypeScript: avoid unused var warning
    }
  }, [selectedCell, corners])

  // Ensure refCornerId stays valid
  useEffect(() => {
    if (!corners.length) return
    if (!refCornerId || !corners.find(c => c.id === refCornerId))
      setRefCornerId(corners[0].id)
  }, [corners, refCornerId])

  const cornerIds = useMemo(() => corners.map(c => c.id), [corners])
  const timingArcs = useMemo(() => collectArcs(results, cornerIds, 'timing'), [results, cornerIds])
  const powerArcs  = useMemo(() => collectArcs(results, cornerIds, 'power'),  [results, cornerIds])

  // Metrics that actually have data on the selected arc — the pills show only
  // these so users don't pick a metric that yields an empty view.
  const timingMetricsAvailable = useMemo(
    () => availableMetricsFor(results, cornerIds, timingArc, 'timing'),
    [results, cornerIds, timingArc],
  )
  const powerMetricsAvailable = useMemo(
    () => availableMetricsFor(results, cornerIds, powerArc, 'power'),
    [results, cornerIds, powerArc],
  )

  // Auto-select first arc when arcs load
  useEffect(() => {
    if (timingArcs.length && (!timingArc || !timingArcs.includes(timingArc))) setTimingArc(timingArcs[0])
  }, [timingArcs, timingArc])
  useEffect(() => {
    if (powerArcs.length && (!powerArc || !powerArcs.includes(powerArc))) setPowerArc(powerArcs[0])
  }, [powerArcs, powerArc])

  // Snap the selected metric to a present one when the arc changes (or the
  // current metric is no longer available on the new arc).
  useEffect(() => {
    if (timingMetricsAvailable.length && !timingMetricsAvailable.includes(timingMetric)) {
      setTimingMetric(timingMetricsAvailable[0])
    }
  }, [timingMetricsAvailable, timingMetric])
  useEffect(() => {
    if (powerMetricsAvailable.length && !powerMetricsAvailable.includes(powerMetric)) {
      setPowerMetric(powerMetricsAvailable[0])
    }
  }, [powerMetricsAvailable, powerMetric])

  // ── URL-param deep links from the agent dispatcher ─────────────────────
  // The agent drops query params on /explorer/compare to drive view state.
  // We apply them then strip the URL so a back-nav doesn't keep replaying.
  const searchParams = useSearchParams()
  const router = useRouter()
  const pathname = usePathname()
  useEffect(() => {
    if (!searchParams || searchParams.toString() === '') return
    const cell    = searchParams.get('cell')
    const tabQ    = searchParams.get('tab')
    const tArc    = searchParams.get('timingArc')
    const tMetric = searchParams.get('timingMetric')
    const pArc    = searchParams.get('powerArc')
    const pMetric = searchParams.get('powerMetric')
    const view    = searchParams.get('view')
    const corner  = searchParams.get('addCorner')
    const cLabel  = searchParams.get('addLabel')

    if (cell)    selectCell(cell)
    if (tabQ && ['attrs', 'timing', 'power', 'family'].includes(tabQ)) setTab(tabQ as CompareTab)
    if (tArc)    setTimingArc(tArc)
    if (tMetric) setTimingMetric(tMetric)
    if (pArc)    setPowerArc(pArc)
    if (pMetric) setPowerMetric(pMetric)
    if (view && ['sidebyside', 'interleaved', 'heatmap', 'interpolate'].includes(view))
      setViewMode(view as ViewMode)
    if (corner)  addCornerPath(corner, cLabel ?? undefined)

    // Drop the consumed params so the local state is now the source of truth.
    router.replace(pathname, { scroll: false })
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [searchParams])

  // ── Publish view state to the agent's page_context ────────────────────
  const { dispatch: appDispatch } = useApp()
  useEffect(() => {
    // CompareTab still includes 'noise' for legacy reasons, but the UI exposes
    // only these four — clamp to the four the agent context cares about.
    const publishedTab = (['attrs', 'timing', 'power', 'family'] as const).includes(tab as never)
      ? (tab as 'attrs' | 'timing' | 'power' | 'family')
      : 'attrs'
    appDispatch({ type: 'SET_PAGE_CONTEXT_COMPARE', payload: {
      selectedCell,
      tab: publishedTab,
      timing: {
        arcKey:   timingArc,
        arcLabel: timingArc ? timingArcLabel(timingArc) : null,
        metric:   timingMetric,
      },
      power: {
        arcKey:      powerArc,
        arcLabel:    powerArc ? powerArcLabel(powerArc) : null,
        metric:      powerMetric,
        whens:       powerSelectedWhens,
        combineMode: powerCombineMode,
      },
      corners: corners.map(c => ({ id: c.id, label: c.label, filePath: c.filePath })),
      viewMode,
      numNotes: notes.length,
    }})
    return () => { appDispatch({ type: 'CLEAR_PAGE_CONTEXT_COMPARE' }) }
  }, [appDispatch, selectedCell, tab, timingArc, timingMetric,
      powerArc, powerMetric, powerSelectedWhens, powerCombineMode,
      corners, viewMode, notes.length])

  // Available `when` clauses for the selected logical power arc, gathered
  // across every corner that has loaded data.
  const availablePowerWhens = useMemo(() => {
    if (!powerArc) return []
    const set = new Set<string>()
    for (const c of corners) {
      const detail = results[c.id]?.detail
      if (!detail) continue
      for (const w of powerWhensFor(detail, powerArc)) set.add(w)
    }
    return Array.from(set).sort()
  }, [corners, results, powerArc])

  // Reset the when filter to "all" whenever the logical arc changes.
  useEffect(() => { setPowerSelectedWhens(null) }, [powerArc])

  function addCornerPath(filePath: string, label?: string) {
    const path = filePath.trim()
    if (!path || corners.length >= MAX_CORNERS) return
    const finalLabel = (label ?? '').trim() || labelFromPath(path)
    const color = nextColor(corners)
    setCorners(p => [...p, { id: uid(), filePath: path, label: finalLabel, color }])
  }

  function addCorner() {
    addCornerPath(addPath, addLabel)
    setAddPath(''); setAddLabel(''); setAddingCorner(false)
  }

  function removeCorner(id: string) {
    setCorners(p => p.filter(c => c.id !== id))
    setResults(p => { const n = { ...p }; delete n[id]; return n })
  }

  function reorderCorner(fromId: string, toId: string) {
    setCorners(prev => {
      const from = prev.findIndex(c => c.id === fromId)
      const to = prev.findIndex(c => c.id === toId)
      if (from < 0 || to < 0 || from === to) return prev
      const next = prev.slice()
      const [moved] = next.splice(from, 1)
      next.splice(to, 0, moved)
      return next
    })
  }

  function toggleCornerNewline(id: string) {
    setCorners(prev => prev.map(c => c.id === id ? { ...c, newline: !c.newline } : c))
  }

  // ── Notes ─────────────────────────────────────────────────────────────────
  function addNote(note: Omit<Note, 'id' | 'createdAt'>) {
    const n: Note = { ...note, id: uid(), createdAt: new Date().toISOString() }
    setNotes(prev => [...prev, n])
    setNotesPanelOpen(true)
  }

  function updateNote(id: string, patch: Partial<Note>) {
    setNotes(prev => prev.map(n => n.id === id ? { ...n, ...patch } : n))
  }

  function deleteNote(id: string) {
    setNotes(prev => prev.filter(n => n.id !== id))
  }

  function reorderNote(fromId: string, toId: string) {
    setNotes(prev => {
      const f = prev.findIndex(n => n.id === fromId)
      const t = prev.findIndex(n => n.id === toId)
      if (f < 0 || t < 0 || f === t) return prev
      const next = prev.slice()
      const [m] = next.splice(f, 1)
      next.splice(t, 0, m)
      return next
    })
  }

  function addTextNote() {
    addNote({ kind: 'text', title: 'Untitled note', body: '' })
  }

  // Captures a snapshot from a view. The view supplies its tables (and an
  // optional title suffix); the page assembles the full Note from its own state.
  function captureSnapshot(args: {
    tables: NoteSnapshotTable[]
    titleSuffix?: string
    viewLabel?: string
    // Family captures carry their own context since the page state still tracks
    // the user's selectedCell / corners, not the family it's currently showing.
    familyContext?: { source: string; members: string[] }
  }) {
    const isAttrs = tab === 'attrs'
    const isFamily = tab === 'family'
    const fc = args.familyContext

    if (isFamily && fc) {
      const titleParts = [`Family: ${fc.members.length} cells`]
      if (args.titleSuffix) titleParts.push(args.titleSuffix)
      addNote({
        kind: 'snapshot',
        title: titleParts.join(' · '),
        body: '',
        context: {
          cell: selectedCell ?? undefined,
          viewMode: (args.viewLabel as ViewMode | undefined) ?? undefined,
          cornersLabels: fc.members,
          refCornerLabel: fc.source ? `source: ${fc.source}` : undefined,
        },
        tables: args.tables,
      })
      return
    }

    const arcKey = tab === 'timing' ? timingArc : tab === 'power' ? powerArc : null
    const arcLabel = isAttrs ? 'Attributes'
      : tab === 'timing' ? (arcKey ? timingArcLabel(arcKey) : '')
      : (arcKey ? powerArcLabel(arcKey) : '')
    const metricName = tab === 'timing' ? timingMetric : tab === 'power' ? powerMetric : ''
    const metricLabel = isAttrs ? '' :
      ((tab === 'timing' ? TIMING_METRIC_LABELS : POWER_METRIC_LABELS)[metricName] ?? metricName)
    const refCorner = corners.find(c => c.id === effectiveRef)
    const titleParts = [selectedCell ?? '—']
    if (arcLabel)    titleParts.push(arcLabel)
    if (metricLabel) titleParts.push(metricLabel)
    if (args.titleSuffix) titleParts.push(args.titleSuffix)

    addNote({
      kind: 'snapshot',
      title: titleParts.join(' · '),
      body: '',
      context: {
        cell: selectedCell ?? undefined,
        arc: arcLabel || undefined,
        metricLabel: metricLabel || undefined,
        kindArc: isAttrs ? undefined : (tab as 'timing' | 'power'),
        viewMode: isAttrs ? 'attrs' : (args.viewLabel as ViewMode | undefined) ?? viewMode,
        cornersLabels: corners.map(c => c.label),
        refCornerLabel: refCorner?.label,
        whens: tab === 'power' && availablePowerWhens.length > 1
          ? (powerSelectedWhens ?? availablePowerWhens)
          : undefined,
        combineMode: tab === 'power' && availablePowerWhens.length > 1
          ? powerCombineMode : undefined,
      },
      tables: args.tables,
    })
  }

  function selectCell(name: string) {
    setSelectedCell(name)
    setTimingArc(null)
    setPowerArc(null)
  }

  const effectiveRef = refCornerId ?? corners[0]?.id ?? ''
  const anyLoading = Object.values(results).some(r => r.loading)

  return (
    <div className="flex flex-col h-full overflow-hidden">

      {/* ── Header ──────────────────────────────────────────────────────────── */}
      <div className="flex-shrink-0 px-6 pt-5 pb-3 border-b border-gray-100 bg-white">
        <div className="flex items-center justify-between mb-3 gap-3 flex-wrap">
          <div className="flex items-baseline gap-3">
            <h1 className="text-xl font-bold text-gray-900">Lib Compare</h1>
            <ProjectScopeBadge ps={ps} />
          </div>
          <div className="flex items-center gap-2">
            <ProjectScopeActions ps={ps} />
            <button onClick={() => setNotesPanelOpen(p => !p)}
              title={notesPanelOpen ? 'Hide notes panel' : 'Show notes panel'}
              className={`flex items-center gap-1.5 px-3 py-1.5 rounded-lg text-xs font-semibold transition-colors ${
                notesPanelOpen
                  ? 'bg-blue-600 text-white hover:bg-blue-500'
                  : 'bg-slate-100 text-slate-600 hover:bg-slate-200'
              }`}>
              <svg className="w-3.5 h-3.5" fill="none" stroke="currentColor" viewBox="0 0 24 24">
                <path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2} d="M9 5H7a2 2 0 00-2 2v12a2 2 0 002 2h10a2 2 0 002-2V7a2 2 0 00-2-2h-2M9 5a2 2 0 002 2h2a2 2 0 002-2M9 5a2 2 0 012-2h2a2 2 0 012 2" />
              </svg>
              Notes
              {notes.length > 0 && (
                <span className={`ml-0.5 px-1.5 py-0.5 rounded text-[10px] leading-none ${
                  notesPanelOpen ? 'bg-white/20' : 'bg-blue-100 text-blue-700'
                }`}>
                  {notes.length}
                </span>
              )}
            </button>
          </div>
        </div>
        <div className="flex flex-wrap items-center gap-2">

          {corners.map((c, idx) => (
            <div key={c.id} className="flex items-center gap-1.5 pl-2.5 pr-1.5 py-1 rounded-lg border border-slate-200 bg-slate-50 text-xs font-semibold">
              <ColorDot color={c.color} />
              <span style={{ color: c.color }}>{c.label}</span>
              {idx === 0 && <span className="text-[10px] text-slate-400 font-normal ml-0.5">(list)</span>}
              <button onClick={() => removeCorner(c.id)}
                className="ml-0.5 w-4 h-4 rounded flex items-center justify-center text-slate-400 hover:text-red-500 hover:bg-red-50 transition-colors text-sm leading-none">
                ×
              </button>
            </div>
          ))}

          {addingCorner ? (
            <div className="flex items-center gap-2 bg-slate-50 border border-blue-300 rounded-lg px-3 py-1.5 shadow-sm">
              <input ref={addPathRef} value={addPath}
                onChange={e => { setAddPath(e.target.value); if (!addLabel) setAddLabel(labelFromPath(e.target.value)) }}
                onKeyDown={e => e.key === 'Enter' && addCorner()}
                placeholder="/path/to/corner.lib"
                className="w-56 bg-transparent text-xs font-mono text-slate-700 placeholder-slate-400 focus:outline-none" />
              <span className="text-slate-300 select-none">|</span>
              <input value={addLabel} onChange={e => setAddLabel(e.target.value)}
                onKeyDown={e => e.key === 'Enter' && addCorner()}
                placeholder="Label (e.g. SS -40C)"
                className="w-32 bg-transparent text-xs text-slate-700 placeholder-slate-400 focus:outline-none" />
              <button onClick={addCorner}
                className="px-2.5 py-1 bg-blue-600 text-white text-xs font-semibold rounded-md hover:bg-blue-500 transition-colors">
                Add
              </button>
              <button onClick={() => { setAddingCorner(false); setAddPath(''); setAddLabel('') }}
                className="text-slate-400 hover:text-slate-600 text-sm leading-none">×</button>
            </div>
          ) : corners.length < MAX_CORNERS ? (
            <button
              onClick={() => { setAddingCorner(true); setTimeout(() => addPathRef.current?.focus(), 40) }}
              className="flex items-center gap-1.5 px-3 py-1.5 rounded-lg border border-dashed border-slate-300 text-xs font-semibold text-slate-500 hover:border-blue-400 hover:text-blue-600 hover:bg-blue-50 transition-all">
              <svg className="w-3.5 h-3.5" fill="none" stroke="currentColor" viewBox="0 0 24 24">
                <path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2} d="M12 4v16m8-8H4" />
              </svg>
              Add Corner
            </button>
          ) : null}
        </div>
      </div>

      {/* ── Body ────────────────────────────────────────────────────────────── */}
      {corners.length === 0 ? (
        <div className="flex-1 flex items-center justify-center text-slate-400">
          <div className="text-center">
            <svg className="w-14 h-14 mx-auto mb-3 text-slate-200" fill="none" stroke="currentColor" viewBox="0 0 24 24">
              <path strokeLinecap="round" strokeLinejoin="round" strokeWidth={1.5}
                d="M9 3H5a2 2 0 00-2 2v4m6-6h10a2 2 0 012 2v4M9 3v18m0 0h10a2 2 0 002-2V9M9 21H5a2 2 0 01-2-2V9m0 0h18" />
            </svg>
            <p className="text-sm font-semibold text-slate-500">Add .lib corners to start comparing</p>
            <p className="text-xs mt-1 text-slate-400">Up to {MAX_CORNERS} corners · different PVT conditions</p>
          </div>
        </div>
      ) : (
        <div className="flex flex-1 min-h-0">

          {/* ── Cell list ──────────────────────────────────────────────────── */}
          <div className="w-52 flex-shrink-0 flex flex-col border-r border-slate-200 bg-white overflow-hidden">
            <div className="px-2 py-2 border-b border-slate-100 flex-shrink-0">
              <div className="flex items-center gap-1.5 bg-slate-50 border border-slate-200 rounded-lg px-2.5 py-1.5 focus-within:border-blue-400 focus-within:ring-1 focus-within:ring-blue-100 transition-all">
                <svg className="w-3 h-3 text-slate-400 flex-shrink-0" fill="none" stroke="currentColor" viewBox="0 0 24 24">
                  <path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2} d="M21 21l-6-6m2-5a7 7 0 11-14 0 7 7 0 0114 0z" />
                </svg>
                <input value={cellSearch} onChange={e => setCellSearch(e.target.value)}
                  placeholder="Search cells…"
                  className="flex-1 text-xs bg-transparent focus:outline-none text-slate-700 placeholder-slate-400" />
              </div>
              {cellTotal > 0 && (
                <p className="text-[10px] text-slate-400 mt-1.5 px-1">
                  {cells.length < cellTotal ? `${cells.length} of ${cellTotal}` : cellTotal} cells
                  <span className="text-slate-300 ml-1">· from {corners[0].label}</span>
                </p>
              )}
            </div>
            <div className="flex-1 overflow-y-auto">
              {cellsLoading ? (
                <div className="flex items-center justify-center py-8">
                  <span className="w-4 h-4 border-2 border-slate-200 border-t-blue-500 rounded-full animate-spin" />
                </div>
              ) : cells.length === 0 ? (
                <p className="px-3 py-5 text-xs text-slate-400 italic text-center">No cells found</p>
              ) : cells.map(cell => (
                <button key={cell.name} onClick={() => selectCell(cell.name)}
                  className={`w-full text-left px-3 py-1.5 text-[11px] font-mono border-b border-transparent transition-colors ${
                    selectedCell === cell.name ? 'bg-blue-600 text-white' : 'hover:bg-slate-50 text-slate-700 hover:border-slate-100'
                  }`}>
                  <span className="truncate block">{cell.name}</span>
                </button>
              ))}
            </div>
          </div>

          {/* ── Comparison area ───────────────────────────────────────────── */}
          <div className="flex-1 flex flex-col min-w-0 overflow-hidden bg-slate-50">

            {!selectedCell ? (
              <div className="flex-1 flex items-center justify-center text-slate-400">
                <div className="text-center">
                  <svg className="w-10 h-10 mx-auto mb-2 text-slate-200" fill="none" stroke="currentColor" viewBox="0 0 24 24">
                    <path strokeLinecap="round" strokeLinejoin="round" strokeWidth={1.5}
                      d="M9 3H5a2 2 0 00-2 2v4m6-6h10a2 2 0 012 2v4M9 3v18m0 0h10a2 2 0 002-2V9M9 21H5a2 2 0 01-2-2V9m0 0h18" />
                  </svg>
                  <p className="text-sm text-slate-400 font-medium">Select a cell to compare</p>
                  {corners.length === 1 && (
                    <p className="text-xs text-amber-500 mt-1">Add more corners to see comparisons</p>
                  )}
                </div>
              </div>
            ) : (
              <>
                {/* Controls bar */}
                <div className="flex-shrink-0 flex flex-wrap items-center gap-x-3 gap-y-1.5 px-4 py-2.5 border-b border-slate-200 bg-white">

                  {/* Tab selector */}
                  <div className="flex gap-1">
                    {(['attrs', 'timing', 'power', 'family'] as const).map(t => (
                      <button key={t} onClick={() => setTab(t)}
                        className={`px-3 py-1.5 text-xs font-semibold rounded-lg transition-colors ${
                          tab === t ? 'bg-slate-800 text-white' : 'text-slate-500 hover:bg-slate-100'
                        }`}>
                        {t === 'attrs' ? 'Attributes'
                          : t === 'timing' ? 'Timing'
                          : t === 'power' ? 'Power'
                          : 'Family'}
                      </button>
                    ))}
                  </div>

                  {tab !== 'attrs' && tab !== 'family' && (
                    <>
                      <span className="text-slate-200 select-none">|</span>
                      <div className="flex gap-1">
                        {(['sidebyside', 'interleaved', 'heatmap', 'interpolate'] as const).map(m => (
                          <button key={m} onClick={() => setViewMode(m)}
                            className={`px-3 py-1.5 text-xs font-semibold rounded-lg transition-colors ${
                              viewMode === m ? 'bg-blue-600 text-white' : 'bg-slate-100 text-slate-600 hover:bg-slate-200'
                            }`}>
                            {m === 'sidebyside' ? 'Side-by-side'
                              : m === 'interleaved' ? 'Interleaved Δ'
                              : m === 'heatmap' ? 'Heatmap Δ'
                              : 'Interpolate'}
                          </button>
                        ))}
                      </div>
                    </>
                  )}

                  {tab !== 'attrs' && tab !== 'family' && viewMode !== 'sidebyside' && corners.length > 1 && (
                    <>
                      <span className="text-slate-200 select-none">|</span>
                      <div className="flex items-center gap-1.5">
                        <span className="text-xs text-slate-500 font-medium">Ref:</span>
                        <select value={effectiveRef} onChange={e => setRefCornerId(e.target.value)}
                          className="text-xs border border-slate-200 rounded-lg px-2 py-1 focus:outline-none focus:border-blue-400 bg-white">
                          {corners.map(c => <option key={c.id} value={c.id}>{c.label}</option>)}
                        </select>
                      </div>
                    </>
                  )}

                  <div className="ml-auto flex items-center gap-2">
                    {anyLoading && <span className="w-3.5 h-3.5 border-2 border-slate-200 border-t-blue-500 rounded-full animate-spin" />}
                    <span className="text-xs font-mono font-bold text-slate-700">{selectedCell}</span>
                  </div>
                </div>

                {tab === 'attrs' && (
                  <AttributesTable corners={corners} results={results} refCornerId={effectiveRef} onCapture={captureSnapshot} />
                )}
                {tab === 'timing' && (
                  <ArcViewPanel
                    corners={corners} results={results}
                    arcs={timingArcs} arcKey={timingArc} onArcSelect={setTimingArc}
                    metric={timingMetric} onMetricSelect={setTimingMetric}
                    metrics={timingMetricsAvailable} metricLabels={TIMING_METRIC_LABELS}
                    viewMode={viewMode} refCornerId={effectiveRef} kind="timing"
                    onReorder={reorderCorner}
                    onToggleNewline={toggleCornerNewline}
                    onCapture={captureSnapshot}
                  />
                )}
                {tab === 'power' && (
                  <ArcViewPanel
                    corners={corners} results={results}
                    arcs={powerArcs} arcKey={powerArc} onArcSelect={setPowerArc}
                    metric={powerMetric} onMetricSelect={setPowerMetric}
                    metrics={powerMetricsAvailable} metricLabels={POWER_METRIC_LABELS}
                    viewMode={viewMode} refCornerId={effectiveRef} kind="power"
                    onReorder={reorderCorner}
                    onToggleNewline={toggleCornerNewline}
                    availableWhens={availablePowerWhens}
                    selectedWhens={powerSelectedWhens}
                    onChangeSelectedWhens={setPowerSelectedWhens}
                    combineMode={powerCombineMode}
                    onChangeCombineMode={setPowerCombineMode}
                    onCapture={captureSnapshot}
                  />
                )}
                {tab === 'family' && (
                  <FamilyView
                    corners={corners}
                    selectedCell={selectedCell}
                    onCapture={captureSnapshot}
                  />
                )}
              </>
            )}
          </div>

          {/* ── Notes panel ──────────────────────────────────────────────── */}
          {notesPanelOpen && (
            <NotesPanel
              notes={notes}
              onAddTextNote={addTextNote}
              onUpdate={updateNote}
              onDelete={deleteNote}
              onReorder={reorderNote}
              onClose={() => setNotesPanelOpen(false)}
            />
          )}
        </div>
      )}
    </div>
  )
}
