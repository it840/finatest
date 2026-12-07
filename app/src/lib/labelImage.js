// Label image for download (PNG / PDF) and the black-only logo used on printed labels.
import QRCode from 'qrcode'
import { labelLayout, assetLink } from './assetQr'

const loadImage = (src) => new Promise((resolve, reject) => {
  const img = new Image()
  img.crossOrigin = 'anonymous'
  img.onload = () => resolve(img)
  img.onerror = reject
  img.src = src
})

// Logo in black only (thermal label printers print black): every coloured or dark part becomes solid black,
// white and transparent parts become see-through (the white of the label). Returns a PNG data URL,
// or null if the image can't be read (then the printed label falls back to grey tones).
export async function blackLogo(url) {
  if (!url) return null
  try {
    const img = await loadImage(url)
    const c = document.createElement('canvas')
    c.width = img.naturalWidth; c.height = img.naturalHeight
    const ctx = c.getContext('2d')
    ctx.drawImage(img, 0, 0)
    const d = ctx.getImageData(0, 0, c.width, c.height)
    const px = d.data
    for (let i = 0; i < px.length; i += 4) {
      const a = px[i + 3]
      if (a < 10) continue
      const lum = 0.299 * px[i] + 0.587 * px[i + 1] + 0.114 * px[i + 2]
      if (lum >= 235) px[i + 3] = 0                       // white -> paper
      else { px[i] = 0; px[i + 1] = 0; px[i + 2] = 0 }    // any colour -> black
    }
    ctx.putImageData(d, 0, 0)
    return c.toDataURL('image/png')
  } catch {
    return null
  }
}

// The property's own logo, exactly as designed, only turned black: shrunk once to the exact number of
// printer dots it will occupy at 203 dpi (fits a box of wmm x hmm), and each dot is black where the original
// logo is dark and white where it isn't. No thickening or other changes to the design.
export async function thermalLogo(url, wmm, hmm, k = 8) {
  if (!url) return null
  try {
    const img = await loadImage(url)
    const r = Math.min((wmm * k) / img.naturalWidth, (hmm * k) / img.naturalHeight)
    const W = Math.max(1, Math.round(img.naturalWidth * r)), H = Math.max(1, Math.round(img.naturalHeight * r))
    const c = document.createElement('canvas'); c.width = W; c.height = H
    const ctx = c.getContext('2d')
    ctx.imageSmoothingEnabled = true; ctx.imageSmoothingQuality = 'high'
    ctx.drawImage(img, 0, 0, W, H)
    const d = ctx.getImageData(0, 0, W, H), px = d.data
    for (let i = 0; i < px.length; i += 4) {
      const lum = 0.299 * px[i] + 0.587 * px[i + 1] + 0.114 * px[i + 2]
      const cover = (px[i + 3] / 255) * (1 - lum / 255)      // how dark the original logo is at this dot
      px[i] = px[i + 1] = px[i + 2] = 0
      px[i + 3] = cover >= 0.5 ? 255 : 0
    }
    ctx.putImageData(d, 0, 0)
    return c.toDataURL('image/png')
  } catch {
    return null
  }
}

// --- drawing helpers -----------------------------------------------------------------------------------
// Split text into at most maxLines lines that fit maxW; a line that is cut ends with …
function wrap(ctx, text, maxW, maxLines) {
  const words = String(text || '').split(/\s+/).filter(Boolean)
  const lines = []
  let line = ''
  let cut = false
  for (let i = 0; i < words.length; i++) {
    const test = line ? `${line} ${words[i]}` : words[i]
    if (!line || ctx.measureText(test).width <= maxW) { line = test; continue }
    lines.push(line)
    line = words[i]
    if (lines.length === maxLines) { cut = true; line = ''; break }
  }
  if (line) lines.push(line)
  const fit = (s, ellipsis) => {
    let t = s
    while (t.length > 1 && ctx.measureText(t + (ellipsis ? '…' : '')).width > maxW) t = t.slice(0, -1)
    return t + (ellipsis ? '…' : '')
  }
  return lines.map((l, i) => {
    const tooWide = ctx.measureText(l).width > maxW
    const last = i === lines.length - 1
    return tooWide || (last && cut) ? fit(l, true) : l
  })
}

// Draws the finished label (one pixel per printer dot at 203 dpi) following the design measured in the Clabel
// app (see LABEL_TEMPLATE): QR at its measured place and size; text centred on the text column at the measured
// heights, in the measured point sizes (bold where the design is bold). Long lines shrink a little; a long name
// may use two lines (the note moves down). If text would overlap, it is reduced until nothing overlaps.
// The preview, Print and both downloads all use this one image, so they match exactly.
export async function renderLabelCanvas(asset, { logo = null, size, content = 'full', pxPerMm = 8, mono = true, textScale = 1 }) {
  const { w, h } = size
  const L = labelLayout(w, h)
  const k = pxPerMm
  const c = document.createElement('canvas')
  c.width = Math.round(w * k); c.height = Math.round(h * k)
  const ctx = c.getContext('2d')
  ctx.fillStyle = '#fff'; ctx.fillRect(0, 0, c.width, c.height)
  const FAM = 'Roboto, Arial, sans-serif'
  try { await Promise.all(['400', '700'].map(wt => document.fonts.load(`${wt} 20px Roboto`))) } catch { /* fallback fonts */ }
  const font = (bold, mm, fam = FAM) => `${bold ? 700 : 400} ${mm * k}px ${fam}`
  const width = (text, bold, mm, fam) => { ctx.font = font(bold, mm, fam); return ctx.measureText(text).width / k }

  // QR at its measured place and size
  const qr = QRCode.create(assetLink(asset), { errorCorrectionLevel: 'M' })   // link to the protected scan page
  const n = qr.modules.size
  const qx = L.qx * k, qy = L.qy * k, Q = L.qr * k
  ctx.fillStyle = '#000'
  for (let r = 0; r < n; r++) {
    for (let col = 0; col < n; col++) {
      if (!qr.modules.get(r, col)) continue
      const x1 = Math.round(qx + (col * Q) / n), x2 = Math.round(qx + ((col + 1) * Q) / n)
      const y1 = Math.round(qy + (r * Q) / n), y2 = Math.round(qy + ((r + 1) * Q) / n)
      ctx.fillRect(x1, y1, x2 - x1, y2 - y1)
    }
  }

  let logoImg = null
  if (logo) { try { logoImg = await loadImage(logo) } catch { logoImg = null } }

  // one line that fits the column: shrink a little if needed (down to minF), then trim with … as a last resort
  const oneLine = (text, base, bold, minF = 0.6) => {
    let sz = base
    while (width(text, bold, sz) > L.maxW && sz > base * minF) sz *= 0.97
    let t = text
    if (width(t, bold, sz) > L.maxW) { while (t.length > 1 && width(t + '…', bold, sz) > L.maxW) t = t.slice(0, -1); t += '…' }
    return { lines: [t], size: sz, bold, lh: sz * 1.15 }
  }

  // lines that fit the column at size sz (wrapping to at most maxLines); shrinks a little before cutting with …
  const fitLines = (text, base, bold, maxLines, minF = 0.7) => {
    let sz = base, lines
    for (;;) {
      ctx.font = font(bold, sz); lines = wrap(ctx, text, L.maxW * k, maxLines)
      if (sz <= base * minF || !lines.some(l => l.endsWith('…'))) break
      sz *= 0.95
    }
    return { lines, size: sz, bold, lh: sz * 1.12 }
  }
  const build = (sc, withNote, logoF = 1) => {
    const items = []
    items.push({ ...oneLine('Property of', L.of.size * sc, L.of.bold), gap: 0 })
    items.push({ ...fitLines(asset.property_name || 'Asset Registry System', L.prop.size * sc, L.prop.bold, 2), gap: 0.1 })
    if (logoImg) {
      const box = L.logo.size * logoF
      const r = Math.min(L.logo.maxW / logoImg.naturalWidth, box / logoImg.naturalHeight)
      items.push({ img: logoImg, w: logoImg.naturalWidth * r, h: logoImg.naturalHeight * r, gap: 1 })
    } else {
      // no logo: the Asset ID in large letters where the logo would be
      const fam = 'Oswald, "Arial Narrow", Impact, sans-serif'
      let sz = L.logo.size * 0.55 * sc * logoF
      while (width(asset.asset_code || '', true, sz, fam) > L.maxW && sz > 1) sz *= 0.95
      items.push({ lines: [asset.asset_code || ''], size: sz, bold: true, fam, lh: sz * 1.1, gap: 1 })
    }
    if (asset.asset_number) items.push({ ...oneLine(`Asset No. ${asset.asset_number}`, L.num.size * sc, L.num.bold, 0.7), gap: 1 })
    items.push({ ...fitLines(asset.asset_name || '', L.name.size * sc, L.name.bold, 2, 0.6), gap: 0.5 })
    if (withNote) items.push({ ...oneLine('Scan to look up. Do not remove.', L.note.size * sc, L.note.bold), gap: 1 })
    return items
  }
  const hOf = (it) => (it.img ? it.h : it.lines.length * it.lh)
  const need = (items) => items.reduce((s, it, i) => s + hOf(it) + (i ? it.gap : 0), 0)
  const room = L.bottom - L.top
  // the chosen text size if it fits; otherwise make the logo a little smaller, drop the note, then reduce the text
  let items = null, reduced = false
  for (let sc = textScale; sc >= 0.5 && !items; sc = Math.round((sc - 0.05) * 100) / 100) {
    for (const [withNote, logoF] of [[true, 1], [true, 0.8], [false, 1], [false, 0.75]]) {
      const it = build(sc, withNote, logoF)
      if (need(it) <= room) { items = it; reduced = sc < textScale || !withNote; break }
    }
  }
  if (!items) { items = build(0.5, false, 0.7); reduced = true }
  // spread the spare height evenly between the blocks (like the reference label), centred top to bottom
  const spare = Math.max(0, room - need(items))
  const extra = items.length > 1 ? Math.min(spare / (items.length - 1), 2.2 * L.sf) : 0
  let yTop = L.top + (spare - extra * (items.length - 1)) / 2
  items.forEach((it, i) => { if (i) yTop += it.gap + extra; it.y = yTop + hOf(it) / 2; yTop += hOf(it) })

  // draw, centred on the text column
  ctx.fillStyle = '#000'; ctx.textAlign = 'center'; ctx.textBaseline = 'middle'
  for (const it of items) {
    if (it.img) {
      ctx.imageSmoothingEnabled = false
      ctx.drawImage(it.img, (L.cx - it.w / 2) * k, (it.y - it.h / 2) * k, it.w * k, it.h * k)
      ctx.imageSmoothingEnabled = true
      continue
    }
    ctx.font = font(it.bold, it.size, it.fam)
    let y = it.y - (it.lines.length * it.lh) / 2 + it.lh / 2
    ctx.strokeStyle = '#000'; ctx.lineWidth = 0.45; ctx.lineJoin = 'round'   // thickens strokes slightly so small text doesn't break up
    for (const line of it.lines) { ctx.fillText(line, L.cx * k, y * k); ctx.strokeText(line, L.cx * k, y * k); y += it.lh }
  }

  if (mono) {
    const d = ctx.getImageData(0, 0, c.width, c.height), px = d.data
    for (let i = 0; i < px.length; i += 4) {
      const v = (px[i] * 0.299 + px[i + 1] * 0.587 + px[i + 2] * 0.114) < 190 ? 0 : 255
      px[i] = px[i + 1] = px[i + 2] = v; px[i + 3] = 255
    }
    ctx.putImageData(d, 0, 0)
  }
  c.reduced = reduced
  return c
}

// Writes the print resolution into a PNG (a pHYs chunk right after the header), so apps and printers that read
// it print the label at exactly its real size. pxPerMm 8 = 203 dpi (Clabel CT320B).
const CRC_TABLE = (() => { const t = new Uint32Array(256); for (let n = 0; n < 256; n++) { let c = n; for (let k = 0; k < 8; k++) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1; t[n] = c >>> 0 } return t })()
const crc32 = (bytes) => { let c = 0xffffffff; for (const b of bytes) c = CRC_TABLE[(c ^ b) & 0xff] ^ (c >>> 8); return (c ^ 0xffffffff) >>> 0 }
async function pngWithDpi(blob, pxPerMm) {
  const src = new Uint8Array(await blob.arrayBuffer())
  const ppm = Math.round(pxPerMm * 1000)                       // pixels per metre
  const chunk = new Uint8Array(21), dv = new DataView(chunk.buffer)
  dv.setUint32(0, 9)                                          // data length
  chunk.set([0x70, 0x48, 0x59, 0x73], 4)                      // 'pHYs'
  dv.setUint32(8, ppm); dv.setUint32(12, ppm); chunk[16] = 1  // x, y, unit = metre
  dv.setUint32(17, crc32(chunk.subarray(4, 17)))
  const ihdrEnd = 8 + 25                                      // signature + IHDR chunk
  const out = new Uint8Array(src.length + 21)
  out.set(src.subarray(0, ihdrEnd), 0); out.set(chunk, ihdrEnd); out.set(src.subarray(ihdrEnd), ihdrEnd + 21)
  return new Blob([out], { type: 'image/png' })
}

const fileBase = (asset, size) => `${(asset.asset_code || 'asset').replace(/[^\w-]+/g, '_')}_label_${size.w}x${size.h}mm`

function saveBlob(blob, name) {
  const a = document.createElement('a')
  a.href = URL.createObjectURL(blob)
  a.download = name
  document.body.appendChild(a); a.click(); a.remove()
  setTimeout(() => URL.revokeObjectURL(a.href), 2000)
}

// Writes the print resolution into a JPEG's JFIF header (dots per inch), so it prints at the real label size.
async function jpegWithDpi(blob, pxPerMm) {
  const b = new Uint8Array(await blob.arrayBuffer())
  const dpi = Math.round(pxPerMm * 25.4)
  // JFIF APP0: FF D8 FF E0 <len> 'JFIF\0' <ver 2 bytes> <units> <Xdensity 2> <Ydensity 2>
  if (b[2] === 0xFF && b[3] === 0xE0 && String.fromCharCode(...b.slice(6, 10)) === 'JFIF') {
    b[13] = 1                                   // units: dots per inch
    b[14] = dpi >> 8; b[15] = dpi & 0xFF
    b[16] = dpi >> 8; b[17] = dpi & 0xFF
  }
  return new Blob([b], { type: 'image/jpeg' })
}

// Downloads the label as a PNG or JPEG image (203 dpi, black and white, one pixel per printer dot) or a PDF
// whose page is exactly the label size
export async function downloadLabel(asset, { logo, size, content, textScale = 1, pxPerMm = 8 }, format = 'pdf') {
  const canvas = await renderLabelCanvas(asset, { logo, size, content, textScale, pxPerMm })
  if (format === 'png') {
    const blob = await pngWithDpi(await new Promise(res => canvas.toBlob(res, 'image/png')), pxPerMm)
    saveBlob(blob, `${fileBase(asset, size)}.png`)
    return
  }
  if (format === 'jpeg') {
    // best quality, so the QR squares and text keep sharp edges
    const blob = await jpegWithDpi(await new Promise(res => canvas.toBlob(res, 'image/jpeg', 1)), pxPerMm)
    saveBlob(blob, `${fileBase(asset, size)}.jpg`)
    return
  }
  const { jsPDF } = await import('jspdf')
  const pdf = new jsPDF({ orientation: size.w >= size.h ? 'landscape' : 'portrait', unit: 'mm', format: [size.w, size.h] })
  pdf.addImage(canvas.toDataURL('image/png'), 'PNG', 0, 0, size.w, size.h)
  saveBlob(pdf.output('blob'), `${fileBase(asset, size)}.pdf`)
}
