-- User-requested valuation results never act as a price cache or change the holdings ledger.
CREATE TABLE IF NOT EXISTS investment_valuations (
    principal TEXT NOT NULL,
    request_id TEXT NOT NULL,
    valuation_id TEXT NOT NULL UNIQUE,
    fact_version INTEGER NOT NULL,
    ticket_digest TEXT NOT NULL,
    summary TEXT NOT NULL,
    created_at TEXT NOT NULL,
    PRIMARY KEY(principal,request_id)
);
CREATE UNIQUE INDEX IF NOT EXISTS investment_valuation_once ON investment_valuations(principal,ticket_digest);
