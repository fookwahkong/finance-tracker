# Phone Widgets Guide (iOS & Android)

The Finance Tracker exposes a compact, DB-only SGD summary endpoint authenticated by revocable personal API tokens created in **Settings → Phone Widgets & API Tokens**.

## 1. Endpoint Contract

```http
GET https://<your-app-domain>/api/widget/summary
Authorization: Bearer <YOUR_API_TOKEN>
```

- **Auth**: Revocable `widget:read` token (SHA-256 hashed in Supabase; revoke anytime in Settings).
- **Rate limit**: 60 requests / minute per token.
- **Timezone & Math**: Singapore Time (`Asia/Singapore`, UTC+8), claim-adjusted spending (transfers excluded), canonical SGD.
- **Foreign spend**: `foreign` is infused inline on `today_spend` and `yesterday_spend` **only** when foreign-currency transactions occurred on that day (omitted otherwise; older foreign spend is rolled into `month_spend` SGD).

Example JSON response:

```json
{
  "currency": "SGD",
  "date": "2026-12-23",
  "yesterday_date": "2026-12-22",
  "month": "2026-12",
  "as_of": "2026-12-23T18:30:00+08:00",
  "month_spend": 1245.5,
  "yesterday_spend": {
    "sgd": 48.2,
    "foreign": { "CNY": 120.0 }
  },
  "today_spend": {
    "sgd": 15.8
  },
  "open_claims": {
    "count": 2,
    "remaining_sgd": 84.5
  }
}
```

---

## 2. iOS — Scriptable Widget (Home Screen / Lock Screen)

1. Install **Scriptable** from the App Store.
2. Create a new script named `Finance Summary` and paste the snippet below.
3. Replace `API_BASE` and `WIDGET_AUTH` with your deployed URL and a token generated in **Settings**.
4. Add a **Small** or **Medium** Scriptable widget to your Home Screen and select `Finance Summary`.

```javascript
const API_BASE = "https://your-app.vercel.app";
const WIDGET_AUTH = "<YOUR_API_TOKEN>";

function fmtSgd(n) {
  return `S$${Number(n || 0).toLocaleString("en-SG", {
    minimumFractionDigits: 2,
    maximumFractionDigits: 2,
  })}`;
}

function fmtDay(entry) {
  let text = fmtSgd(entry?.sgd);
  const foreign = entry?.foreign;
  if (foreign && Object.keys(foreign).length > 0) {
    const parts = Object.entries(foreign).map(
      ([cur, amt]) => `${cur} ${Number(amt).toLocaleString("en-SG", { maximumFractionDigits: 2 })}`
    );
    text += ` (${parts.join(", ")})`;
  }
  return text;
}

async function fetchSummary() {
  const req = new Request(`${API_BASE}/api/widget/summary`);
  req.headers = { Authorization: `Bearer ${WIDGET_AUTH}` };
  req.timeoutInterval = 10;
  return await req.loadJSON();
}

const w = new ListWidget();
w.backgroundColor = new Color("#0f172a");
w.setPadding(14, 14, 14, 14);

try {
  const data = await fetchSummary();

  const header = w.addText(`SPEND · ${data.month}`);
  header.font = Font.semiboldSystemFont(10);
  header.textColor = new Color("#94a3b8");
  w.addSpacer(4);

  const monthVal = w.addText(fmtSgd(data.month_spend));
  monthVal.font = Font.boldSystemFont(22);
  monthVal.textColor = Color.white();
  w.addSpacer(8);

  const todayRow = w.addText(`Today: ${fmtDay(data.today_spend)}`);
  todayRow.font = Font.mediumSystemFont(12);
  todayRow.textColor = new Color("#e2e8f0");

  const yestRow = w.addText(`Yesterday: ${fmtDay(data.yesterday_spend)}`);
  yestRow.font = Font.regularSystemFont(11);
  yestRow.textColor = new Color("#94a3b8");
  w.addSpacer(6);

  const claims = data.open_claims || { count: 0, remaining_sgd: 0 };
  const claimRow = w.addText(
    claims.count > 0
      ? `Claims: ${claims.count} (${fmtSgd(claims.remaining_sgd)} owed)`
      : "Claims: all settled"
  );
  claimRow.font = Font.semiboldSystemFont(11);
  claimRow.textColor = claims.count > 0 ? new Color("#38bdf8") : new Color("#4ade80");
} catch (err) {
  const msg = w.addText("Unable to refresh finance summary");
  msg.font = Font.mediumSystemFont(12);
  msg.textColor = new Color("#f87171");
}

if (config.runsInWidget) {
  Script.setWidget(w);
} else {
  await w.presentSmall();
}
Script.complete();
```

### iOS — Apple Shortcuts (Optional Quick Check / Siri)
1. Create a new Shortcut with **Get Contents of URL**:
   - URL: `https://<your-app>/api/widget/summary`
   - Method: `GET`
   - Header: `Authorization` = `Bearer ft_...`
2. Use **Get Dictionary Value** for `today_spend.sgd`, `yesterday_spend.sgd`, `month_spend`, and `open_claims.remaining_sgd`.
3. Add **Show Notification** or **Show Result** to display the formatted summary.

---

## 3. Android — KWGT / HTTP Shortcuts

### Option A: KWGT (Home Screen Widget via Tasker / HTTP Flow)
Because KWGT's built-in `wg()` helper does not send custom `Authorization` headers directly, pair KWGT with **HTTP Shortcuts** (free, open-source) or **Tasker** to fetch JSON and write a local cache file or broadcast a KWGT variable:

1. In **HTTP Shortcuts** (or Tasker `HTTP Request`):
   - Method: `GET`
   - URL: `https://<your-app>/api/widget/summary`
   - Header: `Authorization: Bearer ft_...`
   - Save response JSON to `/sdcard/Download/finance_summary.json` (or push variables to KWGT via `org.kustom.action.SEND_VAR`).
2. In **KWGT**, read the saved JSON (e.g. via Flow or Tasker broadcast variables):
   - Month spend: `S$$tc(n2w, ...)` or `$br(tasker, month_spend)$`
   - Today: `$br(tasker, today_text)$`
   - Yesterday: `$br(tasker, yesterday_text)$`
   - Open claims: `$br(tasker, claims_text)$`

### Option B: HTTP Shortcuts (One-Tap Widget / Quick Tile)
1. Install **HTTP Shortcuts** from Google Play / F-Droid.
2. Add a new shortcut:
   - **URL**: `https://<your-app>/api/widget/summary`
   - **Headers**: `Authorization: Bearer ft_...`
   - **Response Handling → Display as Dialog / Toast**, or add a short JavaScript **Scripting → Run on Success** formatter:

```javascript
const d = JSON.parse(response.body);
const fmtDay = (e) => {
  let s = `S$${e.sgd.toFixed(2)}`;
  if (e.foreign) {
    const f = Object.entries(e.foreign).map(([c, v]) => `${c} ${v.toFixed(2)}`).join(", ");
    s += ` (${f})`;
  }
  return s;
};
showToast(
  `Today: ${fmtDay(d.today_spend)}\n` +
  `Yesterday: ${fmtDay(d.yesterday_spend)}\n` +
  `${d.month}: S$${d.month_spend.toFixed(2)}\n` +
  `Open claims: ${d.open_claims.count} (S$${d.open_claims.remaining_sgd.toFixed(2)})`
);
```

---

## 4. Security Notes

- Tokens are scoped (`widget:read`, `transactions:write`) so a widget token cannot modify data and a shortcut token cannot read other routes.
- If a phone is lost or a script is shared accidentally, click **Revoke** in **Settings** to invalidate that token immediately.

---

## 5. Auto-Logging Shortcuts (`POST /api/ingest/quick`)

Create an API token in **Settings → Phone Widgets & Shortcut API Tokens** with **`transactions:write`** checked.

### Endpoint Contract

```http
POST https://<your-app-domain>/api/ingest/quick
Authorization: Bearer <YOUR_API_TOKEN>
Content-Type: application/json
```

Accepts either **structured JSON** (zero LLM latency for known shops in your Shop Memory) or **free-form text**:

```json
{
  "merchant": "FairPrice Finest",
  "amount": 18.40,
  "card_name": "UOB One",
  "source": "card"
}
```

or:

```json
{
  "text": "kopi 3.50"
}
```

- Positive `amount` defaults to an expense (`-18.40`) unless `"direction": "in"` is passed.
- Automatically applies your **Shop Memory** (category, clean display name, default account) and **deduplicates** against same-amount transactions within ±1 day (so Apple Pay + Gmail alerts never double-log).

### iOS — Apple Pay Tap Automation (Zero-Friction Auto-Log)
1. Open the **Shortcuts** app → **Automation** tab → **+** → **Transaction** (Wallet).
2. Choose **Any Card** (or specific cards), select **Run Immediately**, and tap **Next**.
3. Add **Get Contents of URL**:
   - **URL**: `https://<your-app-domain>/api/ingest/quick`
   - **Method**: `POST`
   - **Headers**: `Authorization` = `Bearer ft_...`, `Content-Type` = `application/json`
   - **Request Body (JSON)**:
     - `merchant` → **Shortcut Input → Merchant**
     - `amount` → **Shortcut Input → Amount**
     - `card_name` → **Shortcut Input → Card or Pass**
     - `source` → `card`
4. Done — every Apple Pay tap logs silently in the background with your remembered category!

### Android — 1-Tap Quick-Log (HTTP Shortcuts) or Notification Auto-Log (Tasker)
1. In **HTTP Shortcuts**, create a new POST shortcut to `https://<your-app-domain>/api/ingest/quick` with header `Authorization: Bearer ft_...`.
2. Add a prompt variable `{entry}` and set body to `{"text": "{entry}"}` (e.g. type `chicken rice 5.50` from your home screen).
3. For **Tasker / AutoNotification**, intercept your bank's payment notification and POST `{"merchant": "%merchant", "amount": %amount, "card_name": "%card", "source": "card"}` to the same endpoint.

