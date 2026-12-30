import {spawn} from 'node:child_process';
import {once} from 'node:events';
import {mkdtemp, rm} from 'node:fs/promises';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import assert from 'node:assert/strict';
import test from 'node:test';
import './build.mjs';

const {engine, boards, rules} = await import('./generated/engine.mjs');

function client(origin) {
  return {
    async request(path, {token,body,origin: requestOrigin,legacy=false}={}) {
      const url = new URL(origin+'/api/v1'+path);
      if(!legacy)url.searchParams.set('layout',boards.BOARD_LAYOUT_VERSION);
      const response = await fetch(url, {
        method:body===undefined?'GET':'POST',
        headers:{...(token?{Authorization:'Bearer '+token}:{}),...(requestOrigin?{Origin:requestOrigin}:{}),
          ...(body===undefined?{}:{'Content-Type':'application/json'})},
        body:body===undefined?undefined:JSON.stringify(body)
      });
      return {status:response.status,data:await response.json(),headers:response.headers};
    }
  };
}

async function server(database) {
  const child = spawn(process.execPath, ['multiplayer/serve.mjs'], {
    env: {...process.env, PORT:'0', PIONEERS_DB:database}, stdio:['ignore','pipe','pipe']
  });
  let error = '';
  child.stderr.setEncoding('utf8').on('data', data => {error += data;});
  const port = await new Promise((resolve,reject) => {
    child.once('error',reject);
    child.once('exit',() => reject(new Error('Room server exited: '+error)));
    child.stdout.setEncoding('utf8').on('data', data => {
      const match = data.match(/port (\d+)/);
      if (match) resolve(match[1]);
    });
  });
  return {
    ...client('http://127.0.0.1:'+port),
    async stop(){child.kill();await once(child,'exit');}
  };
}

const live = process.env.PIONEERS_ROOM_TEST_URL ? new URL(process.env.PIONEERS_ROOM_TEST_URL) : null;
async function playRoom(playerCount, mixed=false) {
  if (live) assert.equal(live.protocol,'https:');
  const folder = live ? null : await mkdtemp(join(tmpdir(),'pioneers-rooms-'));
  let api;
  try {
    const file = folder ? join(folder,'rooms.sqlite') : null;
    api = live ? client(live.origin) : await server(file);
    assert.equal((await api.request('/health')).status,200);
    const created = await api.request('/rooms',{body:{map:'hearth',name:'Host'},origin:'null'});
    assert.equal(created.status,201);
    assert.equal(created.headers.get('Access-Control-Allow-Origin'),'null');
    const {code,token} = created.data;
    assert.match(code,/^[2-9A-HJ-NP-Z]{6}$/);
    const path='/rooms/'+code;
    assert.equal((await api.request(path)).status,401);
    assert.equal((await api.request(path+'/start',{token,body:{revision:1}})).status,409);
    const joinRoom = name => api.request(path+'/join',{body:{name},legacy:mixed&&name==='Dad'});
    const names = ['Dad','Brother','Friend'].slice(0,playerCount-1);
    const entries = [created.data,...(await Promise.all(names.map(joinRoom))).map(result => {
      assert.equal(result.status,200);
      assert(result.data.token);
      return result.data;
    })];
    const tokens = new Map(entries.map(entry => [entry.seat,entry.token]));
    const read = async seat => {
      const result = await api.request(path,{token:tokens.get(seat),legacy:mixed&&seat===1});
      assert.equal(result.status,200);
      return result.data;
    };
    const start = seat => read(seat).then(data => api.request(path+'/start',{token:tokens.get(seat),body:{revision:data.revision}}));
    assert.equal((await start(1)).status,403);
    const began = await start(0);
    assert.equal(began.status,200);
    assert.equal(began.data.game.players.length,playerCount);
    if(!live){
      assert.deepEqual(began.data.game.bank,rules.bag({wood:19,brick:19,grain:19,wool:19,ore:19}));
      assert.deepEqual((await read(1)).game.bank,began.data.game.bank);
      assert.equal(began.data.game.ap,0);
      assert.equal(began.data.game.boardLayoutVersion,mixed?1:boards.BOARD_LAYOUT_VERSION);
      assert.equal((await read(1)).game.boardLayoutVersion,began.data.game.boardLayoutVersion);
      assert.equal((await api.request(path,{token:tokens.get(1),legacy:true})).status,mixed?200:409);
    }
    assert.equal((await joinRoom('Late arrival')).status,409);

    const move = (seat,revision,action) => api.request(path+'/move',
      {token:tokens.get(seat),body:{revision,action},legacy:mixed&&seat===1});
    let snapshot = began.data;
    const opening = [];
    for(let i=0;i<playerCount*rules.RULES.setupRounds*2;i++){
      const game=snapshot.game, actor=game.active;
      const type=game.phase==='setup-settlement'?'startSettlement':'startRoad';
      const board=boards.makeBoard(game.settings.map,game.settings.seed,undefined,game.boardLayoutVersion);
      const locations=engine.locations({...game,board},actor,type);
      const variety=at=>new Set(board.vertices[at].tiles.map(tile=>board.tiles[tile].resource)).size;
      const at=type==='startSettlement'?locations.sort((a,b)=>variety(b)-variety(a))[0]:locations[0];
      assert(Number.isInteger(at));
      if(type==='startSettlement')opening.push(actor);
      if(i===0){
        const denied=await move((actor+1)%playerCount,snapshot.revision,{type,at});
        assert.equal(denied.status,422);
        const races=await Promise.all([move(actor,snapshot.revision,{type,at}),move(actor,snapshot.revision,{type,at})]);
        assert.deepEqual(races.map(result=>result.status).sort(),[200,409]);
        snapshot=races.find(result=>result.status===200).data;
      }else{
        const result=await move(actor,snapshot.revision,{type,at});
        assert.equal(result.status,200);
        snapshot=result.data;
      }
    }

    assert.deepEqual(opening.slice(playerCount),opening.slice(0,playerCount).reverse());
    assert.equal(snapshot.game.phase,'roll');
    assert.equal(snapshot.game.active,opening[0]);
    const deckSize=Object.values(rules.CARDS).reduce((total,card)=>total+card.copies,0);
    const board=boards.makeBoard(snapshot.game.settings.map,snapshot.game.settings.seed,undefined,snapshot.game.boardLayoutVersion);
    for (let seat=0;seat<playerCount;seat++){
      const view=await read(seat);
      assert.equal(view.game.rng,undefined);
      assert.equal(view.game.produced,undefined);
      assert.equal(view.game.development.deck,undefined);
      assert.equal(engine.developmentCardsRemaining(view.game),deckSize);
      assert(rules.sum(view.game.players[seat].stock)>0);
      assert(view.game.players.every(player=>player.id===seat||
        rules.sum(player.stock)===0&&player.cards.length===0&&player.visibleCount>0&&player.visibleDevCount===0));
      assert(view.game.journal.every(event=>!event.text.includes('received')));
      const game={...view.game,board};
      const route=[];
      assert.equal(engine.routeSpan(game,seat,undefined,route),engine.bonuses(game).spans[seat]);
      assert.equal(route.length,engine.bonuses(game).spans[seat]);
      assert(route.length>0&&route.every(edge=>game.roads[edge]===seat));
    }

    const actor=snapshot.game.active;
    let rolled=await move(actor,snapshot.revision,{type:'roll'});
    assert.equal(rolled.status,200);
    if(rolled.data.game.phase==='bandit'){
      const game={...rolled.data.game,board};
      const at=engine.banditSites(game).find(tile=>engine.banditVictims(game,actor,tile).length===0);
      assert(Number.isInteger(at));
      rolled=await move(actor,rolled.data.revision,{type:'bandit',at});
      assert.equal(rolled.status,200);
    }
    assert.equal(rolled.data.game.phase,'actions');
    const rival=(actor+1)%playerCount;
    const rivalView=await read(rival);
    const myStock=rolled.data.game.players[actor].stock;
    const theirStock=rivalView.game.players[rival].stock;
    const exchange=rules.RES.flatMap(give=>rules.RES.map(want=>({give,want})))
      .find(({give,want})=>give!==want&&myStock[give]>0&&theirStock[want]>0);
    assert(exchange,'the opening fixture should have different resources to trade');
    const offered=await move(actor,rolled.data.revision,{type:'offer',to:rival,
      give:rules.bag({[exchange.give]:1}),want:rules.bag({[exchange.want]:1})});
    assert.equal(offered.status,200);
    if(playerCount>2)assert.equal((await read((actor+2)%playerCount)).game.offers.length,0);
    const incoming=await read(rival);
    assert.equal(incoming.game.offers.length,1);
    const accepted=await move(rival,incoming.revision,{type:'accept',id:incoming.game.offers[0].id});
    assert.equal(accepted.status,200);
    assert.equal(accepted.data.game.players[rival].stock[exchange.give],theirStock[exchange.give]+1);
    const afterTrade=(await read(actor)).game.players[actor].stock;
    assert.equal(afterTrade[exchange.want],myStock[exchange.want]+1);

    const returnOffer={type:'offer',to:rival,
      give:rules.bag({[exchange.want]:1}),want:rules.bag({[exchange.give]:1})};
    const pending=await move(actor,accepted.data.revision,returnOffer);
    assert.equal(pending.status,200);
    assert.equal(pending.data.game.offers.at(-1).status,'open');
    const muted=await move(rival,pending.data.revision,{type:'tradePreference',autoDecline:true});
    assert.equal(muted.status,200);
    assert.equal(muted.data.game.players[rival].autoDeclineTrades,true);
    assert.equal(muted.data.game.offers.at(-1).status,'rejected');
    const declined=await move(actor,muted.data.revision,returnOffer);
    assert.equal(declined.status,200);
    assert.equal(declined.data.game.players[rival].autoDeclineTrades,undefined);
    assert.equal(declined.data.game.offers.at(-1).status,'rejected');
    assert.deepEqual(declined.data.game.players[actor].stock,afterTrade);

    const broadcast=await move(actor,declined.data.revision,{type:'offer',give:returnOffer.give,want:returnOffer.want});
    assert.equal(broadcast.status,200);
    const sent=broadcast.data.game.offers.filter(offer=>offer.group);
    assert.equal(sent.length,playerCount-1);
    for(const offer of sent){
      const received=(await read(offer.to)).game.offers.filter(item=>item.group===offer.group);
      assert.deepEqual(received,[offer]);
      assert.equal(offer.status,offer.to===rival?'rejected':'open');
    }
    const ended=await move(actor,broadcast.data.revision,{type:'end'});
    assert.equal(ended.status,200);
    assert.equal(ended.data.game.active,rival);
    if (!live) {
      await api.stop();
      api=await server(file);
    }
    const restored=await read(rival);
    assert.equal(restored.revision,ended.data.revision);
    assert.equal(restored.game.turn,2);
    assert.equal(restored.game.active,rival);
    assert.equal(restored.game.players[rival].autoDeclineTrades,true);
    assert.deepEqual((await api.request(path+'?after='+restored.revision,{token:tokens.get(0)})).data,
      {revision:restored.revision,unchanged:true});
    const unmuted=await move(rival,restored.revision,{type:'tradePreference',autoDecline:false});
    assert.equal(unmuted.status,200);
    assert.equal(unmuted.data.game.players[rival].autoDeclineTrades,false);
  } finally {
    if (api?.stop) await api.stop();
    if (folder) await rm(folder,{recursive:true,force:true});
  }
}

test('a broadcast trade settles once with the rival the sender chooses',()=>{
  let game=engine.newMatch({map:'hearth',onlinePlayers:['Host','Dad','Brother','Friend']},'trade-responses');
  game={...game,phase:'actions',active:0,turn:1};
  game.players.forEach(player=>{player.stock=rules.bag({wood:2,brick:2});});
  const move=(actor,action)=>{
    const result=engine.apply(game,actor,action);
    assert(result.ok,result.error);
    game=result.state;
  };
  const order={type:'offer',give:rules.bag({wood:1}),want:rules.bag({brick:1})};
  const stocks=game.players.map(player=>({...player.stock}));
  move(0,order);
  const [first,second,third]=game.offers;
  assert.equal(first.group,second.group);
  assert.equal(second.group,third.group);
  move(1,{type:'accept',id:first.id});
  move(2,{type:'accept',id:second.id});
  move(3,{type:'reject',id:third.id});
  assert.deepEqual(game.offers.map(offer=>offer.status),['approved','approved','rejected']);
  assert.deepEqual(game.players.map(player=>player.stock),stocks);
  assert.equal(engine.apply(game,1,{type:'completeTrade',id:first.id}).ok,false);
  assert.equal(engine.apply(game,0,order).ok,false);
  move(0,{type:'completeTrade',id:second.id});
  assert.deepEqual(game.offers.map(offer=>offer.status),['cancelled','accepted','rejected']);
  assert.deepEqual(game.players.map(player=>[player.stock.wood,player.stock.brick]),[[1,3],[2,2],[3,1],[2,2]]);
  assert.equal(engine.apply(game,0,{type:'completeTrade',id:first.id}).ok,false);
  assert.equal(engine.apply(game,0,{type:'completeTrade',id:second.id}).ok,false);

  move(0,order);
  const [initial,other]=game.offers.slice(-3);
  move(1,{type:'counter',id:initial.id,give:order.want,want:order.give});
  move(2,{type:'accept',id:other.id});
  const counter=game.offers.at(-1);
  assert.equal(counter.group,initial.group);
  move(0,{type:'accept',id:counter.id});
  assert.equal(game.offers.find(offer=>offer.id===other.id).status,'cancelled');
  assert.deepEqual(game.players.map(player=>[player.stock.wood,player.stock.brick]),[[0,4],[3,1],[3,1],[2,2]]);
});

for (const playerCount of [2,3,4]) {
  test(`${playerCount} players can start, trade, auto-decline, and reconnect ${live?'on the hosted server':'across a server restart'}`,
    {timeout:live?90_000:25_000}, () => playRoom(playerCount));
}

if(!live)test('a room shared with an older app keeps the original board layout', {timeout:25_000}, () => playRoom(2,true));
