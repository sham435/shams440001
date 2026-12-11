/** Bounded line diff (LCS) producing unified-style +/- lines + stats. */
export function lineDiff(beforeText, afterText) {
  const a = (beforeText ?? "").split("\n");
  const b = (afterText ?? "").split("\n");
  const cap = 2000;
  const aa = a.slice(0, cap);
  const bb = b.slice(0, cap);
  const n = aa.length, m = bb.length;
  // LCS lengths table (bounded by cap)
  const dp = Array.from({ length: n + 1 }, () => new Uint32Array(m + 1));
  for (let i = n - 1; i >= 0; i--) {
    for (let j = m - 1; j >= 0; j--) {
      dp[i][j] = aa[i] === bb[j] ? dp[i + 1][j + 1] + 1 : Math.max(dp[i + 1][j], dp[i][j + 1]);
    }
  }
  const out = [];
  let added = 0, removed = 0;
  let i = 0, j = 0;
  while (i < n && j < m) {
    if (aa[i] === bb[j]) { out.push(` ${aa[i]}`); i++; j++; }
    else if (dp[i + 1][j] >= dp[i][j + 1]) { out.push(`-${aa[i]}`); removed++; i++; }
    else { out.push(`+${bb[j]}`); added++; j++; }
  }
  while (i < n) { out.push(`-${aa[i]}`); removed++; i++; }
  while (j < m) { out.push(`+${bb[j]}`); added++; j++; }
  return { diff: out.join("\n"), added, removed };
}

export function isNewFile(beforeText) {
  return beforeText === null || beforeText === undefined;
}
