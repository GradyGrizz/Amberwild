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
  if (url.origin !== api) throw new Error('Unexpected App Store Connect URL.');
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

async function list(path, query) {
  const items = [];
  let page = await request(path, {query});
  while (true) {
    items.push(...page.data);
    if (!page.links?.next) return items;
    page = await request(page.links.next);
  }
}

const link = (type, id) => ({type, id});

async function findBuild(appID, buildNumber, waitForProcessing = true) {
  if (!/^\d+(?:\.\d+){0,2}$/.test(buildNumber)) throw new Error('Enter an App Store Connect build number such as 18.2.');
  const deadline = Date.now() + 14 * 60_000;
  let waiting = false;
  while (true) {
    const {data} = await request('/v1/builds', {query: {
      'filter[app]': appID,
      'filter[version]': buildNumber,
      'filter[preReleaseVersion.platform]': 'IOS',
      'fields[builds]': 'version,expired,processingState,usesNonExemptEncryption',
    }});
    const builds = data.filter(build => build.attributes.version === buildNumber);
    if (builds.length > 1) throw new Error(`Build ${buildNumber} is ambiguous in App Store Connect.`);
    const [build] = builds;
    const state = build?.attributes.processingState;
    if (waitForProcessing && build?.attributes.expired) throw new Error(`Build ${buildNumber} has expired.`);
    if (state === 'VALID') return build;
    if (state && state !== 'PROCESSING') throw new Error(`Build ${buildNumber} has processing state ${state}.`);
    if (!waitForProcessing) throw new Error(`Could not find processed build ${buildNumber}.`);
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

async function betaStatus(buildID) {
  const {data} = await request(`/v1/builds/${buildID}/buildBetaDetail`);
  return data.attributes;
}

const needsCompliance = status => status.internalBuildState === 'MISSING_EXPORT_COMPLIANCE'
  || status.externalBuildState === 'MISSING_EXPORT_COMPLIANCE';

async function confirmExemptEncryption(build) {
  if (build.attributes.usesNonExemptEncryption === true) {
    throw new Error('The build already declares non-exempt encryption. Check its export compliance in App Store Connect.');
  }
  const {data} = await request(`/v1/builds/${build.id}`, {method: 'PATCH', body: {data: {
    ...link('builds', build.id), attributes: {usesNonExemptEncryption: false},
  }}});
  if (data?.attributes?.usesNonExemptEncryption !== false) throw new Error('Apple did not confirm the export compliance update.');
  console.log('Apple recorded that the build uses no non-exempt encryption.');
  for (let attempt = 0; attempt < 12; attempt++) {
    const status = await betaStatus(build.id);
    if (!needsCompliance(status)) return status;
    await wait(5000);
  }
  throw new Error('Apple is still updating export compliance. Run TestFlight Beta again for this build later.');
}

async function updateBeta() {
  const buildNumber = required('TESTFLIGHT_BUILD');
  const notes = process.env.TESTFLIGHT_NOTES?.trim();
  const groupName = process.env.TESTFLIGHT_GROUP?.trim();
  const previousNumber = process.env.TESTFLIGHT_PREVIOUS_BUILD?.trim();
  const confirmExempt = process.env.TESTFLIGHT_CONFIRM_EXEMPT === 'true';
  const submitReview = process.env.TESTFLIGHT_SUBMIT_REVIEW === 'true';
  if (groupName && previousNumber) throw new Error('Specify a tester group or a previous build, one at a time.');
  const config = await readFile(new URL('../Pioneers/Pioneers.xcconfig', import.meta.url), 'utf8');
  const bundle = config.match(/^PRODUCT_BUNDLE_IDENTIFIER[ \t]*=[ \t]*([\w.-]+)[ \t]*$/m)?.[1];
  if (!bundle) throw new Error('No iOS bundle identifier found in the Xcode configuration.');
  const {data: apps} = await request('/v1/apps', {query: {'filter[bundleId]': bundle, 'fields[apps]': 'bundleId'}});
  if (apps.length !== 1 || apps[0].attributes.bundleId !== bundle) {
    throw new Error('The App Store Connect API key could not find the configured iOS app.');
  }
  const appID = apps[0].id;
  const build = await findBuild(appID, buildNumber);

  const targets = [];
  const groupPath = group => `/v1/betaGroups/${group.id}/relationships/builds`;
  const groupBuilds = group => list(groupPath(group), {limit: '200'});
  const includesBuild = (items, buildID) => items.some(item => item.id === buildID);
  if (groupName || previousNumber) {
    const groups = await list(`/v1/apps/${appID}/betaGroups`, {
      'fields[betaGroups]': 'name,hasAccessToAllBuilds,isInternalGroup', limit: '200',
    });
    if (groupName) {
      const matching = groups.filter(item => item.attributes.name === groupName);
      if (matching.length !== 1) throw new Error('The requested TestFlight group does not identify exactly one group of this app.');
      targets.push(matching[0]);
    } else {
      const previous = await findBuild(appID, previousNumber, false);
      for (const group of groups) {
        if (group.attributes.hasAccessToAllBuilds || includesBuild(await groupBuilds(group), previous.id)) targets.push(group);
      }
      if (!targets.length) throw new Error(`Build ${previousNumber} has no existing TestFlight group assignments.`);
    }
  }

  if (notes) {
    await saveNotes(build.id, notes);
    console.log(`What to Test notes verified for build ${buildNumber} (${locale}).`);
  }
  const report = status => {
    console.log(`Build ${buildNumber}. Internal status ${status.internalBuildState}. External status ${status.externalBuildState}.`);
  };
  let status = await betaStatus(build.id);
  report(status);
  if (needsCompliance(status)) {
    if (confirmExempt) {
      status = await confirmExemptEncryption(build);
      report(status);
    } else if (targets.length) {
      throw new Error('Complete export compliance before assigning the build to TestFlight groups.');
    }
  }
  let changed = false;
  for (const group of targets) {
    if (group.attributes.hasAccessToAllBuilds) continue;
    const isAssigned = async () => includesBuild(await groupBuilds(group), build.id);
    if (!await isAssigned()) {
      await request(groupPath(group), {method: 'POST', body: {data: [link('builds', build.id)]}});
      if (!await isAssigned()) throw new Error('Apple did not confirm assignment to the requested TestFlight group.');
      changed = true;
    }
  }
  if (targets.length) console.log(`Build ${buildNumber} verified for ${targets.length} requested TestFlight group(s).`);
  if (changed) {
    const updatedStatus = await betaStatus(build.id);
    if (updatedStatus.internalBuildState !== status.internalBuildState
      || updatedStatus.externalBuildState !== status.externalBuildState) report(updatedStatus);
    status = updatedStatus;
  }
  if (submitReview && targets.some(group => group.attributes.isInternalGroup === false)
    && status.externalBuildState === 'READY_FOR_BETA_SUBMISSION') {
    await request('/v1/betaAppReviewSubmissions', {method: 'POST', body: {data: {
      type: 'betaAppReviewSubmissions', relationships: {build: {data: link('builds', build.id)}},
    }}});
    console.log(`Build ${buildNumber} submitted to Apple for Beta App Review.`);
    report(await betaStatus(build.id));
  }
}

try {
  await updateBeta();
} catch (error) {
  console.error(error.message);
  process.exitCode = 1;
}
