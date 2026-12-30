import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';
import test from 'node:test';
import {runInNewContext} from 'node:vm';

const html=readFileSync(new URL('../index.html',import.meta.url),'utf8');
const modules=runInNewContext(html.slice(html.indexOf('const modules ='),html.indexOf('modules["art.mjs"] ='))+'\nmodules');
const {MAPS,BOARD_LAYOUT_VERSION,MAP_TILE_LIMIT,customGeometry,customMapIssue,makeBoard,makePreviewBoard,mapCells,tileRevealed}=modules['board.ts'];
const {RES,bag,rollDice}=modules['rules.ts'];
const {newMatch,apply,locations,botView,bankStock}=modules['engine.ts'];
const {encode,decode}=modules['save.ts'];
const {choose}=modules['ai.ts'];

function layout(type='random'){
  return {name:'Juniper Reach',cells:Array.from(mapCells('hearth'),([q,r])=>[q,r,type]),ports:[]};
}

function coastFor(map){
  const board=customGeometry(map), used=new Set();
  return Array.from(board.coast).flatMap(id=>{
    const edge=board.edges[id], tile=board.tiles[edge.tiles[0]];
    if(used.has(edge.a)||used.has(edge.b))return [];
    used.add(edge.a);used.add(edge.b);
    return [[tile.q,tile.r,tile.edges.indexOf(id)]];
  });
}

function play(state,action){
  const actor=state.phase==='discard'?state.discards.findIndex(Boolean):state.active;
  const result=apply(state,actor,action);
  assert(result.ok,result.error);
  return result.state;
}

test('building and buying have no per-turn cap, and only one older development card can be played',()=>{
  let state=newMatch({bots:1,target:18},'unlimited-building');
  while(state.turn===0){
    const type=state.phase==='setup-settlement'?'startSettlement':'startRoad';
    state=play(state,{type,at:locations(state,state.active,type)[0]});
  }
  const actor=state.active;
  const player=()=>state.players[actor];
  const buy={type:'buyCard'};
  const roll=()=>{
    while(rollDice({rng:state.rng}).reduce((a,b)=>a+b)===7)state.rng++;
    state=play(state,{type:'roll'});
  };
  assert.equal(apply(state,actor,buy).ok,false);
  roll();
  player().stock=bag({wood:6,brick:6,grain:9,wool:7,ore:10});
  state.development.deck=['roads','plenty','monopoly','knight','knight','knight'];
  const roads=player().stats.roads;
  for(let i=0;i<5;i++)state=play(state,{type:'road',at:locations(state,actor,'road')[0]});
  assert.equal(player().stats.roads,roads+5);
  state=play(state,{type:'settlement',at:locations(state,actor,'settlement')[0]});
  assert.equal(player().stock.wood,0);
  state=play(state,{type:'city',at:locations(state,actor,'city')[0]});
  for(let i=0;i<5;i++)state=play(state,buy);
  assert.equal(player().cards.length,5);
  const [first,second]=player().cards;
  const roadBuilding={type:'playCard',id:first.id};
  assert.match(apply(state,actor,roadBuilding).error,/next turn/);
  state=decode(encode({...state,ap:0}));
  assert(state);
  assert.equal(player().cards.length,5);
  assert.equal(Object.hasOwn(state,'ap'),false);
  state=play(state,{type:'end'});
  roll();
  state=play(state,{type:'end'});
  roll();
  state=play(state,buy);
  const fresh=player().cards.at(-1);
  assert.match(apply(state,actor,{type:'playCard',id:fresh.id}).error,/next turn/);
  state=play(state,roadBuilding);
  assert.match(apply(state,actor,{type:'playCard',id:second.id}).error,/already played/);
  const woodBeforeFreeRoads=player().stock.wood;
  for(let i=0;i<2;i++)state=play(state,{type:'road',at:locations(state,actor,'road')[0]});
  assert.equal(player().stock.wood,woodBeforeFreeRoads);
  assert.equal(player().freeRoads,0);
  assert.match(apply(state,actor,buy).error,/deck is empty/);
});

test('the bank tracks held cards and handles scarce harvests and exchanges',()=>{
  const state=newMatch({bots:1},'bank-supply');
  state.phase='roll';
  state.active=0;
  state.turn=1;
  state.board.ports=[];
  const tile=state.board.tiles.find(tile=>tile.resource==='wood');
  for(const hex of state.board.tiles)hex.number=3;
  tile.number=6;
  while(rollDice({rng:state.rng}).reduce((a,b)=>a+b)!==6)state.rng++;
  state.players[0].stock=bag({wood:18});
  state.players[1].stock=bag({wool:19});
  state.buildings={
    [tile.vertices[0]]:{owner:0,kind:'city'},
    [tile.vertices[3]]:{owner:1,kind:'settlement'}
  };
  assert.equal(bankStock(state).wood,1);
  const shared=play(state,{type:'roll'});
  assert.equal(shared.harvests.length,0);
  assert.equal(bankStock(shared).wood,1);

  delete state.buildings[tile.vertices[3]];
  const sole=play(state,{type:'roll'});
  assert.equal(sole.players[0].stock.wood,19);
  assert.equal(sole.harvests[0].count,1);
  assert.equal(bankStock(sole).wood,0);
  assert.match(apply(sole,0,{type:'market',give:'wood',want:'wool'}).error,/bank is out/i);
  const traded=play(sole,{type:'market',give:'wood',want:'brick'});
  assert.equal(bankStock(traded).wood,4);
  assert.equal(bankStock(traded).brick,18);
  assert.equal(bankStock(botView(traded,0)).wool,0);
});

test('solo matches with one to three bots keep their difficulty and opening order after reload',()=>{
  const difficulties=['easy','medium','hard'];
  for(const [index,difficulty] of difficulties.entries()){
    const bots=index+1, seats=bots+1;
    let state=newMatch({bots,difficulty},'solo-opening-'+bots);
    const order=[];
    for(let i=0;i<seats*2;i++){
      const actor=state.active;
      order.push(actor);
      state=play(state,{type:'startSettlement',at:locations(state,actor,'startSettlement')[0]});
      state=decode(encode(state));
      assert(state);
      state=play(state,{type:'startRoad',at:locations(state,actor,'startRoad')[0]});
    }
    assert.deepEqual(order.slice(seats),order.slice(0,seats).reverse());
    state=decode(encode(state));
    assert.equal(state.phase,'roll');
    assert.equal(state.active,order[0]);
    assert.equal(state.players.length,seats);
    assert.equal(state.settings.bots,bots);
    assert.equal(state.settings.difficulty,difficulty);
  }
  const legacy=newMatch({},'legacy-solo');
  delete legacy.settings.bots;
  assert.equal(decode(encode(legacy)).settings.bots,3);
});

test('all preset previews show both kinds of coastal and inland trade ports',()=>{
  for(const key of Object.keys(MAPS)){
    const preview=makePreviewBoard(key);
    assert.deepEqual(Array.from(preview.ports,port=>port.resource).sort(),[...RES,'any','any'].sort(),key);
    assert.equal(new Set(preview.ports.map(port=>port.edge)).size,preview.ports.length,key);
    assert(preview.ports.every(port=>preview.coast.includes(port.edge)),key);
    assert(preview.tiles.every(tile=>tile.number===0),key);
  }
});

test('the builder validates resources, size, connected land and unique coastal docks',()=>{
  const map=layout('grain');
  assert.match(customMapIssue(map),/each resource/);
  map.cells.slice(0,4).forEach((_,i)=>{map.cells[i][2]='random';});
  assert.equal(customMapIssue(map),'');
  assert.match(customMapIssue({...map,cells:[...map.cells,[8,0,'random']]}),/Connect/);
  assert.match(customMapIssue({...map,cells:Array(MAP_TILE_LIMIT+1).fill(map.cells[0])}),/50/);
  const [a,b,c,d,e]=coastFor(map);
  assert.match(customMapIssue({...map,ports:[[...a,'any']]}),/2:1/);
  assert.match(customMapIssue({...map,ports:[[...a,'wood'],[...b,'wood']]}),/per resource/);
  assert.match(customMapIssue({...map,ports:[a,b,c,d].map(port=>[...port,'any']).concat([[...e,'grain']])}),/three/);
  assert.match(customMapIssue({...map,ports:[[0,0,0,'wood']]}),/facing water/);
  assert.match(customMapIssue({...map,ports:[[...a,'wood'],[...a,'any']]}),/junction/);
  const lake=layout();
  lake.cells=lake.cells.filter(([q,r])=>q||r);
  // The west edge of the hex at (1,0) faces the inland tile removed above.
  lake.ports=[[1,0,2,'wood']];
  assert.equal(customMapIssue(lake),'');
  assert.equal(newMatch({customMap:lake},'lake').board.ports.length,1);
});

test('new seeds reroll random terrain and numbers, and saved matches keep the same board',()=>{
  const map=layout();
  map.cells[0][2]='hidden';
  map.cells[1][2]='ore';
  const [a,b,c,d]=coastFor(map);
  map.ports=[[...a,'ore'],[...b,'any'],[...c,'any'],[...d,'any']];
  const first=newMatch({customMap:map},'alder');
  const second=newMatch({customMap:map},'aspen');
  assert.equal(first.board.tiles[1].resource,'ore');
  assert.notDeepEqual(first.board.tiles.map(tile=>tile.resource),second.board.tiles.map(tile=>tile.resource));
  assert.notDeepEqual(first.board.tiles.map(tile=>tile.number),second.board.tiles.map(tile=>tile.number));
  assert(RES.every(resource=>first.board.tiles.some(tile=>tile.resource===resource)));
  assert.equal(JSON.stringify(decode(encode(first)).board),JSON.stringify(first.board));
  const max={name:'Grain Basin',cells:[],ports:[]};
  for(let r=-3;r<4;r++)for(let q=-3;q<5&&max.cells.length<50;q++)max.cells.push([q,r,'grain']);
  for(let i=0;i<4;i++)max.cells[i][2]=i<2?'hidden':'random';
  const full=newMatch({customMap:max},'full');
  assert.equal(full.board.tiles.length,50);
  assert.equal(full.board.tiles.filter(tile=>tile.resource==='grain').length,46);
  assert(full.board.tiles.every(tile=>tile.number>=2&&tile.number<=12&&tile.number!==7));
});

test('new preset boards spread resources and common rolls across all maps',()=>{
  for(const key of Object.keys(MAPS)){
    const layouts=new Set();
    for(let i=0;i<20;i++){
      const {board}=newMatch({map:key},'spread-'+i);
      const {tiles,edges}=board;
      const neighbors=tiles.map(()=>[]);
      for(const edge of edges){
        if(edge.tiles.length!==2)continue;
        const [a,b]=edge.tiles.map(id=>tiles[id]);
        assert.notEqual(a.number,b.number,key);
        assert(![6,8].includes(a.number)||![6,8].includes(b.number),key);
        if(a.resource===b.resource){neighbors[a.id].push(b.id);neighbors[b.id].push(a.id);}
      }
      assert(neighbors.every(list=>list.length<=1),key);
      assert(RES.every(resource=>new Set(tiles.filter(tile=>tile.resource===resource).map(tile=>tile.number)).size>=3),key);
      layouts.add(JSON.stringify(tiles.map(tile=>[tile.resource,tile.number])));
    }
    assert.equal(layouts.size,20,key);
  }
});

test('unversioned saves keep their original tiles and custom resource placements are respected',()=>{
  for(const options of [{map:'frontier'},{customMap:layout('hidden')}]){
    const original=newMatch({...options,boardLayoutVersion:1},'old-layout');
    const saved=JSON.parse(encode(original));
    delete saved.boardLayoutVersion;
    assert.equal(JSON.stringify(decode(JSON.stringify(saved)).board),JSON.stringify(original.board));
    const current=newMatch(options,'old-layout');
    assert.equal(current.boardLayoutVersion,BOARD_LAYOUT_VERSION);
    assert.notEqual(JSON.stringify(current.board.tiles),JSON.stringify(original.board.tiles));
    assert.equal(JSON.stringify(current.board),JSON.stringify(makeBoard(current.settings.map,current.settings.seed,
      current.settings.customMap,BOARD_LAYOUT_VERSION)));
  }
  const authored=layout();
  authored.cells.slice(0,5).forEach(cell=>{cell[2]='grain';});
  const {board}=newMatch({customMap:authored},'authored-wheat');
  assert(board.tiles.slice(0,5).every(tile=>tile.resource==='grain'));
  for(const {tiles:[a,b]} of board.edges.filter(edge=>edge.tiles.length===2)){
    const rolls=[board.tiles[a].number,board.tiles[b].number];
    assert.notEqual(...rolls);
    assert(!rolls.every(number=>[6,8].includes(number)));
  }
});

test('ocean cells join across shared edges and only land enters gameplay',()=>{
  const map=layout();
  const flooded=map.cells.filter(([q,r])=>r===0&&(q===0||q===1));
  flooded.forEach(cell=>{cell[2]='ocean';});
  map.ports=[[0,-1,0,'wood']];
  assert.equal(customMapIssue(map),'');
  const preview=customGeometry(map);
  assert.equal(preview.waterRings.length,1);
  assert.equal(preview.waterRings[0].length,10);
  assert(!preview.tiles.some(({q,r})=>r===0&&(q===0||q===1)));
  assert.equal(preview.tiles.length,map.cells.length-2);
  assert(preview.coast.includes(preview.ports[0].edge));

  const game=newMatch({customMap:map},'tide');
  assert(game.board.tiles.every(tile=>RES.includes(tile.resource)&&tile.number>0));
  assert.equal(JSON.stringify(decode(encode(game)).board),JSON.stringify(game.board));
  assert.match(customMapIssue({...map,cells:map.cells.map(([q,r])=>[q,r,'ocean'])}),/Add land/);
  assert.match(customMapIssue({...map,cells:[[0,0,'wood'],[1,0,'ocean'],[2,0,'random']]}),/Keep land connected/);
  assert.match(customMapIssue({...map,cells:[[0,0,'wood'],[1,0,'grain'],[2,0,'wool'],[3,0,'brick'],[4,0,'ocean']]}),/each resource/);
  assert.match(customMapIssue({...map,ports:[[0,0,0,'wood']]}),/facing water/);
});

test('hidden terrain stays concealed until a piece touches a corner',()=>{
  const map=layout('hidden');
  const start=newMatch({customMap:map},'fog');
  const {active,board}=start;
  assert(board.tiles.every(tile=>!tileRevealed(start,tile)));
  const site=locations(start,active,'startSettlement').find(id=>board.vertices[id].edges.some(edge=>{
    const {a,b}=board.edges[edge], other=board.vertices[a===id?b:a];
    return other.tiles.some(tile=>!board.vertices[id].tiles.includes(tile));
  }));
  const settled=play(start,{type:'startSettlement',at:site});
  const corner=board.vertices[site];
  assert(corner.tiles.every(id=>tileRevealed(settled,board.tiles[id])));
  const road=locations(settled,active,'startRoad').find(id=>{
    const {a,b}=board.edges[id];
    return board.vertices[a===site?b:a].tiles.some(tile=>!corner.tiles.includes(tile));
  });
  const {a,b}=board.edges[road];
  const tileId=board.vertices[a===site?b:a].tiles.find(id=>!corner.tiles.includes(id));
  const tile=board.tiles[tileId];
  assert(!tile.edges.includes(road));
  assert(!tileRevealed(settled,tile));
  const connected=play(settled,{type:'startRoad',at:road});
  assert(tileRevealed(connected,tile));
  assert(tileRevealed(decode(encode(connected)),tile));
  const city={...start,buildings:{[tile.vertices[0]]:{owner:active,kind:'city'}}};
  assert(tileRevealed(city,tile));
  let seed=1;
  while(rollDice({rng:seed}).reduce((sum,value)=>sum+value,0)!==tile.number)seed+=173;
  const roll=play({...city,phase:'roll',rng:seed},{type:'roll'});
  assert(roll.harvests.some(harvest=>harvest.tile===tileId&&harvest.count===2));
  const target=board.tiles.find(at=>!tileRevealed(connected,at));
  const bandit=play({...connected,phase:'bandit'},{type:'bandit',at:target.id});
  assert.match(bandit.journal.at(-1).text,/a hidden hex/);
  assert(!tileRevealed(bandit,target));
});

test('small and mixed hidden maps run through setup and full games',()=>{
  const small={name:'Tight Coast',cells:[[0,0,'wood'],[0,1,'brick'],[0,2,'grain'],[0,3,'wool'],[0,4,'ore']],ports:[]};
  for(let i=0;i<12;i++){
    let state=newMatch({customMap:small},'coast-'+i);
    while(!state.turn){
      const type=state.phase==='setup-road'?'startRoad':'startSettlement';
      const sites=locations(state,state.active,type);
      assert(sites.length);
      state=play(state,{type,at:sites[(i+state.opening.completed)%sites.length]});
    }
  }
  for(const seed of ['juniper','ash','willow']){
    const mixed=layout();
    mixed.cells.forEach((cell,i)=>{if(i%3===0)cell[2]='hidden';});
    let state=newMatch({customMap:mixed,target:8},seed);
    for(let i=0;i<2000&&state.phase!=='won';i++){
      const actor=state.phase==='discard'?state.discards.findIndex(Boolean):state.active;
      state=play(state,choose(botView(state,actor),actor));
      if(i%25===0){state=decode(encode(state));assert(state,'save must resume');}
    }
    assert.equal(state.phase,'won',seed);
  }
});
