// @ts-check
import { buildExport, collectNative, exportFile } from './export.mjs'

/**
 * @typedef {import('./export.mjs').Item} Item
 * @typedef {import('./export.mjs').Language} Language
 * @typedef {ReturnType<typeof exportFile>} ReportFile
 * @typedef {{language: Language, ref: import('./export.mjs').SessionRef,
 *   imported: {rows: Item['record'][], details: Map<string, Item>} | null}} Source
 * @typedef {{exportDialog: HTMLDialogElement, exportBody: HTMLElement, exportScope: HTMLElement,
 *   previewBox: HTMLDetailsElement, exportPreview: HTMLElement, includeDetails: HTMLInputElement,
 *   exportContent: HTMLElement, exportStatus: HTMLElement, retryExport: HTMLButtonElement,
 *   closeExport: HTMLButtonElement, saveExport: HTMLButtonElement}} Controls
 */

/** In Orca only the host save dialog can write the file.
 * @param {ReportFile} file Data prepared before the click.
 */
function save(file) {
  if (window.orca) {
    if (!window.orca.files) throw new Error('Desktop save dialog unavailable')
    return window.orca.files.saveAs(file)
  }
  const link = document.createElement('a')
  link.download = file.suggestedName
  link.href = URL.createObjectURL(new Blob([file.data], { type: file.mimeType }))
  try {
    link.click()
    return { status: 'download' }
  } finally {
    setTimeout(() => URL.revokeObjectURL(link.href), 1000)
  }
}

/**
 * Keep prepared data only while the dialog is open. Preparing and saving are
 * separate actions because files.saveAs must run directly from a user gesture.
 * @param {Controls} ui Panel controls.
 * @param {(message: string) => void} toast Announce completion after closing.
 * @returns Methods to open the dialog for one source or invalidate that source.
 */
export function exportDialog(ui, toast) {
  const dialog = ui.exportDialog
  const formats = [...dialog.querySelectorAll('button')].filter(button => button.dataset.format)
  /** @type {AbortController | undefined} */
  let controller
  /** @type {Source | null} */
  let source = null
  /** @type {ReturnType<typeof buildExport> | null} */
  let report = null
  /** @type {ReportFile | null} */
  let file = null
  /** @type {'json' | 'md'} */
  let format = 'json'
  function clear() {
    file = null
    ui.exportStatus.textContent = ''
    ui.exportPreview.textContent = ''
    ui.exportPreview.scrollTop = 0
    ui.previewBox.hidden = true
    ui.saveExport.disabled = true
    ui.exportStatus.classList.remove('failed')
    ui.retryExport.hidden = true
  }
  function close() {
    controller?.abort()
    source = report = null
    ui.includeDetails.checked = false
    clear()
    if (dialog.open) dialog.close()
  }
  /** @param {unknown} failure */
  function error(failure) {
    if (!source) return
    const { t } = source.language
    const code = failure && typeof failure === 'object' && 'code' in failure ? failure.code : null
    let message = t.exportFailed
    switch (code) {
      case 'exportTooLarge': case 'saveFailed': case 'busy': case 'timeout':
      case 'rate_limited': case 'schema': case 'database': message = t[code]; break
      case 'stale': message = t.exportChanged; break
      case 'changed': case 'workspace': case 'scope': message = t.scope; break
    }
    ui.exportStatus.textContent = message
    ui.exportStatus.classList.add('failed')
    ui.retryExport.hidden = code === 'exportTooLarge' || code === 'saveFailed'
  }
  function render() {
    for (const b of formats) b.setAttribute('aria-pressed', String(b.dataset.format === format))
    if (!report || !source) return
    clear()
    try {
      file = exportFile(report, format, source.language)
      ui.exportPreview.textContent = file.data.slice(0, 2000)
      ui.previewBox.hidden = false
      ui.exportStatus.textContent = source.language.t.entries(report.entries.length)
      ui.saveExport.disabled = false
    } catch (e) { error(e) }
  }
  async function prepare() {
    if (!source) return
    controller?.abort()
    controller = new AbortController()
    const { signal } = controller
    const { imported, ref, language } = source
    const { t } = language
    const details = ui.includeDetails.checked
    report = null
    clear()
    ui.exportContent.textContent = details ? t.exportFull : t.exportSummary
    ui.exportStatus.textContent = t.preparing
    try {
      const items = imported
        ? imported.rows.map(record => details ? imported.details.get(record.id) ?? { record, unavailable: true } : { record })
        : await collectNative(window.orca.plugin, ref, details, signal)
      if (signal.aborted) return
      report = buildExport(items, imported ? 'import' : 'native', details, t)
      render()
    } catch (e) {
      if (!signal.aborted) error(e)
    }
  }
  /** @param {boolean} saving */
  function toggleSaving(saving) {
    ui.includeDetails.disabled = saving
    for (const b of formats) b.disabled = saving
    ui.saveExport.disabled = saving || !file
  }
  /** @param {Source} context */
  function open(context) {
    source = context
    const { t } = context.language
    ui.includeDetails.checked = false
    ui.exportScope.textContent = context.imported ? t.exportImport : t.exportNative
    ui.previewBox.open = false
    toggleSaving(false)
    dialog.showModal()
    ui.exportBody.scrollTop = 0
    void prepare()
  }
  ui.saveExport.onclick = async () => {
    if (!source || !controller || !file || ui.saveExport.disabled) return
    const { signal } = controller
    const { t } = source.language
    toggleSaving(true)
    ui.exportStatus.classList.remove('failed')
    ui.exportStatus.textContent = t.saving
    try {
      const result = await save(file)
      if (signal.aborted) return
      if (result.status === 'cancelled') {
        ui.exportStatus.textContent = t.cancelled
        return
      }
      if (result.status !== 'saved' && result.status !== 'download') throw new Error('Unexpected save status')
      close()
      toast(result.status === 'saved' ? t.saved : t.downloadStarted)
    } catch {
      if (!signal.aborted) error({ code: 'saveFailed' })
    } finally {
      if (!signal.aborted) toggleSaving(false)
    }
  }
  for (const b of formats) b.onclick = () => { format = b.dataset.format === 'md' ? 'md' : 'json'; render() }
  ui.includeDetails.onchange = ui.retryExport.onclick = () => void prepare()
  ui.closeExport.onclick = close
  dialog.oncancel = event => { event.preventDefault(); close() }
  dialog.onclick = event => { if (event.target === dialog) close() }
  return { open, close }
}
