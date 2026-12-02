import { useEffect, useState } from "react";

const API_BASE_URL = import.meta.env.VITE_API_BASE_URL || "";
const APP_LINK_BASE_URL =
  import.meta.env.VITE_APP_LINK_BASE_URL ||
  (typeof window !== "undefined" ? window.location.origin : "");
const HISTORY_KEY = "cliplink_history_v1";

function loadLocalHistory() {
  try {
    const raw = localStorage.getItem(HISTORY_KEY);
    const parsed = raw ? JSON.parse(raw) : [];
    return Array.isArray(parsed) ? parsed.slice(0, 20) : [];
  } catch (_) {
    return [];
  }
}

export default function App() {
  const [url, setUrl] = useState("");
  const [ttlDays, setTtlDays] = useState(0);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState("");
  const [createdLink, setCreatedLink] = useState(null);
  const [copiedCode, setCopiedCode] = useState("");
  const [history, setHistory] = useState(loadLocalHistory);

  useEffect(() => {
    try {
      localStorage.setItem(HISTORY_KEY, JSON.stringify(history.slice(0, 20)));
    } catch (_) {}
  }, [history]);

  async function handleSubmit(event) {
    event.preventDefault();
    setLoading(true);
    setError("");

    try {
      const response = await fetch(getLinksEndpoint(), {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ originalUrl: url, ttlDays }),
      });

      const data = await response.json();
      if (!response.ok) {
        throw new Error(data.error || "Could not shorten URL");
      }

      setCreatedLink(data.link);
      setHistory((prev) => [data.link, ...prev.filter((i) => i.short_code !== data.link.short_code)].slice(0, 20));
      setUrl("");
    } catch (submitError) {
      if (submitError instanceof TypeError) {
        setError("API unavailable. Run frontend and backend together.");
      } else {
        setError(submitError.message);
      }
    } finally {
      setLoading(false);
    }
  }

  async function copyLink(shortCode) {
    const value = `${APP_LINK_BASE_URL}/r/${shortCode}`;
    await navigator.clipboard.writeText(value);
    setCopiedCode(shortCode);
    setTimeout(() => setCopiedCode((curr) => (curr === shortCode ? "" : curr)), 1800);
  }

  return (
    <div className="page-shell">
      <main className="page">
        <section className="hero">
          <div className="hero-copy">
            <div className="brand-header">
              <img src="/brand-mark.svg" alt="ClipLink Logo" className="brand-logo" width="36" height="36" />
              <span className="brand-name">ClipLink</span>
            </div>
            <p className="eyebrow">Fast URL Shortening</p>
            <h1>Shorten links without the mess.</h1>
            <p className="hero-text">
              Turn long URLs into clean, compact links you can share anywhere in seconds.
            </p>

            <div className="feature-strip">
              <span>Clean short URLs</span>
              <span>Instant copy</span>
              <span>Private local history</span>
            </div>
          </div>

          <div className="hero-card">
            <div className="card-copy">
              <p className="card-eyebrow">Create Link</p>
              <h2>Paste URL. Get shareable link.</h2>
            </div>

            <form onSubmit={handleSubmit} className="shortener-form">
              <label htmlFor="url-input">Paste long URL</label>
              <input
                id="url-input"
                type="url"
                placeholder="https://example.com/blog/how-i-built-this"
                value={url}
                onChange={(event) => setUrl(event.target.value)}
                required
              />
              <label htmlFor="ttl-select">Link expiry (optional)</label>
              <select
                id="ttl-select"
                value={ttlDays}
                onChange={(event) => setTtlDays(Number(event.target.value))}
              >
                <option value={0}>Never</option>
                <option value={7}>7 days</option>
                <option value={30}>30 days</option>
                <option value={90}>90 days</option>
                <option value={365}>1 year</option>
              </select>
              <button type="submit" disabled={loading}>
                {loading ? "Shortening..." : "Create short link"}
              </button>
            </form>

            {error ? (
              <p className="error-text" role="alert" aria-live="polite">
                {error}
              </p>
            ) : null}

            {createdLink ? (
              <div className="result-card" aria-live="polite">
                <p className="result-label">Your short link</p>
                <strong>{`${APP_LINK_BASE_URL}/r/${createdLink.short_code}`}</strong>
                <button
                  type="button"
                  className="ghost-button"
                  onClick={() => copyLink(createdLink.short_code)}
                >
                  {copiedCode === createdLink.short_code ? "Copied!" : "Copy"}
                </button>
              </div>
            ) : null}

            {history.length > 0 ? (
              <div className="result-card" style={{ marginTop: "1rem" }}>
                <p className="result-label">Your recent links (browser-local)</p>
                <ul style={{ listStyle: "none", padding: 0, margin: "0.5rem 0 0" }}>
                  {history.slice(0, 5).map((item) => (
                    <li
                      key={item.short_code}
                      style={{ display: "flex", justifyContent: "space-between", alignItems: "center", gap: "0.5rem", marginBottom: "0.4rem" }}
                    >
                      <span style={{ fontSize: "0.85rem", overflow: "hidden", textOverflow: "ellipsis", whiteSpace: "nowrap" }}>
                        /r/{item.short_code}
                      </span>
                      <button
                        type="button"
                        className="ghost-button"
                        onClick={() => copyLink(item.short_code)}
                      >
                        {copiedCode === item.short_code ? "Copied!" : "Copy"}
                      </button>
                    </li>
                  ))}
                </ul>
              </div>
            ) : null}
          </div>
        </section>
      </main>
    </div>
  );
}

function getLinksEndpoint() {
  return API_BASE_URL ? `${API_BASE_URL}/api/links` : "/api/links";
}
