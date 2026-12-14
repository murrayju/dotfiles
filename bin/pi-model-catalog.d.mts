export interface CatalogModel {
  id: string;
  release_date?: number;
  [key: string]: unknown;
}

export function modelLine(modelId: string): string;
export function versionNumbers(modelId: string): (number[] | (number | string)[])[];
export function compareNumberLists(leftNumbers: number[][], rightNumbers: number[][]): number;
export function compareModelVersion(
  left: string | CatalogModel,
  right: string | CatalogModel,
): number;
export function newestModelIdsByLine(
  models: CatalogModel[],
  lines: string[],
): Map<string, string>;
export function matchesModelSelection(modelId: string, selection: string): boolean;
export function newestModelForSelection(
  models: CatalogModel[],
  selection: string,
): string | undefined;
