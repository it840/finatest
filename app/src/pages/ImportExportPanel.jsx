import React, { useState, useRef } from 'react'
import Papa from 'papaparse'
import * as XLSX from 'xlsx'
import { supabase } from '../lib/supabase'

const ASSET_IMPORT_COLUMNS = [
  'asset_code', 'asset_name', 'asset_number', 'category', 'sub_category', 'brand', 'model', 'serial_number',
  'location', 'department', 'assigned_to', 'status', 'condition', 'acquisition_date',
  'acquisition_type', 'purchase_cost', 'supplier', 'warranty_start', 'warranty_expiry',
  'last_maintenance', 'maintenance_frequency_days', 'useful_life_years', 'disposal_date',
  'disposal_reason', 'remarks', 'registered_qty', 'disposal_qty', 'picture',
]
// "picture" is not a database column: it becomes the asset's photo_url. It can hold a web link to the
// picture (https://…) or the file name of a picture chosen with "Add pictures" (e.g. chair-01.jpg).
const IMAGE_TYPES = /\.(jpe?g|png|webp|gif|heic|heif)$/i

function downloadBlob(filename, blob) {
  const url = URL.createObjectURL(blob)
  const a = document.createElement('a')
  a.href = url
  a.download = filename
  document.body.appendChild(a)
  a.click()
  a.remove()
  URL.revokeObjectURL(url)
}

function downloadCsv(filename, rows, columns) {
  downloadBlob(filename, new Blob([Papa.unparse(rows, columns ? { columns } : undefined)], { type: 'text/csv;charset=utf-8;' }))
}

function downloadXlsx(filename, rows, sheetName = 'Sheet1') {
  const ws = XLSX.utils.json_to_sheet(rows)
  const wb = XLSX.utils.book_new()
  XLSX.utils.book_append_sheet(wb, ws, sheetName)
  const buf = XLSX.write(wb, { bookType: 'xlsx', type: 'array' })
  downloadBlob(filename, new Blob([buf], { type: 'application/octet-stream' }))
}

// Parses CSV or XLSX/XLS into an array of plain row objects, using the first sheet for Excel files.
function parseSpreadsheet(file) {
  const isExcel = /\.(xlsx|xls)$/i.test(file.name)
  if (!isExcel) {
    return new Promise((resolve, reject) => {
      Papa.parse(file, {
        header: true,
        skipEmptyLines: true,
        complete: (res) => resolve(res.data),
        error: reject,
      })
    })
  }
  return file.arrayBuffer().then(buf => {
    const wb = XLSX.read(buf, { type: 'array', cellDates: true })
    const sheet = wb.Sheets[wb.SheetNames[0]]
    return XLSX.utils.sheet_to_json(sheet, { defval: '', raw: false })
  })
}

function ExportBlock({ title, description, table, filename }) {
  const [busy, setBusy] = useState('')
  const run = async (format) => {
    setBusy(format)
    const { data, error } = await supabase.from(table).select('*')
    setBusy('')
    if (error) { alert(error.message); return }
    if (format === 'csv') downloadCsv(`${filename}.csv`, data || [])
    else downloadXlsx(`${filename}.xlsx`, data || [], title)
  }
  return (
    <div className="border border-hairline bg-surface rounded p-4">
      <h3 className="font-medium text-sm mb-1">{title}</h3>
      <p className="text-xs text-muted mb-3">{description}</p>
      <div className="flex gap-2">
        <button onClick={() => run('csv')} disabled={!!busy} className="px-3 py-2 text-sm bg-theme-accent text-white rounded hover:bg-theme-accent/90 disabled:opacity-50">
          {busy === 'csv' ? 'Exporting…' : 'Export CSV'}
        </button>
        <button onClick={() => run('xlsx')} disabled={!!busy} className="px-3 py-2 text-sm border border-hairline rounded hover:bg-hairline/20 disabled:opacity-50">
          {busy === 'xlsx' ? 'Exporting…' : 'Export Excel'}
        </button>
      </div>
    </div>
  )
}

function ImportBlock() {
  const [busy, setBusy] = useState(false)
  const [result, setResult] = useState(null)
  const [error, setError] = useState('')
  const inputRef = useRef(null)
  const picRef = useRef(null)
  const [pictures, setPictures] = useState([])      // picture files chosen to go with the sheet

  const downloadTemplate = (format) => {
    const sample = {
      asset_code: '', asset_name: 'Sample Chair', asset_number: 'VBR-SC-001', category: '🪑 Furniture', sub_category: 'Office Chair',
      brand: '', model: '', serial_number: '', location: 'Warehouse', department: 'Procurement',
      assigned_to: '', status: 'Active', condition: 'Good', acquisition_date: '2026-01-01',
      acquisition_type: 'Purchase', purchase_cost: 5000, supplier: '', warranty_start: '',
      warranty_expiry: '', last_maintenance: '', maintenance_frequency_days: '', useful_life_years: 5,
      disposal_date: '', disposal_reason: '', remarks: '', registered_qty: 1, disposal_qty: 0,
      picture: 'sample-chair.jpg',
    }
    if (format === 'xlsx') downloadXlsx('asset_import_template.xlsx', [sample], 'Assets')
    else downloadCsv('asset_import_template.csv', [sample], ASSET_IMPORT_COLUMNS)
  }

  const onFile = async (e) => {
    const file = e.target.files?.[0]
    if (!file) return
    setBusy(true); setError(''); setResult(null)
    try {
      const rawRows = await parseSpreadsheet(file)

      // picture files chosen with "Add pictures", by lower-case file name
      const byName = Object.fromEntries(pictures.map(f => [f.name.trim().toLowerCase(), f]))
      const uploaded = {}
      const missing = []
      const pictureUrl = async (value) => {
        const v = String(value || '').trim()
        if (!v) return null
        if (/^https?:\/\//i.test(v)) return v                                  // a web link: use as is
        const key = v.split(/[\\/]/).pop().toLowerCase()                       // a file name (folders ignored)
        const file = byName[key] || byName[`${key}.jpg`] || byName[`${key}.jpeg`] || byName[`${key}.png`]
        if (!file) { missing.push(v); return null }
        if (uploaded[file.name]) return uploaded[file.name]
        const path = `${Date.now()}-${file.name.replace(/[^a-zA-Z0-9._-]/g, '_')}`
        const { error: upErr } = await supabase.storage.from('asset-photos').upload(path, file, { upsert: true })
        if (upErr) throw new Error(`Picture "${file.name}" could not be uploaded: ${upErr.message}`)
        uploaded[file.name] = supabase.storage.from('asset-photos').getPublicUrl(path).data.publicUrl
        return uploaded[file.name]
      }
      // accept "Picture", "picture", "Photo" or "photo_url" as the picture column
      const picOf = (r) => r.picture ?? r.Picture ?? r.PICTURE ?? r.photo ?? r.Photo ?? r.photo_url ?? ''

      const rows = rawRows.map(r => {
        const row = {}
        ASSET_IMPORT_COLUMNS.filter(c => c !== 'picture').forEach(col => {
          let v = r[col]
          if (v === undefined || v === '') { row[col] = null; return }
          if (['purchase_cost', 'maintenance_frequency_days', 'useful_life_years', 'registered_qty', 'disposal_qty'].includes(col)) {
            row[col] = Number(v)
          } else {
            row[col] = v
          }
        })
        if (!row.asset_code) delete row.asset_code // let DB auto-generate
        row.__picture = picOf(r)
        return row
      }).filter(r => r.asset_name)

      setResult('Uploading pictures…')
      for (const row of rows) {
        const url = await pictureUrl(row.__picture)
        if (url) row.photo_url = url
        delete row.__picture
      }

      if (rows.length === 0) throw new Error('No valid rows found. Make sure the file has an "asset_name" column with values.')

      const withCode = rows.filter(r => r.asset_code)
      const withoutCode = rows.filter(r => !r.asset_code)

      let upserted = 0, inserted = 0
      if (withCode.length) {
        const { error } = await supabase.from('assets').upsert(withCode, { onConflict: 'asset_code' }).select('id')
        if (error) throw error
        upserted = withCode.length
      }
      if (withoutCode.length) {
        const { error } = await supabase.from('assets').insert(withoutCode).select('id')
        if (error) throw error
        inserted = withoutCode.length
      }
      const withPic = rows.filter(r => r.photo_url).length
      setResult(`Imported ${upserted + inserted} rows (${upserted} matched by Asset ID, ${inserted} new). ${withPic} with a picture.`
        + (missing.length ? ` Picture not found for: ${[...new Set(missing)].join(', ')} — add those files with "Add pictures" and import again.` : ''))
    } catch (err) {
      setError(err.message || 'Import failed.')
    } finally {
      setBusy(false)
      if (inputRef.current) inputRef.current.value = ''
      setPictures([]); if (picRef.current) picRef.current.value = ''
    }
  }

  return (
    <div className="border border-hairline bg-surface rounded p-4">
      <h3 className="font-medium text-sm mb-1">Import Assets</h3>
      <p className="text-xs text-muted mb-3">
        Upload a CSV, XLSX, or XLS file with an <code>asset_name</code> column at minimum. Rows with a matching <code>asset_code</code> update
        the existing asset; rows without one are added as new assets. Works with files from Excel, Google Sheets, or Numbers.
      </p>
      <p className="text-xs text-muted mb-3">
        <b>Pictures:</b> in the <code>picture</code> column, type the picture’s file name (e.g. <code>chair-01.jpg</code>) or a web link
        (https://…). For file names, click <b>Add pictures</b> first and select those picture files, then <b>Choose File</b> for the sheet.
        Pictures pasted inside Excel cells can’t be read — use file names instead.
      </p>
      <div className="flex items-center gap-3 mb-2 flex-wrap">
        <button onClick={() => picRef.current?.click()} disabled={busy} type="button"
          className="px-3 py-2 text-sm border border-hairline rounded hover:bg-hairline/20 disabled:opacity-50">
          {pictures.length ? `${pictures.length} picture${pictures.length === 1 ? '' : 's'} added` : 'Add pictures'}
        </button>
        <button onClick={() => inputRef.current?.click()} disabled={busy}
          className="px-3 py-2 text-sm bg-theme-accent text-white rounded hover:bg-theme-accent/90 disabled:opacity-50">
          {busy ? 'Importing…' : 'Choose File'}
        </button>
        <button onClick={() => downloadTemplate('csv')} type="button" className="text-sm text-theme-accent underline">
          CSV template
        </button>
        <button onClick={() => downloadTemplate('xlsx')} type="button" className="text-sm text-theme-accent underline">
          Excel template
        </button>
        <input ref={inputRef} type="file" accept=".csv,.xlsx,.xls" onChange={onFile} className="hidden" />
        <input ref={picRef} type="file" accept="image/*" multiple className="hidden" aria-label="Add pictures"
          onChange={e => setPictures([...(e.target.files || [])].filter(f => IMAGE_TYPES.test(f.name) || f.type.startsWith('image/')))} />
      </div>
      {result && <div className="text-sm text-success mt-2">{result}</div>}
      {error && <div className="text-sm text-danger mt-2">{error}</div>}
    </div>
  )
}

export default function ImportExportPanel() {
  return (
    <div className="space-y-6 max-w-3xl">
      <div>
        <h2 className="font-display text-lg mb-3">Export</h2>
        <div className="grid grid-cols-3 gap-4">
          <ExportBlock title="Asset Database" description="All assets with computed depreciation, current value, and maintenance fields."
            table="assets_computed" filename="asset_database" />
          <ExportBlock title="Physical Inventory" description="Every physical count logged, with discrepancy results."
            table="physical_inventory_computed" filename="physical_inventory" />
          <ExportBlock title="Movement Log" description="Every recorded asset transfer, assignment, and return."
            table="movement_log_computed" filename="movement_log" />
        </div>
      </div>
      <div>
        <h2 className="font-display text-lg mb-3">Import</h2>
        <ImportBlock />
      </div>
    </div>
  )
}
