/** 本机多房间一致性回归。服务总是新建在随机回环端口，不读外部地址或现有房间。 */
import assert from 'node:assert/strict'
import { once, on } from 'node:events'
import { WebSocket, WebSocketServer } from 'ws'
import { attachGameServer } from '../server/socket'
import { openRoomStore } from '../server/room-store'
import { mkdtempSync } from 'node:fs'
import { join } from 'node:path'
import { tmpdir } from 'node:os'
import { SEATS } from '../src/core/deal'
import { makeDeck, singlePower, type Card } from '../src/core/cards'
import type { ClientMessage, PlayerAction, ServerMessage } from '../src/net/protocol'

const rooms = 16
const server = new WebSocketServer({host:'127.0.0.1',port:0,maxPayload:16384})
const store = process.argv.includes('--persistent')
  ? openRoomStore(mkdtempSync(join(tmpdir(), 'guandan-many-')), 'public')
  : undefined
const manager = attachGameServer(server, store)
const sockets = new Set<WebSocket>()
const timeout = new AbortController()
const stop = setTimeout(()=>timeout.abort(),45_000)
const expected = makeDeck().map(c=>c.id).sort()
const latencies: number[] = []
const used = new Set<string>()
let reconnects = 0

type EventName = ServerMessage['type']
type Message<K extends EventName> = Extract<ServerMessage,{type:K}>

async function connect() {
  const address = server.address()
  assert.ok(address && typeof address !== 'string')
  const socket = new WebSocket('ws://127.0.0.1:'+address.port)
  sockets.add(socket)
  const stream = on(socket,'message',{signal:timeout.signal})
  await once(socket,'open',{signal:timeout.signal})
  const read = async <K extends EventName>(...allowed: K[]): Promise<Message<K>> => {
    for (;;) {
      const item = await stream.next()
      assert.ok(!item.done)
      const msg: ServerMessage = JSON.parse(item.value[0].toString())
      if (msg.type === 'error') throw new Error(msg.message)
      if (allowed.some(t=>msg.type===t)) return msg as Message<K>
      assert.equal(msg.type,'room_update','出现了意外的联机消息')
    }
  }
  return { read, socket, send: (m: ClientMessage) => socket.send(JSON.stringify(m)) }
}

async function verify(index: number) {
  const players = await Promise.all(SEATS.map(()=>connect()))
  const identity: {id:string;token:string;name:string}[] = []
  let roomCode = ''
  for(const seat of SEATS) {
    const player = players[seat]
    const name = '桌'+index+'座'+seat
    player.send(seat===0 ? {type:'create_room',playerName:name,resumable:true}
      : {type:'join_room',roomCode,playerName:name,resumable:true})
    const joined = await player.read(seat===0?'room_created':'room_joined')
    assert.ok(joined.resumeToken)
    identity.push({id:joined.playerId,token:joined.resumeToken,name})
    if(seat===0) {
      roomCode = joined.roomCode
      assert.ok(!used.has(roomCode))
      used.add(roomCode)
    } else assert.equal(joined.roomCode,roomCode)
    player.send({type:'select_seat',seat})
    let seats
    do { seats = (await player.read('room_update')).seats } while(seats[seat]!==joined.playerId)
    assert.deepEqual(seats.slice(0,seat+1),identity.map(p=>p.id))
  }

  const same = async <K extends EventName>(...types:K[])=>{
    const received = await Promise.all(players.map(p=>p.read(...types)))
    for (const other of received.slice(1)) assert.deepEqual(other,received[0])
    return received[0]
  }
  const deal = async ()=>{
    const hands = await Promise.all(players.map(async(p,i)=>{
      const data = await p.read('game_start')
      assert.equal(data.localSeat,i)
      assert.equal(data.hand.length,27)
      assert.deepEqual(data.seatPlayers.map(p=>p?.playerId),identity.map(p=>p.id))
      return data.hand as Card[]
    }))
    assert.deepEqual(hands.flat().map(c=>c.id).sort(),expected)
    return hands
  }
  players[0].send({type:'start_game'})
  const hands = await deal()
  let turn = await same('turn_notify')
  for(let step=0; step<420; step++) {
    const seat = turn.seat
    if(step===7 || step===56 || step===87) {
      // 三次断开当前出牌者。待其他三家都收到掉线通知再从新连接恢复座位。
      const old = players[seat]
      old.socket.terminate()
      await Promise.all(players.filter(p=>p!==old).map(async p=>{
        assert.equal((await p.read('player_disconnected')).seat,seat)
      }))
      const restored = await connect()
      const user = identity[seat]
      restored.send({type:'join_room',roomCode,playerName:user.name,resumeToken:user.token,resumable:true})
      const sync = await restored.read('game_sync')
      assert.equal(sync.playerId,user.id)
      assert.equal(sync.localSeat,seat)
      assert.equal(sync.currentTurn,seat)
      assert.deepEqual(sync.hand,hands[seat])
      assert.deepEqual(sync.handCounts,hands.map(h=>h.length))
      assert.deepEqual(sync.table,turn.table)
      players[seat] = restored
      reconnects++
    }
    // 脚本只从当前玩家自己的手里找一张能跟的牌，不调用电脑决策。
    const target = turn.table?.rank ?? -1
    const card = hands[seat].filter(c=>singlePower(c,'2')>target)
      .sort((a,b)=>singlePower(a,'2')-singlePower(b,'2'))[0]
    const action:PlayerAction = card
      ? {kind:'play',seat,cardIds:[card.id],combo:{type:'single',rank:singlePower(card,'2'),length:1}}
      : {kind:'pass',seat}
    if(card) hands[seat].splice(hands[seat].indexOf(card),1)
    const start = performance.now()
    players[seat].send({type:'player_action',action})
    assert.deepEqual((await same('action_broadcast')).action,action)
    latencies.push(performance.now()-start)
    const next = await same('turn_notify','round_end')
    if(next.type==='round_end') {
      assert.deepEqual([...next.finished].sort(),SEATS)
      assert.ok(hands.every(h=>h.length<27))
      await deal()
      await same('turn_notify')
      for(const p of players) p.send({type:'leave_room'})
      return roomCode
    }
    turn = next
  }
  throw new Error('整副未在预期步数内结算')
}

try {
  await once(server,'listening')
  const finished = await Promise.all(Array.from({length:rooms},(_,i)=>verify(i)))
  // 同一连接上 leave_room 之后的 pong 说明服务端已处理完前面的退出消息。
  await Promise.all([...sockets].filter(s=>s.readyState===WebSocket.OPEN).map(async s=>{
    const seen = on(s,'message',{signal:timeout.signal})
    s.send(JSON.stringify({type:'ping'}))
    for await (const [packet] of seen) if(JSON.parse(packet.toString()).type==='pong') break
  }))
  for(const code of finished) assert.equal(manager.getRoomInfo(code),null)
  assert.equal(reconnects,rooms*3)
  if (store) assert.deepEqual(store.load(), [])
  latencies.sort((a,b)=>a-b)
  console.log(JSON.stringify({persistent:!!store,rooms,players:rooms*4,actions:latencies.length,reconnects,
    nextDeals:finished.length,removed:finished.length,localBroadcastP95ms:+latencies[Math.floor(.95*latencies.length)].toFixed(2)}))
} finally {
  clearTimeout(stop)
  timeout.abort()
  for(const socket of sockets) socket.terminate()
  await new Promise<void>(resolve=>server.close(()=>resolve()))
}
