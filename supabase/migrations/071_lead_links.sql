-- Each company's own lead system. A company without a row has no link, and
-- nothing about its customers is sent anywhere. Server only (no policy): the
-- token is a secret, stored encrypted. Set with scripts/set-lead-link.sh.
CREATE TABLE IF NOT EXISTS lead_links (
  account_id  UUID PRIMARY KEY REFERENCES accounts(id) ON DELETE CASCADE,
  url         TEXT NOT NULL,
  token       TEXT NOT NULL,
  -- Where the lead system's listing paths (/cars/...) live.
  website_url TEXT,
  created_at  TIMESTAMPTZ NOT NULL DEFAULT NOW()
);
ALTER TABLE lead_links ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON lead_links FROM anon, authenticated;
