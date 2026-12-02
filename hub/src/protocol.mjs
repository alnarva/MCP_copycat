const ALLOWED_SCHEMES = new Set(["http:", "https:"]);
const DEFAULT_BLOCKED = [
  "bcp.com.pe",
  "interbank.pe",
  "bbva.pe",
  "scotiabank.com.pe",
  "sunat.gob.pe",
  "accounts.google.com",
];

export function loadConfig(env = process.env) {
  const rawBlocked = env.DEBCHROME_BLOCKED_DOMAINS;
  const blockedDomains =
    rawBlocked !== undefined
      ? rawBlocked
          .split(",")
          .map((d) => d.trim().toLowerCase())
          .filter(Boolean)
      : DEFAULT_BLOCKED;

  return {
    host: env.DEBCHROME_HOST || "127.0.0.1",
    port: Number(env.DEBCHROME_PORT || "19222"),
    groupTitle: env.DEBCHROME_GROUP_TITLE || "Copycat",
    groupColor: env.DEBCHROME_GROUP_COLOR || "purple",
    blockedDomains,
    cmdTimeoutMs: Number(env.DEBCHROME_CMD_TIMEOUT_MS || "25000"),
    preferredBrowser: (env.DEBCHROME_PREFERRED_BROWSER || "chrome").toLowerCase(),
  };
}

export function assertAllowedUrl(rawUrl, blockedDomains = []) {
  let parsed;
  try {
    parsed = new URL(rawUrl);
  } catch {
    throw new Error(`Invalid URL: ${rawUrl}`);
  }

  if (!ALLOWED_SCHEMES.has(parsed.protocol)) {
    throw new Error(
      `Blocked scheme "${parsed.protocol}" in URL "${rawUrl}". Only http/https are permitted.`
    );
  }

  const host = parsed.hostname.toLowerCase();
  for (const domain of blockedDomains) {
    const clean = domain.toLowerCase();
    if (host === clean || host.endsWith(`.${clean}`)) {
      throw new Error(`Blocked domain "${host}" matches security policy "${clean}".`);
    }
  }

  return parsed;
}
