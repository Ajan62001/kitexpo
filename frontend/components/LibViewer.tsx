'use client'

import React, { useState, useEffect, useMemo, useRef, useCallback } from 'react'
import { apiLibCells, apiLibCell, apiLibIndexStatus } from '@/lib/api'
import type { LibCellEntry, LibCellDetail, LibGroup, LibTable, LibAttrEntry } from '@/lib/api'

// ── Heat-map colors ───────────────────────────────────────────────────────────

function heatBg(value: number, min: number, max: number): string {
  if (max <= min) return ''
  const t = (value - min) / (max - min)
  const hue = Math.round(120 * (1 - t))
  const lightness = Math.round(94 - 16 * t)
  return `hsl(${hue}, 60%, ${lightness}%)`
}

function heatText(value: number, min: number, max: number): string {
  if (max <= min) return 'text-slate-700'
  const t = (value - min) / (max - min)
  if (t > 0.75) return 'text-red-800 font-semibold'
  if (t < 0.25) return 'text-green-800'
  return 'text-slate-700'
}

// ── NLDM table grid ───────────────────────────────────────────────────────────

// ── CCS vector waveform rendering ────────────────────────────────────────────
// A "vector" is a 1-D current/voltage waveform indexed by time at a single
// (slew, cap) operating point. Render as: header chip with slew/cap/ref_time,
// SVG sparkline, and a sortable time/value table that shows every sample.

function fmtSci(v: number): string {
  if (v === 0) return '0'
  const abs = Math.abs(v)
  if (abs >= 1e-3 && abs < 1e4) return v.toPrecision(4)
  return v.toExponential(3)
}

function VectorSparkline({ time, values }: { time: number[]; values: number[] }) {
  if (time.length < 2 || values.length < 2) return null
  const w = 320, h = 60, padX = 4, padY = 4
  const tMin = time[0], tMax = time[time.length - 1]
  const vMin = Math.min(...values), vMax = Math.max(...values)
  const tSpan = tMax - tMin || 1
  const vSpan = vMax - vMin || 1
  const xs = time.map(t => padX + ((t - tMin) / tSpan) * (w - 2 * padX))
  const ys = values.map(v => h - padY - ((v - vMin) / vSpan) * (h - 2 * padY))
  const points = xs.map((x, i) => `${x},${ys[i]}`).join(' ')
  return (
    <svg width={w} height={h} className="block" viewBox={`0 0 ${w} ${h}`}>
      <polyline points={points} fill="none" stroke="#7c3aed" strokeWidth="1.5" />
      {/* baseline */}
      <line x1={padX} y1={h - padY} x2={w - padX} y2={h - padY} stroke="#e2e8f0" strokeWidth="0.5" />
    </svg>
  )
}

function VectorTable({ table, label }: { table: LibTable; label: string }) {
  const time = table.time ?? table.index_1 ?? []
  const values = table.values_1d ?? table.values.map(r => r[0] ?? 0)
  const op = table.operating_point ?? { slew: null, cap: null, reference_time: null }
  const min = values.length ? Math.min(...values) : 0
  const max = values.length ? Math.max(...values) : 0

  return (
    <div className="mb-5">
      <p className="text-xs font-semibold text-slate-600 mb-2 flex items-center gap-1.5">
        <span className="w-2 h-2 rounded-full bg-orange-500 inline-block" />
        {label}
        <span className="text-[10px] text-orange-700 bg-orange-50 border border-orange-200 rounded-full px-1.5 py-px font-medium">
          CCS · {values.length} samples
        </span>
      </p>
      <div className="rounded-lg border border-slate-200 shadow-sm overflow-hidden">
        {/* Operating point chips */}
        <div className="px-3 py-2 bg-slate-50 border-b border-slate-200 flex flex-wrap gap-2 text-[11px] font-mono">
          {op.slew != null && (
            <span><span className="text-slate-400">slew:</span> <span className="text-slate-800">{fmtSci(op.slew)}</span></span>
          )}
          {op.cap != null && (
            <span><span className="text-slate-400">cap:</span> <span className="text-slate-800">{fmtSci(op.cap)}</span></span>
          )}
          {op.reference_time != null && (
            <span><span className="text-slate-400">ref_time:</span> <span className="text-slate-800">{fmtSci(op.reference_time)}</span></span>
          )}
          <span className="ml-auto text-slate-400">
            min {fmtSci(min)} · max {fmtSci(max)}
          </span>
        </div>
        {/* Sparkline */}
        <div className="px-3 py-2 bg-white border-b border-slate-100">
          <VectorSparkline time={time} values={values} />
        </div>
        {/* Time / value table — every sample is shown, scrollable */}
        <div className="max-h-72 overflow-y-auto">
          <table className="w-full text-[11px] font-mono">
            <thead className="sticky top-0">
              <tr className="bg-slate-100">
                <th className="px-3 py-1 text-right text-slate-500 font-medium border-b border-slate-200 w-1/2">time</th>
                <th className="px-3 py-1 text-right text-slate-500 font-medium border-b border-slate-200">value</th>
              </tr>
            </thead>
            <tbody>
              {time.map((t, i) => (
                <tr key={i} className="hover:bg-slate-50">
                  <td className="px-3 py-0.5 text-right text-slate-600 border-b border-slate-50">{fmtSci(t)}</td>
                  <td className="px-3 py-0.5 text-right text-slate-800 border-b border-slate-50">{fmtSci(values[i] ?? 0)}</td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      </div>
    </div>
  )
}

// Renders one 2D matrix as a heat-grid. Used for both NLDM tables and one
// slice of an LVF (3D) table.
function TableMatrix({ rows, index1, index2, axisLabels }: {
  rows: number[][]
  index1: number[]
  index2: number[]
  axisLabels?: { x: string; y: string }
}) {
  const allVals = rows.flat()
  if (allVals.length === 0) return null
  const min = Math.min(...allVals)
  const max = Math.max(...allVals)
  const fmt = (v: number) => String(v)
  const xLabel = axisLabels?.x ?? 'load →'
  const yLabel = axisLabels?.y ?? 'slew ↓'

  return (
    <>
      <div className="overflow-auto rounded-lg border border-slate-200 shadow-sm">
        <table className="text-[11px] font-mono border-collapse">
          <thead>
            <tr>
              <th className="sticky left-0 z-10 px-3 py-1.5 bg-slate-100 border-b border-r border-slate-200 text-slate-400 font-normal text-right whitespace-nowrap">
                {yLabel} \ {xLabel}
              </th>
              {index2.map((v, j) => (
                <th key={j} className="px-3 py-1.5 bg-slate-100 border-b border-r border-slate-200 text-slate-600 font-medium text-right whitespace-nowrap min-w-[64px]">
                  {fmt(v)}
                </th>
              ))}
            </tr>
          </thead>
          <tbody>
            {rows.map((row, i) => (
              <tr key={i}>
                <td className="sticky left-0 z-10 px-3 py-1.5 bg-slate-100 border-b border-r border-slate-200 text-slate-600 font-medium text-right whitespace-nowrap">
                  {index1[i] !== undefined ? fmt(index1[i]) : ''}
                </td>
                {row.map((v, j) => (
                  <td
                    key={j}
                    className={`px-3 py-1.5 border-b border-r border-slate-100 text-right transition-none ${heatText(v, min, max)}`}
                    style={{ backgroundColor: heatBg(v, min, max) }}
                    title={`idx1=${index1[i]}, idx2=${index2[j]} → ${v}`}
                  >
                    {fmt(v)}
                  </td>
                ))}
              </tr>
            ))}
          </tbody>
        </table>
      </div>
      <div className="mt-1.5 flex items-center gap-3 text-[10px] text-slate-400">
        <span className="flex items-center gap-1">
          <span className="inline-block w-3 h-3 rounded-sm" style={{ backgroundColor: heatBg(min, min, max) }} />
          min {fmt(min)}
        </span>
        <span className="flex items-center gap-1">
          <span className="inline-block w-3 h-3 rounded-sm" style={{ backgroundColor: heatBg(max, min, max) }} />
          max {fmt(max)}
        </span>
        <span>{index1.length} × {index2.length}</span>
      </div>
    </>
  )
}

function TableGrid({ table, label, axisLabels }: {
  table: LibTable
  label: string
  axisLabels?: { x: string; y: string }
}) {
  // CCS vector — 1D waveform rendering.
  if (table.kind === 'vector') {
    return <VectorTable table={table} label={label} />
  }

  // 3D LVF / OCV sigma — slice selector on top, render the selected matrix.
  const isSliced = !!(table.slices && table.slices.length > 0)
  const initialSlice = 0
  const [slice, setSlice] = useState(initialSlice)
  const slices = table.slices ?? []
  const sliceCount = slices.length
  const activeSlice = sliceCount > 0 ? Math.min(slice, sliceCount - 1) : 0
  const rows = isSliced
    ? (slices[activeSlice] ?? [])
    : (table.values ?? [])

  if (rows.length === 0) return null

  const sliceLabel = (k: number): string => {
    const v = table.index_3?.[k]
    if (v === undefined) return `slice ${k}`
    if (sliceCount === 2) return k === 0 ? `early (${v})` : `late (${v})`
    return `idx_3=${v}`
  }

  return (
    <div className="mb-5">
      <div className="flex items-center justify-between mb-2">
        <p className="text-xs font-semibold text-slate-600 flex items-center gap-1.5">
          <span className={`w-2 h-2 rounded-full inline-block ${isSliced ? 'bg-violet-500' : 'bg-blue-400'}`} />
          {label}
          {isSliced && (
            <span className="text-[10px] text-violet-600 bg-violet-50 border border-violet-200 rounded-full px-1.5 py-px font-medium">
              LVF · {sliceCount} slice{sliceCount !== 1 ? 's' : ''}
            </span>
          )}
        </p>
        {isSliced && sliceCount > 1 && (
          <div className="flex items-center gap-0.5 bg-slate-100 border border-slate-200 rounded-md p-0.5">
            {slices.map((_, k) => (
              <button
                key={k}
                onClick={() => setSlice(k)}
                className={`text-[10px] font-mono px-2 py-0.5 rounded transition-colors ${
                  k === activeSlice
                    ? 'bg-violet-600 text-white shadow-sm'
                    : 'text-slate-500 hover:text-slate-800'
                }`}
              >
                {sliceLabel(k)}
              </button>
            ))}
          </div>
        )}
      </div>
      <TableMatrix rows={rows} index1={table.index_1} index2={table.index_2} axisLabels={axisLabels} />
    </div>
  )
}

// ── Attrs table ───────────────────────────────────────────────────────────────

/**
 * Render every attribute on a Liberty group.
 *
 * Prefers `attrs_list` (source-order, includes duplicates like multiple `mode`
 * or `define` entries). Falls back to the dedup `attrs` map when the backend
 * is older / didn't send the list.
 */
function AttrsTable({
  attrs,
  attrsList,
  className,
}: {
  attrs: Record<string, string>
  attrsList?: LibAttrEntry[]
  className?: string
}) {
  const entries: [string, string][] = attrsList && attrsList.length > 0
    ? attrsList.map(a => [a.name, a.value] as [string, string])
    : Object.entries(attrs).sort(([a], [b]) => a.localeCompare(b))
  if (entries.length === 0) return null
  // Tag duplicate-keyed rows so the eye picks them out.
  const counts = new Map<string, number>()
  for (const [k] of entries) counts.set(k, (counts.get(k) ?? 0) + 1)
  return (
    <table className={`w-full text-xs ${className ?? ''}`}>
      <tbody className="divide-y divide-slate-50">
        {entries.map(([k, v], i) => {
          const dup = (counts.get(k) ?? 0) > 1
          return (
            <tr key={`${k}-${i}`} className="hover:bg-slate-50">
              <td className="px-4 py-1.5 font-mono text-slate-500 w-48 flex-shrink-0 align-top">
                {k}
                {dup && <span className="ml-1.5 text-[9px] uppercase tracking-wider text-violet-500">×</span>}
              </td>
              <td className="px-4 py-1.5 font-mono text-slate-800 break-all whitespace-pre-wrap">{v}</td>
            </tr>
          )
        })}
      </tbody>
    </table>
  )
}

// ── Generic group renderer (collapsible) ──────────────────────────────────────

const TABLE_GROUP_LABELS: Record<string, string> = {
  cell_rise: 'Cell Rise Delay',
  cell_fall: 'Cell Fall Delay',
  rise_transition: 'Rise Transition',
  fall_transition: 'Fall Transition',
  rise_constraint: 'Rise Constraint',
  fall_constraint: 'Fall Constraint',
  rise_power: 'Rise Power',
  fall_power: 'Fall Power',
  // LVF / OCV sigma
  ocv_sigma_cell_rise: 'σ Cell Rise',
  ocv_sigma_cell_fall: 'σ Cell Fall',
  ocv_sigma_rise_transition: 'σ Rise Transition',
  ocv_sigma_fall_transition: 'σ Fall Transition',
  ocv_sigma_rise_constraint: 'σ Rise Constraint',
  ocv_sigma_fall_constraint: 'σ Fall Constraint',
  ocv_mean_shift_cell_rise: 'OCV Mean Shift — Cell Rise',
  ocv_mean_shift_cell_fall: 'OCV Mean Shift — Cell Fall',
  ocv_skewness_cell_rise: 'OCV Skewness — Cell Rise',
  ocv_skewness_cell_fall: 'OCV Skewness — Cell Fall',
  // CCS noise
  ccsn_first_stage:  'CCS Noise — First Stage',
  ccsn_last_stage:   'CCS Noise — Last Stage',
  dc_current:        'DC Current (Vin × Vout)',
  output_voltage_rise: 'Output Voltage Rise',
  output_voltage_fall: 'Output Voltage Fall',
  propagated_noise_low:               'Propagated Noise — Low',
  propagated_noise_high:              'Propagated Noise — High',
  propagated_noise_height_above_low:  'Propagated Noise Height — Above Low',
  propagated_noise_height_below_high: 'Propagated Noise Height — Below High',
  propagated_noise_peak_time_ratio_above_low:  'Peak Time Ratio — Above Low',
  propagated_noise_peak_time_ratio_below_high: 'Peak Time Ratio — Below High',
  propagated_noise_width_above_low:   'Noise Width — Above Low',
  propagated_noise_width_below_high:  'Noise Width — Below High',
  noise_immunity_low:        'Noise Immunity — Low',
  noise_immunity_high:       'Noise Immunity — High',
  noise_immunity_above_low:  'Noise Immunity — Above Low',
  noise_immunity_below_high: 'Noise Immunity — Below High',
  // CCS timing / power waveforms
  output_current_rise: 'CCS — Output Current Rise',
  output_current_fall: 'CCS — Output Current Fall',
  output_power_rise:   'CCS — Output Power Rise',
  output_power_fall:   'CCS — Output Power Fall',
  vector:              'CCS Vector',
}

function GenericGroup({ group, depth = 0, defaultOpen = false }: {
  group: LibGroup
  depth?: number
  defaultOpen?: boolean
}) {
  const [open, setOpen] = useState(defaultOpen)
  const hasTable = !!group.table
  const hasAttrs = Object.keys(group.attrs).length > 0
  const subGroupEntries = Object.entries(group.groups)

  const header = [group.group_name, group.args.length ? `(${group.args.join(', ')})` : ''].filter(Boolean).join(' ')
  const tableLabel = TABLE_GROUP_LABELS[group.group_name] ?? group.group_name

  if (hasTable && !hasAttrs && subGroupEntries.length === 0) {
    return <TableGrid table={group.table!} label={tableLabel} />
  }

  return (
    <div className={`rounded-lg border border-slate-200 mb-2 overflow-hidden ${depth === 0 ? 'shadow-sm' : ''}`}>
      <button
        onClick={() => setOpen(o => !o)}
        className="w-full flex items-center gap-2 px-3 py-2 bg-slate-50 hover:bg-slate-100 transition-colors text-left"
      >
        <svg className={`w-3 h-3 text-slate-400 flex-shrink-0 transition-transform ${open ? 'rotate-90' : ''}`}
          fill="currentColor" viewBox="0 0 20 20">
          <path fillRule="evenodd" d="M7.293 14.707a1 1 0 010-1.414L10.586 10 7.293 6.707a1 1 0 011.414-1.414l4 4a1 1 0 010 1.414l-4 4a1 1 0 01-1.414 0z" clipRule="evenodd" />
        </svg>
        <span className="text-xs font-mono font-semibold text-slate-700">{header}</span>
        {hasTable && (
          <span className="text-[10px] px-1.5 py-0.5 rounded-full bg-blue-100 text-blue-700">table</span>
        )}
        <span className="ml-auto text-[10px] text-slate-400">
          {Object.keys(group.attrs).length > 0 && `${Object.keys(group.attrs).length} attrs`}
        </span>
      </button>
      {open && (
        <div className={`p-3 ${depth > 0 ? 'bg-white' : ''}`}>
          {hasTable && <TableGrid table={group.table!} label={tableLabel} />}
          {hasAttrs && <AttrsTable attrs={group.attrs} attrsList={group.attrs_list} />}
          {subGroupEntries.map(([type, list]) =>
            list.map((g, i) => (
              <GenericGroup key={`${type}-${i}`} group={g} depth={depth + 1} />
            ))
          )}
        </div>
      )}
    </div>
  )
}

// ── Direction badge ───────────────────────────────────────────────────────────

function DirBadge({ dir }: { dir: string }) {
  const cls =
    dir === 'input'  ? 'bg-blue-100 text-blue-700' :
    dir === 'output' ? 'bg-emerald-100 text-emerald-700' :
    dir === 'inout'  ? 'bg-purple-100 text-purple-700' :
                       'bg-slate-100 text-slate-500'
  return (
    <span className={`inline-block px-1.5 py-0.5 rounded-full text-[10px] font-semibold ${cls}`}>
      {dir || '?'}
    </span>
  )
}

function InfoCell({ label, value }: { label: string; value: string }) {
  return (
    <div className="px-4 py-2.5">
      <p className="text-[10px] text-slate-400 uppercase tracking-wider mb-0.5">{label}</p>
      <p className="text-sm font-medium text-slate-700 truncate" title={value}>{value}</p>
    </div>
  )
}

// ── Overview tab ──────────────────────────────────────────────────────────────

const KNOWN_CELL_GROUPS = new Set(['pin', 'leakage_power', 'pg_pin'])

function CellOverview({ detail }: { detail: LibCellDetail }) {
  const [expandedPin, setExpandedPin] = useState<string | null>(null)

  const pins = detail.groups.pin ?? []
  const leakage = detail.groups.leakage_power ?? []

  const inputs  = pins.filter(p => p.attrs.direction === 'input')
  const outputs = pins.filter(p => p.attrs.direction === 'output')
  const others  = pins.filter(p => p.attrs.direction !== 'input' && p.attrs.direction !== 'output')
  const sortedPins = [...inputs, ...outputs, ...others]

  const leakVals = leakage.map(l => parseFloat(l.attrs.value ?? '0')).filter(v => !isNaN(v) && v > 0)
  const leakMin = leakVals.length ? Math.min(...leakVals) : null
  const leakMax = leakVals.length ? Math.max(...leakVals) : null

  const totalArcs = pins.reduce((s, p) => s + (p.groups.timing ?? []).length, 0)
  const totalPower = pins.reduce((s, p) => s + (p.groups.internal_power ?? []).length, 0)
  const cellAttrCount = detail.attrs_list?.length ?? Object.keys(detail.attrs).length
  const otherGroups = Object.entries(detail.groups).filter(([k]) => !KNOWN_CELL_GROUPS.has(k))

  return (
    <div className="flex-1 overflow-auto p-4 space-y-4">

      {/* Summary card */}
      <div className="bg-white border border-slate-200 rounded-xl overflow-hidden shadow-sm">
        <div className="px-4 py-3 bg-slate-50 border-b border-slate-200 flex items-center gap-2 flex-wrap">
          <svg className="w-4 h-4 text-teal-500 flex-shrink-0" fill="none" stroke="currentColor" viewBox="0 0 24 24">
            <path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2}
              d="M9 3H5a2 2 0 00-2 2v4m6-6h10a2 2 0 012 2v4M9 3v18m0 0h10a2 2 0 002-2V9M9 21H5a2 2 0 01-2-2V9m0 0h18" />
          </svg>
          <p className="font-bold text-slate-800 font-mono text-sm">{detail.name}</p>
          {detail.attrs.dont_use === 'true' && (
            <span className="text-[10px] px-1.5 py-0.5 rounded-full bg-amber-100 text-amber-700 font-semibold">dont_use</span>
          )}
        </div>
        <div className="grid grid-cols-2 sm:grid-cols-3 divide-x divide-y divide-slate-100">
          <InfoCell label="Inputs"         value={String(inputs.length)} />
          <InfoCell label="Outputs"        value={String(outputs.length)} />
          <InfoCell label="Total pins"     value={String(pins.length)} />
          <InfoCell label="Timing arcs"    value={String(totalArcs)} />
          <InfoCell label="Power entries"  value={totalPower > 0 ? String(totalPower) : '—'} />
          <InfoCell label="Leakage states" value={leakVals.length ? `${leakVals.length} entries` : '—'} />
          {leakMin !== null && (
            <InfoCell
              label="Leakage range"
              value={leakMin === leakMax
                ? leakMin.toExponential(3)
                : `${leakMin.toExponential(2)} – ${leakMax!.toExponential(2)}`}
            />
          )}
        </div>
      </div>

      {/* Cell properties */}
      {cellAttrCount > 0 && (
        <div className="bg-white border border-slate-200 rounded-xl overflow-hidden shadow-sm">
          <div className="px-4 py-2.5 bg-slate-50 border-b border-slate-200">
            <p className="text-xs font-semibold text-slate-500 uppercase tracking-wider">
              Cell Properties — {cellAttrCount}
            </p>
          </div>
          <AttrsTable attrs={detail.attrs} attrsList={detail.attrs_list} />
        </div>
      )}

      {/* Leakage power */}
      {leakage.length > 0 && (
        <div className="bg-white border border-slate-200 rounded-xl overflow-hidden shadow-sm">
          <div className="px-4 py-2.5 bg-slate-50 border-b border-slate-200">
            <p className="text-xs font-semibold text-slate-500 uppercase tracking-wider">
              Leakage Power — {leakage.length} states
            </p>
          </div>
          <table className="w-full text-xs">
            <thead>
              <tr className="border-b border-slate-100 bg-slate-50/50">
                <th className="px-4 py-1.5 text-left font-semibold text-slate-500">When</th>
                <th className="px-4 py-1.5 text-right font-semibold text-slate-500">Value</th>
              </tr>
            </thead>
            <tbody className="divide-y divide-slate-50">
              {leakage.map((lk, i) => (
                <tr key={i} className="hover:bg-slate-50">
                  <td className="px-4 py-1 font-mono text-slate-600">{lk.attrs.when || '(all)'}</td>
                  <td className="px-4 py-1 text-right font-mono text-slate-800">{lk.attrs.value ?? '—'}</td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      )}

      {/* Pins */}
      {sortedPins.length > 0 && (
        <div className="bg-white border border-slate-200 rounded-xl overflow-hidden shadow-sm">
          <div className="px-4 py-2.5 bg-slate-50 border-b border-slate-200">
            <p className="text-xs font-semibold text-slate-500 uppercase tracking-wider">
              Pins — {pins.length}&nbsp;
              <span className="font-normal normal-case text-slate-400">(click to expand all attributes)</span>
            </p>
          </div>
          <table className="w-full text-xs">
            <thead>
              <tr className="border-b border-slate-100 bg-slate-50/50">
                <th className="px-4 py-2 text-left font-semibold text-slate-500">Pin</th>
                <th className="px-3 py-2 text-left font-semibold text-slate-500">Dir</th>
                <th className="px-3 py-2 text-left font-semibold text-slate-500">Function</th>
                <th className="px-3 py-2 text-right font-semibold text-slate-500">Cap</th>
                <th className="px-3 py-2 text-right font-semibold text-slate-500">Timing</th>
                <th className="px-3 py-2 text-right font-semibold text-slate-500">Power</th>
              </tr>
            </thead>
            <tbody>
              {sortedPins.map(pin => {
                const pinName = pin.args[0] ?? '?'
                const isOpen = expandedPin === pinName
                const cap = parseFloat(pin.attrs.capacitance ?? '')
                const timingCount = (pin.groups.timing ?? []).length
                const powerCount = (pin.groups.internal_power ?? []).length
                const pinAttrEntries: [string, string][] = pin.attrs_list && pin.attrs_list.length > 0
                  ? pin.attrs_list.map(a => [a.name, a.value] as [string, string])
                  : Object.entries(pin.attrs).sort(([a], [b]) => a.localeCompare(b))
                return (
                  <React.Fragment key={pinName}>
                    <tr
                      onClick={() => setExpandedPin(isOpen ? null : pinName)}
                      className={`cursor-pointer border-t border-slate-50 transition-colors ${isOpen ? 'bg-teal-50' : 'hover:bg-slate-50'}`}
                    >
                      <td className="px-4 py-1.5 font-mono font-semibold text-slate-800">
                        <span className="flex items-center gap-1.5">
                          <svg className={`w-3 h-3 text-slate-300 flex-shrink-0 transition-transform ${isOpen ? 'rotate-90' : ''}`}
                            fill="currentColor" viewBox="0 0 20 20">
                            <path fillRule="evenodd" d="M7.293 14.707a1 1 0 010-1.414L10.586 10 7.293 6.707a1 1 0 011.414-1.414l4 4a1 1 0 010 1.414l-4 4a1 1 0 01-1.414 0z" clipRule="evenodd" />
                          </svg>
                          {pinName}
                        </span>
                      </td>
                      <td className="px-3 py-1.5"><DirBadge dir={pin.attrs.direction ?? ''} /></td>
                      <td className="px-3 py-1.5 font-mono text-slate-600 max-w-[200px] truncate" title={pin.attrs.function}>
                        {pin.attrs.function || <span className="text-slate-300">—</span>}
                      </td>
                      <td className="px-3 py-1.5 text-right font-mono text-slate-600">
                        {!isNaN(cap) ? cap.toExponential(3) : <span className="text-slate-300">—</span>}
                      </td>
                      <td className="px-3 py-1.5 text-right">
                        {timingCount > 0
                          ? <span className="text-blue-600 font-semibold">{timingCount}</span>
                          : <span className="text-slate-300">—</span>}
                      </td>
                      <td className="px-3 py-1.5 text-right">
                        {powerCount > 0
                          ? <span className="text-orange-600 font-semibold">{powerCount}</span>
                          : <span className="text-slate-300">—</span>}
                      </td>
                    </tr>
                    {isOpen && (
                      <tr className="border-t border-teal-100">
                        <td colSpan={6} className="px-6 py-3 bg-teal-50/60">
                          <p className="text-[10px] font-semibold text-slate-400 uppercase tracking-wider mb-2">
                            All attributes — {pinName} ({pinAttrEntries.length})
                          </p>
                          <div className="grid grid-cols-1 sm:grid-cols-2 gap-x-10 gap-y-0.5">
                            {pinAttrEntries.map(([k, v], i) => (
                              <div key={`${k}-${i}`} className="flex items-start gap-2 text-xs py-0.5">
                                <span className="text-slate-400 font-mono w-36 flex-shrink-0">{k}</span>
                                <span className="text-slate-800 font-mono break-all whitespace-pre-wrap">{v}</span>
                              </div>
                            ))}
                          </div>
                          {/* Sub-groups other than timing/internal_power (shown in their tabs) */}
                          {Object.entries(pin.groups)
                            .filter(([k]) => k !== 'timing' && k !== 'internal_power')
                            .map(([type, list]) => (
                              <div key={type} className="mt-2">
                                {list.map((g, i) => <GenericGroup key={i} group={g} depth={1} />)}
                              </div>
                            ))}
                        </td>
                      </tr>
                    )}
                  </React.Fragment>
                )
              })}
            </tbody>
          </table>
        </div>
      )}

      {/* Any other cell-level groups (generic renderer) */}
      {otherGroups.length > 0 && (
        <div className="bg-white border border-slate-200 rounded-xl overflow-hidden shadow-sm">
          <div className="px-4 py-2.5 bg-slate-50 border-b border-slate-200">
            <p className="text-xs font-semibold text-slate-500 uppercase tracking-wider">Other Groups</p>
          </div>
          <div className="p-4 space-y-2">
            {otherGroups.map(([type, list]) =>
              list.map((g, i) => <GenericGroup key={`${type}-${i}`} group={g} defaultOpen={false} />)
            )}
          </div>
        </div>
      )}
    </div>
  )
}

// ── Timing tab ────────────────────────────────────────────────────────────────

const ARC_LABELS: Record<string, string> = {
  cell_rise: 'Cell Rise Delay',
  cell_fall: 'Cell Fall Delay',
  rise_transition: 'Rise Transition',
  fall_transition: 'Fall Transition',
  rise_constraint: 'Rise Constraint',
  fall_constraint: 'Fall Constraint',
  // LVF sigma — group them visually next to their NLDM siblings
  ocv_sigma_cell_rise: 'σ Cell Rise',
  ocv_sigma_cell_fall: 'σ Cell Fall',
  ocv_sigma_rise_transition: 'σ Rise Transition',
  ocv_sigma_fall_transition: 'σ Fall Transition',
  ocv_sigma_rise_constraint: 'σ Rise Constraint',
  ocv_sigma_fall_constraint: 'σ Fall Constraint',
  // CCS timing
  output_current_rise: 'CCS — Output Current Rise',
  output_current_fall: 'CCS — Output Current Fall',
}
const ARC_ORDER = [
  'cell_rise', 'ocv_sigma_cell_rise',
  'cell_fall', 'ocv_sigma_cell_fall',
  'rise_transition', 'ocv_sigma_rise_transition',
  'fall_transition', 'ocv_sigma_fall_transition',
  'rise_constraint', 'ocv_sigma_rise_constraint',
  'fall_constraint', 'ocv_sigma_fall_constraint',
  'output_current_rise', 'output_current_fall',
]

function TimingArcCard({ timing, defaultOpen }: { timing: LibGroup; defaultOpen?: boolean }) {
  const [open, setOpen] = useState(defaultOpen ?? true)

  const relatedPin = timing.attrs.related_pin ?? ''
  const sense = timing.attrs.timing_sense ?? ''
  const type = timing.attrs.timing_type ?? ''

  // Collect arc tables in canonical order, then any remaining
  const seen = new Set<string>()
  const arcEntries: [string, LibGroup][] = []
  for (const key of ARC_ORDER) {
    const grps = timing.groups[key]
    if (grps?.[0]) { arcEntries.push([key, grps[0]]); seen.add(key) }
  }
  for (const [key, grps] of Object.entries(timing.groups)) {
    if (!seen.has(key) && grps[0]) arcEntries.push([key, grps[0]])
  }

  return (
    <div className="border border-slate-200 rounded-xl overflow-hidden mb-3 bg-white shadow-sm">
      <button
        onClick={() => setOpen(o => !o)}
        className="w-full flex items-center gap-3 px-4 py-2.5 bg-slate-50 hover:bg-slate-100 transition-colors text-left"
      >
        <svg className={`w-3.5 h-3.5 text-slate-400 flex-shrink-0 transition-transform ${open ? 'rotate-90' : ''}`}
          fill="currentColor" viewBox="0 0 20 20">
          <path fillRule="evenodd" d="M7.293 14.707a1 1 0 010-1.414L10.586 10 7.293 6.707a1 1 0 011.414-1.414l4 4a1 1 0 010 1.414l-4 4a1 1 0 01-1.414 0z" clipRule="evenodd" />
        </svg>
        <span className="text-xs font-semibold text-slate-700 font-mono">← {relatedPin || '?'}</span>
        {sense && (
          <span className={`text-[10px] font-medium px-1.5 py-0.5 rounded-full ${
            sense.includes('negative') ? 'bg-red-100 text-red-700' :
            sense.includes('positive') ? 'bg-green-100 text-green-700' :
            'bg-slate-200 text-slate-600'
          }`}>
            {sense.replace('_unate', '')}
          </span>
        )}
        {type && (
          <span className="text-[10px] px-1.5 py-0.5 rounded-full bg-blue-100 text-blue-700">{type}</span>
        )}
        <span className="ml-auto text-[10px] text-slate-400">{arcEntries.length} table{arcEntries.length !== 1 ? 's' : ''}</span>
      </button>
      {open && (
        <div className="p-4">
          {arcEntries.length === 0 && (
            <p className="text-xs text-slate-400 italic">No table data</p>
          )}
          {arcEntries.map(([key, grp]) =>
            grp.table
              ? <TableGrid key={key} table={grp.table} label={ARC_LABELS[key] ?? key} />
              : <GenericGroup key={key} group={grp} defaultOpen />
          )}
        </div>
      )}
    </div>
  )
}

function PinSelector({ pins, selected, onSelect, emptyMsg }: {
  pins: LibGroup[]
  selected: string | null
  onSelect: (name: string) => void
  emptyMsg: string
}) {
  if (pins.length === 0) {
    return (
      <div className="flex-1 flex items-center justify-center text-slate-400 text-sm">
        {emptyMsg}
      </div>
    )
  }
  return (
    <div className="w-40 flex-shrink-0 flex flex-col border-r border-slate-200 bg-white overflow-hidden">
      <p className="px-3 py-2 text-[10px] font-semibold text-slate-500 uppercase tracking-wider border-b border-slate-100 flex-shrink-0">
        Pins
      </p>
      <div className="flex-1 overflow-y-auto">
        {pins.map(pin => {
          const name = pin.args[0] ?? '?'
          const isActive = selected === name
          const timingCount = (pin.groups.timing ?? []).length
          const powerCount = (pin.groups.internal_power ?? []).length
          return (
            <button
              key={name}
              onClick={() => onSelect(name)}
              className={`w-full flex items-center justify-between px-3 py-1.5 text-xs font-mono transition-colors ${
                isActive ? 'bg-blue-600 text-white' : 'hover:bg-slate-50 text-slate-700'
              }`}
            >
              <span className="truncate">{name}</span>
              <span className={`text-[10px] flex-shrink-0 ml-1 ${isActive ? 'text-blue-200' : 'text-slate-400'}`}>
                {timingCount || powerCount}
              </span>
            </button>
          )
        })}
      </div>
    </div>
  )
}

function CellTiming({ detail }: { detail: LibCellDetail }) {
  const timingPins = useMemo(() => (detail.groups.pin ?? []).filter(p => (p.groups.timing ?? []).length > 0), [detail])
  const [selectedName, setSelectedName] = useState<string | null>(null)
  const activeName = selectedName ?? timingPins[0]?.args[0] ?? null
  const activePin = timingPins.find(p => p.args[0] === activeName) ?? null

  if (timingPins.length === 0) {
    return <div className="flex-1 flex items-center justify-center text-slate-400 text-sm">No timing arcs in this cell</div>
  }

  return (
    <div className="flex flex-1 min-h-0 overflow-hidden">
      <PinSelector pins={timingPins} selected={activeName} onSelect={setSelectedName} emptyMsg="No timing arcs" />
      <div className="flex-1 overflow-auto p-4">
        {activePin && (
          <>
            <div className="flex items-center gap-3 mb-4">
              <span className="font-mono font-bold text-slate-800">{activePin.args[0]}</span>
              <DirBadge dir={activePin.attrs.direction ?? ''} />
              {activePin.attrs.function && <span className="text-xs font-mono text-slate-500">= {activePin.attrs.function}</span>}
            </div>
            {(activePin.groups.timing ?? []).map((arc, i) => (
              <TimingArcCard key={i} timing={arc} defaultOpen={i === 0} />
            ))}
          </>
        )}
      </div>
    </div>
  )
}

// ── Power tab ─────────────────────────────────────────────────────────────────

const POWER_TABLE_ORDER = ['rise_power', 'fall_power']
const POWER_TABLE_LABELS: Record<string, string> = {
  rise_power: 'Rise Power',
  fall_power: 'Fall Power',
}

function PowerEntryCard({ ip, defaultOpen }: { ip: LibGroup; defaultOpen?: boolean }) {
  const [open, setOpen] = useState(defaultOpen ?? true)
  const relatedPin = ip.attrs.related_pin ?? ''
  const when_ = ip.attrs.when ?? ''

  const tableEntries: [string, LibGroup][] = []
  for (const key of POWER_TABLE_ORDER) {
    const grps = ip.groups[key]
    if (grps?.[0]) tableEntries.push([key, grps[0]])
  }
  for (const [key, grps] of Object.entries(ip.groups)) {
    if (!POWER_TABLE_ORDER.includes(key) && grps[0]) tableEntries.push([key, grps[0]])
  }

  // Show every attribute on the internal_power group except the two we already
  // surfaced in the header, preserving source order + duplicates.
  const allEntries: [string, string][] = ip.attrs_list && ip.attrs_list.length > 0
    ? ip.attrs_list.map(a => [a.name, a.value] as [string, string])
    : Object.entries(ip.attrs)
  const extraAttrs = allEntries.filter(([k]) => k !== 'related_pin' && k !== 'when')

  return (
    <div className="border border-slate-200 rounded-xl overflow-hidden mb-3 bg-white shadow-sm">
      <button
        onClick={() => setOpen(o => !o)}
        className="w-full flex items-center gap-3 px-4 py-2.5 bg-slate-50 hover:bg-slate-100 transition-colors text-left"
      >
        <svg className={`w-3.5 h-3.5 text-slate-400 flex-shrink-0 transition-transform ${open ? 'rotate-90' : ''}`}
          fill="currentColor" viewBox="0 0 20 20">
          <path fillRule="evenodd" d="M7.293 14.707a1 1 0 010-1.414L10.586 10 7.293 6.707a1 1 0 011.414-1.414l4 4a1 1 0 010 1.414l-4 4a1 1 0 01-1.414 0z" clipRule="evenodd" />
        </svg>
        {relatedPin && <span className="text-xs font-mono font-semibold text-slate-700">← {relatedPin}</span>}
        {when_ && <span className="text-[10px] px-1.5 py-0.5 rounded-full bg-orange-100 text-orange-700 font-mono">{when_}</span>}
        {!relatedPin && !when_ && <span className="text-xs font-mono text-slate-500">internal_power</span>}
        <span className="ml-auto text-[10px] text-slate-400">{tableEntries.length} table{tableEntries.length !== 1 ? 's' : ''}</span>
      </button>
      {open && (
        <div className="p-4">
          {extraAttrs.length > 0 && (
            <div className="mb-3 flex flex-wrap gap-2">
              {extraAttrs.map(([k, v], i) => (
                <span key={`${k}-${i}`} className="text-[11px] font-mono text-slate-500">
                  <span className="text-slate-400">{k}:</span> {v}
                </span>
              ))}
            </div>
          )}
          {tableEntries.length === 0 && <p className="text-xs text-slate-400 italic">No table data</p>}
          {tableEntries.map(([key, grp]) =>
            grp.table
              ? <TableGrid key={key} table={grp.table} label={POWER_TABLE_LABELS[key] ?? key} />
              : <GenericGroup key={key} group={grp} defaultOpen />
          )}
        </div>
      )}
    </div>
  )
}

function CellPower({ detail }: { detail: LibCellDetail }) {
  const powerPins = useMemo(() => (detail.groups.pin ?? []).filter(p => (p.groups.internal_power ?? []).length > 0), [detail])
  const [selectedName, setSelectedName] = useState<string | null>(null)
  const activeName = selectedName ?? powerPins[0]?.args[0] ?? null
  const activePin = powerPins.find(p => p.args[0] === activeName) ?? null

  if (powerPins.length === 0) {
    return <div className="flex-1 flex items-center justify-center text-slate-400 text-sm">No internal power data in this cell</div>
  }

  return (
    <div className="flex flex-1 min-h-0 overflow-hidden">
      <PinSelector pins={powerPins} selected={activeName} onSelect={setSelectedName} emptyMsg="No power data" />
      <div className="flex-1 overflow-auto p-4">
        {activePin && (
          <>
            <div className="flex items-center gap-3 mb-4">
              <span className="font-mono font-bold text-slate-800">{activePin.args[0]}</span>
              <DirBadge dir={activePin.attrs.direction ?? ''} />
              {activePin.attrs.function && <span className="text-xs font-mono text-slate-500">= {activePin.attrs.function}</span>}
            </div>
            {(activePin.groups.internal_power ?? []).map((ip, i) => (
              <PowerEntryCard key={i} ip={ip} defaultOpen={i === 0} />
            ))}
          </>
        )}
      </div>
    </div>
  )
}

// ── Main LibViewer ────────────────────────────────────────────────────────────

type DetailTab = 'overview' | 'timing' | 'power' | 'raw'

const PAGE_SIZE = 200

function loadLibViewerSaved(filePath: string) {
  if (typeof window === 'undefined') return null
  try { return JSON.parse(sessionStorage.getItem(`libViewer:${filePath}`) ?? 'null') } catch { return null }
}

export default function LibViewer({ filePath }: { filePath: string }) {
  const saved = useRef(loadLibViewerSaved(filePath))
  const isInitialMount = useRef(true)

  // ── Cell list state ──────────────────────────────────────────────────────
  const [cells, setCells] = useState<LibCellEntry[]>([])
  const [total, setTotal] = useState(0)
  const [indexed, setIndexed] = useState(false)
  const [indexing, setIndexing] = useState(false)
  const [loadingCells, setLoadingCells] = useState(false)
  const [loadingMore, setLoadingMore] = useState(false)
  const [cellsError, setCellsError] = useState('')
  const [search, setSearch] = useState<string>(saved.current?.search ?? '')
  const [debouncedSearch, setDebouncedSearch] = useState<string>(saved.current?.search ?? '')

  // ── Cell detail state ────────────────────────────────────────────────────
  const [selectedCell, setSelectedCell] = useState<string | null>(saved.current?.selectedCell ?? null)
  const [cellDetail, setCellDetail] = useState<LibCellDetail | null>(null)
  const [loadingDetail, setLoadingDetail] = useState(false)
  const [detailError, setDetailError] = useState('')
  const [detailTab, setDetailTab] = useState<DetailTab>(saved.current?.detailTab ?? 'overview')

  // Persist LibViewer state keyed by filePath
  useEffect(() => {
    sessionStorage.setItem(`libViewer:${filePath}`, JSON.stringify({ selectedCell, search: debouncedSearch, detailTab }))
  }, [filePath, selectedCell, debouncedSearch, detailTab])

  // Debounce search input 300 ms
  useEffect(() => {
    const t = setTimeout(() => setDebouncedSearch(search), 300)
    return () => clearTimeout(t)
  }, [search])

  // Fetch first page whenever filePath or debounced search changes
  useEffect(() => {
    const isMount = isInitialMount.current
    isInitialMount.current = false
    let cancelled = false

    // On the very first mount with restored state, don't wipe selectedCell/cells.
    // The cleanup resets isInitialMount so React Strict Mode's double-invocation
    // also sees isMount=true and skips the reset.
    if (!isMount) {
      setSelectedCell(null)
      setCellDetail(null)
      setCells([])
      setTotal(0)
    }
    setCellsError('')
    setLoadingCells(true)
    apiLibCells(filePath, { search: debouncedSearch, offset: 0, limit: PAGE_SIZE })
      .then(d => {
        if (cancelled) return
        setCells(d.cells)
        setTotal(d.total)
        setIndexed(d.indexed)
        setIndexing(d.indexing)
      })
      .catch(e => { if (!cancelled) setCellsError(e instanceof Error ? e.message : 'Failed to load cells') })
      .finally(() => { if (!cancelled) setLoadingCells(false) })

    return () => {
      cancelled = true
      if (isMount) isInitialMount.current = true  // let Strict Mode re-run also skip the reset
    }
  }, [filePath, debouncedSearch])

  // Poll index status while building (every 2 s)
  useEffect(() => {
    if (indexed) return
    const id = setInterval(() => {
      apiLibIndexStatus(filePath).then(s => {
        setIndexed(s.indexed)
        setIndexing(s.indexing)
        if (s.indexed) {
          // Refresh current page from the fresh index
          apiLibCells(filePath, { search: debouncedSearch, offset: 0, limit: Math.max(cells.length, PAGE_SIZE) })
            .then(d => { setCells(d.cells); setTotal(d.total); setIndexed(true); setIndexing(false) })
        }
      }).catch(() => {})
    }, 2000)
    return () => clearInterval(id)
  }, [filePath, indexed, debouncedSearch, cells.length])

  // Load more (next page)
  const loadMore = useCallback(() => {
    setLoadingMore(true)
    apiLibCells(filePath, { search: debouncedSearch, offset: cells.length, limit: PAGE_SIZE })
      .then(d => {
        setCells(prev => [...prev, ...d.cells])
        setTotal(d.total)
        setIndexed(d.indexed)
      })
      .catch(() => {})
      .finally(() => setLoadingMore(false))
  }, [filePath, debouncedSearch, cells.length])

  // Fetch cell detail
  useEffect(() => {
    if (!selectedCell) return
    let cancelled = false
    setCellDetail(null)
    setDetailError('')
    setLoadingDetail(true)
    apiLibCell(filePath, selectedCell)
      .then(d => { if (!cancelled) setCellDetail(d) })
      .catch(e => { if (!cancelled) setDetailError(e instanceof Error ? e.message : 'Failed to parse cell') })
      .finally(() => { if (!cancelled) setLoadingDetail(false) })
    return () => { cancelled = true }
  }, [selectedCell, filePath])

  function handleSelectCell(name: string) {
    if (name !== selectedCell) setDetailTab('overview')
    setSelectedCell(name)
  }

  const filteredCells = cells  // server already filtered

  const timingCount = useMemo(() =>
    (cellDetail?.groups.pin ?? []).reduce((s, p) => s + (p.groups.timing ?? []).length, 0),
    [cellDetail])
  const powerCount = useMemo(() =>
    (cellDetail?.groups.pin ?? []).reduce((s, p) => s + (p.groups.internal_power ?? []).length, 0),
    [cellDetail])

  const tabs: { id: DetailTab; label: string; count?: number; countColor?: string }[] = [
    { id: 'overview', label: 'Overview' },
    { id: 'timing',   label: 'Timing',  count: timingCount, countColor: 'bg-blue-100 text-blue-700' },
    { id: 'power',    label: 'Power',   count: powerCount,  countColor: 'bg-orange-100 text-orange-700' },
    { id: 'raw',      label: 'Raw' },
  ]

  return (
    <div className="flex h-full min-h-0">

      {/* Cell list */}
      <div className="w-64 flex-shrink-0 flex flex-col border-r border-slate-100 bg-white overflow-hidden">

        {/* Header */}
        <div className="px-3 py-2.5 border-b border-slate-100 bg-slate-50 flex items-center justify-between flex-shrink-0">
          <p className="text-xs font-semibold text-slate-500 uppercase tracking-wider">Cells</p>
          <div className="flex items-center gap-1.5">
            {indexing && !indexed && (
              <span className="flex items-center gap-1 text-[10px] text-amber-600 bg-amber-50 border border-amber-200 rounded-full px-2 py-0.5">
                <span className="w-2 h-2 border border-amber-400 border-t-transparent rounded-full animate-spin" />
                Indexing
              </span>
            )}
            {indexed && (
              <span className="text-[10px] text-emerald-600 bg-emerald-50 border border-emerald-200 rounded-full px-2 py-0.5">
                Indexed
              </span>
            )}
            {!loadingCells && total > 0 && (
              <span className="text-[10px] bg-slate-200 text-slate-600 rounded-full px-2 py-0.5 font-semibold">
                {cells.length < total ? `${cells.length}/${total}` : total}
              </span>
            )}
          </div>
        </div>

        {/* Search */}
        <div className="px-2 py-2 border-b border-slate-100 flex-shrink-0">
          <div className="flex items-center gap-1.5 bg-slate-50 border border-slate-200 rounded-lg px-2.5 py-1.5 focus-within:border-blue-400 focus-within:ring-1 focus-within:ring-blue-100">
            <svg className="w-3 h-3 text-slate-400 flex-shrink-0" fill="none" stroke="currentColor" viewBox="0 0 24 24">
              <path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2} d="M21 21l-6-6m2-5a7 7 0 11-14 0 7 7 0 0114 0z" />
            </svg>
            <input
              value={search}
              onChange={e => setSearch(e.target.value)}
              placeholder="Search cells…"
              className="flex-1 text-xs bg-transparent focus:outline-none text-slate-700 placeholder-slate-400"
            />
            {search && (
              <button onClick={() => setSearch('')} className="text-slate-300 hover:text-slate-500">
                <svg className="w-3 h-3" fill="none" stroke="currentColor" viewBox="0 0 24 24">
                  <path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2} d="M6 18L18 6M6 6l12 12" />
                </svg>
              </button>
            )}
          </div>
        </div>

        {/* List */}
        <div className="flex-1 overflow-y-auto">
          {loadingCells && (
            <div className="flex flex-col items-center justify-center py-10 gap-2 text-slate-400">
              <span className="w-5 h-5 border-2 border-slate-200 border-t-teal-500 rounded-full animate-spin" />
              <span className="text-xs">{indexed ? 'Searching…' : 'Loading cells…'}</span>
            </div>
          )}
          {cellsError && <p className="px-3 py-3 text-xs text-red-600">{cellsError}</p>}
          {!loadingCells && !cellsError && cells.length === 0 && (
            <p className="px-3 py-6 text-xs text-slate-400 italic text-center">
              {search ? 'No matching cells' : 'No cells found'}
            </p>
          )}
          {cells.map(cell => (
            <button
              key={cell.name}
              onClick={() => handleSelectCell(cell.name)}
              className={`w-full text-left px-3 py-1.5 text-xs font-mono transition-colors border-b border-transparent ${
                selectedCell === cell.name
                  ? 'bg-blue-600 text-white'
                  : 'hover:bg-slate-50 text-slate-700 hover:border-slate-100'
              }`}
            >
              <span className="truncate block">{cell.name}</span>
            </button>
          ))}

          {/* Load more */}
          {!loadingCells && cells.length < total && (
            <div className="px-3 py-3">
              <button
                onClick={loadMore}
                disabled={loadingMore}
                className="w-full py-1.5 text-xs rounded-lg border border-slate-200 text-slate-500 hover:bg-slate-50 hover:border-slate-300 disabled:opacity-50 transition-colors"
              >
                {loadingMore
                  ? <span className="flex items-center justify-center gap-1.5">
                      <span className="w-3 h-3 border border-slate-300 border-t-teal-500 rounded-full animate-spin" />
                      Loading…
                    </span>
                  : `Load more (${total - cells.length} remaining)`
                }
              </button>
            </div>
          )}
        </div>
      </div>

      {/* Cell detail */}
      <div className="flex-1 flex flex-col min-w-0 overflow-hidden bg-slate-50">

        {!selectedCell && (
          <div className="flex-1 flex items-center justify-center">
            <div className="text-center">
              <svg className="w-12 h-12 mx-auto mb-3 text-slate-200" fill="none" stroke="currentColor" viewBox="0 0 24 24">
                <path strokeLinecap="round" strokeLinejoin="round" strokeWidth={1.5}
                  d="M9 3H5a2 2 0 00-2 2v4m6-6h10a2 2 0 012 2v4M9 3v18m0 0h10a2 2 0 002-2V9M9 21H5a2 2 0 01-2-2V9m0 0h18" />
              </svg>
              <p className="text-sm text-slate-400 font-medium">Select a cell to inspect</p>
              {total > 0 && <p className="text-xs text-slate-300 mt-1">{total.toLocaleString()} cells available</p>}
            </div>
          </div>
        )}

        {selectedCell && loadingDetail && (
          <div className="flex-1 flex items-center justify-center gap-2 text-slate-400 text-sm">
            <span className="w-5 h-5 border-2 border-slate-200 border-t-teal-500 rounded-full animate-spin" />
            Parsing cell…
          </div>
        )}

        {selectedCell && detailError && (
          <div className="m-4 px-4 py-3 bg-red-50 border border-red-200 rounded-xl text-sm text-red-700">
            {detailError}
          </div>
        )}

        {selectedCell && !loadingDetail && cellDetail && (
          <>
            <div className="flex-shrink-0 flex border-b border-slate-200 bg-white">
              {tabs.map(tab => (
                <button
                  key={tab.id}
                  onClick={() => setDetailTab(tab.id)}
                  className={`flex items-center gap-1.5 px-4 py-2.5 text-xs font-semibold border-b-2 transition-all ${
                    detailTab === tab.id
                      ? 'border-teal-500 text-teal-700 bg-teal-50/50'
                      : 'border-transparent text-slate-500 hover:text-slate-700 hover:border-slate-300'
                  }`}
                >
                  {tab.label}
                  {tab.count != null && tab.count > 0 && (
                    <span className={`text-[10px] px-1.5 py-0.5 rounded-full font-semibold ${
                      detailTab === tab.id ? tab.countColor : 'bg-slate-100 text-slate-500'
                    }`}>
                      {tab.count}
                    </span>
                  )}
                </button>
              ))}
            </div>

            {detailTab === 'overview' && <CellOverview detail={cellDetail} />}
            {detailTab === 'timing'   && <CellTiming detail={cellDetail} />}
            {detailTab === 'power'    && <CellPower detail={cellDetail} />}
            {detailTab === 'raw'      && (
              <div className="flex-1 overflow-auto p-4">
                <pre className="text-[11px] font-mono text-slate-700 whitespace-pre-wrap break-all bg-white border border-slate-200 rounded-xl p-4 shadow-sm leading-relaxed">
                  {cellDetail.raw}
                </pre>
              </div>
            )}
          </>
        )}
      </div>
    </div>
  )
}
