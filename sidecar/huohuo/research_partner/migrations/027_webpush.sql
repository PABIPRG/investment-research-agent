-- Web Push is another transport of the existing notification owner.
CREATE TABLE notification_webpush_keys (
    id INTEGER PRIMARY KEY CHECK(id=1), private_key TEXT NOT NULL, public_key TEXT NOT NULL
);
CREATE TABLE notification_webpush_devices (
    id TEXT PRIMARY KEY, principal TEXT NOT NULL, endpoint_hash TEXT NOT NULL UNIQUE,
    subscription TEXT NOT NULL, origin TEXT NOT NULL, label TEXT NOT NULL,
    status TEXT NOT NULL CHECK(status IN ('active','removed','expired')),
    revision INTEGER NOT NULL, created_at REAL NOT NULL, updated_at REAL NOT NULL,
    activated_at REAL NOT NULL
);
CREATE INDEX notification_webpush_owner ON notification_webpush_devices(principal,status);
CREATE TABLE notification_webpush_deliveries (
    decision_id TEXT NOT NULL, subscription_id TEXT NOT NULL REFERENCES notification_webpush_devices(id),
    revision INTEGER NOT NULL, status TEXT NOT NULL, attempts INTEGER NOT NULL DEFAULT 0,
    permit_id TEXT, detail TEXT NOT NULL DEFAULT '', updated_at REAL NOT NULL,
    PRIMARY KEY(decision_id,subscription_id)
);
CREATE TABLE notification_webpush_test_targets (
    test_id TEXT PRIMARY KEY REFERENCES notification_tests(test_id),
    subscription_id TEXT NOT NULL REFERENCES notification_webpush_devices(id), revision INTEGER NOT NULL
);
