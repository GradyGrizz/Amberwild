import {createPrivateKey, sign} from 'node:crypto';
import {readFile} from 'node:fs/promises';
import {setTimeout as wait} from 'node:timers/promises';

const api = 'https://api.appstoreconnect.apple.com';
const locale = 'en-US';

function required(name) {
  const value = process.env[name]?.trim();
  if (!value) throw new Error(`Set ${name} before running TestFlight metadata.`);
  return value;
}

const key = createPrivateKey(required('ASC_PRIVATE_KEY'));
const keyID = required('ASC_KEY_ID');
const issuer = required('ASC_ISSUER_ID');

function token() {
  const now = Math.floor(Date.now() / 1000);
  const encode = value => Buffer.from(JSON.stringify(value)).toString('base64url');
  const header = encode({alg: 'ES256', kid: keyID, typ: 'JWT'});
  const claims = encode({iss: issuer, iat: now, exp: now + 300, aud: 'appstoreconnect-v1'});
  const data = `${header}.${claims}`;
  const signature = sign('sha256', Buffer.from(data), {key, dsaEncoding: 'ieee-p1363'});
  return `${data}.${signature.toString('base64url')}`;
}

async function request(path, {method = 'GET', query = {}, body} = {}) {
  const url = new URL(path, api);
  for (const [name, value] of Object.entries(query)) url.searchParams.set(name, value);
  const response = await fetch(url, {
    method,
    headers: {Authorization: `Bearer ${token()}`, Accept: 'application/json',
      ...(body ? {'Content-Type': 'application/json'} : {})},
    body: body ? JSON.stringify(body) : undefined,
    redirect: 'error',
    signal: AbortSignal.timeout(20_000),
  });
  if (response.status === 204) return;
  const payload = await response.json().catch(() => null);
  if (!response.ok) {
    const codes = (payload?.errors ?? []).map(error => error.code).filter(code => /^[A-Z0-9_.-]+$/.test(code ?? ''));
    throw new Error(`App Store Connect ${method} ${url.pathname} returned HTTP ${response.status}${codes.length ? ` (${codes.join(', ')})` : ''}.`);
  }
  return payload;
}

const link = (type, id) => ({type, id});

async function findBuild(appID, buildNumber) {
  const deadline = Date.now() + 14 * 60_000;
  let waiting = false;
  while (true) {
    const {data} = await request('/v1/builds', {query: {
      'filter[app]': appID,
      'filter[version]': buildNumber,
      'filter[preReleaseVersion.platform]': 'IOS',
      'fields[builds]': 'version,expired,processingState',
    }});
    const builds = data.filter(build => build.attributes.version === buildNumber);
    if (builds.length > 1) throw new Error(`Build ${buildNumber} is ambiguous in App Store Connect.`);
    const [build] = builds;
    const state = build?.attributes.processingState;
    if (build?.attributes.expired) throw new Error(`Build ${buildNumber} has expired.`);
    if (state === 'VALID') return build;
    if (state && state !== 'PROCESSING') throw new Error(`Build ${buildNumber} has processing state ${state}.`);
    if (Date.now() >= deadline) throw new Error(`Apple is still processing build ${buildNumber}. Run TestFlight Beta again for this build later.`);
    if (!waiting) {
      console.log(`Waiting for Apple to finish processing build ${buildNumber}.`);
      waiting = true;
    }
    await wait(15_000);
  }
}

async function saveNotes(buildID, notes) {
  const {data} = await request(`/v1/builds/${buildID}/betaBuildLocalizations`, {query: {limit: '200'}});
  const existing = data.find(item => item.attributes.locale === locale);
  if (existing?.attributes.whatsNew === notes) return;
  const result = existing
    ? await request(`/v1/betaBuildLocalizations/${existing.id}`, {method: 'PATCH', body: {data: {
      ...link('betaBuildLocalizations', existing.id), attributes: {whatsNew: notes},
    }}})
    : await request('/v1/betaBuildLocalizations', {method: 'POST', body: {data: {
      type: 'betaBuildLocalizations', attributes: {locale, whatsNew: notes},
      relationships: {build: {data: link('builds', buildID)}},
    }}});
  if (result?.data?.attributes?.whatsNew !== notes) throw new Error('Apple did not confirm the requested What to Test notes.');
}

async function updateBeta() {
  const buildNumber = required('TESTFLIGHT_BUILD');
  if (!/^\d+(?:\.\d+){0,2}$/.test(buildNumber)) throw new Error('Enter an App Store Connect build number such as 18.2.');
  const notes = process.env.TESTFLIGHT_NOTES?.trim();
  const groupName = process.env.TESTFLIGHT_GROUP?.trim();
  const config = await readFile(new URL('../Pioneers/Pioneers.xcconfig', import.meta.url), 'utf8');
  const bundle = config.match(/^PRODUCT_BUNDLE_IDENTIFIER[ \t]*=[ \t]*([\w.-]+)[ \t]*$/m)?.[1];
  if (!bundle) throw new Error('No iOS bundle identifier found in the Xcode configuration.');
  const {data: apps} = await request('/v1/apps', {query: {'filter[bundleId]': bundle, 'fields[apps]': 'bundleId'}});
  if (apps.length !== 1 || apps[0].attributes.bundleId !== bundle) {
    throw new Error('The App Store Connect API key could not find the configured iOS app.');
  }
  const appID = apps[0].id;
  const build = await findBuild(appID, buildNumber);

  let group;
  if (groupName) {
    const {data} = await request('/v1/betaGroups', {query: {
      'filter[app]': appID, 'filter[name]': groupName, 'fields[betaGroups]': 'name,isInternalGroup',
    }});
    const groups = data.filter(item => item.attributes.name === groupName);
    if (groups.length !== 1) throw new Error('The requested TestFlight group does not identify exactly one group of this app.');
    [group] = groups;
  }

  if (notes) {
    await saveNotes(build.id, notes);
    console.log(`What to Test notes verified for build ${buildNumber} (${locale}).`);
  }
  const target = group ? {'filter[id]': group.id} : {};
  const groupLinks = () => request('/v1/betaGroups', {query: {
    'filter[app]': appID, 'filter[builds]': build.id, 'fields[betaGroups]': 'isInternalGroup', ...target,
  }});
  let {data: assigned} = await groupLinks();
  if (group && !assigned.some(item => item.id === group.id)) {
    await request(`/v1/builds/${build.id}/relationships/betaGroups`, {method: 'POST', body: {data: [link('betaGroups', group.id)]}});
    ({data: assigned} = await groupLinks());
    if (!assigned.some(item => item.id === group.id)) throw new Error('Apple did not confirm assignment to the requested TestFlight group.');
  }
  const {data: detail} = await request(`/v1/builds/${build.id}/buildBetaDetail`);
  console.log(`Build ${buildNumber} is assigned to ${assigned.length} ${group ? 'matching ' : ''}TestFlight group(s).`);
  console.log(`Internal status: ${detail.attributes.internalBuildState}. External status: ${detail.attributes.externalBuildState}.`);
}

updateBeta().catch(error => {
  console.error(error.message);
  process.exitCode = 1;
});
