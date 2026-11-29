-- Each show's own full instructions for the writing service (its template with {placeholders}).
-- An empty template means the built-in default (the subject prompt followed by the app's rules), so
-- every existing show keeps sending exactly what it sent before until the owner edits it.
-- Nothing is deleted or rewritten: only an empty column is added. Cloudflare applies each migration
-- file once and records it, so this column is not added twice.
ALTER TABLE shows ADD COLUMN template TEXT NOT NULL DEFAULT '';
