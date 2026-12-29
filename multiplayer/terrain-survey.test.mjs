import assert from 'node:assert/strict';
import {readFile} from 'node:fs/promises';
import {DatabaseSync} from 'node:sqlite';
import test from 'node:test';
import './build.mjs';

const {default: worker} = await import('./worker.mjs');

test('the approved terrain ballot records one anonymous vote per voter', async () => {
  using database = new DatabaseSync(':memory:');
  database.exec(await readFile(new URL('./migrations/0002_terrain_survey.sql', import.meta.url), 'utf8'));
  const ballot = 'terrain-01', voter = 'a'.repeat(32), existing = 'c'.repeat(32);
  database.prepare('INSERT INTO terrain_survey_votes (ballot, voter, choice) VALUES (?, ?, ?)')
    .run(ballot, existing, 'painted');
  database.exec(await readFile(new URL('./migrations/0003_terrain_suggestions.sql', import.meta.url), 'utf8'));
  const DB = {
    prepare(sql) {
      const statement = database.prepare(sql);
      return {bind: (...args) => ({
        run: async () => statement.run(...args),
        first: async () => statement.get(...args),
      })};
    },
  };
  const endpoint = 'https://rooms.example/api/v1/terrain-survey';
  const request = body => worker.fetch(new Request(endpoint, body ? {method: 'POST', body: JSON.stringify(body)} : {}), {DB});
  assert.deepEqual(await (await request()).json(), {ballot, choices: ['softened', 'painted', 'tabletop', 'narrow-verges'], editable: true});

  const draftVote = await request({ballot, voter, choice: 'future-draft'});
  assert.equal(draftVote.status, 400);
  assert.equal((await request({ballot: 'old-ballot', voter, choice: 'painted'})).status, 400);
  assert.equal((await request({ballot, voter: 'invalid', choice: 'painted'})).status, 400);
  assert.equal((await request({ballot, voter, choice: 'painted', suggestion: 'a'.repeat(501)})).status, 400);
  assert.equal((await request({ballot, voter, choice: 'painted', revision: 1})).status, 409);

  for (const [choice, suggestion] of [['painted', ' A softer shoreline '], ['softened', 'Duplicate']]) {
    const vote = await request({ballot, voter, choice, suggestion});
    assert.equal(vote.status, 200);
    assert.deepEqual(await vote.json(), {ballot, choice: 'painted', suggestion: 'A softer shoreline', revision: 1});
  }
  const revised = await request({ballot, voter, choice: 'softened', suggestion: 'More contrast on ore', revision: 1});
  const newVote = {ballot, choice: 'softened', suggestion: 'More contrast on ore', revision: 2};
  assert.deepEqual(await revised.json(), newVote);
  assert.deepEqual(await (await request({...newVote, voter, revision: 1})).json(), newVote);
  const stale = await request({ballot, voter, choice: 'tabletop', revision: 1});
  assert.deepEqual(await stale.json(), {...newVote, conflict: true});
  const feedbackOnly = await request({ballot, voter, choice: 'softened', revision: 2, suggestion: ''});
  assert.deepEqual(await feedbackOnly.json(), {ballot, choice: 'softened', suggestion: '', revision: 3});
  const upgraded = await request({ballot, voter: existing, choice: 'narrow-verges', revision: 1, suggestion: 'Clear resource edges'});
  assert.deepEqual(await upgraded.json(), {ballot, choice: 'narrow-verges', suggestion: 'Clear resource edges', revision: 2});
  assert.equal((await request({ballot, voter: 'b'.repeat(32), choice: 'tabletop'})).status, 200);
  const totals = database.prepare('SELECT choice, count(*) AS votes FROM terrain_survey_votes GROUP BY choice ORDER BY choice').all();
  assert.deepEqual(totals.map(row => [row.choice,row.votes]), [['narrow-verges',1],['softened',1],['tabletop',1]]);
});
