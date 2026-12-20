// @ts-check

/** @typedef {ReturnType<typeof import('./i18n.mjs').presentation>} Language */
/** @typedef {ReturnType<typeof import('../shared/phases.mjs').analyzeTime>['breakdown']} Breakdown */

/** @param {Language['t']} t @returns Localized lane and report labels. */
export function phaseLabels(t) {
  return { input: t.phaseInput, wait: t.phaseWait, output: t.phaseOutput, tools: t.phaseTools,
    approval: t.phaseApproval, other: t.phaseOther }
}

/** @param {Breakdown} breakdown @param {Language} language @param {boolean} imported
 * @returns Labels and percentages shared by the statistics dialog and Markdown.
 */
export function timeSummary(breakdown, { t, elapsed, percent }, imported) {
  const labels = phaseLabels(t)
  /** @param {number | null} share */
  const ratio = share => share == null ? '—' : share > 0 && percent(share) === percent(0) ? '<' + percent(.001) : percent(share)
  const stages = []
  for (const { phase, durationMs, estimatedMs, share } of breakdown?.stages ?? []) {
    if (!durationMs) continue
    const recorded = durationMs - estimatedMs
    let basis = ''
    if (phase !== 'other') {
      if (!estimatedMs) basis = t.recordedTime
      else if (!recorded) basis = t.estimatedTime
      else basis = t.recordedTime + ' ' + elapsed(recorded) + ' · ' + t.estimatedTime + ' ' + elapsed(estimatedMs)
    }
    stages.push({ phase, label: labels[phase], basis, duration: elapsed(durationMs), ratio: ratio(share), share })
  }
  const gap = breakdown?.idleMs ? t.gapTime + ' ' + elapsed(breakdown.idleMs) +
    ' · ' + t.ofElapsed(ratio(breakdown.idleShare)) : ''
  return { active: t.activeTime + ' ' + elapsed(breakdown?.activeMs), gap, stages,
    method: imported ? t.timingImport : t.timingNative }
}
