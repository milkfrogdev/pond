import { installPondPageRuntime, POND_RT_VERSION, type PondPageRuntime } from "./page-runtime";

export interface SnapshotElementInfo {
  ref: string;
  tag: string;
  role: string;
  label: string;
  disabled: boolean;
  inFrame?: boolean;
}

export interface SnapshotOptions {
  maxElements?: number;
  viewportOnly?: boolean;
  scope?: string;
}

export interface SnapshotResult {
  url: string;
  title: string;
  lines: string[];
  elements: SnapshotElementInfo[];
  truncated?: boolean;
  totalVisible?: number;
  remainingCandidates?: number;
}

export function collectSnapshotInPage(
  options: number | SnapshotOptions = 120,
): SnapshotResult {
  installPondPageRuntime(POND_RT_VERSION);
  const rt = (window as unknown as { __pondRt?: PondPageRuntime }).__pondRt!;
  return rt.snapshot(options);
}
