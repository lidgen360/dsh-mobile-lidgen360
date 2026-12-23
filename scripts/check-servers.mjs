/**
 * Launcher endpoint checks: one Harness, several addresses, one order.
 *
 * The app ships to phones that move between Wi-Fi and mobile data, so the
 * "which address do I open" decision must be a pure, testable rule and not a
 * chain of ifs inside the DOM code:
 *
 *  - the address that answered last time goes first (`lastGood`);
 *  - the paired address comes next;
 *  - the public fallback from the pairing code is tried last;
 *  - duplicates and unusable entries never reach the probe.
 *
 * Run: `node --test scripts/check-servers.mjs`
 */
import assert from 'node:assert/strict'
import { test } from 'node:test'

import {
  candidateUrls,
  isPrivateHost,
  normalizeUrl,
  parseSavedServers,
  pickFirstReachable,
  preferredAnswered,
  serverLabel,
  upsertServer,
  withAnswer,
} from '../src/servers.ts'

const NOW = 1_800_000_000_000

test('normalizeUrl: origin only, trailing slash, http only for private hosts', () => {
  assert.equal(normalizeUrl('http://192.168.0.110:3081/chat?x=1#y'), 'http://192.168.0.110:3081/')
  assert.equal(normalizeUrl('https://tim.lidogenerator.top/dsh-pair/panel?key=k'), 'https://tim.lidogenerator.top/')
  assert.equal(normalizeUrl('http://public.example.com/'), undefined, 'public http is refused')
  assert.equal(normalizeUrl('ftp://192.168.0.1/'), undefined)
  assert.equal(normalizeUrl('not a url'), undefined)
  assert.equal(normalizeUrl(''), undefined)
  assert.equal(normalizeUrl(undefined), undefined)
})

test('isPrivateHost: loopback, private ranges and .local only', () => {
  for (const host of ['127.0.0.1', '192.168.1.5', '10.1.2.3', '172.20.0.9', 'localhost', 'printer.local']) {
    assert.equal(isPrivateHost(host), true, host)
  }
  for (const host of ['tim.lidogenerator.top', '8.8.8.8', 'dsh.example.ts.net']) {
    assert.equal(isPrivateHost(host), false, host)
  }
})

test('candidateUrls: last good address, then paired, then the public fallback', () => {
  const server = {
    url: 'http://192.168.0.110:3081/',
    alt: 'https://tim.lidogenerator.top/',
    label: 'lan',
    lastGood: 'https://tim.lidogenerator.top/',
  }
  assert.deepEqual(candidateUrls(server), ['https://tim.lidogenerator.top/', 'http://192.168.0.110:3081/'])
})

test('candidateUrls: duplicates and garbage are dropped', () => {
  const server = {
    url: 'http://192.168.0.110:3081/',
    alt: 'http://192.168.0.110:3081/',
    label: 'lan',
    lastGood: 'http://public.example.com/',
  }
  assert.deepEqual(candidateUrls(server), ['http://192.168.0.110:3081/'])
})

test('pickFirstReachable: the first address that answered wins', () => {
  const server = { url: 'http://192.168.0.110:3081/', alt: 'https://tim.lidogenerator.top/', label: 'both' }
  const up = new Set(['https://tim.lidogenerator.top/'])
  assert.equal(pickFirstReachable(server, url => up.has(url)), 'https://tim.lidogenerator.top/')
  assert.equal(pickFirstReachable(server, () => false), undefined)
})

test('parseSavedServers: keeps a Harness with both addresses, tolerates garbage', () => {
  const raw = JSON.stringify([
    { url: 'http://192.168.0.110:3081/', alt: 'https://tim.lidogenerator.top/', label: 'дом', primary: true },
    { url: 'http://192.168.0.110:3081/', label: 'дубль' },
    { url: 'ftp://nope/' },
    { url: 'https://harness.example/', primary: true },
    'junk',
    { url: 'https://harness.example/', label: 'ещё дубль' },
  ])
  const servers = parseSavedServers(raw)
  assert.equal(servers.length, 2)
  assert.equal(servers[0].url, 'http://192.168.0.110:3081/')
  assert.equal(servers[0].alt, 'https://tim.lidogenerator.top/')
  assert.equal(servers[0].primary, true)
  // Only one entry may be primary, and no duplicated Harness may survive.
  assert.equal(servers[1].url, 'https://harness.example/')
  assert.equal(servers[1].primary, undefined)
})

test('parseSavedServers: an old-format entry without label or alt still loads', () => {
  const servers = parseSavedServers(JSON.stringify([{ url: 'http://192.168.43.119:3090/' }]))
  assert.equal(servers.length, 1)
  assert.equal(servers[0].label, serverLabel('http://192.168.43.119:3090/'))
  assert.equal(servers[0].alt, undefined)
})

test('parseSavedServers: broken storage is empty, not a crash', () => {
  assert.deepEqual(parseSavedServers(null), [])
  assert.deepEqual(parseSavedServers('{oops'), [])
  assert.deepEqual(parseSavedServers('{"url":"x"}'), [])
})

test('withAnswer: the answering address becomes the next preferred one', () => {
  const server = { url: 'http://192.168.0.110:3081/', alt: 'https://tim.lidogenerator.top/', label: 'дом' }
  const answered = withAnswer(server, 'https://tim.lidogenerator.top/', NOW)
  assert.equal(answered.lastGood, 'https://tim.lidogenerator.top/')
  assert.equal(answered.lastSeen, NOW)
  assert.deepEqual(candidateUrls(answered)[0], 'https://tim.lidogenerator.top/')
})

test('upsertServer: pairing twice keeps one entry and both addresses', () => {
  const first = upsertServer([], { url: 'http://192.168.0.110:3081/', alt: 'https://tim.lidogenerator.top/' }, NOW)
  assert.equal(first.length, 1)
  assert.equal(first[0].primary, true)
  assert.equal(first[0].alt, 'https://tim.lidogenerator.top/')

  // Re-pairing by the public address must find the same Harness, not add a row.
  const second = upsertServer(first, { url: 'https://tim.lidogenerator.top/' }, NOW + 1)
  assert.equal(second.length, 1)
  assert.equal(second[0].url, 'http://192.168.0.110:3081/')
  assert.equal(second[0].primary, true)
})

test('upsertServer: a fallback never becomes its own row', () => {
  const servers = upsertServer([], { url: 'https://tim.lidogenerator.top/' }, NOW)
  assert.equal(servers.length, 1)
  assert.equal(servers[0].url, 'https://tim.lidogenerator.top/')
  assert.equal(servers[0].alt, undefined)
})

test('preferredAnswered: the local route wins when both answered', () => {
  const both = ['https://tim.lidogenerator.top/', 'http://192.168.0.110:3081/']
  assert.equal(preferredAnswered(both), 'http://192.168.0.110:3081/')
  assert.equal(preferredAnswered(['https://tim.lidogenerator.top/']), 'https://tim.lidogenerator.top/')
  assert.equal(preferredAnswered([]), undefined)
})
