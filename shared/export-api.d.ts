import type { Item } from '../panel/export.mjs'

export type SessionRef = {
  session: string
  epoch: string
  scope: string
  cleared: number
  locale: string
}

export type ExportRequest = SessionRef & { details: boolean } & (
  | { after?: undefined, revision?: undefined }
  | { after: number[], revision: number }
)

export type ExportPage =
  | { ok: true, entries: Item[], revision: number, next: number[] | null }
  | { ok: false, code: string }

declare module 'orca' {
  interface PluginRequests {
    export: { input: ExportRequest, output: ExportPage }
  }
}
