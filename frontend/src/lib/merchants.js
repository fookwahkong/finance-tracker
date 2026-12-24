// Client-side mirror of core/merchants.py normalization & matching for zero-latency
// category/account autocomplete in the Quick-Add bar.

const LEADING_PREFIXES = /^(?:paynow(?:-fast)?|paylah!?|fast\s+payment|nets\s*qr|nets|dbs|posb|uob|ocbc)\s*(?:to|from|transfer)?\s*[:-]?\s*/i;
const PAREN_DETAIL = /\([^)]*\)/g;
const STAR_ORDER_REF = /\*[a-z0-9-]{4,}\b/gi;
const COUNTRY_DATE_TAIL = /(?:\s+(?:singapore|sgp|sg))+(?:\s+\d{1,2}[a-z]{3})?\s*$/i;
const CORP_SUFFIX = /\b(?:pte\.?\s*ltd\.?|private\s+limited|s\s*pte\s*ltd|ltd\.?|inc\.?|co\.?)\b/gi;
const UNIT_OR_HASH = /#\d{1,3}-\d{1,4}\b/g;
const LONG_REF = /\b(?=[a-z0-9-]*\d)(?=[a-z0-9-]*[a-z])[a-z0-9-]{8,}\b|\b\d{4,}\b/gi;
const NON_ALNUM = /[^a-z0-9]+/g;

export function normalizeMerchant(raw) {
  let text = String(raw || "").trim();
  if (!text) return "";
  text = text.replace(PAREN_DETAIL, " ");
  for (let i = 0; i < 2; i += 1) {
    const cleaned = text.replace(LEADING_PREFIXES, "").trim();
    if (cleaned === text) break;
    text = cleaned;
  }
  text = text
    .replace(STAR_ORDER_REF, " ")
    .replace(UNIT_OR_HASH, " ")
    .replace(COUNTRY_DATE_TAIL, "")
    .replace(CORP_SUFFIX, " ")
    .replace(LONG_REF, " ")
    .toLowerCase()
    .replace(NON_ALNUM, " ")
    .trim();

  const tokens = text ? text.split(" ") : [];
  while (tokens.length > 1 && /^\d+$/.test(tokens[tokens.length - 1])) {
    tokens.pop();
  }
  return tokens.join(" ").slice(0, 120);
}

export function matchMerchantRule(rawMerchant, rules) {
  const key = normalizeMerchant(rawMerchant);
  if (!key || !Array.isArray(rules) || rules.length === 0) return null;

  for (const rule of rules) {
    const rkey = String(rule.merchant_key || "").trim().toLowerCase();
    if (rkey && rkey === key) return rule;
  }

  let best = null;
  let bestLen = 0;
  const padded = ` ${key} `;
  for (const rule of rules) {
    const rkey = String(rule.merchant_key || "").trim().toLowerCase();
    if (rkey.length < 3) continue;
    const matched = (rule.match_type || "exact") === "contains"
      ? key.includes(rkey)
      : padded.includes(` ${rkey} `);
    if (matched && rkey.length > bestLen) {
      bestLen = rkey.length;
      best = rule;
    }
  }
  return best;
}
