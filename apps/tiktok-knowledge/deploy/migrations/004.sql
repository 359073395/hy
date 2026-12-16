-- Grandfather only the public advanced chapters that existed at upgrade.
ALTER TABLE users ADD COLUMN legacy_chapters uuid[] NOT NULL DEFAULT '{}';
UPDATE users SET legacy_chapters=ARRAY(SELECT id FROM chapters WHERE module IN ('M7','M8') AND is_public)
WHERE role='employee';
CREATE TABLE chapter_progress (
  user_id uuid REFERENCES users(id) ON DELETE CASCADE,
  chapter_id uuid REFERENCES chapters(id) ON DELETE CASCADE,
  completed_at timestamptz NOT NULL DEFAULT now(), PRIMARY KEY(user_id,chapter_id)
);
CREATE TABLE exam_grants (
  id uuid PRIMARY KEY, user_id uuid NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  exam_id uuid NOT NULL REFERENCES exams(id) ON DELETE CASCADE,
  granted_by uuid REFERENCES users(id) ON DELETE SET NULL, quantity integer NOT NULL CHECK(quantity BETWEEN 1 AND 10),
  reason text NOT NULL, created_at timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX exam_grants_user_exam ON exam_grants(user_id,exam_id);
CREATE INDEX exam_review_queue ON exam_records((status='obj_passed') DESC, created_at DESC, id DESC);
