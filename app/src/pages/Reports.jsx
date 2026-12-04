import React, { useEffect, useMemo, useRef, useState } from 'react'
import Papa from 'papaparse'
import * as XLSX from 'xlsx'
import { supabase } from '../lib/supabase'
import { useProperty } from '../lib/PropertyContext'
import { useLookups } from '../lib/useLookups'
import { openWithFilter } from '../lib/navFilter'

// Reports: Overview, Transfers, Maintenance, Disposals and Physical count, each with a period, filters,
// a comparison with the previous period, and Print / Export (Excel, CSV, PDF via print).

// ---------- dates (local time) ----------
const pad = (n) => String(n).padStart(2, '0')
const isoOf = (d) => `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}`
const dayOf = (ts) => (ts ? isoOf(new Date(ts)) : null)
const parse = (s) => new Date(`${s}T00:00:00`)
const addDays = (s, n) => { const d = parse(s); d.setDate(d.getDate() + n); return isoOf(d) }
const daysBetween = (a, b) => Math.round((parse(b) - parse(a)) / 86400000)
const fmt = (s, o = { month: 'short', day: 'numeric', year: 'numeric' }) => (s ? parse(s).toLocaleDateString('en-US', o) : '—')
const fmtWd = (s) => fmt(s, { weekday: 'short', month: 'short', day: 'numeric' })
const nf = (n) => Number(n || 0).toLocaleString('en-US', { maximumFractionDigits: 2 })
const peso = (n) => '₱' + Number(n || 0).toLocaleString('en-US', { maximumFractionDigits: 0 })

const PERIODS = {
  today: { label: 'Today', prev: 'yesterday' },
  week: { label: 'This week', prev: 'last week' },
  month: { label: 'This month', prev: 'last month' },
  quarter: { label: 'This quarter', prev: 'last quarter' },
  year: { label: 'This year', prev: 'last year' },
  custom: { label: 'Custom…', prev: 'the previous period' },
}

// Range for a period. "toDate" ranges stop at today (this week so far); full ranges cover the whole
// week / month (used by Maintenance, which looks ahead). Returns the matching previous range too.
function rangeOf(period, custom, { full = false } = {}) {
  const today = isoOf(new Date())
  const t = parse(today)
  let from, to, pFrom, pTo
  if (period === 'today') { from = to = today; pFrom = pTo = addDays(today, -1) }
  else if (period === 'week') {
    from = addDays(today, -((t.getDay() + 6) % 7))
    to = full ? addDays(from, 6) : today
    pFrom = addDays(from, -7); pTo = addDays(to, -7)
  } else if (period === 'month') {
    from = isoOf(new Date(t.getFullYear(), t.getMonth(), 1))
    to = full ? isoOf(new Date(t.getFullYear(), t.getMonth() + 1, 0)) : today
    pFrom = isoOf(new Date(t.getFullYear(), t.getMonth() - 1, 1))
    const lastPrev = isoOf(new Date(t.getFullYear(), t.getMonth(), 0))
    const sameDay = isoOf(new Date(t.getFullYear(), t.getMonth() - 1, Math.min(parse(to).getDate(), parse(lastPrev).getDate())))
    pTo = full ? lastPrev : sameDay
  } else if (period === 'quarter') {
    const q = Math.floor(t.getMonth() / 3) * 3
    from = isoOf(new Date(t.getFullYear(), q, 1))
    to = full ? isoOf(new Date(t.getFullYear(), q + 3, 0)) : today
    pFrom = isoOf(new Date(t.getFullYear(), q - 3, 1))
    pTo = isoOf(new Date(t.getFullYear(), q, 0))
  } else if (period === 'year') {
    from = `${t.getFullYear()}-01-01`
    to = full ? `${t.getFullYear()}-12-31` : today
    pFrom = `${t.getFullYear() - 1}-01-01`
    pTo = full ? `${t.getFullYear() - 1}-12-31` : `${t.getFullYear() - 1}${today.slice(4)}`
  } else {
    from = custom.from <= custom.to ? custom.from : custom.to
    to = custom.from <= custom.to ? custom.to : custom.from
    const len = daysBetween(from, to) + 1
    pTo = addDays(from, -1); pFrom = addDays(pTo, -(len - 1))
  }
  return { from, to, pFrom, pTo, today }
}
const inRange = (d, from, to) => !!d && d >= from && d <= to

function describeRange(period, r) {
  const label = PERIODS[period].label.replace('…', '')
  if (period === 'today') return `Today · ${fmtWd(r.from)}, ${parse(r.from).getFullYear()}`
  if (r.from === r.to) return `${label} · ${fmt(r.from)}`
  return `${label} · ${fmtWd(r.from)} – ${fmtWd(r.to)}, ${parse(r.to).getFullYear()}`
}
const describePrev = (period, r) => (period === 'custom' || period === 'today' || period === 'week'
  ? `${fmt(r.pFrom, { month: 'short', day: 'numeric' })}${r.pFrom !== r.pTo ? ` – ${fmt(r.pTo, { month: 'short', day: 'numeric' })}` : ''}`
  : `${fmt(r.pFrom, { month: 'short', day: 'numeric' })} – ${fmt(r.pTo, { month: 'short', day: 'numeric', year: 'numeric' })}`)

// ---------- colours (from the design) ----------
const C = { ink: '#1C1B19', muted: '#5F5B54', accent: '#1F5F8B', amber: '#E08A3C', rust: '#B86A1E', warn: '#8A3F06', grey: '#C9C4BB', track: '#EFECE7', bg: '#F6F5F2' }
const PILL = {
  Added: { background: '#E3EEF6', color: '#16476A' },
  Received: { background: '#E3EEF6', color: '#16476A' },
  Matched: { background: '#E3EEF6', color: '#16476A' },
  Completed: { background: '#E3EEF6', color: '#16476A' },
  Moved: { background: '#EFECE7', color: '#3F3B35' },
  Cancelled: { background: '#EFECE7', color: '#3F3B35' },
  Maintenance: { background: '#FBEBDD', color: '#8A3F06' },
  'In transit': { background: '#FBEBDD', color: '#8A3F06' },
  'Wrong location': { background: '#FBEBDD', color: '#8A3F06' },
  'Poor condition': { background: '#F4E1CF', color: '#7A3A08' },
  'Count mismatch': { background: '#8A3F06', color: '#FFFFFF' },
  'Quantity different': { background: '#8A3F06', color: '#FFFFFF' },
  Disposed: { background: '#3F3B35', color: '#FFFFFF' },
}
const Pill = ({ text }) => <span className="pill" style={PILL[text] || PILL.Moved}>{text}</span>

// ---------- small building blocks ----------
function Delta({ now, prev, prevLabel, upIsBad = false, unit = '' }) {
  if (prev == null) return null
  const d = now - prev
  if (d === 0) return <p className="delta">Same as {prevLabel}</p>
  const color = d > 0 ? (upIsBad ? C.warn : C.accent) : C.muted
  return <p className="delta" style={{ color }}>{d > 0 ? '▲' : '▼'} {nf(Math.abs(d))}{unit} vs {prevLabel} ({nf(prev)}{unit})</p>
}

function Stat({ label, value, warn, children }) {
  return (
    <div className={`card${warn ? ' warn' : ''}`} style={{ padding: 16 }}>
      <p className="lbl">{label}</p>
      <p className="big">{value}</p>
      {children}
    </div>
  )
}

function Bars({ data, labelOf, height = 180, ariaLabel, dim = () => false }) {
  const max = Math.max(1, ...data.map(d => d.value))
  const many = data.length > 14
  return (
    <>
      <div role="img" aria-label={ariaLabel} style={{ display: 'flex', gap: many ? 3 : 12, alignItems: 'flex-end', height, marginTop: 16, borderBottom: '1px solid #D6D2CA', padding: '0 4px' }}>
        {data.map((d, i) => (
          <div key={i} title={`${labelOf(d)}: ${nf(d.value)}`} style={{ flex: 1, display: 'flex', flexDirection: 'column', alignItems: 'center', gap: 4, minWidth: 0 }}>
            {!many && <span style={{ fontSize: 13, fontWeight: 600 }}>{nf(d.value)}</span>}
            <div style={{ width: '100%', maxWidth: 56, height: d.value ? Math.max(4, (d.value / max) * (height - 30)) : 2, background: d.value ? (dim(d) ? '#9DBBD1' : C.accent) : C.grey, borderRadius: d.value ? '4px 4px 0 0' : 0 }} />
          </div>
        ))}
      </div>
      <div style={{ display: 'flex', gap: many ? 3 : 12, padding: '8px 4px 0', fontSize: many ? 10 : 13, color: C.muted, textAlign: 'center' }}>
        {data.map((d, i) => <span key={i} style={{ flex: 1, minWidth: 0, overflow: 'hidden', whiteSpace: 'nowrap' }}>{many && i % Math.ceil(data.length / 10) ? '' : labelOf(d)}</span>)}
      </div>
    </>
  )
}

function Stack({ parts, height = 14, labels = false, onPick }) {
  const total = parts.reduce((s, p) => s + p.value, 0)
  if (!total) return <div style={{ height, borderRadius: height / 2, background: C.track }} />
  return (
    <div role="img" aria-label={parts.map(p => `${p.label} ${nf(p.value)}`).join(', ')} style={{ display: 'flex', height, borderRadius: Math.min(8, height / 2), overflow: 'hidden', background: C.track, fontSize: 13, fontWeight: 600 }}>
      {parts.filter(p => p.value > 0).map(p => (
        <div key={p.label} onClick={onPick ? () => onPick(p) : undefined} title={`${p.label}: ${nf(p.value)}`}
          style={{ width: `${(p.value / total) * 100}%`, background: p.color, color: p.text || C.ink, display: 'flex', alignItems: 'center', paddingLeft: labels ? 10 : 0, overflow: 'hidden', whiteSpace: 'nowrap', cursor: onPick ? 'pointer' : 'default' }}>
          {labels && (p.value / total > 0.12 ? `${p.label} ${nf(p.value)}` : nf(p.value))}
        </div>
      ))}
    </div>
  )
}

const Legend = ({ parts }) => (
  <div style={{ display: 'flex', flexWrap: 'wrap', gap: 16, marginTop: 10, fontSize: 13, color: C.muted }}>
    {parts.map(p => <span key={p.label}><span className="sw" style={{ background: p.color, border: p.color === C.track ? '1px solid #C9C4BB' : 0 }} />{p.label} {nf(p.value)}</span>)}
  </div>
)

function HBars({ rows, total }) {
  const max = Math.max(1, ...rows.map(r => r.value))
  if (!rows.length) return <p className="lbl">Nothing recorded in this period.</p>
  return (
    <div role="img" aria-label={rows.map(r => `${r.label} ${r.value}`).join(', ')} style={{ display: 'flex', flexDirection: 'column', gap: 12, fontSize: 14 }}>
      {rows.map(r => (
        <div key={r.label}>
          <div style={{ display: 'flex', justifyContent: 'space-between', gap: 8 }}><span>{r.label}</span><strong>{nf(r.value)}{total ? ` · ${Math.round((r.value / total) * 100)}%` : ''}</strong></div>
          <div style={{ marginTop: 4, height: 10, borderRadius: 5, background: C.track }}><div style={{ width: `${(r.value / max) * 100}%`, height: '100%', borderRadius: 5, background: r.color || C.accent }} /></div>
        </div>
      ))}
    </div>
  )
}

// a table card that shows the first rows and a "Show all" link
function TableCard({ title, count, right, columns, rows, empty, first = 8, id, footNote }) {
  const [all, setAll] = useState(false)
  useEffect(() => setAll(false), [rows.length])
  const shown = all ? rows : rows.slice(0, first)
  return (
    <section id={id} className="card" style={{ padding: 20, display: 'flex', flexDirection: 'column', gap: 12 }}>
      <div style={{ display: 'flex', justifyContent: 'space-between', flexWrap: 'wrap', gap: 8, alignItems: 'center' }}>
        <h2>{title} {count != null && <span style={{ fontWeight: 400, color: C.muted }}>({nf(count)})</span>}</h2>
        {right}
      </div>
      {rows.length === 0
        ? <p className="lbl" style={{ padding: '12px 0' }}>{empty}</p>
        : (
          <div style={{ overflowX: 'auto' }}>
            <table>
              <thead><tr>{columns.map(c => <th key={c.h} style={c.thStyle}>{c.h}</th>)}</tr></thead>
              <tbody>{shown.map((r, i) => <tr key={r.key ?? i}>{columns.map(c => <td key={c.h} style={c.style}>{c.cell(r)}</td>)}</tr>)}</tbody>
            </table>
          </div>
        )}
      {(rows.length > first || footNote) && (
        <div style={{ display: 'flex', justifyContent: 'space-between', flexWrap: 'wrap', gap: 8, fontSize: 13, color: C.muted }}>
          <span>{rows.length > first ? `Showing ${nf(shown.length)} of ${nf(rows.length)}` : ''}{footNote ? `${rows.length > first ? ' · ' : ''}${footNote}` : ''}</span>
          {rows.length > first && <button className="lnk no-print" onClick={() => setAll(v => !v)}>{all ? 'Show fewer' : `Show all ${nf(rows.length)} →`}</button>}
        </div>
      )}
    </section>
  )
}

function Field({ label, children }) {
  return <div style={{ display: 'flex', flexDirection: 'column', gap: 6 }}><span className="lbl">{label}</span>{children}</div>
}
function Select({ label, value, onChange, options, all }) {
  return (
    <Field label={label}>
      <select className="sel" value={value} onChange={e => onChange(e.target.value)} aria-label={label}>
        <option value="">{all}</option>
        {options.map(o => typeof o === 'string' ? <option key={o} value={o}>{o}</option> : <option key={o.value} value={o.value}>{o.label}</option>)}
      </select>
    </Field>
  )
}

function PeriodPicker({ options, period, setPeriod, custom, setCustom }) {
  return (
    <Field label="Period">
      <div style={{ display: 'flex', gap: 8, flexWrap: 'wrap', alignItems: 'center' }}>
        <div role="group" aria-label="Period" className="seg">
          {options.map(p => <button key={p} type="button" aria-pressed={period === p} onClick={() => setPeriod(p)}>{PERIODS[p].label}</button>)}
        </div>
        {period === 'custom' && (
          <span style={{ display: 'flex', gap: 6, alignItems: 'center', fontSize: 14 }}>
            <input type="date" className="sel" value={custom.from} max={custom.to} onChange={e => setCustom(c => ({ ...c, from: e.target.value }))} aria-label="From date" />
            <span className="lbl">to</span>
            <input type="date" className="sel" value={custom.to} min={custom.from} onChange={e => setCustom(c => ({ ...c, to: e.target.value }))} aria-label="To date" />
          </span>
        )}
      </div>
    </Field>
  )
}

// ---------- export ----------
function saveBlob(blob, name) {
  const a = document.createElement('a')
  a.href = URL.createObjectURL(blob); a.download = name
  document.body.appendChild(a); a.click(); a.remove()
  setTimeout(() => URL.revokeObjectURL(a.href), 2000)
}
function exportExcel(name, header, summary, sheets) {
  const wb = XLSX.utils.book_new()
  const top = [['Report', header.report], ['Period', header.period], ['Filters', header.filters], ['Exported', new Date().toLocaleString('en-US')], [], ['Figure', 'Value'], ...summary]
  XLSX.utils.book_append_sheet(wb, XLSX.utils.aoa_to_sheet(top), 'Summary')
  sheets.forEach(s => { if (s.rows.length) XLSX.utils.book_append_sheet(wb, XLSX.utils.json_to_sheet(s.rows), s.name.slice(0, 31)) })
  saveBlob(new Blob([XLSX.write(wb, { bookType: 'xlsx', type: 'array' })], { type: 'application/octet-stream' }), `${name}.xlsx`)
}
function exportCsv(name, header, rows) {
  const meta = `Report,${header.report}\nPeriod,${header.period}\nFilters,"${header.filters}"\n\n`
  saveBlob(new Blob([meta + Papa.unparse(rows.length ? rows : [{ Note: 'No records in this period' }])], { type: 'text/csv;charset=utf-8;' }), `${name}.csv`)
}

function ExportMenu({ onExcel, onCsv }) {
  const [open, setOpen] = useState(false)
  const ref = useRef(null)
  useEffect(() => {
    const close = (e) => { if (ref.current && !ref.current.contains(e.target)) setOpen(false) }
    document.addEventListener('mousedown', close)
    return () => document.removeEventListener('mousedown', close)
  }, [])
  const item = { display: 'block', width: '100%', textAlign: 'left', padding: '10px 14px', fontSize: 14, background: '#fff', border: 0, cursor: 'pointer', color: C.ink }
  return (
    <div ref={ref} style={{ position: 'relative' }}>
      <button type="button" onClick={() => setOpen(v => !v)} aria-expanded={open}
        style={{ font: 'inherit', fontSize: 14, fontWeight: 600, padding: '10px 16px', minHeight: 44, border: 0, borderRadius: 8, background: C.accent, color: '#fff', cursor: 'pointer' }}>
        Export ▾ PDF or Excel
      </button>
      {open && (
        <div role="menu" style={{ position: 'absolute', right: 0, top: 'calc(100% + 6px)', zIndex: 20, minWidth: 230, background: '#fff', border: '1px solid #E4E1DB', borderRadius: 10, boxShadow: '0 8px 24px rgba(0,0,0,.12)', overflow: 'hidden' }}>
          <button role="menuitem" style={item} onClick={() => { setOpen(false); onExcel() }}>Excel workbook (.xlsx)</button>
          <button role="menuitem" style={item} onClick={() => { setOpen(false); onCsv() }}>CSV (main table)</button>
          <button role="menuitem" style={item} onClick={() => { setOpen(false); setTimeout(() => window.print(), 50) }}>PDF <span style={{ color: C.muted }}>— choose “Save as PDF”</span></button>
        </div>
      )}
    </div>
  )
}

// ---------- asset helpers ----------
const IN_USE = ['Active', 'In Use']
const GONE = ['Disposed', 'Retired']
const POOR = ['Damaged', 'Poor', 'For Repair']
const placeOf = (a) => (a ? (a.actual_location || a.location || '') : '')
const isRepair = (m) => /corrective/i.test(m.maintenance_type || '') || !!m.breakdown_date || !!m.problem

const TABS = [
  { key: 'overview', label: 'Overview' },
  { key: 'transfers', label: 'Transfers' },
  { key: 'maintenance', label: 'Maintenance' },
  { key: 'disposals', label: 'Disposals' },
  { key: 'count', label: 'Physical count' },
]

export default function Reports({ setPage }) {
  const { properties, currentPropertyId, currentProperty, selectProperty, isLocked } = useProperty()
  const { lookups } = useLookups()
  const [data, setData] = useState(null)
  const [tab, setTab] = useState(() => { try { return sessionStorage.getItem('ars_report_tab') || 'overview' } catch { return 'overview' } })
  useEffect(() => { try { sessionStorage.setItem('ars_report_tab', tab) } catch { /* ignore */ } }, [tab])

  const load = async () => {
    const [a, pl, mv, pi, tr, ml, dl] = await Promise.all([
      supabase.from('assets_computed').select('*'),
      supabase.from('purchase_log_computed').select('*'),
      supabase.from('movement_log_computed').select('*'),
      supabase.from('physical_inventory_computed').select('*'),
      supabase.from('asset_transfers_computed').select('*'),
      supabase.from('maintenance_log_computed').select('*'),
      supabase.from('disposal_log_computed').select('*'),
    ])
    setData({ assets: a.data || [], purchases: pl.data || [], moves: mv.data || [], counts: pi.data || [], transfers: tr.data || [], maint: ml.data || [], disposals: dl.data || [], at: new Date() })
  }
  useEffect(() => { load() }, [])

  if (!data) return <div className="text-muted text-sm">Loading reports…</div>

  const openAsset = (code) => setPage && openWithFilter(setPage, 'assets', { query: code, open: code })
  const go = (page, filter) => setPage && (filter ? openWithFilter(setPage, page, filter) : setPage(page))
  const propName = currentPropertyId === 'all' ? 'all properties' : (currentProperty?.name || 'this property')
  const propSelect = (
    <Field label="Property">
      <select className="sel" value={String(currentPropertyId)} disabled={isLocked} aria-label="Property"
        onChange={e => selectProperty(e.target.value === 'all' ? 'all' : Number(e.target.value))}>
        <option value="all">All properties</option>
        {properties.map(p => <option key={p.id} value={p.id}>{p.name}</option>)}
      </select>
    </Field>
  )
  const ctx = { data, lookups, currentPropertyId, propName, propSelect, openAsset, go }

  return (
    <div className="rpt" style={{ display: 'flex', flexDirection: 'column', gap: 20, maxWidth: 1240 }}>
      <Body tab={tab} setTab={setTab} ctx={ctx} />
    </div>
  )
}

// The header, tabs and the active report share the export functions, so the active report hands them up.
function Body({ tab, setTab, ctx }) {
  const exporter = useRef(null)
  const Report = { overview: Overview, transfers: Transfers, maintenance: Maintenance, disposals: Disposals, count: Count }[tab]
  return (
    <>
      <div style={{ display: 'flex', flexWrap: 'wrap', justifyContent: 'space-between', alignItems: 'flex-end', gap: 16 }}>
        <div>
          <h1 style={{ margin: 0, fontFamily: "'Space Grotesk', Inter, sans-serif", fontSize: 32, fontWeight: 600 }}>Reports</h1>
          <p style={{ margin: '4px 0 0', fontSize: 14, color: C.muted }}>See what you own, where it is, and what changed.</p>
        </div>
        <div className="no-print" style={{ display: 'flex', gap: 8, flexWrap: 'wrap' }}>
          <button type="button" className="sel" style={{ cursor: 'pointer' }} onClick={() => window.print()}>Print</button>
          <ExportMenu onExcel={() => exporter.current?.excel()} onCsv={() => exporter.current?.csv()} />
        </div>
      </div>

      <nav role="tablist" aria-label="Report type" className="no-print" style={{ display: 'flex', gap: 4, flexWrap: 'wrap', borderBottom: '1px solid #E4E1DB' }}>
        {TABS.map(t => <button key={t.key} role="tab" className="tab" aria-selected={tab === t.key} onClick={() => setTab(t.key)}>{t.label}</button>)}
      </nav>

      <Report key={tab} ctx={ctx} exporter={exporter} />

      <p className="lbl" style={{ textAlign: 'center' }}>Exports include the report type, period and filters shown above, so printed copies are never ambiguous.</p>
    </>
  )
}

// shared: filter bar wrapper + "Showing …" sentence
const FilterBar = ({ children, onReset }) => (
  <div className="card no-print" style={{ padding: 16, display: 'flex', flexWrap: 'wrap', gap: 12, alignItems: 'flex-end' }}>
    {children}
    <button className="lnk" style={{ fontSize: 14, padding: '10px 4px' }} onClick={onReset}>Reset filters</button>
  </div>
)
const filterText = (pairs) => pairs.filter(([, v]) => v).map(([k, v]) => `${k}: ${v}`).join(' · ') || 'none'
const Showing = ({ what, extra }) => <p style={{ margin: 0, fontSize: 15 }}>Showing <strong>{what}</strong>{extra}</p>

function usePeriod(initial, defaultCustomDays = 30) {
  const today = isoOf(new Date())
  const [period, setPeriod] = useState(initial)
  const [custom, setCustom] = useState({ from: addDays(today, -(defaultCustomDays - 1)), to: today })
  return { period, setPeriod, custom, setCustom }
}

// ============================================================ OVERVIEW
function Overview({ ctx, exporter }) {
  const { data, lookups, currentPropertyId, propName, openAsset, go } = ctx
  const P = usePeriod('week')
  const [f, setF] = useState({ category: '', location: '', status: '' })
  const [show, setShow] = useState('')
  const r = rangeOf(P.period, P.custom)
  const prevLabel = PERIODS[P.period].prev

  const scope = (x) => currentPropertyId === 'all' || x.property_id === currentPropertyId
  const assetById = useMemo(() => Object.fromEntries(data.assets.map(a => [a.id, a])), [data.assets])
  const assetOk = (a) => !!a && scope(a) && (!f.category || a.category === f.category) && (!f.location || placeOf(a) === f.location) && (!f.status || a.status === f.status)
  const assets = data.assets.filter(assetOk)

  // ---- right now ----
  const byStatus = (list) => assets.filter(a => list.includes(a.status)).length
  const snap = {
    total: assets.length, inUse: byStatus(IN_USE), avail: byStatus(['Available']), maint: byStatus(['Under Maintenance']),
    transit: byStatus(['In Transit']), damaged: byStatus(['Damaged']), missing: byStatus(['Missing']), gone: byStatus(GONE),
  }
  const parts = [
    { label: 'In use', value: snap.inUse, color: C.accent },
    { label: 'Available', value: snap.avail, color: '#9DBBD1' },
    { label: 'Under maintenance', value: snap.maint, color: C.amber },
    { label: 'In transit', value: snap.transit, color: '#D8B98F' },
    { label: 'Damaged', value: snap.damaged, color: C.rust },
    { label: 'Missing', value: snap.missing, color: C.warn },
    { label: 'Retired / disposed', value: snap.gone, color: C.grey },
  ].filter(p => p.value > 0)
  const pct = (n) => (snap.total ? `${Math.round((n / snap.total) * 100)}% of assets` : '—')

  // ---- events ----
  const events = useMemo(() => {
    const out = []
    data.purchases.forEach(p => out.push({ d: p.purchase_date, type: 'Added', asset_id: p.asset_id, code: p.asset_code, name: p.asset_name, details: `${nf(p.qty)} pc${Number(p.qty) === 1 ? '' : 's'} · ${p.supplier || p.acquisition_type || 'New purchase'}`, by: p.logged_by_name, key: `p${p.id}` }))
    data.moves.forEach(m => out.push({ d: m.movement_date, type: 'Moved', asset_id: m.asset_id, code: m.asset_code, name: m.asset_name, details: `${m.from_location || '—'} → ${m.to_location || '—'}`, by: m.authorized_by_name, key: `m${m.id}` }))
    data.maint.filter(m => m.pms_status === 'COMPLETED' && m.completed_date).forEach(m => out.push({ d: m.completed_date, type: 'Maintenance', asset_id: m.asset_id, code: m.asset_code, name: m.asset_name, details: `${m.maintenance_type || 'Maintenance'} done${m.problem ? ` · ${m.problem}` : ''}`, by: m.technician, key: `x${m.id}` }))
    data.counts.forEach(c => {
      const qty = c.discrepancy && c.discrepancy !== 'No Discrepancy'
      const loc = c.actual_location && (c.previous_location || c.registered_location) && c.actual_location !== (c.previous_location || c.registered_location)
      if (qty || loc) out.push({ d: c.inventory_date, type: 'Count mismatch', asset_id: c.asset_id, code: c.asset_code, name: c.asset_name, details: qty ? c.discrepancy : `Expected ${c.previous_location || c.registered_location}, found ${c.actual_location}`, by: c.verified_by, key: `c${c.id}` })
    })
    data.disposals.forEach(x => out.push({ d: x.disposal_date, type: 'Disposed', asset_id: x.asset_id, code: x.asset_code, name: x.asset_name, details: `${x.disposal_reason || 'Disposed'} · ${nf(x.qty)} pc${Number(x.qty) === 1 ? '' : 's'}`, by: x.logged_by_name, key: `d${x.id}` }))
    return out
  }, [data])
  const evOk = (e) => assetOk(assetById[e.asset_id])
  const inP = events.filter(e => evOk(e) && inRange(e.d, r.from, r.to))
  const inPrev = events.filter(e => evOk(e) && inRange(e.d, r.pFrom, r.pTo))
  const cnt = (list, t) => list.filter(e => e.type === t).length
  const activity = inP.filter(e => !show || e.type === show).sort((a, b) => (b.d || '').localeCompare(a.d || '') || b.key.localeCompare(a.key))
    .map(e => ({ ...e, location: placeOf(assetById[e.asset_id]) }))

  // ---- added per day / month ----
  const len = daysBetween(r.from, r.to) + 1
  const byMonth = len > 62
  const addedEvents = inP.filter(e => e.type === 'Added')
  const buckets = []
  if (byMonth) {
    for (let d = parse(r.from); isoOf(d) <= r.to; d.setMonth(d.getMonth() + 1, 1)) {
      const key = isoOf(d).slice(0, 7)
      buckets.push({ key, value: addedEvents.filter(e => e.d.slice(0, 7) === key).length })
    }
  } else {
    for (let d = r.from; d <= r.to; d = addDays(d, 1)) buckets.push({ key: d, value: addedEvents.filter(e => e.d === d).length })
  }

  // ---- warranty ----
  const in30 = addDays(r.today, 30)
  const expiring = assets.filter(a => !GONE.includes(a.status) && inRange(a.warranty_expiry, r.today, in30)).sort((a, b) => a.warranty_expiry.localeCompare(b.warranty_expiry))
  const noWarranty = assets.filter(a => !GONE.includes(a.status) && !a.warranty_expiry).length

  const goActivity = (t) => { setShow(t); setTimeout(() => document.getElementById('rpt-activity')?.scrollIntoView({ behavior: 'smooth', block: 'start' }), 30) }
  const periodText = describeRange(P.period, r)
  const filters = filterText([['Property', propName], ['Category', f.category], ['Location', f.location], ['Status', f.status]])
  const otherFilters = filterText([['Category', f.category], ['Location', f.location], ['Status', f.status]])

  exporter.current = {
    excel: () => exportExcel(`Report_Overview_${r.from}_${r.to}`, { report: 'Overview', period: periodText, filters },
      [['Total assets', snap.total], ['In use', snap.inUse], ['Under maintenance', snap.maint], ['Missing', snap.missing], ['Retired / disposed', snap.gone],
        ['Assets added', cnt(inP, 'Added')], ['Assets moved', cnt(inP, 'Moved')], ['Disposed', cnt(inP, 'Disposed')], ['Count mismatches', cnt(inP, 'Count mismatch')],
        [`Added (${prevLabel})`, cnt(inPrev, 'Added')], [`Moved (${prevLabel})`, cnt(inPrev, 'Moved')], [`Disposed (${prevLabel})`, cnt(inPrev, 'Disposed')], [`Count mismatches (${prevLabel})`, cnt(inPrev, 'Count mismatch')]],
      [{ name: 'Activity', rows: activity.map(e => ({ Date: e.d, 'Asset ID': e.code, Asset: e.name, Activity: e.type, Details: e.details, Location: e.location, By: e.by || '' })) },
        { name: 'Assets', rows: assets.map(a => ({ 'Asset ID': a.asset_code, 'Asset No.': a.asset_number, Asset: a.asset_name, Property: a.property_name, Category: a.category, Location: placeOf(a), Status: a.status, Condition: a.condition, 'Warranty expiry': a.warranty_expiry })) }]),
    csv: () => exportCsv(`Report_Overview_${r.from}_${r.to}`, { report: 'Overview', period: periodText, filters }, activity.map(e => ({ Date: e.d, 'Asset ID': e.code, Asset: e.name, Activity: e.type, Details: e.details, Location: e.location, By: e.by || '' }))),
  }

  const statuses = (lookups?.statuses || []).map(s => s.name)
  const categories = (lookups?.categories || []).map(c => c.name)
  const locations = (lookups?.locations || []).map(l => l.name)
  const change = [
    { t: 'Added', label: 'Assets added', note: 'New items registered.', link: (n) => `View ${n} ${n === 1 ? 'asset' : 'assets'} →` },
    { t: 'Moved', label: 'Assets moved', note: 'Changed room, department or property.', link: (n) => `View ${n} ${n === 1 ? 'move' : 'moves'} →` },
    { t: 'Disposed', label: 'Disposed', note: 'Sold, scrapped or written off.', link: (n) => `View ${n} ${n === 1 ? 'disposal' : 'disposals'} →` },
    { t: 'Count mismatch', label: 'Count mismatches', note: 'Physical count didn’t match the system record.', link: (n) => `Review ${n} ${n === 1 ? 'item' : 'items'} →`, bad: true },
  ]

  return (
    <>
      <FilterBar onReset={() => { setF({ category: '', location: '', status: '' }); P.setPeriod('week'); setShow('') }}>
        <PeriodPicker options={['today', 'week', 'month', 'custom']} {...P} />
        {ctx.propSelect}
        <Select label="Category" value={f.category} onChange={v => setF(s => ({ ...s, category: v }))} options={categories} all="All categories" />
        <Select label="Location" value={f.location} onChange={v => setF(s => ({ ...s, location: v }))} options={locations} all="All locations" />
        <Select label="Status" value={f.status} onChange={v => setF(s => ({ ...s, status: v }))} options={statuses} all="All statuses" />
      </FilterBar>

      <Showing what={periodText} extra={<> for {propName}{otherFilters !== 'none' ? ` (${otherFilters})` : ''}. Compared with {prevLabel} ({describePrev(P.period, r)}).</>} />

      <section className="card" style={{ padding: 20, display: 'flex', flexDirection: 'column', gap: 16 }}>
        <div style={{ display: 'flex', justifyContent: 'space-between', flexWrap: 'wrap', gap: 8, alignItems: 'baseline' }}>
          <h2>Right now</h2>
          <span className="lbl">Snapshot as of {data.at.toLocaleString('en-US', { dateStyle: 'medium', timeStyle: 'short' })} · doesn’t change with the period</span>
        </div>
        <div style={{ display: 'grid', gridTemplateColumns: 'repeat(auto-fit, minmax(200px, 1fr))', gap: 12 }}>
          {[
            { label: 'Total assets', v: snap.total, note: 'Everything registered, all statuses', page: 'assets' },
            { label: 'In use', v: snap.inUse, note: `${pct(snap.inUse)} · Active or in use` },
            { label: 'Under maintenance', v: snap.maint, note: 'Out for repair or servicing' },
            { label: 'Missing', v: snap.missing, note: snap.missing ? 'Marked missing · review →' : 'Nothing marked missing', warn: snap.missing > 0 },
          ].map(t => (
            <button key={t.label} type="button" onClick={() => go('assets', t.label === 'Total assets' ? null : { query: t.label === 'In use' ? '' : t.label === 'Missing' ? 'Missing' : 'Under Maintenance' })}
              style={{ textAlign: 'left', font: 'inherit', color: 'inherit', padding: 14, borderRadius: 10, border: 0, cursor: 'pointer', background: t.warn ? '#FBEBDD' : C.bg }}>
              <p className="lbl" style={t.warn ? { color: C.warn } : null}>{t.label}</p>
              <p className="big" style={t.warn ? { color: C.warn } : null}>{nf(t.v)}</p>
              <p className="lbl" style={t.warn ? { color: C.warn } : null}>{t.note}</p>
            </button>
          ))}
        </div>
        <div>
          <Stack parts={parts} />
          <Legend parts={parts} />
        </div>
      </section>

      <section style={{ display: 'flex', flexDirection: 'column', gap: 12 }}>
        <h2>What changed {P.period === 'today' ? 'today' : PERIODS[P.period].label.toLowerCase().replace('custom…', 'in this period')}</h2>
        <div style={{ display: 'grid', gridTemplateColumns: 'repeat(auto-fit, minmax(220px, 1fr))', gap: 12 }}>
          {change.map(c => {
            const n = cnt(inP, c.t)
            return (
              <div key={c.t} className="card" style={{ padding: 16 }}>
                <p className="lbl">{c.label}</p>
                <p className="big" style={c.bad && n ? { color: C.warn } : null}>{nf(n)}</p>
                <Delta now={n} prev={cnt(inPrev, c.t)} prevLabel={prevLabel} upIsBad={!!c.bad} />
                <p className="lbl" style={{ marginTop: 8 }}>{c.note}</p>
                {n > 0 && <button className="lnk no-print" style={{ marginTop: 10, fontSize: 14 }} onClick={() => goActivity(c.t)}>{c.link(n)}</button>}
              </div>
            )
          })}
        </div>
      </section>

      <div style={{ display: 'flex', flexWrap: 'wrap', gap: 12 }}>
        <section className="card" style={{ flex: '2 1 480px', padding: 20, minWidth: 0 }}>
          <h2>Assets added per {byMonth ? 'month' : 'day'}</h2>
          <p className="lbl" style={{ marginTop: 4 }}>Total {P.period === 'today' ? 'today' : 'in this period'}: {nf(addedEvents.length)}</p>
          <Bars data={buckets} ariaLabel={`Assets added per ${byMonth ? 'month' : 'day'}: ${buckets.map(b => `${b.key} ${b.value}`).join(', ')}`}
            labelOf={b => byMonth ? parse(`${b.key}-01`).toLocaleDateString('en-US', { month: 'short' }) : (len <= 7 ? fmtWd(b.key) : String(parse(b.key).getDate()))} />
        </section>
        <section className="card" style={{ flex: '1 1 300px', padding: 20, display: 'flex', flexDirection: 'column', gap: 10 }}>
          <h2>Warranty expiring soon</h2>
          <p className="lbl">Next 30 days</p>
          {expiring.length ? (
            <div style={{ display: 'flex', flexDirection: 'column' }}>
              {expiring.slice(0, 6).map(a => (
                <div key={a.id} style={{ display: 'flex', justifyContent: 'space-between', gap: 12, padding: '10px 0', borderBottom: '1px solid #EFECE7', fontSize: 14 }}>
                  <span><button className="lnk" onClick={() => openAsset(a.asset_code)}>{a.asset_code}</button> · {a.asset_name}</span>
                  <strong style={{ whiteSpace: 'nowrap' }}>{fmt(a.warranty_expiry, { month: 'short', day: 'numeric' })}</strong>
                </div>
              ))}
              {expiring.length > 6 && <p className="lbl" style={{ marginTop: 8 }}>and {expiring.length - 6} more</p>}
            </div>
          ) : (
            <div style={{ flex: 1, display: 'flex', flexDirection: 'column', alignItems: 'center', justifyContent: 'center', textAlign: 'center', gap: 8, padding: '24px 8px', border: '1px dashed #D6D2CA', borderRadius: 10 }}>
              <p style={{ margin: 0, fontSize: 15, fontWeight: 600 }}>No warranties expire in the next 30 days</p>
              <p className="lbl">{noWarranty ? `${nf(noWarranty)} ${noWarranty === 1 ? 'asset has' : 'assets have'} no warranty date and can’t be tracked here.` : 'Assets without a warranty date can’t be tracked here.'}</p>
              {noWarranty > 0 && <button className="lnk no-print" style={{ fontSize: 14 }} onClick={() => go('assets')}>Find assets missing a warranty date →</button>}
            </div>
          )}
        </section>
      </div>

      <TableCard id="rpt-activity" title={show ? `${show} ${P.period === 'today' ? 'today' : 'in this period'}` : `All activity ${P.period === 'today' ? 'today' : 'in this period'}`} count={activity.length}
        right={<label className="no-print" style={{ display: 'flex', gap: 8, alignItems: 'center', fontSize: 14, color: C.muted }}>Show
          <select className="sel" value={show} onChange={e => setShow(e.target.value)} aria-label="Show activity">
            <option value="">All activity</option><option>Added</option><option>Moved</option><option>Maintenance</option><option>Count mismatch</option><option>Disposed</option>
          </select></label>}
        columns={[
          { h: 'Date', cell: e => fmt(e.d) },
          { h: 'Asset', cell: e => <><button className="lnk" onClick={() => openAsset(e.code)}>{e.code}</button> · {e.name}</> },
          { h: 'Activity', cell: e => <Pill text={e.type} /> },
          { h: 'Details', cell: e => e.details, style: { whiteSpace: 'normal', minWidth: 180 } },
          { h: 'Location', cell: e => e.location || '—' },
          { h: 'By', cell: e => e.by || '—' },
        ]}
        rows={activity} first={10} empty="Nothing was recorded in this period." />
    </>
  )
}

// ============================================================ TRANSFERS
function Transfers({ ctx, exporter }) {
  const { data, currentPropertyId, propName, openAsset, go } = ctx
  const P = usePeriod('month')
  const [f, setF] = useState({ from: '', to: '', status: '' })
  const r = rangeOf(P.period, P.custom)
  const prevLabel = PERIODS[P.period].prev
  const scope = (t) => currentPropertyId === 'all' || t.from_property_id === currentPropertyId || t.to_property_id === currentPropertyId
  const base = data.transfers.filter(scope).filter(t => (!f.from || t.from_location === f.from) && (!f.to || t.to_location === f.to))
  const inP = base.filter(t => inRange(dayOf(t.sent_at), r.from, r.to))
  const inPrev = base.filter(t => inRange(dayOf(t.sent_at), r.pFrom, r.pTo))
  const received = inP.filter(t => t.status === 'Received')
  const avgDays = received.length ? received.reduce((s, t) => s + (new Date(t.received_at) - new Date(t.sent_at)) / 86400000, 0) / received.length : null
  const inTransitNow = base.filter(t => t.status === 'In Transit')
  const oldest = inTransitNow.reduce((m, t) => (!m || t.sent_at < m ? t.sent_at : m), null)
  const oldestDays = oldest ? Math.floor((Date.now() - new Date(oldest)) / 86400000) : 0
  const qrBoth = received.filter(t => t.send_verified_method === 'qr' && t.receive_verified_method === 'qr').length
  const statusOf = (t) => (t.status === 'In Transit' ? 'In transit' : t.status)
  const counts = { Received: received.length, 'In transit': inP.filter(t => t.status === 'In Transit').length, Cancelled: inP.filter(t => t.status === 'Cancelled').length }
  const parts = [
    { label: 'Received', value: counts.Received, color: C.accent, text: '#fff' },
    { label: 'In transit', value: counts['In transit'], color: C.amber },
    { label: 'Cancelled', value: counts.Cancelled, color: C.grey },
  ]
  const sideOf = (t, which) => {
    const prop = which === 'from' ? t.from_property_name : t.to_property_name
    const loc = which === 'from' ? t.from_location : t.to_location
    return t.from_property_id !== t.to_property_id ? `${prop}${loc ? ` · ${loc}` : ''}` : (loc || prop || '—')
  }
  const routes = Object.values(inP.reduce((m, t) => {
    const k = `${sideOf(t, 'from')} → ${sideOf(t, 'to')}`
    m[k] = m[k] || { route: k, n: 0, rec: 0, tr: 0, can: 0, qty: 0 }
    m[k].n++; m[k].qty += Number(t.qty || 0)
    if (t.status === 'Received') m[k].rec++; else if (t.status === 'In Transit') m[k].tr++; else if (t.status === 'Cancelled') m[k].can++
    return m
  }, {})).sort((a, b) => b.n - a.n || b.qty - a.qty)
  const qrText = (t) => { const s = t.send_verified_method === 'qr', v = t.receive_verified_method === 'qr'; return s && v ? 'Both ends' : s ? 'Sent only' : v ? 'Received only' : '—' }
  const list = inP.filter(t => !f.status || statusOf(t) === f.status).sort((a, b) => b.sent_at.localeCompare(a.sent_at))
  const locs = [...new Set(data.transfers.flatMap(t => [t.from_location, t.to_location]).filter(Boolean))].sort()
  const periodText = `Transfers · ${describeRange(P.period, r)}`
  const filters = filterText([['Property', propName], ['From', f.from], ['To', f.to], ['Status', f.status]])
  const rowsOut = list.map(t => ({ 'Transfer no.': t.transfer_code, Sent: new Date(t.sent_at).toLocaleString('en-US'), 'Asset ID': t.asset_code, Asset: t.asset_name, Qty: Number(t.qty), From: sideOf(t, 'from'), To: sideOf(t, 'to'), Status: statusOf(t), 'Sent by': t.sent_by_name || '', 'Received by': t.received_by_name || '', 'Received at': t.received_at ? new Date(t.received_at).toLocaleString('en-US') : '', 'QR checked': qrText(t), 'Cancel reason': t.cancel_reason || '' }))
  exporter.current = {
    excel: () => exportExcel(`Report_Transfers_${r.from}_${r.to}`, { report: 'Transfers', period: periodText, filters },
      [['Transfers sent', inP.length], [`Sent (${prevLabel})`, inPrev.length], ['Received', received.length], ['Avg. days to arrive', avgDays == null ? '—' : Number(avgDays.toFixed(1))], ['Still in transit (now)', inTransitNow.length], ['Verified by QR at both ends', `${qrBoth} of ${received.length}`]],
      [{ name: 'Transfers', rows: rowsOut }, { name: 'Routes', rows: routes.map(x => ({ Route: x.route, Transfers: x.n, Received: x.rec, 'In transit': x.tr, Cancelled: x.can, 'Items moved': x.qty })) }]),
    csv: () => exportCsv(`Report_Transfers_${r.from}_${r.to}`, { report: 'Transfers', period: periodText, filters }, rowsOut),
  }
  return (
    <>
      <FilterBar onReset={() => { setF({ from: '', to: '', status: '' }); P.setPeriod('month') }}>
        <PeriodPicker options={['today', 'week', 'month', 'custom']} {...P} />
        {ctx.propSelect}
        <Select label="From location" value={f.from} onChange={v => setF(s => ({ ...s, from: v }))} options={locs} all="Any location" />
        <Select label="To location" value={f.to} onChange={v => setF(s => ({ ...s, to: v }))} options={locs} all="Any location" />
        <Select label="Transfer status" value={f.status} onChange={v => setF(s => ({ ...s, status: v }))} options={['In transit', 'Received', 'Cancelled']} all="All statuses" />
      </FilterBar>
      <Showing what={periodText} extra={<> for {propName}. Compared with {prevLabel} ({describePrev(P.period, r)}).</>} />

      <div style={{ display: 'grid', gridTemplateColumns: 'repeat(auto-fit, minmax(220px, 1fr))', gap: 12 }}>
        <Stat label="Transfers sent" value={nf(inP.length)}><Delta now={inP.length} prev={inPrev.length} prevLabel={prevLabel} /><p className="lbl" style={{ marginTop: 8 }}>Assets sent from one place to another.</p></Stat>
        <Stat label="Received" value={nf(received.length)}><p className="delta">{avgDays == null ? 'None received yet' : `Avg. ${avgDays.toFixed(1)} days to arrive`}</p><p className="lbl" style={{ marginTop: 8 }}>Confirmed by the receiving side.</p></Stat>
        <Stat label="Still in transit" value={nf(inTransitNow.length)} warn={inTransitNow.length > 0}>
          <p className="delta">{inTransitNow.length ? `Oldest sent ${oldestDays === 0 ? 'today' : `${oldestDays} day${oldestDays === 1 ? '' : 's'} ago`}` : 'Nothing waiting'}</p>
          {inTransitNow.length > 0 && <button className="lnk no-print" style={{ marginTop: 10, fontSize: 14 }} onClick={() => go('transfers')}>Follow up →</button>}
        </Stat>
        <Stat label="Verified by QR scan" value={received.length ? `${qrBoth} of ${received.length}` : '—'}><p className="delta">{received.length ? `${Math.round((qrBoth / received.length) * 100)}% of received transfers` : 'No received transfers'}</p><p className="lbl" style={{ marginTop: 8 }}>Scanned on send and on arrival.</p></Stat>
      </div>

      <section className="card" style={{ padding: 20, display: 'flex', flexDirection: 'column', gap: 12 }}>
        <h2>Where the {nf(inP.length)} {inP.length === 1 ? 'transfer is' : 'transfers are'} now</h2>
        <Stack parts={parts} height={28} labels onPick={(p) => setF(s => ({ ...s, status: s.status === p.label ? '' : p.label }))} />
        <p className="lbl">Blue = received, orange = in transit, grey = cancelled. Click a colour to filter the table below.</p>
      </section>

      <TableCard title="Busiest routes" columns={[
        { h: 'Route', cell: x => x.route, style: { whiteSpace: 'normal' } }, { h: 'Transfers', cell: x => x.n }, { h: 'Received', cell: x => x.rec },
        { h: 'In transit', cell: x => x.tr }, { h: 'Cancelled', cell: x => x.can }, { h: 'Items moved', cell: x => nf(x.qty) },
      ]} rows={routes} first={6} empty="No transfers in this period." />

      <TableCard title="Transfer details" count={list.length}
        right={<button className="lnk no-print" style={{ fontSize: 14 }} onClick={() => setF(s => ({ ...s, status: s.status === 'In transit' ? '' : 'In transit' }))}>{f.status === 'In transit' ? 'Show all statuses' : 'Show in-transit only'}</button>}
        columns={[
          { h: 'Transfer no.', cell: t => t.transfer_code },
          { h: 'Sent', cell: t => fmt(dayOf(t.sent_at)) },
          { h: 'Asset', cell: t => <><button className="lnk" onClick={() => openAsset(t.asset_code)}>{t.asset_code}</button> · {t.asset_name}{Number(t.qty) > 1 ? ` ×${nf(t.qty)}` : ''}</> },
          { h: 'From → To', cell: t => `${sideOf(t, 'from')} → ${sideOf(t, 'to')}`, style: { whiteSpace: 'normal', minWidth: 200 } },
          { h: 'Status', cell: t => <Pill text={statusOf(t)} /> },
          { h: 'Sent by', cell: t => t.sent_by_name || '—' },
          { h: 'Received by', cell: t => t.received_by_name || '—' },
          { h: 'QR checked', cell: qrText },
        ]} rows={list} first={10} empty="No transfers match this period and filters." />
    </>
  )
}

// ============================================================ MAINTENANCE
function Maintenance({ ctx, exporter }) {
  const { data, lookups, currentPropertyId, propName, openAsset, go } = ctx
  const P = usePeriod('month')
  const [f, setF] = useState({ category: '', type: '', tech: '' })
  const r = rangeOf(P.period, P.custom, { full: true })
  const prevLabel = PERIODS[P.period].prev
  const base = data.maint.filter(m => (currentPropertyId === 'all' || m.property_id === currentPropertyId)
    && (!f.category || m.category === f.category) && (!f.tech || (m.technician || '') === f.tech)
    && (!f.type || (f.type === 'repair' ? isRepair(m) : !isRepair(m))))
  const live = base.filter(m => m.pms_status !== 'CANCELLED')
  const open = (m) => !['COMPLETED', 'CANCELLED'].includes(m.pms_status)
  const overdue = live.filter(m => open(m) && m.scheduled_date < r.today).sort((a, b) => a.scheduled_date.localeCompare(b.scheduled_date))
  const due = live.filter(m => inRange(m.scheduled_date, r.from, r.to))
  const done = due.filter(m => m.pms_status === 'COMPLETED')
  const onTime = done.filter(m => m.completed_date && m.completed_date <= m.scheduled_date)
  const duePrev = live.filter(m => inRange(m.scheduled_date, r.pFrom, r.pTo))
  const donePrev = duePrev.filter(m => m.pms_status === 'COMPLETED')
  const onTimePrev = donePrev.filter(m => m.completed_date && m.completed_date <= m.scheduled_date)
  const rate = done.length ? Math.round((onTime.length / done.length) * 100) : null
  const ratePrev = donePrev.length ? Math.round((onTimePrev.length / donePrev.length) * 100) : null
  const completedIn = live.filter(m => m.pms_status === 'COMPLETED' && inRange(m.completed_date, r.from, r.to))
  const cost = completedIn.reduce((s, m) => s + Number(m.maintenance_cost || 0), 0)
  const parts = completedIn.reduce((s, m) => s + Number(m.parts_cost || 0), 0)
  const upcoming = live.filter(m => open(m) && m.scheduled_date >= r.today && m.scheduled_date <= addDays(r.today, 14)).sort((a, b) => a.scheduled_date.localeCompare(b.scheduled_date))
  const jobs = live.filter(m => inRange(m.scheduled_date, r.from, r.to) || inRange(m.completed_date, r.from, r.to))
  const byCat = Object.entries(jobs.reduce((o, m) => { const k = m.category || 'Uncategorised'; o[k] = (o[k] || 0) + 1; return o }, {})).map(([label, value]) => ({ label, value })).sort((a, b) => b.value - a.value)
  const techs = [...new Set(data.maint.map(m => m.technician).filter(Boolean))].sort()
  const task = (m) => `${m.maintenance_type || 'Maintenance'}${m.problem ? ` · ${m.problem}` : ''}`
  const periodText = `Maintenance · ${describeRange(P.period, r)}`
  const filters = filterText([['Property', propName], ['Category', f.category], ['Type', f.type === 'repair' ? 'Repairs only' : f.type === 'pms' ? 'Scheduled (PMS) only' : ''], ['Assigned to', f.tech]])
  const rowsOut = jobs.sort((a, b) => a.scheduled_date.localeCompare(b.scheduled_date)).map(m => ({ Scheduled: m.scheduled_date, Completed: m.completed_date || '', 'Asset ID': m.asset_code, Asset: m.asset_name, Category: m.category, Type: m.maintenance_type, Status: m.pms_status, 'Date broken': m.breakdown_date || '', Problem: m.problem || '', 'Work done': m.findings || '', 'Parts replaced': (m.parts_replaced || '').replace(/\n+/g, ', '), 'Parts cost': m.parts_cost == null ? '' : Number(m.parts_cost), Cost: m.maintenance_cost == null ? '' : Number(m.maintenance_cost), 'Person in charge': m.technician || '', 'Downtime (days)': m.downtime_days ?? '' }))
  exporter.current = {
    excel: () => exportExcel(`Report_Maintenance_${r.from}_${r.to}`, { report: 'Maintenance', period: periodText, filters },
      [['Overdue (now)', overdue.length], ['Due in period', due.length], ['Done', done.length], ['Still to do', due.length - done.length], ['Completed on time', `${onTime.length} of ${done.length}`], ['Cost (completed in period)', cost], ['Of which parts', parts]],
      [{ name: 'Jobs', rows: rowsOut }, { name: 'Overdue', rows: overdue.map(m => ({ 'Asset ID': m.asset_code, Asset: m.asset_name, Task: task(m), 'Was due': m.scheduled_date, 'Late by (days)': daysBetween(m.scheduled_date, r.today), Location: m.actual_location || m.registered_location || '', 'Assigned to': m.technician || '' })) }]),
    csv: () => exportCsv(`Report_Maintenance_${r.from}_${r.to}`, { report: 'Maintenance', period: periodText, filters }, rowsOut),
  }
  return (
    <>
      <FilterBar onReset={() => { setF({ category: '', type: '', tech: '' }); P.setPeriod('month') }}>
        <PeriodPicker options={['today', 'week', 'month', 'custom']} {...P} />
        {ctx.propSelect}
        <Select label="Category" value={f.category} onChange={v => setF(s => ({ ...s, category: v }))} options={(lookups?.categories || []).map(c => c.name)} all="All categories" />
        <Select label="Type" value={f.type} onChange={v => setF(s => ({ ...s, type: v }))} options={[{ value: 'pms', label: 'Scheduled (PMS) only' }, { value: 'repair', label: 'Repairs only' }]} all="Scheduled and repairs" />
        <Select label="Assigned to" value={f.tech} onChange={v => setF(s => ({ ...s, tech: v }))} options={techs} all="Anyone" />
      </FilterBar>
      <Showing what={periodText} extra={<> for {propName}. Compared with {prevLabel} ({describePrev(P.period, r)}).</>} />

      <div style={{ display: 'grid', gridTemplateColumns: 'repeat(auto-fit, minmax(220px, 1fr))', gap: 12 }}>
        <Stat label="Overdue" value={nf(overdue.length)} warn={overdue.length > 0}>
          <p className="delta">{overdue.length ? 'Past their due date, not done' : 'Nothing overdue'}</p>
          {overdue.length > 0 && <button className="lnk no-print" style={{ marginTop: 10, fontSize: 14 }} onClick={() => document.getElementById('rpt-overdue')?.scrollIntoView({ behavior: 'smooth' })}>Do these first →</button>}
        </Stat>
        <Stat label={`Due ${P.period === 'today' ? 'today' : 'in this period'}`} value={nf(due.length)}>
          <p className="delta">{nf(done.length)} done · {nf(due.length - done.length)} still to do</p>
          <div style={{ marginTop: 10, height: 8, borderRadius: 4, background: C.track, overflow: 'hidden' }}><div style={{ width: `${due.length ? (done.length / due.length) * 100 : 0}%`, height: '100%', background: C.accent }} /></div>
        </Stat>
        <Stat label="Completed on time" value={done.length ? `${onTime.length} of ${done.length}` : '—'}>
          <p className="delta" style={{ color: rate != null && ratePrev != null && rate > ratePrev ? C.accent : C.muted }}>{rate == null ? 'Nothing completed yet' : `${rate}%${ratePrev == null ? '' : rate === ratePrev ? ` · same as ${prevLabel}` : ` · ${rate > ratePrev ? '▲' : '▼'} from ${ratePrev}% ${prevLabel}`}`}</p>
          <p className="lbl" style={{ marginTop: 8 }}>Done on or before the due date.</p>
        </Stat>
        <Stat label="Cost so far" value={peso(cost)}><p className="delta">{parts ? `Parts ${peso(parts)} of that` : 'Parts and outside service'}</p><p className="lbl" style={{ marginTop: 8 }}>Completed jobs in this period. Staff time not included.</p></Stat>
      </div>

      <TableCard id="rpt-overdue" title="Overdue — do these first" count={overdue.length}
        columns={[
          { h: 'Asset', cell: m => <><button className="lnk" onClick={() => openAsset(m.asset_code)}>{m.asset_code}</button> · {m.asset_name}</> },
          { h: 'Task', cell: task, style: { whiteSpace: 'normal', minWidth: 160 } },
          { h: 'Was due', cell: m => fmt(m.scheduled_date) },
          { h: 'Late by', cell: m => { const d = daysBetween(m.scheduled_date, r.today); return `${d} day${d === 1 ? '' : 's'}` }, style: { color: C.warn, fontWeight: 600 } },
          { h: 'Location', cell: m => m.actual_location || m.registered_location || '—' },
          { h: 'Assigned to', cell: m => m.technician || '—' },
          { h: '', cell: () => <button className="lnk no-print" onClick={() => go('maintenance', { status: 'OVERDUE' })}>Mark done →</button> },
        ]} rows={overdue} first={8} empty="Nothing is overdue." footNote="Overdue items stay at the top until marked done in Maintenance (PMS)." />

      <div style={{ display: 'flex', flexWrap: 'wrap', gap: 12 }}>
        <section className="card" style={{ flex: '1 1 420px', padding: 20, display: 'flex', flexDirection: 'column', gap: 12, minWidth: 0 }}>
          <h2>Coming up in the next 14 days</h2>
          {upcoming.length ? (
            <div style={{ display: 'flex', flexDirection: 'column' }}>
              {upcoming.slice(0, 8).map(m => (
                <div key={m.id} style={{ display: 'flex', justifyContent: 'space-between', gap: 12, padding: '10px 0', borderBottom: '1px solid #EFECE7', fontSize: 14 }}>
                  <span><strong>{fmt(m.scheduled_date, { month: 'short', day: 'numeric' })}</strong> · {m.maintenance_type || 'Maintenance'}, {m.asset_name}</span>
                  <span style={{ color: C.muted, whiteSpace: 'nowrap' }}>{m.technician || 'Unassigned'}</span>
                </div>
              ))}
            </div>
          ) : <p className="lbl">Nothing scheduled in the next 14 days.</p>}
          <button className="lnk no-print" style={{ fontSize: 14 }} onClick={() => go('maintenance')}>See full schedule →</button>
        </section>
        <section className="card" style={{ flex: '1 1 420px', padding: 20, display: 'flex', flexDirection: 'column', gap: 14, minWidth: 0 }}>
          <h2>Maintenance jobs by category</h2>
          <p className="lbl">{P.period === 'today' ? 'Today' : 'This period'}, all jobs ({nf(jobs.length)})</p>
          <HBars rows={byCat} />
        </section>
      </div>
    </>
  )
}

// ============================================================ DISPOSALS
function Disposals({ ctx, exporter }) {
  const { data, lookups, currentPropertyId, propName, openAsset } = ctx
  const P = usePeriod('year', 90)
  const [f, setF] = useState({ category: '', reason: '' })
  const r = rangeOf(P.period, P.custom)
  const prevLabel = P.period === 'year' ? String(parse(r.pFrom).getFullYear()) : PERIODS[P.period].prev
  const catOf = useMemo(() => Object.fromEntries(data.assets.map(a => [a.id, a.category])), [data.assets])
  const base = data.disposals.filter(x => (currentPropertyId === 'all' || x.property_id === currentPropertyId) && (!f.category || catOf[x.asset_id] === f.category) && (!f.reason || x.disposal_reason === f.reason))
  const inP = base.filter(x => inRange(x.disposal_date, r.from, r.to))
  const inPrev = base.filter(x => inRange(x.disposal_date, r.pFrom, r.pTo))
  const qty = (l) => l.reduce((s, x) => s + Number(x.qty || 0), 0)
  const amount = (l) => l.reduce((s, x) => s + Number(x.amount || 0), 0)
  const reasons = Object.entries(inP.reduce((o, x) => { const k = x.disposal_reason || 'Not given'; o[k] = (o[k] || 0) + Number(x.qty || 0); return o }, {}))
    .map(([label, value]) => ({ label, value, color: /lost|stolen/i.test(label) ? C.warn : C.accent })).sort((a, b) => b.value - a.value)
  const lost = inP.filter(x => /lost|stolen/i.test(x.disposal_reason || ''))
  const len = daysBetween(r.from, r.to) + 1
  const byMonth = len > 62
  const buckets = []
  if (byMonth) {
    for (let d = parse(r.from); isoOf(d) <= r.to; d.setMonth(d.getMonth() + 1, 1)) { const k = isoOf(d).slice(0, 7); buckets.push({ key: k, value: qty(inP.filter(x => x.disposal_date.slice(0, 7) === k)) }) }
  } else {
    for (let d = r.from; d <= r.to; d = addDays(d, 1)) buckets.push({ key: d, value: qty(inP.filter(x => x.disposal_date === d)) })
  }
  const thisMonth = r.today.slice(0, 7)
  const periodText = `Disposals · ${describeRange(P.period, r)}`
  const filters = filterText([['Property', propName], ['Category', f.category], ['Reason', f.reason]])
  const list = [...inP].sort((a, b) => b.disposal_date.localeCompare(a.disposal_date) || b.id - a.id)
  const rowsOut = list.map(x => ({ Date: x.disposal_date, 'Asset ID': x.asset_code, Asset: x.asset_name, Property: x.property_name, Category: catOf[x.asset_id] || '', Reason: x.disposal_reason || '', Qty: Number(x.qty), 'Unit cost': Number(x.unit_cost || 0), Cost: Number(x.amount || 0), Remarks: x.remarks || '', 'Logged by': x.logged_by_name || '' }))
  exporter.current = {
    excel: () => exportExcel(`Report_Disposals_${r.from}_${r.to}`, { report: 'Disposals', period: periodText, filters },
      [['Pieces disposed', qty(inP)], [`Pieces disposed (${prevLabel})`, qty(inPrev)], ['Disposal entries', inP.length], ['Original cost written off', amount(inP)], ['Lost or stolen (pieces)', qty(lost)]],
      [{ name: 'Disposal log', rows: rowsOut }, { name: 'Reasons', rows: reasons.map(x => ({ Reason: x.label, Pieces: x.value })) }]),
    csv: () => exportCsv(`Report_Disposals_${r.from}_${r.to}`, { report: 'Disposals', period: periodText, filters }, rowsOut),
  }
  return (
    <>
      <FilterBar onReset={() => { setF({ category: '', reason: '' }); P.setPeriod('year') }}>
        <PeriodPicker options={['month', 'quarter', 'year', 'custom']} {...P} />
        {ctx.propSelect}
        <Select label="Category" value={f.category} onChange={v => setF(s => ({ ...s, category: v }))} options={(lookups?.categories || []).map(c => c.name)} all="All categories" />
        <Select label="Reason" value={f.reason} onChange={v => setF(s => ({ ...s, reason: v }))} options={(lookups?.disposal_reasons || []).map(c => c.name)} all="All reasons" />
      </FilterBar>
      <Showing what={periodText} extra={<> for {propName}. Longer periods suit disposals because they happen rarely.</>} />

      <div style={{ display: 'grid', gridTemplateColumns: 'repeat(auto-fit, minmax(220px, 1fr))', gap: 12 }}>
        <Stat label="Assets disposed" value={nf(qty(inP))}><Delta now={qty(inP)} prev={qty(inPrev)} prevLabel={prevLabel} unit=" pcs" /><p className="lbl" style={{ marginTop: 8 }}>Pieces removed from use, in {nf(inP.length)} {inP.length === 1 ? 'entry' : 'entries'}.</p></Stat>
        <Stat label="Original cost written off" value={peso(amount(inP))}><p className="delta">Purchase cost of the disposed pieces</p><p className="lbl" style={{ marginTop: 8 }}>For accounting / finance.</p></Stat>
        <Stat label="Most common reason" value={reasons[0] ? reasons[0].label : '—'}><p className="delta">{reasons[0] ? `${nf(reasons[0].value)} of ${nf(qty(inP))} pieces` : 'No disposals'}</p></Stat>
        <Stat label="Lost or stolen" value={nf(qty(lost))} warn={qty(lost) > 0}><p className="delta">{qty(lost) ? 'Check the physical count that found them missing' : 'None this period'}</p></Stat>
      </div>

      <div style={{ display: 'flex', flexWrap: 'wrap', gap: 12 }}>
        <section className="card" style={{ flex: '2 1 520px', padding: 20, minWidth: 0 }}>
          <h2>Disposals per {byMonth ? 'month' : 'day'}</h2>
          <p className="lbl" style={{ marginTop: 4 }}>Pieces disposed{byMonth && r.to === r.today ? ` · ${parse(r.today).toLocaleDateString('en-US', { month: 'long' })} is month to date` : ''}</p>
          <Bars data={buckets} height={150} dim={b => byMonth && b.key === thisMonth && r.to === r.today}
            ariaLabel={`Disposals per ${byMonth ? 'month' : 'day'}: ${buckets.map(b => `${b.key} ${b.value}`).join(', ')}`}
            labelOf={b => byMonth ? parse(`${b.key}-01`).toLocaleDateString('en-US', { month: 'short' }) : String(parse(b.key).getDate())} />
        </section>
        <section className="card" style={{ flex: '1 1 320px', padding: 20, display: 'flex', flexDirection: 'column', gap: 12 }}>
          <h2>Why assets were disposed</h2>
          <HBars rows={reasons} total={qty(inP)} />
        </section>
      </div>

      <TableCard title="Disposal log" count={list.length} columns={[
        { h: 'Date', cell: x => fmt(x.disposal_date) },
        { h: 'Asset', cell: x => <><button className="lnk" onClick={() => openAsset(x.asset_code)}>{x.asset_code}</button> · {x.asset_name}</> },
        { h: 'Reason', cell: x => x.disposal_reason || '—' },
        { h: 'Qty', cell: x => nf(x.qty) },
        { h: 'Cost', cell: x => peso(x.amount) },
        { h: 'Remarks', cell: x => x.remarks || '—', style: { whiteSpace: 'normal', minWidth: 160 } },
        { h: 'Logged by', cell: x => x.logged_by_name || '—' },
      ]} rows={list} first={10} empty="No disposals in this period." />
    </>
  )
}

// ============================================================ PHYSICAL COUNT
function Count({ ctx, exporter }) {
  const { data, currentPropertyId, propName, openAsset, go } = ctx
  const P = usePeriod('month')
  const [f, setF] = useState({ location: '', result: '' })
  const r = rangeOf(P.period, P.custom)
  const scope = (x) => currentPropertyId === 'all' || x.property_id === currentPropertyId
  const expected = data.assets.filter(a => scope(a) && !GONE.includes(a.status) && Number(a.remaining_qty ?? a.registered_qty ?? 1) > 0 && (!f.location || placeOf(a) === f.location))
  const expIds = new Set(expected.map(a => a.id))
  // latest count of each asset in the period
  const latest = {}
  data.counts.filter(c => expIds.has(c.asset_id) && inRange(c.inventory_date, r.from, r.to))
    .forEach(c => { const p = latest[c.asset_id]; if (!p || c.inventory_date > p.inventory_date || (c.inventory_date === p.inventory_date && c.id > p.id)) latest[c.asset_id] = c })
  const resultOf = (c) => {
    const sys = c.previous_location || c.registered_location
    if (c.actual_qty != null && c.registered_qty != null && Number(c.actual_qty) !== Number(c.registered_qty)) return 'Quantity different'
    if (c.actual_location && sys && c.actual_location !== sys) return 'Wrong location'
    if (POOR.includes(c.condition)) return 'Poor condition'
    return 'Matched'
  }
  const checked = Object.values(latest).map(c => ({ ...c, result: resultOf(c) }))
  const n = (t) => checked.filter(c => c.result === t).length
  const notYet = expected.length - checked.length
  const parts = [
    { label: 'Matched', value: n('Matched'), color: C.accent },
    { label: 'Wrong location', value: n('Wrong location'), color: C.amber },
    { label: 'Poor condition', value: n('Poor condition'), color: C.rust },
    { label: 'Quantity different', value: n('Quantity different'), color: C.warn },
    { label: 'Not yet counted', value: notYet, color: C.track },
  ]
  const review = checked.filter(c => c.result !== 'Matched')
  const shownReview = review.filter(c => f.result !== 'matched').sort((a, b) => b.inventory_date.localeCompare(a.inventory_date))
  const matchedList = checked.filter(c => c.result === 'Matched')
  const tableRows = f.result === 'matched' ? matchedList : shownReview
  const byLoc = Object.values(expected.reduce((o, a) => {
    const k = placeOf(a) || 'No location'
    o[k] = o[k] || { loc: k, exp: 0, chk: 0, rev: 0 }
    o[k].exp++
    const c = latest[a.id]
    if (c) { o[k].chk++; if (resultOf(c) !== 'Matched') o[k].rev++ }
    return o
  }, {})).sort((a, b) => b.exp - a.exp)
  const pctDone = expected.length ? Math.round((checked.length / expected.length) * 100) : 0
  const locs = [...new Set(data.assets.filter(scope).map(placeOf).filter(Boolean))].sort()
  const sysSays = (c) => (c.result === 'Quantity different' ? `${nf(c.registered_qty)} pcs` : c.result === 'Poor condition' ? 'Recorded condition' : (c.previous_location || c.registered_location || '—'))
  const found = (c) => (c.result === 'Quantity different' ? (Number(c.actual_qty) === 0 ? 'Not found' : `${nf(c.actual_qty)} pcs`) : c.result === 'Poor condition' ? c.condition : (c.actual_location || '—'))
  const periodText = `Physical count · ${describeRange(P.period, r)}`
  const filters = filterText([['Property', propName], ['Location', f.location], ['Result', f.result === 'matched' ? 'Matched' : f.result === 'review' ? 'Needs review' : '']])
  const rowsOut = checked.map(c => ({ Date: c.inventory_date, 'Asset ID': c.asset_code, Asset: c.asset_name, Result: c.result, 'System says': sysSays(c), 'Count found': found(c), 'Registered qty': Number(c.registered_qty), 'Counted qty': c.actual_qty == null ? '' : Number(c.actual_qty), Condition: c.condition || '', 'Counted by': c.verified_by || '', Remarks: c.remarks || '' }))
  exporter.current = {
    excel: () => exportExcel(`Report_PhysicalCount_${r.from}_${r.to}`, { report: 'Physical count', period: periodText, filters },
      [['Assets expected', expected.length], ['Checked', checked.length], ['Progress', `${pctDone}%`], ...parts.map(p => [p.label, p.value])],
      [{ name: 'Counted', rows: rowsOut }, { name: 'By location', rows: byLoc.map(l => ({ Location: l.loc, Expected: l.exp, Checked: l.chk, 'Needs review': l.rev, Status: l.chk === 0 ? 'Not started' : l.chk >= l.exp ? 'Done' : 'In progress' })) },
        { name: 'Not yet counted', rows: expected.filter(a => !latest[a.id]).map(a => ({ 'Asset ID': a.asset_code, Asset: a.asset_name, Location: placeOf(a) })) }]),
    csv: () => exportCsv(`Report_PhysicalCount_${r.from}_${r.to}`, { report: 'Physical count', period: periodText, filters }, rowsOut),
  }
  const step = (c) => c.result === 'Wrong location' ? <button className="lnk" onClick={() => openAsset(c.asset_code)}>Update location</button>
    : c.result === 'Poor condition' ? <button className="lnk" onClick={() => go('maintenance')}>Send to maintenance</button>
      : c.result === 'Quantity different' ? <button className="lnk" onClick={() => go('physical')}>Recount</button> : '—'
  return (
    <>
      <FilterBar onReset={() => { setF({ location: '', result: '' }); P.setPeriod('month') }}>
        <PeriodPicker options={['week', 'month', 'quarter', 'custom']} {...P} />
        {ctx.propSelect}
        <Select label="Location" value={f.location} onChange={v => setF(s => ({ ...s, location: v }))} options={locs} all="All locations" />
        <Select label="Result" value={f.result} onChange={v => setF(s => ({ ...s, result: v }))} options={[{ value: 'review', label: 'Needs review' }, { value: 'matched', label: 'Matched' }]} all="All results" />
      </FilterBar>
      <Showing what={periodText} extra={<> for {propName}. Each asset’s latest count in the period is used.</>} />

      <section className="card" style={{ padding: 20, display: 'flex', flexDirection: 'column', gap: 14 }}>
        <div style={{ display: 'flex', justifyContent: 'space-between', flexWrap: 'wrap', gap: 8, alignItems: 'baseline' }}>
          <h2>Progress: {nf(checked.length)} of {nf(expected.length)} assets checked ({pctDone}%)</h2>
          <span className="lbl">{nf(notYet)} not yet counted</span>
        </div>
        <Stack parts={parts} height={18} />
        <Legend parts={parts} />
      </section>

      <div style={{ display: 'grid', gridTemplateColumns: 'repeat(auto-fit, minmax(220px, 1fr))', gap: 12 }}>
        <Stat label="Matched" value={nf(n('Matched'))}><p className="lbl" style={{ marginTop: 8 }}>Found where the system says, in the right quantity and condition.</p></Stat>
        <Stat label="Wrong location" value={nf(n('Wrong location'))}><p className="lbl" style={{ marginTop: 8 }}>Found, but somewhere else. Update the location or move it back.</p></Stat>
        <Stat label="Poor condition" value={nf(n('Poor condition'))}><p className="lbl" style={{ marginTop: 8 }}>Counted as damaged, poor or for repair.</p></Stat>
        <Stat label="Quantity different" value={nf(n('Quantity different'))} warn={n('Quantity different') > 0}><p className="lbl" style={{ marginTop: 8 }}>Fewer or more pieces than the system record. Search before marking missing.</p></Stat>
      </div>

      <TableCard title={f.result === 'matched' ? 'Matched' : 'Needs review'} count={tableRows.length} columns={[
        { h: 'Asset', cell: c => <><button className="lnk" onClick={() => openAsset(c.asset_code)}>{c.asset_code}</button> · {c.asset_name}</> },
        { h: 'Result', cell: c => <Pill text={c.result} /> },
        { h: 'System says', cell: sysSays },
        { h: 'Count found', cell: found },
        { h: 'Counted', cell: c => fmt(c.inventory_date) },
        { h: 'Counted by', cell: c => c.verified_by || '—' },
        { h: 'Next step', cell: step },
      ]} rows={tableRows} first={10} empty={f.result === 'matched' ? 'No matched counts in this period.' : 'Nothing needs review.'} />

      <TableCard title="Progress by location" columns={[
        { h: 'Location', cell: l => l.loc },
        { h: 'Expected', cell: l => nf(l.exp) },
        { h: 'Checked', cell: l => nf(l.chk) },
        { h: 'Progress', thStyle: { width: '36%' }, cell: l => <div style={{ height: 8, borderRadius: 4, background: C.track }}><div style={{ width: `${(l.chk / l.exp) * 100}%`, height: '100%', borderRadius: 4, background: C.accent }} /></div> },
        { h: 'Needs review', cell: l => (l.chk ? nf(l.rev) : '—') },
        { h: 'Status', cell: l => (l.chk === 0 ? <span style={{ color: C.muted }}>Not started</span> : l.chk >= l.exp ? 'Done' : 'In progress') },
      ]} rows={byLoc} first={12} empty="No assets to count for these filters." />
    </>
  )
}
