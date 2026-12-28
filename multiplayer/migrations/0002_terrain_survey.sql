CREATE TABLE IF NOT EXISTS terrain_survey_votes (
  ballot TEXT NOT NULL,
  voter TEXT NOT NULL,
  choice TEXT NOT NULL,
  PRIMARY KEY (ballot, voter)
);
