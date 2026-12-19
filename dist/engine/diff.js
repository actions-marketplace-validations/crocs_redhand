export function splitLines(content) {
    if (!content)
        return [];
    const lines = content.replace(/\r\n/g, "\n").split("\n");
    if (lines.length > 0 && lines[lines.length - 1] === "") {
        lines.pop();
    }
    return lines;
}
const MAX_LCS_CELLS = 4_000_000;
export function diffLines(before, after) {
    const oldLines = splitLines(before);
    const newLines = splitLines(after);
    let start = 0;
    const minLen = Math.min(oldLines.length, newLines.length);
    while (start < minLen && oldLines[start] === newLines[start]) {
        start++;
    }
    let oldEnd = oldLines.length - 1;
    let newEnd = newLines.length - 1;
    while (oldEnd >= start && newEnd >= start && oldLines[oldEnd] === newLines[newEnd]) {
        oldEnd--;
        newEnd--;
    }
    if (start > oldEnd && start > newEnd) {
        return { added: [], removed: [] };
    }
    const oldSlice = oldLines.slice(start, oldEnd + 1);
    const newSlice = newLines.slice(start, newEnd + 1);
    if (oldSlice.length === 0) {
        return {
            added: newSlice.map((text, idx) => ({ line: start + idx + 1, text })),
            removed: [],
        };
    }
    if (newSlice.length === 0) {
        return {
            added: [],
            removed: oldSlice.map((text, idx) => ({ line: start + idx + 1, text })),
        };
    }
    if (oldSlice.length * newSlice.length > MAX_LCS_CELLS) {
        return fallbackMultisetDiff(oldSlice, newSlice, start);
    }
    return lcsDiff(oldSlice, newSlice, start);
}
function lcsDiff(oldSlice, newSlice, offset) {
    const n = oldSlice.length;
    const m = newSlice.length;
    const stride = m + 1;
    const dp = new Uint32Array((n + 1) * stride);
    for (let i = n - 1; i >= 0; i--) {
        const row = i * stride;
        const nextRow = (i + 1) * stride;
        const oldLine = oldSlice[i];
        for (let j = m - 1; j >= 0; j--) {
            if (oldLine === newSlice[j]) {
                dp[row + j] = (dp[nextRow + j + 1] ?? 0) + 1;
            }
            else {
                const down = dp[nextRow + j] ?? 0;
                const right = dp[row + j + 1] ?? 0;
                dp[row + j] = down >= right ? down : right;
            }
        }
    }
    const added = [];
    const removed = [];
    let i = 0;
    let j = 0;
    while (i < n && j < m) {
        if (oldSlice[i] === newSlice[j]) {
            i++;
            j++;
        }
        else if ((dp[(i + 1) * stride + j] ?? 0) >= (dp[i * stride + j + 1] ?? 0)) {
            removed.push({ line: offset + i + 1, text: oldSlice[i] ?? "" });
            i++;
        }
        else {
            added.push({ line: offset + j + 1, text: newSlice[j] ?? "" });
            j++;
        }
    }
    while (i < n) {
        removed.push({ line: offset + i + 1, text: oldSlice[i] ?? "" });
        i++;
    }
    while (j < m) {
        added.push({ line: offset + j + 1, text: newSlice[j] ?? "" });
        j++;
    }
    return { added, removed };
}
function fallbackMultisetDiff(oldSlice, newSlice, offset) {
    const oldCounts = new Map();
    for (const line of oldSlice) {
        oldCounts.set(line, (oldCounts.get(line) ?? 0) + 1);
    }
    const newCounts = new Map();
    for (const line of newSlice) {
        newCounts.set(line, (newCounts.get(line) ?? 0) + 1);
    }
    const removed = [];
    const remainingNew = new Map(newCounts);
    for (let i = 0; i < oldSlice.length; i++) {
        const text = oldSlice[i] ?? "";
        const count = remainingNew.get(text) ?? 0;
        if (count > 0) {
            remainingNew.set(text, count - 1);
        }
        else {
            removed.push({ line: offset + i + 1, text });
        }
    }
    const added = [];
    const remainingOld = new Map(oldCounts);
    for (let j = 0; j < newSlice.length; j++) {
        const text = newSlice[j] ?? "";
        const count = remainingOld.get(text) ?? 0;
        if (count > 0) {
            remainingOld.set(text, count - 1);
        }
        else {
            added.push({ line: offset + j + 1, text });
        }
    }
    return { added, removed };
}
