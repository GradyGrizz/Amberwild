import assert from 'node:assert/strict';
import {readFile} from 'node:fs/promises';
import {DatabaseSync} from 'node:sqlite';
import test from 'node:test';
import './build.mjs';

const {default: worker} = await import('./worker.mjs');

test('the approved terrain ballot records one anonymous vote per voter', async () => {
  using database = new DatabaseSync(':memory:');
  database.exec(await readFile(new URL('./migrations/0002_terrain_survey.sql', import.meta.url), 'utf8'));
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
  assert.deepEqual(await (await request()).json(), {ballot: 'terrain-01', choices: ['softened', 'painted', 'tabletop']});

  const ballot = 'terrain-01', voter = 'a'.repeat(32);
  const draftVote = await request({ballot, voter, choice: 'future-draft'});
  assert.equal(draftVote.status, 400);
  assert.equal((await request({ballot: 'old-ballot', voter, choice: 'painted'})).status, 400);
  assert.equal((await request({ballot, voter: 'invalid', choice: 'painted'})).status, 400);

  for (const choice of ['painted', 'painted', 'softened']) {
    const vote = await request({ballot, voter, choice});
    assert.equal(vote.status, 200);
    assert.deepEqual(await vote.json(), {ballot, choice: 'painted'});
  }
  assert.equal((await request({ballot, voter: 'b'.repeat(32), choice: 'tabletop'})).status, 200);
  const totals = database.prepare('SELECT choice, count(*) AS votes FROM terrain_survey_votes GROUP BY choice ORDER BY choice').all();
  assert.deepEqual(totals.map(row => [row.choice,row.votes]), [['painted',1],['tabletop',1]]);
});
