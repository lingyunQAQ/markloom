import type { DiffLine } from '../types';

export type DiffChunk =
  | { kind: 'line'; lineNo: number; line: DiffLine }
  | { kind: 'collapsed'; hiddenCount: number; startLine: number; endLine: number };

export function buildContextChunks(
  lines: DiffLine[],
  showFullDiff = false,
  contextRadius = 3
): DiffChunk[] {
  if (showFullDiff) {
    return lines.map((line, i) => ({ kind: 'line', lineNo: i + 1, line }));
  }

  const changedIndices: number[] = [];
  for (let i = 0; i < lines.length; i++) {
    if (lines[i].type !== 'unchanged') {
      changedIndices.push(i);
    }
  }

  if (changedIndices.length === 0 || changedIndices.length === lines.length) {
    return lines.map((line, i) => ({ kind: 'line', lineNo: i + 1, line }));
  }

  const visible = new Array<boolean>(lines.length).fill(false);
  for (const idx of changedIndices) {
    const start = Math.max(0, idx - contextRadius);
    const end = Math.min(lines.length - 1, idx + contextRadius);
    for (let k = start; k <= end; k++) {
      visible[k] = true;
    }
  }

  const chunks: DiffChunk[] = [];
  let i = 0;
  while (i < lines.length) {
    if (visible[i]) {
      chunks.push({ kind: 'line', lineNo: i + 1, line: lines[i] });
      i++;
    } else {
      const start = i;
      while (i < lines.length && !visible[i]) {
        i++;
      }
      const hiddenCount = i - start;
      if (hiddenCount <= 2) {
        for (let k = start; k < i; k++) {
          chunks.push({ kind: 'line', lineNo: k + 1, line: lines[k] });
        }
      } else {
        chunks.push({
          kind: 'collapsed',
          hiddenCount,
          startLine: start + 1,
          endLine: i,
        });
      }
    }
  }

  return chunks;
}
