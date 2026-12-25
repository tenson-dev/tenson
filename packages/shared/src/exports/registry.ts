/** Page columns map to one or more workbook columns. */
export type ExportColumnMapping = Readonly<Record<string, readonly [string, ...string[]]>>;

export function defineExportModule<
  const Type extends string,
  const Columns extends ExportColumnMapping,
>(declaration: { readonly bizType: Type; readonly columns: Columns }) {
  return declaration;
}
