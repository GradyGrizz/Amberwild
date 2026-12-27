import {randomUUID} from 'node:crypto';
import {spawnSync} from 'node:child_process';
import {appendFile, readFile, unlink, writeFile} from 'node:fs/promises';
import {setTimeout as wait} from 'node:timers/promises';
import {fileURLToPath} from 'node:url';

const account = (process.env.CLOUDFLARE_ACCOUNT_ID ?? '').trim();
const token = (process.env.CLOUDFLARE_API_TOKEN ?? '').trim();
const directory = new URL('./', import.meta.url);
const config = await readFile(new URL('wrangler.toml', directory), 'utf8');
const worker = config.match(/^name\s*=\s*"([a-z0-9-]+)"$/m)?.[1];
const database = config.match(/^database_name\s*=\s*"([a-z0-9-]+)"$/m)?.[1];

if (!/^[a-f\d]{32}$/i.test(account)) {
  throw new Error('Set the CLOUDFLARE_ACCOUNT_ID repository variable to your Cloudflare Account ID.');
}
if (!token) throw new Error('Set the CLOUDFLARE_API_TOKEN repository secret.');
if (!worker || !database) throw new Error('The Worker and D1 database names must be present in wrangler.toml.');

async function cloudflare(path, {method = 'GET', body, missing = false} = {}) {
  const response = await fetch(`https://api.cloudflare.com/client/v4/accounts/${account}/${path}`, {
    method,
    headers: {Authorization: 'Bearer '+token, 'Content-Type': 'application/json'},
    body: body === undefined ? undefined : JSON.stringify(body),
    signal: AbortSignal.timeout(20000)
  });
  const data = await response.json().catch(() => null);
  if (response.ok && data?.success) return data.result;
  const details = data?.errors?.map(item => item.message).join(' ') || `HTTP ${response.status}`;
  if (missing && (response.status === 404 || /(?:subdomain.*(?:does not exist|not found|not registered|not configured|not set)|not (?:yet )?(?:registered|have).*subdomain)/i.test(details))) {
    return null;
  }
  throw new Error(`Cloudflare ${method} ${path}: ${details}`.replaceAll(token, '[redacted]'));
}

function wrangler(...args) {
  const result = spawnSync('npx', ['--yes', 'wrangler@4', ...args], {
    cwd: fileURLToPath(directory),
    stdio: 'inherit',
    env: {...process.env, CLOUDFLARE_ACCOUNT_ID: account, CLOUDFLARE_API_TOKEN: token, WRANGLER_SEND_METRICS: 'false'}
  });
  if (result.error) throw result.error;
  if (result.status !== 0) throw new Error('Wrangler '+args[0]+' failed.');
}

async function waitForHealth(origin) {
  for (let i = 0; i < 12; i++) {
    try {
      const response = await fetch(origin+'/api/v1/health', {signal: AbortSignal.timeout(10000)});
      if (response.ok && (await response.json()).online === true) return;
    } catch {}
    await wait(3000);
  }
  throw new Error('The deployed room service did not pass its health check at '+origin+'.');
}

let subdomain = (await cloudflare('workers/subdomain', {missing: true}))?.subdomain;
if (!subdomain) {
  const name = 'pioneers-'+randomUUID().slice(0, 8);
  subdomain = (await cloudflare('workers/subdomain', {method: 'PUT', body: {subdomain: name}})).subdomain;
}
if (!/^[a-z0-9-]+$/.test(subdomain ?? '')) throw new Error('Cloudflare did not return a workers.dev subdomain.');

const list = await cloudflare('d1/database?name='+encodeURIComponent(database));
if (!Array.isArray(list)) throw new Error('Cloudflare did not return a database list.');
const existing = list.find(item => item.name === database);
const db = existing ?? await cloudflare('d1/database', {method: 'POST', body: {name: database}});
if (!/^[a-f\d]{8}(?:-[a-f\d]{4}){3}-[a-f\d]{12}$/i.test(db?.uuid ?? '')) {
  throw new Error('Cloudflare did not return a D1 database ID.');
}

const databaseID = /^database_id\s*=\s*"[^"]+"$/m;
if (!databaseID.test(config)) throw new Error('Expected a database_id setting in wrangler.toml.');
const deployedConfig = config.replace(databaseID, `database_id = "${db.uuid}"`);
const temp = '.wrangler-deploy-'+randomUUID()+'.toml';
const configURL = new URL(temp, directory);
await writeFile(configURL, deployedConfig, {flag: 'wx'});
try {
  wrangler('d1', 'migrations', 'apply', database, '--remote', '--config', temp);
  wrangler('deploy', '--config', temp);
} finally {
  await unlink(configURL);
}

const host = worker+'.'+subdomain+'.workers.dev';
const origin = 'https://'+host;
await waitForHealth(origin);
console.log('Room server is healthy at '+origin);
if (process.env.GITHUB_OUTPUT) await appendFile(process.env.GITHUB_OUTPUT, 'host='+host+'\n');
