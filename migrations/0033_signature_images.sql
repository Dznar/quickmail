-- Inline images for user and per-address email signatures, plus sanitized HTML storage.
CREATE TABLE signature_images (
	id TEXT PRIMARY KEY,
	user_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
	filename TEXT NOT NULL,
	content_type TEXT NOT NULL,
	size_bytes INTEGER NOT NULL,
	storage_key TEXT NOT NULL,
	created_at TEXT NOT NULL DEFAULT (datetime('now'))
);

CREATE INDEX idx_signature_images_user ON signature_images(user_id);

ALTER TABLE users ADD COLUMN email_signature_html TEXT;
ALTER TABLE addresses ADD COLUMN signature_html TEXT;
