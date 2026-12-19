import path from "node:path";
const SECRET_RULES = [
    {
        rule: "aws-access-key",
        re: /\bAKIA[0-9A-Z]{16}\b/,
        message: "Hardcoded AWS access key detected.",
        severity: "error",
        suggestion: "Move credentials to environment variables and rotate the key if exposed.",
    },
    {
        rule: "github-token",
        re: /\b(?:ghp_[A-Za-z0-9]{36}|github_pat_[A-Za-z0-9_]{22,})\b/,
        message: "Hardcoded GitHub personal access token detected.",
        severity: "error",
        suggestion: "Load the token from process.env / os.environ instead of committing it.",
    },
    {
        rule: "ai-api-key",
        re: /\b(?:sk-ant-api03-[A-Za-z0-9_-]{20,}|sk-proj-[A-Za-z0-9_-]{20,})\b/,
        message: "Hardcoded AI provider API key detected.",
        severity: "error",
        suggestion: "Read the API key from environment variables.",
    },
    {
        rule: "stripe-live-key",
        re: /\bsk_live_[A-Za-z0-9]{16,}\b/,
        message: "Hardcoded Stripe live secret key detected.",
        severity: "error",
        suggestion: "Never embed live payment keys in source code.",
    },
    {
        rule: "slack-token",
        re: /\bxox[baprs]-[0-9]{10,}-[A-Za-z0-9-]{10,}\b/,
        message: "Hardcoded Slack token detected.",
        severity: "error",
        suggestion: "Store Slack tokens in secrets / environment variables.",
    },
    {
        rule: "private-key-material",
        re: /-----BEGIN\s+(?:RSA |EC |DSA |OPENSSH )?PRIVATE KEY-----/,
        message: "Private key material embedded in source file.",
        severity: "error",
        suggestion: "Keep private keys outside the repository and reference them by path or secret store.",
    },
    {
        rule: "tls-verification-disabled",
        re: /\brejectUnauthorized\s*:\s*false\b|\bNODE_TLS_REJECT_UNAUTHORIZED\s*=\s*['"]?0\b/,
        message: "TLS certificate verification was disabled.",
        severity: "error",
        suggestion: "Fix certificate configuration instead of disabling TLS verification.",
    },
    {
        rule: "python-tls-disabled",
        re: /\bverify\s*=\s*False\b/,
        message: "HTTP TLS verification disabled with verify=False.",
        severity: "warn",
        suggestion: "Use proper CA certificates instead of bypassing TLS verification.",
        langs: ["py"],
    },
];
const SECRET_ENV_NAME = "(?:[A-Z0-9_]*(?:SECRET|PASSWORD|PASSWD|PRIVATE_KEY|API_KEY|ACCESS_KEY|AUTH_TOKEN|JWT_KEY)[A-Z0-9_]*)";
const JS_SECRET_FALLBACK_RE = new RegExp(`\\bprocess\\.env(?:\\.${SECRET_ENV_NAME}|\\[\\s*['"]${SECRET_ENV_NAME}['"]\\s*\\])\\s*(?:\\?\\?|\\|\\|)\\s*['"\`][^'"\`\\s][^'"\`]{2,}['"\`]`);
const PY_SECRET_FALLBACK_RE = new RegExp(`\\bos\\.(?:getenv|environ\\.get)\\s*\\(\\s*['"]${SECRET_ENV_NAME}['"]\\s*,\\s*['"][^'"\\s][^'"]{2,}['"]\\s*\\)`);
function isExampleFile(filePath) {
    const lower = path.basename(filePath).toLowerCase();
    return (lower.endsWith(".md") ||
        lower.includes(".example") ||
        lower.includes(".sample") ||
        lower.includes(".template"));
}
export function detectSecretSafety(change) {
    if (change.status === "deleted" || isExampleFile(change.path))
        return [];
    const findings = [];
    for (const { line, text } of change.addedLines) {
        const trimmed = text.trim();
        if (!trimmed)
            continue;
        for (const item of SECRET_RULES) {
            if (item.langs && !item.langs.includes(change.language))
                continue;
            if (item.re.test(text)) {
                findings.push({
                    detector: "secret-safety",
                    rule: item.rule,
                    severity: item.severity,
                    file: change.path,
                    line,
                    message: item.message,
                    suggestion: item.suggestion,
                });
            }
        }
        if (!change.isTest && !trimmed.startsWith("//") && !trimmed.startsWith("#") && !trimmed.startsWith("*")) {
            const isJsFallback = (change.language === "ts" || change.language === "js") && JS_SECRET_FALLBACK_RE.test(text);
            const isPyFallback = change.language === "py" && PY_SECRET_FALLBACK_RE.test(text);
            if (isJsFallback || isPyFallback) {
                findings.push({
                    detector: "secret-safety",
                    rule: "secret-env-fallback",
                    severity: "error",
                    file: change.path,
                    line,
                    message: "Hardcoded fallback value supplied for a secret environment variable.",
                    snippet: trimmed,
                    suggestion: "Fail fast when a required secret env var is missing instead of falling back to a hardcoded default.",
                });
            }
        }
    }
    return findings;
}
