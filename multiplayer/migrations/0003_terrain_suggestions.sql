ALTER TABLE terrain_survey_votes ADD COLUMN suggestion TEXT NOT NULL DEFAULT '';
ALTER TABLE terrain_survey_votes ADD COLUMN revision INTEGER NOT NULL DEFAULT 1;
