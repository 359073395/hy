-- A token identifies one committed manual state, including across restarts or restores.
-- No HTML, users, exams or credentials are copied into this journal.
CREATE TABLE public.manual_changes (
  seq bigint GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  token uuid NOT NULL UNIQUE DEFAULT gen_random_uuid(),
  chapter_id uuid
);
INSERT INTO public.manual_changes (chapter_id) VALUES (NULL);

CREATE FUNCTION public.record_manual_change() RETURNS trigger
LANGUAGE plpgsql SECURITY DEFINER SET search_path = pg_catalog, pg_temp AS $$
DECLARE old_id uuid; new_id uuid;
BEGIN
  IF TG_OP <> 'TRUNCATE' THEN
    IF TG_OP <> 'INSERT' THEN
      IF TG_TABLE_NAME = 'chapters' THEN old_id := OLD.id; ELSE old_id := OLD.chapter_id; END IF;
    END IF;
    IF TG_OP <> 'DELETE' THEN
      IF TG_TABLE_NAME = 'chapters' THEN new_id := NEW.id; ELSE new_id := NEW.chapter_id; END IF;
    END IF;
  END IF;
  -- Allocate positions in commit order; a later writer cannot overtake an open transaction.
  PERFORM pg_advisory_xact_lock(581927105);
  INSERT INTO public.manual_changes(chapter_id) VALUES (coalesce(new_id, old_id));
  IF old_id IS NOT NULL AND new_id IS NOT NULL AND old_id <> new_id THEN
    INSERT INTO public.manual_changes(chapter_id) VALUES (old_id);
  END IF;
  RETURN NULL;
END $$;
REVOKE ALL ON FUNCTION public.record_manual_change() FROM PUBLIC;
CREATE TRIGGER manual_chapter_changes AFTER INSERT OR DELETE OR
  UPDATE OF id, module, section_no, title, sort_order, is_public ON public.chapters
  FOR EACH ROW EXECUTE FUNCTION public.record_manual_change();
CREATE TRIGGER manual_body_changes AFTER INSERT OR DELETE OR
  UPDATE OF chapter_id, html, version, updated_at ON public.content_blocks
  FOR EACH ROW EXECUTE FUNCTION public.record_manual_change();
CREATE TRIGGER manual_chapter_reset AFTER TRUNCATE ON public.chapters
  FOR EACH STATEMENT EXECUTE FUNCTION public.record_manual_change();
CREATE TRIGGER manual_body_reset AFTER TRUNCATE ON public.content_blocks
  FOR EACH STATEMENT EXECUTE FUNCTION public.record_manual_change();
