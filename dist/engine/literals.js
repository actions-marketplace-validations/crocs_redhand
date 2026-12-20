export function tokens(source) {
    const result = [];
    const pattern = /\s+|\/\/[^\n]*|\/\*[\s\S]*?\*\/|"(?:\\[\s\S]|[^"\\])*"|'(?:\\[\s\S]|[^'\\])*'|`(?:\\[\s\S]|[^`\\])*`|[\w$]+|[^\s]/g;
    let line = 1;
    for (const [raw] of source.matchAll(pattern)) {
        if (!/^(?:\s|\/\/|\/\*)/.test(raw))
            result.push({ raw, line });
        for (let i = 0; i < raw.length; i++)
            if (raw[i] === "\n")
                line++;
    }
    return result;
}
export function quoted(raw) {
    if (raw.length < 2 || !/^["'`]/.test(raw) || raw.at(-1) !== raw[0])
        return;
    if (raw[0] === "`" && raw.includes("${"))
        return;
    if (raw[0] === '"') {
        try {
            return JSON.parse(raw);
        }
        catch {
            return;
        }
    }
    if (/\\[^\\'"]/.test(raw))
        return;
    return raw.slice(1, -1).replace(/\\([\\'"])/g, "$1");
}
export function elements(input, open) {
    const close = open === "[" ? "]" : open === "{" ? "}" : ")";
    if (input[0]?.raw !== open || input.at(-1)?.raw !== close)
        return;
    const result = [];
    let start = 1;
    let depth = 0;
    for (let i = 1; i < input.length - 1; i++) {
        const raw = input[i].raw;
        if (raw === "," && depth === 0) {
            result.push(input.slice(start, i));
            start = i + 1;
        }
        else if ("([{".includes(raw))
            depth++;
        else if (")]}".includes(raw) && --depth < 0)
            return;
    }
    if (depth !== 0)
        return;
    if (start < input.length - 1)
        result.push(input.slice(start, -1));
    return result;
}
export function properties(input) {
    const parts = elements(input, "{");
    if (!parts)
        return;
    const fields = new Map();
    let dynamic = false;
    for (const part of parts) {
        const key = part[0];
        if (!key || part[1]?.raw !== ":" || !part[2]) {
            dynamic = true;
            continue;
        }
        const name = quoted(key.raw) ?? key.raw;
        if (fields.has(name))
            dynamic = true;
        fields.set(name, { line: key.line, value: part.slice(2) });
    }
    return { fields, dynamic };
}
