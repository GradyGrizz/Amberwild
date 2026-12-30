import {createServer} from 'node:http';
import {createReadStream} from 'node:fs';
import {readFile} from 'node:fs/promises';
import {Readable} from 'node:stream';
import {DatabaseSync} from 'node:sqlite';
import './build.mjs';

const {default: worker} = await import('./worker.mjs');
const db = new DatabaseSync(process.env.PIONEERS_DB || new URL('./rooms.sqlite', import.meta.url));
const migration = await readFile(new URL('./migrations/0001_rooms.sql', import.meta.url), 'utf8');
if (!db.prepare("SELECT name FROM sqlite_master WHERE type = 'table' AND name = 'rooms'").get()) db.exec(migration);
db.exec(await readFile(new URL('./migrations/0002_terrain_survey.sql', import.meta.url), 'utf8'));
if (!db.prepare("SELECT name FROM pragma_table_info('terrain_survey_votes') WHERE name = 'revision'").get()) {
  const surveyMigration = await readFile(new URL('./migrations/0003_terrain_suggestions.sql', import.meta.url), 'utf8');
  db.exec('BEGIN;\n'+surveyMigration+'\nCOMMIT;');
}

const binding = {
  prepare(sql) {
    const statement = db.prepare(sql);
    const bind = (...parameters) => ({
      first: async () => statement.get(...parameters) ?? null,
      run: async () => ({meta: statement.run(...parameters)})
    });
    return {bind, ...bind()};
  }
};

const assets = new Map([
  ['index.html','text/html; charset=utf-8'], ['app.css','text/css; charset=utf-8'],
  ['evermere.webp','image/webp'], ['resource-sheet.png','image/png'], ['terrain-sheet.webp','image/webp'], ['port-sailboat.webp','image/webp'],
  ['development-sheet.webp','image/webp'], ['pioneers-icon.png','image/png']
]);
const previewOrigin = process.env.CODEX_PREVIEW_HOST ? 'https://'+process.env.CODEX_PREVIEW_HOST : '';
const allowedOrigins = [process.env.ALLOWED_ORIGINS,previewOrigin].filter(Boolean).join(',');
const app = createServer(async (incoming, outgoing) => {
  try {
    const url = new URL(incoming.url, 'http://'+incoming.headers.host);
    if (url.pathname.startsWith('/api/v1/')) {
      const request = new Request(url, {method: incoming.method, headers: incoming.headers,
        ...(incoming.method==='POST'?{body:Readable.toWeb(incoming),duplex:'half'}:{})});
      const response = await worker.fetch(request, {DB:binding, ALLOWED_ORIGINS:allowedOrigins});
      outgoing.writeHead(response.status, Object.fromEntries(response.headers));
      if (response.body) Readable.fromWeb(response.body).pipe(outgoing);else outgoing.end();
      return;
    }
    const file = url.pathname === '/' ? 'index.html' : url.pathname.slice(1);
    const type = assets.get(file) ?? (/^sounds\/[a-z0-9-]+\.mp3$/.test(file) ? 'audio/mpeg' : null)
      ?? (/^survey\/[a-z0-9-]+\.png$/.test(file) ? 'image/png' : null);
    if (!type || !['GET','HEAD'].includes(incoming.method)) {outgoing.writeHead(404).end();return;}
    const path = new URL('../'+file,import.meta.url);
    if(file==='index.html'){
      const html=await readFile(path,'utf8');
      outgoing.writeHead(200,{'Content-Type':type,'Cache-Control':'no-store'});
      outgoing.end(incoming.method==='HEAD'?'':html.replace(/name="pioneers-room-server" content="[^"]*"/,'name="pioneers-room-server" content="same-origin"'));
    }else{
      const source=createReadStream(path);
      source.once('open',()=>{
        outgoing.writeHead(200,{'Content-Type':type,'Cache-Control':'no-store'});
        if (incoming.method==='HEAD'){source.destroy();outgoing.end();}else source.pipe(outgoing);
      });
      source.on('error',()=>{if(!outgoing.headersSent)outgoing.writeHead(404);outgoing.end();});
    }
  } catch {
    if (!outgoing.headersSent) outgoing.writeHead(500);
    outgoing.end();
  }
});
const port = Number(process.env.PORT ?? 3000);
app.listen(port, process.env.PIONEERS_BIND ?? '127.0.0.1', () => {
  console.log('Pioneers serving on port '+app.address().port);
});
