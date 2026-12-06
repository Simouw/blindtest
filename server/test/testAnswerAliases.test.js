import test from 'node:test';
import assert from 'node:assert/strict';
import { artistAliases, evaluateSubmission, titleAliases } from '../src/fuzzyMatch.js';

test('title suffixes do not block the base song title', () => {
  const track = {
    artist: "K'naan",
    title: "Wavin' Flag - Coca-Cola Celebration",
    aliasesArtist: [],
    aliasesTitle: []
  };
  assert.ok(titleAliases(track).includes("Wavin' Flag"));
  const result = evaluateSubmission('Wavin flags', track);
  assert.equal(result.foundTitle, true);
  assert.equal(result.foundArtist, false);
});

test('primary, comma-separated and featured artists are all accepted', () => {
  const track = {
    artist: 'Daft Punk, Pharrell Williams',
    artists: ['Daft Punk', 'Pharrell Williams'],
    title: 'Get Lucky',
    aliasesArtist: [],
    aliasesTitle: []
  };
  assert.ok(artistAliases(track).includes('Pharrell Williams'));
  assert.equal(evaluateSubmission('Daft Punk', track).foundArtist, true);
  assert.equal(evaluateSubmission('Pharrell Williams', track).foundArtist, true);
  assert.equal(evaluateSubmission('Daft Punk, Pharrell Williams', track).foundArtist, true);
});

test('featured artists from streaming metadata are accepted', () => {
  const track = {
    artist: "K'naan",
    artists: ["K'naan", 'will.i.am'],
    title: 'Wavin Flag',
    aliasesArtist: [],
    aliasesTitle: []
  };
  assert.equal(evaluateSubmission('Knaan', track).foundArtist, true);
  assert.equal(evaluateSubmission('will.i.am', track).foundArtist, true);
});

test('combined artist-title submissions work with a suffixed title', () => {
  const track = {
    artist: "K'naan",
    title: "Wavin' Flag - Coca-Cola Celebration",
    aliasesArtist: [],
    aliasesTitle: []
  };
  const result = evaluateSubmission("Knaan - Wavin flags", track);
  assert.equal(result.foundArtist, true);
  assert.equal(result.foundTitle, true);
  assert.equal(result.foundBoth, true);
});
