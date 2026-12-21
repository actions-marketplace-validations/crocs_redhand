import { execFileSync } from "node:child_process";
import { createHash, randomUUID } from "node:crypto";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
const repository = "crocs/redhand";
const releases = `https://github.com/${repository}/releases`;
export const stable = /^(?:0|[1-9]\d{0,5})(?:\.(?:0|[1-9]\d{0,5})){2}$/;
export const stateDir = () => path.join(os.homedir(), ".redhand", "updates");
export const digest = (data) => createHash("sha256").update(data).digest("hex");
export const releaseDir = (v) => path.join(stateDir(), "versions", "v" + v);
export function compareVersions(a, b) {
    if (!stable.test(a) || !stable.test(b))
        throw new Error("A stable x.y.z version is required.");
    const other = b.split(".").map(Number);
    for (const [i, part] of a.split(".").entries()) {
        const delta = Number(part) - other[i];
        if (delta)
            return delta;
    }
    return 0;
}
export function atomicJson(file, data) {
    fs.mkdirSync(path.dirname(file), { recursive: true, mode: 0o700 });
    const temp = file + "." + randomUUID();
    try {
        fs.writeFileSync(temp, JSON.stringify(data), { flag: "wx", mode: 0o600 });
        fs.renameSync(temp, file);
    }
    finally {
        fs.rmSync(temp, { force: true });
    }
}
async function request(url, limit, timeout) {
    if (process.env.REDHAND_OFFLINE === "1")
        throw new Error("Update checks disabled by REDHAND_OFFLINE.");
    const signal = AbortSignal.timeout(timeout);
    for (let redirects = 0; redirects < 4; redirects++) {
        const target = new URL(url);
        if (target.protocol !== "https:" || target.port || target.username || target.password ||
            !["api.github.com", "github.com", "release-assets.githubusercontent.com",
                "objects.githubusercontent.com"].includes(target.hostname))
            throw new Error("Unexpected release host.");
        const res = await fetch(target, { signal, redirect: "manual", headers: { "User-Agent": "Redhand-Updater" } });
        if (res.status >= 300 && res.status < 400 && res.headers.has("location")) {
            await res.body?.cancel();
            url = new URL(res.headers.get("location"), url).href;
            continue;
        }
        if (!res.ok || !res.body)
            throw new Error(`GitHub returned HTTP ${res.status}.`);
        const chunks = [];
        const reader = res.body.getReader();
        let size = 0;
        while (true) {
            const { done, value } = await reader.read();
            if (done)
                return Buffer.concat(chunks);
            size += value.byteLength;
            if (size > limit) {
                await reader.cancel();
                throw new Error("Release response exceeds the size limit.");
            }
            chunks.push(Buffer.from(value));
        }
    }
    throw new Error("Too many redirects while reading the release.");
}
export async function latestVersion() {
    if (process.env.REDHAND_OFFLINE === "1")
        throw new Error("Update checks disabled by REDHAND_OFFLINE.");
    const res = await fetch(releases + "/latest", {
        method: "HEAD", redirect: "manual", signal: AbortSignal.timeout(6000),
        headers: { "User-Agent": "Redhand-Updater" },
    });
    const tag = res.headers.get("location");
    const prefix = releases + "/tag/v";
    if (res.status < 300 || res.status >= 400 || !tag?.startsWith(prefix) || !stable.test(tag.slice(prefix.length))) {
        throw new Error("Expected a published stable release of crocs/redhand.");
    }
    return tag.slice(prefix.length);
}
// Only doctor may use the daily notification cache. Never take an install
// version or a download URL from it. Cache failures too, to avoid retry storms.
export async function notification(current, lookup = latestVersion) {
    if (process.env.REDHAND_OFFLINE === "1")
        return { current, status: "offline" };
    const file = path.join(stateDir(), "check.json");
    const now = Date.now();
    let latest;
    let cached = false;
    try {
        const data = JSON.parse(fs.readFileSync(file, "utf8"));
        if (typeof data.at === "number" && now >= data.at && now - data.at < 86_400_000 &&
            (data.latest === null || (typeof data.latest === "string" && stable.test(data.latest)))) {
            latest = data.latest ?? undefined;
            cached = true;
        }
    }
    catch { /* First check or missing cache. */ }
    if (!cached) {
        try {
            latest = await lookup();
        }
        catch { /* Offline doctors stay useful. */ }
        try {
            atomicJson(file, { at: now, latest: latest ?? null });
        }
        catch { /* Cache is optional. */ }
    }
    const status = !latest ? "unavailable" : compareVersions(latest, current) > 0 ? "available" : "current";
    return { current, latest, status, cached };
}
export function verifyDigest(bytes, sums) {
    const entries = sums.split(/\r?\n/).filter(l => l.endsWith("  redhand-portable.zip"));
    if (entries.length !== 1 || entries[0] !== digest(bytes) + "  redhand-portable.zip") {
        throw new Error("Portable ZIP checksum mismatch. No update applied.");
    }
}
export async function downloadRelease(v, stage) {
    if (!stable.test(v))
        throw new Error("Invalid release version.");
    const tag = "v" + v;
    const base = `${releases}/download/${tag}/`;
    const [sums, bytes] = await Promise.all([
        request(base + "SHA256SUMS", 32_768, 15000),
        request(base + "redhand-portable.zip", 16 * 1024 * 1024, 45000),
    ]);
    verifyDigest(bytes, sums.toString("utf8"));
    let sha;
    const archive = path.join(stage, "redhand-portable.zip");
    fs.writeFileSync(archive, bytes, { flag: "wx", mode: 0o600 });
    const run = (cmd, args) => execFileSync(cmd, args, {
        cwd: stage, timeout: 60000, stdio: "pipe", windowsHide: true,
        env: { ...process.env, GH_HOST: "github.com", GH_PROMPT_DISABLED: "1", GH_NO_UPDATE_NOTIFIER: "1" },
    });
    try {
        sha = run("gh", ["api", "--hostname", "github.com", `repos/${repository}/commits/${tag}`,
            "-H", "Accept: application/vnd.github.sha"]).toString("utf8").trim();
        if (!/^[a-f0-9]{40}$/.test(sha))
            throw new Error("Invalid revision.");
        run("gh", ["attestation", "verify", archive, "--repo", repository,
            "--signer-workflow", repository + "/.github/workflows/release.yml",
            "--source-ref", "refs/tags/" + tag, "--source-digest", sha, "--deny-self-hosted-runners"]);
    }
    catch {
        throw new Error("Release attestation unavailable or invalid. Use an authenticated, current GitHub CLI. No update applied.");
    }
    if (digest(fs.readFileSync(archive)) !== digest(bytes))
        throw new Error("Download changed during verification.");
    try {
        if (process.platform === "win32")
            run("tar.exe", ["-xf", archive]);
        else
            run("unzip", ["-q", archive]);
    }
    catch {
        throw new Error("Could not unpack the verified ZIP. Use Windows tar or install unzip on macOS/Linux.");
    }
    return sha;
}
