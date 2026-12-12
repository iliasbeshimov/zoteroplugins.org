import { type ExportOptions, xlsxSheets } from "./export.ts";
import type { Table } from "./table.ts";

type Writer = (
  sheets: unknown[],
  options?: Record<string, unknown>,
) => { toBlob: () => Promise<Blob> };

/** The workbook as a Blob. The writer loads on click, not with the page. */
export async function xlsxBlob(
  table: Table,
  opts: ExportOptions,
  load: () => Promise<{ default: unknown }> = () => import("write-excel-file/browser"),
): Promise<Blob> {
  const write = (await load()).default as Writer;
  return write(xlsxSheets(table, opts) as unknown[]).toBlob();
}
