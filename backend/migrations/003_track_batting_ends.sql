ALTER TABLE innings
  ADD COLUMN IF NOT EXISTS striker_index SMALLINT NOT NULL DEFAULT 0,
  ADD COLUMN IF NOT EXISTS non_striker_index SMALLINT NOT NULL DEFAULT 1;

DO $$
BEGIN
  IF NOT EXISTS (
    SELECT 1 FROM pg_constraint WHERE conname = 'innings_batting_order_valid'
  ) THEN
    ALTER TABLE innings ADD CONSTRAINT innings_batting_order_valid
      CHECK (
        striker_index BETWEEN 0 AND 10
        AND non_striker_index BETWEEN 0 AND 10
        AND striker_index <> non_striker_index
      );
  END IF;
END $$;
